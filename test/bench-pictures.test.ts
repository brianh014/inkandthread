import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { better, type Drawn, type Key, PictureSet, pairUp, plainPng, SEEDS, tally } from "../bench/pictures";

const drawn = (file: string): Drawn => ({ file, world: file.split("-M")[0]!, message: 1, seed: 11, prompt: "p", references: 1, ms: 1 });
const none = { majors: [], minors: [] };

test("the committed set holds 6 scenes in each of the four bench worlds, 72 pictures at its seeds", () => {
  const set = PictureSet.parse(JSON.parse(readFileSync(join(import.meta.dir, "..", "bench", "pictures", "set.json"), "utf8")));
  expect(Object.keys(set.worlds).toSorted()).toEqual(["adventure", "horror", "mystery", "romance"]);
  expect(Object.values(set.worlds).reduce((sum, { messages }) => sum + messages.length, 0) * SEEDS.length).toBe(72);
});

test("pairs only pictures both runs drew, each side X by chance", () => {
  const flips = [0.2, 0.8];
  const pairs = pairUp(
    [drawn("a-M1-s11.png"), drawn("a-M2-s11.png"), drawn("a-M3-s11.png")],
    [drawn("a-M3-s11.png"), drawn("a-M1-s11.png")],
    () => flips.shift()!,
  );
  expect(pairs.map(({ a, x }) => [a.file, x])).toEqual([
    ["a-M1-s11.png", "A"],
    ["a-M3-s11.png", "B"],
  ]);
});

test("the tally turns X and Y back into A and B, by world", () => {
  const key: Key[] = [
    { pair: 1, file: "horror-M6-s11.png", x: "A", same: false },
    { pair: 2, file: "horror-M6-s22.png", x: "B", same: false },
    { pair: 3, file: "romance-M2-s11.png", x: "B", same: true },
  ];
  const { worlds, all } = tally(key, [
    { pair: 1, X: none, Y: { majors: ["two merged"], minors: [] }, verdict: "X", why: "" },
    { pair: 2, X: none, Y: { majors: [], minors: ["scar"] }, verdict: "X", why: "" },
    { pair: 3, X: none, Y: none, verdict: "tie", why: "" },
  ]);
  expect(all).toMatchObject({ pairs: 3, a: 1, b: 1, ties: 1, aMajors: 0, bMajors: 1, aMinors: 1, bMinors: 0 });
  expect(worlds.horror).toMatchObject({ pairs: 2, a: 1, b: 1 });
  expect(worlds.romance).toMatchObject({ pairs: 1, ties: 1 });
});

test("a run is better only by 10 pairs of 72 with no more majors", () => {
  const count = { pairs: 72, ties: 0, aMinors: 0, bMinors: 0 };
  expect(better({ ...count, a: 20, b: 30, aMajors: 5, bMajors: 5 })).toBe("B");
  expect(better({ ...count, a: 21, b: 30, aMajors: 5, bMajors: 5 })).toBe("neither");
  expect(better({ ...count, a: 20, b: 30, aMajors: 5, bMajors: 6 })).toBe("neither");
  expect(better({ ...count, a: 30, b: 20, aMajors: 0, bMajors: 2 })).toBe("A");
});

test("a PNG loses its text chunks, where ComfyUI writes the graph it ran, and keeps the rest", () => {
  const chunk = (type: string, data: number[]) => {
    const length = [0, 0, 0, data.length];
    return [...length, ...[...type].map((char) => char.charCodeAt(0)), ...data, 1, 2, 3, 4];
  };
  const head = [137, 80, 78, 71, 13, 10, 26, 10];
  const png = new Uint8Array([...head, ...chunk("IHDR", [9]), ...chunk("tEXt", [7, 7]), ...chunk("IDAT", [5]), ...chunk("IEND", [])]);
  expect([...plainPng(png)]).toEqual([...head, ...chunk("IHDR", [9]), ...chunk("IDAT", [5]), ...chunk("IEND", [])]);
  expect(plainPng(new Uint8Array([1, 2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
});
