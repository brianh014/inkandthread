import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markedAgain, markOf, newlyHeld, type Played, turnsAgainst, turnsApart, upkeepOnce } from "../bench/upkeep-set";
import { settingsStore } from "../src/settings-store";
import { openingState, type State } from "../src/state-applier";
import { overthinkingUpkeep, slowReviewer } from "../src/state-upkeep";
import { type TextProvider, ThinkingBudgetReached } from "../src/turn-engine";
import { tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
beforeEach(() => {
  overthinkingUpkeep.clear();
  folder = tempFolder();
});
afterEach(() => folder.remove());

const holding = (...carrying: string[]): State => ({ ...structuredClone(openingState), inventory: { wearing: [], carrying } });
const add = (item: string) => ({ op: "add_item" as const, slot: "carrying" as const, item });

test("a pick-up is right only when the PC still holds the thing once the operations are applied", () => {
  const state = holding("a lamp");
  expect(markOf("pickup", ["sack"], newlyHeld(state, [add("kerosene-smelling sack")]))).toBe("right");
  expect(markOf("pickup", ["sack"], newlyHeld(state, [add("sack"), { op: "remove_item", item: "sack" }]))).toBe("wrong");
  // Already held, so nothing new is.
  expect(markOf("pickup", ["lamp"], newlyHeld(state, [add("a lamp")]))).toBe("wrong");
  expect(markOf("lookalike", ["hand"], newlyHeld(state, [add("a coin")]))).toBe("right");
  expect(markOf("lookalike", ["hand"], newlyHeld(state, [add("Harriet's hand")]))).toBe("wrong");
  // A word whole or its plural, never the start of another.
  expect(markOf("lookalike", ["arm"], newlyHeld(state, [add("leather armour")]))).toBe("right");
  expect(markOf("pickup", ["pot"], newlyHeld(state, [add("two brass pots")]))).toBe("right");
  // Nor the end of one, though the word starts another in the same item.
  expect(markOf("pickup", ["pot"], newlyHeld(state, [add("teapot potion")]))).toBe("wrong");
  // A word is taken as written, never as a pattern.
  expect(markOf("pickup", ["lantern (brass)"], ["a lantern (brass)"])).toBe("right");
  expect(markOf("pickup", ["lantern (brass)"], ["a lantern brass"])).toBe("wrong");
  expect(markOf("pickup", ["map [torn]"], ["a map [torn]"])).toBe("right");
  expect(markOf("pickup", ["captain's key"], ["the captain’s key"])).toBe("right");
});

test("the set's horror page turn takes an irregular plural, as names() adds only s or es", () => {
  const set = JSON.parse(readFileSync(join(import.meta.dir, "..", "bench", "upkeep", "pickups.json"), "utf8"));
  const { words } = set.turns.find((turn: { name: string }) => turn.name === "horror page");
  expect(markOf("pickup", words, ["two torn leaves"])).toBe("right");
  // A run marked before "leaves" was listed is marked again by today's words when compared; a skipped play stays skipped.
  const old = [
    { turn: "horror page", verdict: "wrong" as const, added: ["two torn leaves"] },
    { turn: "horror page", added: [] },
  ];
  expect(markedAgain(old, set.turns).map(({ verdict }) => verdict)).toEqual(["right", undefined]);
});

test("the set's cord turn is named by the cord, not by anything pale", () => {
  const set = JSON.parse(readFileSync(join(import.meta.dir, "..", "bench", "upkeep", "pickups.json"), "utf8"));
  const { words } = set.turns.find((turn: { name: string }) => turn.name === "adventure pale cord");
  expect(markOf("pickup", words, ["a pale feather"])).toBe("wrong");
  expect(markOf("pickup", words, ["a length of pale cord"])).toBe("right");
});

test("--against names the Turns only one of the two runs has", () => {
  const turn = (name: string) => ({ name, saves: "", message: 1, kind: "pickup" as const, words: [name] });
  const plays = [{ turn: "a", verdict: "right" as const }, { turn: "a" }, { turn: "old", verdict: "wrong" as const }, { turn: "failed" }];
  expect(turnsApart(plays, [turn("a"), turn("new"), turn("failed")])).toEqual({ onlyHere: ["new", "failed"], onlyThere: ["old"] });
  expect(turnsApart(plays.slice(0, 2), [turn("a")])).toEqual({ onlyHere: [], onlyThere: [] });
});

test("two runs are set side by side by each Turn's rights, as a Turn's plays are random draws", () => {
  const play = (turn: string, verdict?: "right" | "wrong"): Played => ({
    turn,
    kind: "pickup",
    play: 1,
    verdict,
    added: [],
    cut: false,
    ms: 0,
    in: 0,
    cached: 0,
    out: 0,
    reasoning: 0,
    cost: 0,
  });
  const here = [play("sack", "right"), play("sack", "right"), play("pot", "wrong"), play("page", "right")];
  // A skipped play counts for neither side.
  const there = [play("sack", "wrong"), play("sack", "right"), play("pot", "right"), play("page", "right"), play("page")];
  expect(turnsAgainst(here, there)).toMatchObject({
    better: 1,
    worse: 1,
    rows: [{ name: "sack", here: { right: 2, of: 2 }, there: { right: 1, of: 2 } }, { name: "pot" }, { name: "page", there: { right: 1, of: 1 } }],
  });
});

test("the set starts each Upkeep with thinking off or on as asked, whatever the switch held, and tells a cut try", async () => {
  const settings = settingsStore(join(folder.path, "settings.json"));
  settings.update({ textModel: "scribe/model" });
  const sent: boolean[] = [];
  // Stopped at its budget whenever it may think, as DeepSeek on DeepInfra often was.
  const scribe: TextProvider = async (_prompt, { thinkingOff }) => {
    sent.push(!!thinkingOff);
    if (!thinkingOff) throw new ThinkingBudgetReached("over");
    return JSON.stringify({ state_operations: [add("sack")], put_down: [] });
  };
  const turn = { state: holding(), input: "I take the sack.", previous: "", reply: "She takes the sack.", pcName: "Ash", traits: "", check: undefined };
  slowReviewer.steps = 2;

  const off = await upkeepOnce(turn, scribe, settings, "off");
  const on = await upkeepOnce(turn, scribe, settings, "on");
  const offAgain = await upkeepOnce(turn, scribe, settings, "off");

  expect(sent).toEqual([true, false, true, true]);
  expect([off.cut, on.cut, offAgain.cut]).toEqual([false, true, false]);
  expect(on.operations?.some((operation) => operation.op === "add_item")).toBe(true);
  expect(slowReviewer.steps).toBe(0);
});
