import { expect, test } from "bun:test";
import { restyledBy } from "../src/image-pipeline";
import { npcsWithLooks } from "../src/prompt-assembler";
import { applyOperations, endPassingLooks, openingState, type State, type StateOperation } from "../src/state-applier";

const coat = "a broad man in his fifties with a grey moustache, in a dark blue coat";
const inn: State = { ...openingState, scene: { location: "The inn", visibleCast: ["Bao"] }, npcs: [{ name: "Bao", appearance: coat }] };
const held = `${coat} held shut over his chest`;

/** A Turn from `state`: the Narrator's operations, then State Upkeep's, then the passing looks ended, as the turn engine does. */
const turn = (state: State, narrator: StateOperation[], upkeep: StateOperation[] = []) => {
  const told = applyOperations(state, narrator).next;
  const next = applyOperations(told, upkeep).next;
  return { next, ended: endPassingLooks(state, next, [...narrator, ...upkeep]) };
};
const heldShut: StateOperation = { op: "update_npc", name: "Bao", appearance: held, portrait: false };
const toQuay: StateOperation = { op: "set_scene", location: "The quay", visible_cast: ["Bao"] };

test("a passing change shows until a new place, but never in a portrait or the prompt's stored looks", () => {
  const { next } = turn(inn, [heldShut]);
  expect(next.npcs[0]).toEqual({ name: "Bao", appearance: held, usual: coat });
  expect(restyledBy(inn, next)).toEqual([]);
  expect(npcsWithLooks(next.npcs, ["Bao"])).toEqual([{ name: "Bao", appearance: held }]);
  // The same place keeps it; a new one ends it.
  expect(turn(next, []).next.npcs[0]!.appearance).toBe(held);
  const moved = turn(next, [toQuay]);
  expect([moved.next.npcs[0], moved.ended]).toEqual([{ name: "Bao", appearance: coat }, 1]);
  // And so do leaving view and a new day, but not a first story time.
  expect(turn(next, [{ op: "set_scene", location: "The inn", visible_cast: [] }]).next.npcs[0]!.appearance).toBe(coat);
  const dawn: StateOperation = { op: "set_story_time", days_passed: 1, hours_passed: null, date: null, time_of_day: "dawn" };
  expect(turn({ ...next, storyTime: { day: 1, date: "", timeOfDay: "dusk" } }, [dawn]).next.npcs[0]!.appearance).toBe(coat);
  expect(turn(next, [dawn]).next.npcs[0]!.appearance).toBe(held);
});

test("a passing change given on arriving somewhere stays, from the Narrator or from State Upkeep after a move", () => {
  expect(turn(inn, [toQuay, heldShut]).next.npcs[0]!.appearance).toBe(held);
  expect(turn(inn, [toQuay], [heldShut]).next.npcs[0]).toEqual({ name: "Bao", appearance: held, usual: coat });
  // Nor does State Upkeep's move end the Narrator's.
  expect(turn(inn, [heldShut], [toQuay]).next.npcs[0]!.appearance).toBe(held);
});

test("a lasting change ends a passing one, but the passing looks told again much the same stay passing", () => {
  const { next } = turn(inn, [heldShut]);
  const again = turn(next, [{ op: "update_npc", name: "Bao", appearance: `${coat} held tight over his chest`, portrait: null }]).next;
  expect(again.npcs[0]).toEqual({ name: "Bao", appearance: `${coat} held tight over his chest`, usual: coat });
  const scarred = `${coat}, a scar across his chin`;
  const lasting = turn(next, [{ op: "update_npc", name: "Bao", appearance: scarred, portrait: true }]).next;
  expect(lasting.npcs[0]).toEqual({ name: "Bao", appearance: scarred });
  expect(restyledBy(next, lasting)).toEqual([lasting.npcs[0]!]);
});

test("the Looks filter takes out only what is held from where it starts, and counts each cut", () => {
  const looksOf = (appearance: string) => {
    const { next, cut } = applyOperations(inn, [{ op: "update_npc", name: "Bao", appearance, portrait: true }]);
    return [next.npcs[0]!.appearance, cut];
  };
  expect(looksOf("an old woman, a bronze master-key on a chain at her waist and a bronze casket under one arm, rain beading on her shoulders")).toEqual([
    "an old woman, a bronze master-key on a chain at her waist",
    1,
  ]);
  expect(looksOf("a stocky man, wearing a blue tunic beneath a blue mantle with Yusuf's knotted cord tucked inside it, sandals")).toEqual([
    "a stocky man, wearing a blue tunic beneath a blue mantle, sandals",
    1,
  ]);
  expect(looksOf("a thick-necked man, a soldier's cotton jerkin and iron helmet held under one arm, an iron grate wrapped in cloth under the other")).toEqual([
    "a thick-necked man, a soldier's cotton jerkin",
    1,
  ]);
  expect(looksOf("a man, carrying a lantern and a staff and wearing a red scarf")).toEqual(["a man, wearing a red scarf", 1]);
  expect(looksOf("a man, in a coat with a green scarf")).toEqual(["a man, in a coat with a green scarf", 0]);
  expect(looksOf("a guard, a sword and shield in hand")).toEqual(["a guard", 1]);
  // What is held in both hands, set down by them or on their knee goes too, and the clothes stay.
  const dressed = "a stocky man, wearing a khaki shirt and rubber chappals";
  for (const held of [
    "a paper register page held flat in both hands",
    "a cheap radio hanging from his chair arm",
    "a radio on the counter in front of him",
    "a bound file open on his knee",
    "a steel tin trunk at his feet",
    "a walking stick laid beside him",
    "a tally-board held against his chest",
    "a broom of stiff grass in his hands",
    "a tally-cord wound round one hand",
  ])
    expect(looksOf(`${dressed}, ${held}`)).toEqual([dressed, 1]);
  expect(looksOf(`${dressed}, a ledger open in his lap, his right glove off and held in his left hand`)).toEqual([dressed, 1]);
  // Clothes, a face, a scar and a shawl worn over a shoulder stay.
  for (const kept of [
    "a woman, grey hair held in a bun, a shawl held shut at her throat",
    "a man, dark eyes set on either side of a hooked nose",
    "a woman, a white scar running beside her left eye",
    "a woman, a long velvet gown pooling at her feet",
    "a man, grey breeches patched on his knees",
    "a man, a bandage wound round one hand",
    "a man, a grey shawl folded over one shoulder",
    "a man, a battered hat set on the back of his head",
    "a man, brass goggles propped on his forehead",
    "a woman, a tremor in her hands",
  ])
    expect(looksOf(kept)).toEqual([kept, 0]);
});

test("the PC's looks told again in the same words change nothing, but a word changed does", () => {
  const traits = "a tall woman with red hair and a scar through one eyebrow";
  const again = applyOperations(openingState, [{ op: "set_pc_appearance", appearance: "A tall woman with red hair, and a scar through one eyebrow." }], traits);
  expect([again.next.pcAppearance, again.ignored]).toEqual(["", [{ op: "set_pc_appearance", reason: "already there" }]]);
  const tan = "a tall woman with tan hair and a scar through one eyebrow";
  expect(applyOperations(openingState, [{ op: "set_pc_appearance", appearance: tan }], traits).next.pcAppearance).toBe(tan);
  const swapped = "a tall woman with a scar and red hair through one eyebrow";
  expect(applyOperations(openingState, [{ op: "set_pc_appearance", appearance: swapped }], traits).next.pcAppearance).toBe(swapped);
});
