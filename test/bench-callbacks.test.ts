import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ageOf, CallbackSet, flips, type Played, passes, reachOf, strings, tally, toJudge } from "../bench/callbacks";

test("a reply passes when it holds every must-appear word, any of a word's alternatives, at a word's start in any case", () => {
  expect(passes("Mr. Petherick wrote from Farrowby about the kegs.", ["petherick", "keg"])).toBe(true);
  expect(passes("Seven years ago.", ["7|seven"])).toBe(true);
  // Not inside another word, so "Price" isn't found in "Thriceprice".
  expect(passes("Thriceprice said nothing.", ["Price"])).toBe(false);
  expect(passes("Petherick never wrote.", ["Petherick", "Farrowby"])).toBe(false);
});

test("a set is refused when a must-appear word is in its own move, as a reply would pass by saying the move back", () => {
  const callback = { move: "I ask Price about the kegs.", message: 4, fact: "Six kegs", words: ["six|6", "keg"], kind: "what", vague: false };
  expect(CallbackSet.safeParse({ callbacks: [{ ...callback, kind: "looked" }] }).success).toBe(false);
  expect(CallbackSet.safeParse({ callbacks: [{ ...callback, kind: "looked", move: "I ask Price what was in the cave." }] }).success).toBe(true);
});

test("a callback's age is recent past the last Scene Memory, then the newer or older half of the memories", () => {
  const memories = [{ lastMessage: 100 }, { lastMessage: 200 }];
  expect([ageOf(201, memories), ageOf(150, memories), ageOf(100, memories)]).toEqual(["recent", "newer", "older"]);
});

test("a fact reaches the Narrator by the first place where one piece holds all its words", () => {
  const texts = {
    window: ["Price in the kitchen", "the Anchor"],
    notes: strings({ summary: "Crane drowned", pcKnown: { facts: ["Anchor"] } }),
    memories: ["Crane drowned at the Anchor"],
  };
  expect(reachOf(["Price"], texts)).toBe("window");
  expect(reachOf(["Crane"], texts)).toBe("notes");
  expect(reachOf(["Crane", "Anchor"], texts)).toBe("memories");
  expect(reachOf(["Grout"], texts)).toBe("nowhere");
  // Words apart in two Messages don't reach together.
  expect(reachOf(["Price", "Anchor"], texts)).toBe("nowhere");
});

const played = (play: number, rest: Partial<Played>): Played => ({
  play,
  kind: "who",
  age: "older",
  reach: "memories",
  vague: false,
  passed: true,
  replied: true,
  ...rest,
});

test("the tally counts the judge's verdicts overall and by group, and where code's pass disagreed with the judge", () => {
  const list = [
    played(1, { verdict: "right" }),
    played(2, { verdict: "wrong", vague: true }),
    played(3, { passed: false, verdict: "right", kind: "when", age: "recent" }),
    played(4, { passed: false, verdict: "hedged" }),
    played(5, { passed: false, replied: false }),
  ];
  const flat = tally(list);
  expect([flat["callbacks.n"], flat["callbacks.right"], flat["callbacks.wrong"], flat["callbacks.hedged"], flat["callbacks.unplayed"]]).toEqual([
    4, 2, 1, 1, 1,
  ]);
  expect([flat["callbacks.vague.wrong"], flat["callbacks.quoting.wrong"], flat["callbacks.age.recent.right"], flat["callbacks.kind.when.n"]]).toEqual([
    1, 0, 1, 1,
  ]);
  expect([flat["callbacks.code.passedWrong"], flat["callbacks.code.failedRight"]]).toEqual([1, 1]);
  // Every play with a reply goes to the judge, once.
  expect(toJudge(list, Math.random).toSorted()).toEqual([1, 2, 3, 4]);
});

test("flips count the callbacks one run got right and the other wrong, each way", () => {
  const a = [played(1, { verdict: "right" }), played(2, { verdict: "wrong" }), played(3, { verdict: "right" })];
  const b = [played(1, { verdict: "wrong" }), played(2, { verdict: "right" }), played(3, { verdict: "hedged" })];
  expect(flips(a, b)).toEqual({ worse: 1, better: 1 });
});

test("the kept callback sets read, with no must-appear word in its own move", () => {
  const set = CallbackSet.parse(JSON.parse(readFileSync(join(import.meta.dir, "..", "bench", "moves", "low-tide-callback-set.json"), "utf8")));
  expect(set.callbacks.length).toBeGreaterThanOrEqual(140);
});
