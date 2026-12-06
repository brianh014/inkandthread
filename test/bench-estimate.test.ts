import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keptBeside, type PastRun, pastRunFor } from "../bench/estimate";
import { tempFolder } from "./support";

const fresh45: PastRun = { rounds: 45, summary: {} };
const fresh1: PastRun = { rounds: 1, summary: {} };
const replay1: PastRun = { rounds: 1, continued: { from: "a/play-1/Saves" }, summary: {} };
const replay2: PastRun = { rounds: 2, continued: { from: "b/play-1/Saves" }, summary: {} };
const callbacks: PastRun = { rounds: 1, mode: "callbacks: set.json", continued: { from: "a/play-1/Saves" }, summary: {} };

test("a replay from a kept Save borrows a run from a kept Save, of its length first, before a fresh story's (ticket 197)", () => {
  expect(pastRunFor([fresh1, callbacks, replay2, replay1, fresh45], 1, true, false)).toEqual({ run: replay1, what: "run from a kept Save of this length" });
  expect(pastRunFor([fresh1, callbacks, replay2, fresh45], 1, true, false)).toEqual({ run: replay2, what: "run from a kept Save, of 2 rounds" });
  expect(pastRunFor([fresh45], 1, true, false)?.what).toBe("fresh run, of 45 rounds, though a round from a long Save costs two to four times a fresh story's");
});

test("a fresh run borrows a fresh run of its length, and never a callback run's", () => {
  expect(pastRunFor([replay1, fresh1, fresh45], 45, false, false)).toEqual({ run: fresh45, what: "run of this length" });
  expect(pastRunFor([callbacks, replay1], 45, false, false)?.run).toBe(replay1);
  expect(pastRunFor([callbacks], 45, false, false)).toBeUndefined();
});

test("a callback run borrows a callback run first, then a replay's round", () => {
  expect(pastRunFor([replay1, callbacks], 1, true, true)?.run).toBe(callbacks);
  expect(pastRunFor([fresh1, replay1], 1, true, true)?.run).toBe(replay1);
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
