import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { keptBeside, type PastRun, pastRunFor } from "../bench/estimate";
import { tempFolder } from "./support";

const save = resolve("kept", "a", "play-1", "Saves");
const fresh45: PastRun = { rounds: 45, summary: {} };
const fresh1: PastRun = { rounds: 1, summary: {} };
const replay1: PastRun = { rounds: 1, continued: { from: "kept/b/play-1/Saves" }, summary: {} };
const thisSave2: PastRun = { rounds: 2, continued: { from: "kept/a/play-1/Saves" }, summary: {} };
const callbacks: PastRun = { rounds: 1, mode: "callbacks: set.json", continued: { from: "kept/b/play-1/Saves" }, summary: {} };

test("a replay borrows a run from its Save, then from another kept Save, before a fresh story's (ticket 197)", () => {
  expect(pastRunFor([fresh1, callbacks, replay1, thisSave2, fresh45], 1, save, false)).toEqual({ run: thisSave2, what: "run from this Save, of 2 rounds" });
  expect(pastRunFor([fresh1, callbacks, replay1, fresh45], 1, save, false)).toEqual({ run: replay1, what: "run from another kept Save of this length" });
  expect(pastRunFor([fresh45], 1, save, false)?.what).toBe("fresh run, of 45 rounds, though a round from a long Save costs two to four times a fresh story's");
});

test("a fresh run borrows a fresh run of its length, then a replay's, and never a callback run's", () => {
  expect(pastRunFor([replay1, fresh1, fresh45], 45, undefined, false)).toEqual({ run: fresh45, what: "run of this length" });
  expect(pastRunFor([fresh45], 120, undefined, false)?.what).toBe("run, of 45 rounds, and a longer run's growing prompts cost more");
  expect(pastRunFor([callbacks, replay1], 1, undefined, false)?.what).toBe(
    "run from a kept Save of this length, though a round from a long Save costs two to four times a fresh story's, so it is high",
  );
  expect(pastRunFor([callbacks], 45, undefined, false)).toBeUndefined();
});

test("a callback run borrows only a callback run, as it asks only for the reply", () => {
  expect(pastRunFor([replay1, callbacks], 1, save, true)?.run).toBe(callbacks);
  expect(pastRunFor([fresh1, replay1], 1, save, true)).toBeUndefined();
});

test("the runs kept beside a kept Save's run are found, and none for Saves copied loose", () => {
  const folder = tempFolder();
  const kept = join(folder.path, "kept");
  for (const run of ["long", "replay"]) {
    mkdirSync(join(kept, run, "play-1", "Saves"), { recursive: true });
    writeFileSync(join(kept, run, "result.json"), "{}");
  }
  mkdirSync(join(kept, "no-result"));
  mkdirSync(join(folder.path, "loose", "Saves"), { recursive: true });

  expect(keptBeside(join(kept, "long", "play-1", "Saves")).toSorted()).toEqual([join(kept, "long", "result.json"), join(kept, "replay", "result.json")]);
  expect(keptBeside(join(folder.path, "loose", "Saves"))).toEqual([]);
  folder.remove();
});
