import { expect, test } from "bun:test";
import { restyledBy } from "../src/image-pipeline";
import { npcsWithLooks } from "../src/prompt-assembler";
import { applyOperations, openingState, type State } from "../src/state-applier";

const coat = "a broad man in his fifties with a grey moustache, in a dark blue coat";
const inn: State = { ...openingState, scene: { location: "The inn", visibleCast: ["Bao"] }, npcs: [{ name: "Bao", appearance: coat }] };
const held = `${coat} held shut over his chest`;
const passing = (state: State) => applyOperations(state, [{ op: "update_npc", name: "Bao", appearance: held, portrait: false }]);

test("a passing change shows until a new place, but never in a portrait or the prompt's stored looks", () => {
  const { next } = passing(inn);
  expect(next.npcs[0]).toEqual({ name: "Bao", appearance: held, usual: coat });
  expect(restyledBy(inn, next)).toEqual([]);
  expect(npcsWithLooks(next.npcs, ["Bao"])).toEqual([{ name: "Bao", appearance: held }]);
  // The same place keeps it; a new one ends it.
  expect(applyOperations(next, []).next.npcs[0]!.appearance).toBe(held);
  const moved = applyOperations(next, [{ op: "set_scene", location: "The quay", visible_cast: ["Bao"] }]);
  expect([moved.next.npcs[0], moved.passed]).toEqual([{ name: "Bao", appearance: coat }, 1]);
  // And so do leaving view and a new day.
  expect(applyOperations(next, [{ op: "set_scene", location: "The inn", visible_cast: [] }]).next.npcs[0]!.appearance).toBe(coat);
  const nextDay = { ...next, storyTime: { day: 2, date: "", timeOfDay: "dawn" } };
  expect(applyOperations(nextDay, []).next.npcs[0]!.appearance).toBe(held);
  expect(
    applyOperations({ ...next, storyTime: { day: 1, date: "", timeOfDay: "dusk" } }, [
      { op: "set_story_time", days_passed: 1, hours_passed: null, date: null, time_of_day: "dawn" },
    ]).next.npcs[0]!.appearance,
  ).toBe(coat);
});

test("a passing change given on arriving somewhere stays, in the Narrator's operations or State Upkeep's after them", () => {
  const arriving = applyOperations(inn, [
    { op: "set_scene", location: "The quay", visible_cast: ["Bao"] },
    { op: "update_npc", name: "Bao", appearance: held, portrait: false },
  ]);
  expect(arriving.next.npcs[0]!.appearance).toBe(held);
  const told = applyOperations(inn, [{ op: "set_scene", location: "The quay", visible_cast: ["Bao"] }]).next;
  expect(passing(told).next.npcs[0]).toEqual({ name: "Bao", appearance: held, usual: coat });
});

test("a lasting change ends a passing one, but the passing looks told again as lasting stay passing", () => {
  const { next } = passing(inn);
  const again = applyOperations(next, [{ op: "update_npc", name: "Bao", appearance: held, portrait: null }]);
  expect([again.next.npcs[0]!.usual, again.ignored]).toEqual([coat, [{ op: "update_npc", reason: "already there" }]]);
  const scarred = `${coat}, a scar across his chin`;
  const lasting = applyOperations(next, [{ op: "update_npc", name: "Bao", appearance: scarred, portrait: true }]).next;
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
});

test("the PC's looks told again in the same words change nothing, but a word changed does", () => {
  const traits = "a tall woman with red hair and a scar through one eyebrow";
  const again = applyOperations(openingState, [{ op: "set_pc_appearance", appearance: "A tall woman with red hair, and a scar through one eyebrow." }], traits);
  expect([again.next.pcAppearance, again.ignored]).toEqual(["", [{ op: "set_pc_appearance", reason: "already there" }]]);
  const tan = "a tall woman with tan hair and a scar through one eyebrow";
  expect(applyOperations(openingState, [{ op: "set_pc_appearance", appearance: tan }], traits).next.pcAppearance).toBe(tan);
});
