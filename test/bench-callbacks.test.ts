import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ageOf, CallbackSet, flips, type Played, passes, reachOf, strings, tally, toJudge } from "../bench/callbacks";
import { messageWindow } from "../src/prompt-assembler";
import type { Message } from "../src/save-store";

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

test("a callback's age is recent from the window's start, then the newer or older half of what came before", () => {
  expect([ageOf(201, 201), ageOf(150, 201), ageOf(100, 201)]).toEqual(["recent", "newer", "older"]);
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

test("with no Scene Memory, a callback reaches the window only from the Messages the prompt sends whole (ticket 203)", () => {
  const messages = Array.from({ length: 60 }, (_, at) => ({ id: at + 1, role: "narrator", text: `Message ${at + 1}` })) as Message[];
  const sheet = (memoryStart: number) => {
    const window = messageWindow(messages, [], memoryStart);
    const pieces = { window: window.map(({ text }) => text), notes: [], memories: [] };
    return [reachOf(["Message 1"], pieces), ageOf(1, window[0]!.id), reachOf(["Message 21"], pieces), ageOf(21, window[0]!.id)];
  };
  // From the start of a story the prompt sends every Message until the first memory; past a later memoryStart, the last 40.
  expect(sheet(0)).toEqual(["window", "recent", "window", "recent"]);
  expect(sheet(30)).toEqual(["nowhere", "older", "window", "recent"]);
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

// 12s, as it starts two bench processes, so it runs only with SLOW_TESTS=1: it guards the skip in a callback play (ticket 198).
test.skipIf(!process.env.SLOW_TESTS)(
  "a callback play on the fakes asks only for the reply, and still commits it, so its reply.md is written",
  async () => {
    const bench = join(import.meta.dir, "..", "bench", "bench.ts");
    const world = join(import.meta.dir, "..", "bench", "worlds", "mystery.json");
    const temp = mkdtempSync(join(tmpdir(), "inkandthread-callback-"));
    // In a process of its own, as a player runs it; it gets the environment the test run started with. Its own failed pictures
    // (the Image Prompts it refuses) are kept off the test's output.
    const benchRun = async (...flags: string[]) => {
      const run = Bun.spawn([process.execPath, bench, "run", "--fake", "--yes", "--world", world, ...flags], { stdout: "pipe", stderr: "ignore" });
      const out = await new Response(run.stdout).text();
      const folder = out.match(/Run saved in (.+?)\. To keep it/)?.[1];
      if (!folder) throw new Error(out);
      return folder;
    };
    const made: string[] = [temp];
    try {
      const story = await benchRun("--rounds", "1", "--runs", "1", "--label", "test-story");
      made.push(story);
      const set = join(temp, "set.json");
      const callback = { move: "I think back to the start.", message: 1, fact: "The opening.", words: ["zebra"], kind: "looked", vague: false };
      writeFileSync(set, JSON.stringify({ callbacks: [callback] }));
      const played = await benchRun("--callbacks", set, "--from", join(story, "play-1", "Saves"), "--label", "test-callback");
      made.push(played);
      expect(readFileSync(join(played, "play-1", "reply.md"), "utf8")).not.toBe("");
      const { plays } = JSON.parse(readFileSync(join(played, "result.json"), "utf8"));
      expect(Object.keys(plays[0]).filter((key) => key.startsWith("calls."))).toEqual(["calls.narrator.turn"]);
    } finally {
      for (const folder of made) rmSync(folder, { recursive: true, force: true });
    }
  },
  120_000,
);
