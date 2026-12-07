import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIKENESS } from "../src/image-pipeline";
import {
  better,
  type Drawn,
  type Key,
  marginOf,
  numberedAs,
  PictureSet,
  pairUp,
  plainPng,
  portraitFile,
  renumbered,
  SEEDS,
  tally,
  Verdicts,
} from "../bench/pictures";

const drawn = (file: string): Drawn => {
  const [, world, message, seed] = file.match(/^(.+)-M(\d+)-s(\d+)\.png$/)!;
  return { file, world: world!, message: Number(message), seed: Number(seed), prompt: "p", references: 1, ms: 1 };
};
const none = { majors: [], minors: [] };

test("the committed set holds 6 scenes in each of the four bench worlds, 72 pictures at its seeds", () => {
  const set = PictureSet.parse(JSON.parse(readFileSync(join(import.meta.dir, "..", "bench", "pictures", "set.json"), "utf8")));
  expect(Object.keys(set.worlds).toSorted()).toEqual(["adventure", "horror", "mystery", "romance"]);
  expect(Object.values(set.worlds).reduce((sum, { messages }) => sum + messages.length, 0) * SEEDS.length).toBe(72);
});

test("a set whose world's name can't be a file name fails before anything is drawn", () => {
  const world = { saves: "x", messages: [1] };
  expect(PictureSet.safeParse({ worlds: { "noir-Mystery": world } }).success).toBe(true);
  expect(PictureSet.safeParse({ worlds: { "noir/mystery": world } }).success).toBe(false);
  expect(PictureSet.safeParse({ worlds: { "": world } }).success).toBe(false);
  expect(PictureSet.safeParse({ worlds: { "noir\tmystery": world } }).success).toBe(false);
});

test("the tally keeps a world's whole name when it holds -M", () => {
  const key: Key[] = [{ pair: 1, file: "noir-Mystery-M6-s11.png", x: "A", same: false }];
  const { worlds, scenes } = tally(key, [{ pair: 1, X: none, Y: none, verdict: "X", why: "" }]);
  expect(Object.keys(worlds)).toEqual(["noir-Mystery"]);
  expect(Object.keys(scenes)).toEqual(["noir-Mystery-M6"]);
});

test("pairs only pictures both runs drew, each side X by chance", () => {
  const flips = [0.2, 0.8];
  const pairs = pairUp(
    { seeds: [11], pictures: [drawn("a-M1-s11.png"), drawn("a-M2-s11.png"), drawn("a-M3-s11.png")] },
    { seeds: [11], pictures: [drawn("a-M3-s11.png"), drawn("a-M1-s11.png")] },
    () => flips.shift()!,
  );
  expect(pairs.map(({ a, x }) => [a.file, x])).toEqual([
    ["a-M1-s11.png", "A"],
    ["a-M3-s11.png", "B"],
  ]);
});

test("runs at other seeds pair by world, Message and the seed's place in each run's seeds", () => {
  const pairs = pairUp(
    { seeds: [11, 22], pictures: [drawn("a-M1-s11.png"), drawn("a-M1-s22.png"), drawn("b-M1-s11.png")] },
    { seeds: [44, 55], pictures: [drawn("a-M1-s55.png"), drawn("a-M1-s44.png"), drawn("a-M2-s44.png")] },
    () => 0,
  );
  expect(pairs.map(({ a, b }) => [a.file, b.file])).toEqual([
    ["a-M1-s11.png", "a-M1-s44.png"],
    ["a-M1-s22.png", "a-M1-s55.png"],
  ]);
});

test("the tally turns X and Y back into A and B, by world", () => {
  const key: Key[] = [
    { pair: 1, file: "horror-M6-s11.png", x: "A", same: false },
    { pair: 2, file: "horror-M6-s22.png", x: "B", same: false },
    { pair: 3, file: "romance-M2-s11.jpg", x: "B", same: true },
  ];
  const { worlds, scenes, all } = tally(key, [
    { pair: 1, X: none, Y: { majors: ["two merged"], minors: [] }, verdict: "X", why: "" },
    { pair: 2, X: none, Y: { majors: [], minors: ["scar"] }, verdict: "X", why: "" },
    { pair: 3, X: none, Y: none, verdict: "X", why: "" },
  ]);
  expect(all).toMatchObject({ pairs: 3, a: 1, b: 1, ties: 1, aMajors: 0, bMajors: 1, aMinors: 1, bMinors: 0 });
  expect(worlds.horror).toMatchObject({ pairs: 2, a: 1, b: 1 });
  expect(worlds.romance).toMatchObject({ pairs: 1, ties: 1 });
  expect(scenes["horror-M6"]).toMatchObject({ pairs: 2, a: 1, b: 1 });
  expect(scenes["romance-M2"]).toMatchObject({ pairs: 1, ties: 1 });
});

test("a verdict with an empty list left out is read as empty", () => {
  const [read] = Verdicts.parse([{ pair: 1, X: { majors: ["two merged"] }, Y: {}, verdict: "Y", why: "" }]);
  expect(read).toMatchObject({ X: { majors: ["two merged"], minors: [] }, Y: { majors: [], minors: [] } });
});

const count = (a: number, b: number) => ({ pairs: a + b, a, b, ties: 0, aMajors: 0, bMajors: 0, aMinors: 0, bMinors: 0 });

test("the margin is two standard deviations of the net: of the decided pairs, or of the scenes' nets when scenes split", () => {
  // 50 decided, scenes of 2 and 3 splitting evenly: 2√50.
  const even = Object.fromEntries(Array.from({ length: 10 }, (_, at) => [`s${at}`, count(at % 2 ? 2 : 3, at % 2 ? 3 : 2)]));
  expect(marginOf(count(25, 25), even)).toBe(15);
  // The same 50, but five scenes all A and five all B: each net ±5, so 2√250.
  const split = Object.fromEntries(Array.from({ length: 10 }, (_, at) => [`s${at}`, at % 2 ? count(5, 0) : count(0, 5)]));
  expect(marginOf(count(25, 25), split)).toBe(32);
  expect(marginOf(count(0, 0), {})).toBe(1);
});

test("a run is better only by the margin with no more majors", () => {
  expect(better({ ...count(15, 35), aMajors: 5, bMajors: 5 }, 15)).toBe("B");
  expect(better({ ...count(20, 30), aMajors: 5, bMajors: 5 }, 15)).toBe("neither");
  expect(better({ ...count(15, 35), aMajors: 5, bMajors: 6 }, 15)).toBe("neither");
  expect(better({ ...count(35, 15), aMajors: 0, bMajors: 2 }, 15)).toBe("A");
  expect(better(count(0, 0), 1)).toBe("neither");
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

test("a portrait's file is named by its real format, so an uploaded JPEG isn't a .png", () => {
  expect(portraitFile("adventure", null, 1, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("portraits/adventure-pc-1.jpg");
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  expect(portraitFile("adventure", "Mara Vey", 2, webp)).toBe("portraits/adventure-Mara-Vey-2.webp");
  expect(portraitFile("adventure", "Mara", 3, new Uint8Array([1, 2, 3]))).toBe("portraits/adventure-Mara-3.png");
});

test("two people whose names fold to the same file name keep their own portraits", () => {
  const png = new Uint8Array([1, 2, 3]);
  expect(portraitFile("adventure", "Anne Marie", 4, png)).not.toBe(portraitFile("adventure", "Anne-Marie", 5, png));
});

test("a stored prompt's images are whom Simple Local numbered then: those with a portrait by then, in its order", () => {
  const all = () => true;
  const two = "the person from image 1, tall, greets the person from image 2. The same person from image 1 smiles.";
  expect(numberedAs(two, ["Ana", null], all)).toEqual(["Ana", null]);
  // Ana's portrait came later, so Bo was image 2.
  expect(numberedAs(two, [null, "Ana", "Bo"], (person) => person !== "Ana")).toEqual([null, "Bo"]);
  expect(numberedAs("A quiet street at dusk.", [null], () => false)).toEqual([]);
  // Fewer numbers than portraits then (the limit, or a portrait drawn after), more, or a gap, can't be told.
  expect(numberedAs("Ana waits as the person from image 1 walks in.", ["Ana", null], all)).toBeUndefined();
  expect(numberedAs(two, [null, "Ana"], (person) => person === null)).toBeUndefined();
  expect(numberedAs("the person from image 1 and the person from image 3", [null, "Ana"], all)).toBeUndefined();
});

test("a stored prompt is renumbered to today's order, and one whose portrait isn't sent is a person with what followed", () => {
  const prompt = "the person from image 1, tall, greets the person from image 2. The same person from image 1 smiles.";
  expect(renumbered(prompt, ["Ana", null], ["Ana", null])).toBe(prompt);
  expect(renumbered(prompt, ["Ana", null], [null, "Ana"])).toBe(
    "the person from image 2, tall, greets the person from image 1. The same person from image 2 smiles.",
  );
  expect(renumbered(prompt, ["Ana", null], [null])).toBe("a person, tall, greets the person from image 1. The same person smiles.");
  // A comma that is the sentence's own, after a mark with no looks, keeps its subject.
  expect(renumbered("The person from image 1, who limps, waits.", ["Bo"], [])).toBe("A person, who limps, waits.");
  expect(renumbered(`The person from image 1 kneels. ${LIKENESS}`, [null], [])).toBe("A person kneels.");
  // The Narrator's own likeness sentence goes too, and a last sentence that isn't one stays.
  expect(renumbered("The person from image 1 kneels. Same faces as the images, dressed as written.", [null], [])).toBe("A person kneels.");
  expect(renumbered("The person from image 1 kneels. Rain falls.", [null], [])).toBe("A person kneels. Rain falls.");
  expect(
    renumbered(
      `The person from image 1 reads "Closed."
${LIKENESS}`,
      [null],
      [],
    ),
  ).toBe('A person reads "Closed."');
});
