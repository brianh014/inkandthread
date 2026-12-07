// Ticket 92's picture bench: redraws a fixed set of Scene Images from kept Saves, from their stored prompts at given seeds, on
// local ComfyUI, so a change to the image side (model, workflow, AVOID, references) is judged by the pictures alone, with no
// story played. A blind judge compares two runs pair by pair. It can't test how prompts are written (expandMarks, the review,
// artStyleFor's wording), as the prompts are already written.
// shortcut: stored prompts only, so prompt rules go untested; regenerate prompts from the fixed scenes when a prompt change needs it.
//   bun bench pictures --label <name> [--seeds 11,22,33] [--set bench/pictures/set.json] [--settings bench/settings.json]
//   bun bench pictures judge <run A> <run B>      writes pairs.md for a blind judge, the pictures shuffled as X and Y
//   bun bench pictures tally <judge folder>       reads the judge's verdicts.json and says which run drew better
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { comfyImages } from "../src/comfyui";
import { localIsSetUp } from "../src/graph-builder";
import type { ImageAdapter } from "../src/image-adapter";
import { imagePipeline, pcLooks, pcNow } from "../src/image-pipeline";
import { extension, saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";

const ROOT = dirname(import.meta.dir);
const RUNS = join(import.meta.dir, "runs", "pictures");
const SET = join(import.meta.dir, "pictures", "set.json");
export const SEEDS = [11, 22, 33];

export const PictureSet = z.object({
  about: z.string().optional(),
  /** Each world's kept Saves folder, from the repo root, and the Messages whose Scene Images are redrawn. */
  worlds: z.record(
    z.string().regex(/^[^\\/:*?"<>|\p{Cc}]+$/u, `a world's name goes into file names, so it can't hold \\ / : * ? " < > | or a control character`),
    z.object({ saves: z.string().min(1), messages: z.array(z.number().int().min(1)).min(1) }),
  ),
});

export type Drawn = { file: string; world: string; message: number; seed: number; prompt: string; references: number; ms: number };
type Run = { label: string; set: string; seeds: number[]; drawing: Record<string, unknown>; pictures: Drawn[] };
export type Key = { pair: number; file: string; x: "A" | "B"; same: boolean };

// An empty list may be left out, as a judge did.
const Faults = z.object({ majors: z.array(z.string()).default([]), minors: z.array(z.string()).default([]) });
export const Verdicts = z.array(z.object({ pair: z.number().int().min(1), X: Faults, Y: Faults, verdict: z.enum(["X", "Y", "tie"]), why: z.string() }));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
const safe = (name: string) => name.replace(/[\\/:*?"<>|\s]+/g, "-") || "none";

/** A copy of a kept Saves folder, opened, so the kept one is never changed. */
function openSaves(folder: string) {
  const copy = mkdtempSync(join(tmpdir(), "picture-bench-"));
  process.on("exit", () => rmSync(copy, { recursive: true, force: true }));
  const from = resolve(ROOT, folder);
  if (!existsSync(from)) fail(`No Saves folder at ${from}.`);
  cpSync(from, copy, { recursive: true });
  const file = readdirSync(copy).find((name) => name.endsWith(".sqlite")) ?? fail(`No Save in ${from}.`);
  return { saves: saveStore(copy), id: basename(file, ".sqlite") };
}

/** The bench's Settings on a throwaway copy with no LoRAs, as the story bench draws, refused unless they draw on local ComfyUI. */
function localSettings(given: string) {
  if (!existsSync(given)) fail(`No Settings file at ${given}.`);
  const temp = mkdtempSync(join(tmpdir(), "picture-bench-"));
  process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
  copyFileSync(given, join(temp, "settings.json"));
  const settings = settingsStore(join(temp, "settings.json"));
  settings.update({ comfyLoras: [] });
  const current = settings.read();
  if (current.imageProvider !== "local" || !localIsSetUp(current))
    fail("The picture bench draws only on local ComfyUI: set it up as the image provider in the Settings file.");
  return settings;
}

async function drawSet(args: string[]) {
  const option = (name: string) => {
    if (!args.includes(name)) return undefined;
    const value = args[args.indexOf(name) + 1];
    return value && !value.startsWith("--") ? value : fail(`${name} needs a value.`);
  };
  const label = option("--label") ?? fail("Give the run a --label.");
  const setFile = resolve(option("--set") ?? SET);
  const set = PictureSet.parse(JSON.parse(readFileSync(setFile, "utf8")));
  const settings = localSettings(option("--settings") ?? "bench/settings.json");
  const folder = join(RUNS, safe(label));
  if (existsSync(folder)) fail(`${folder} is there already: pick another --label.`);
  mkdirSync(folder, { recursive: true });
  const current = settings.read();
  const drawing = {
    mode: current.comfyMode,
    defaults: current.comfyDefaults,
    family: current.comfyFamily,
    models: [current.comfyDiffusionModel, current.comfyCheckpoint, current.comfyTextEncoder, current.comfyVae].filter(Boolean),
    resolution: current.imageResolution,
    steps: current.comfySteps,
    cfg: current.comfyCfg,
    sampler: current.comfySampler,
    scheduler: current.comfyScheduler,
    workflow: current.comfyWorkflow ? Bun.hash(current.comfyWorkflow).toString(16) : "",
  };
  const typed = option("--seeds")?.split(",");
  const given = typed?.map(Number);
  if (typed && given && (typed.some((seed) => !/^\d+$/.test(seed)) || new Set(given).size !== given.length))
    fail("--seeds takes distinct whole numbers, as 44,55,66.");
  const seeds = given ?? SEEDS;
  const run: Run = { label, set: setFile, seeds, drawing, pictures: [] };
  const draw = comfyImages(settings);
  const total = Object.values(set.worlds).reduce((sum, { messages }) => sum + messages.length * seeds.length, 0);
  const started = Date.now();
  for (const [world, { saves: savesFolder, messages }] of Object.entries(set.worlds)) {
    const { saves, id } = openSaves(savesFolder);
    // Only scenePayload and referenced are used, which draw nothing themselves.
    const pipeline = imagePipeline(saves, { local: draw } as unknown as Record<string, ImageAdapter>, settings);
    const portraitAt = new Map(saves.portraits(id).map(({ npc, messageId }) => [npc, messageId]));
    for (const message of messages) {
      const stored = saves.gallery(id).find(({ kind, ref }) => kind === "scene" && ref === message)?.prompt;
      const pictured = saves.pictured(id, { kind: "scene", ref: message });
      if (!stored || !pictured) fail(`${world}: no Scene Image with its prompt and people at Message ${message}.`);
      // Renumbered to today's order, as the stored prompt's numbers are those it was drawn with, and only those it numbered are
      // sent, as a portrait drawn since has no number in it; so a change that reorders or drops portraits is judged fairly. One that
      // sends more can't be, as the prompt names no one it didn't number.
      const was = numberedAs(stored, pictured, (person) => (portraitAt.get(person) ?? Number.POSITIVE_INFINITY) <= message);
      if (!was) console.warn(`${world} M${message}: whom its images were can't be told, so it is drawn as stored.`);
      const sent = was ? pictured.filter((person) => was.includes(person)) : pictured;
      const prompt = was ? renumbered(stored, was, pipeline.referenced(id, sent)) : stored;
      if (prompt !== stored) console.log(`${world} M${message}: its images renumbered to today's order.`);
      for (const seed of seeds) {
        const payload = { ...pipeline.scenePayload(id, prompt, sent), seed };
        // shortcut: today's portraits, so one redrawn, renamed or gone since differs from the original's; the same for both runs, so fair.
        const portraits = sent.filter((person) => saves.portraitOf(id, person)).length;
        if (payload.reference_images.length < portraits)
          console.warn(`${world} M${message}: ${payload.reference_images.length} of ${portraits} portraits sent, by the Settings' limit.`);
        const at = Date.now();
        const name = `${world}-M${message}-s${seed}`;
        // One that fails is left out, and the judge pairs only what both runs drew, so a long run isn't lost to one picture.
        const bytes = await draw(payload, AbortSignal.timeout(10 * 60_000)).catch((error) => console.error(`${name} failed: ${error}`));
        if (!bytes) continue;
        const file = `${name}.${extension(bytes)}`;
        writeFileSync(join(folder, file), bytes);
        run.pictures.push({ file, world, message, seed, prompt, references: payload.reference_images.length, ms: Date.now() - at });
        // After every picture, so a run stopped part way keeps what it drew.
        writeFileSync(join(folder, "prompts.json"), JSON.stringify(run, null, 2));
        console.log(`${run.pictures.length} of ${total}: ${file}, ${payload.reference_images.length} portraits, ${((Date.now() - at) / 1000).toFixed(1)}s`);
      }
    }
  }
  console.log(`Drew ${run.pictures.length} pictures in ${((Date.now() - started) / 60_000).toFixed(1)} minutes into ${folder}.`);
}

type Pictured = (string | null)[];
// Any case, as a mark opening a sentence may be capitalised.
const IMAGE = /\b(the) (same )?person from image (\d+)(, )?/gi;

/**
 * Whom a stored Scene Image prompt numbers as image 1, 2 and on, as Simple Local numbered them when it was drawn: those pictured
 * who had a portrait by then, in the prompt's order. Undefined when their count isn't the prompt's numbers, so a guess never
 * points a number at the wrong face: a PC portrait stored at Message 0 but first drawn mid-story, or a scene the limit cut. A
 * portrait from the scene's own Message was drawn before it, as a Turn's portraits are queued ahead of its scene.
 * shortcut: assumes Simple Local drew the Saves, as the set's were; store whom each image was with the scene if a set comes from
 * another mode or has more people than the limit.
 */
export function numberedAs(prompt: string, pictured: Pictured, hadPortrait: (person: string | null) => boolean) {
  const numbers = new Set([...prompt.matchAll(IMAGE)].map((match) => Number(match[3])));
  const portrayed = pictured.filter(hadPortrait);
  return portrayed.length === numbers.size && portrayed.every((_, at) => numbers.has(at + 1)) ? portrayed : undefined;
}

/**
 * The prompt with each "image N" pointing at the same person in today's order, `now`, or, where theirs isn't sent, as "a person"
 * with whatever followed, as the comma after the mark may open their looks or be the sentence's own; and with no likeness
 * sentence once no one is sent.
 */
export function renumbered(prompt: string, was: Pictured, now: Pictured) {
  const text = prompt.replace(IMAGE, (_, the: string, same: string | undefined, number: string, comma: string | undefined) => {
    const image = now.indexOf(was[Number(number) - 1]!) + 1;
    if (image) return `${the} ${same ?? ""}person from image ${image}${comma ?? ""}`;
    if (same) return `${the} same person${comma ?? ""}`;
    return `${the === "The" ? "A" : "a"} person${comma ?? ""}`;
  });
  if (was.length === 0 || was.some((person) => now.includes(person))) return text;
  // A prompt drawn with portraits ends with a likeness sentence, the app's or the Narrator's, which names the images.
  // shortcut: takes the last sentence for it; store the likeness sentence apart with the scene if a Narrator's runs to two.
  const end = [...text.matchAll(/[.!?]["'”’)\]]*\s+/g)].at(-1);
  const start = end ? end.index + end[0].length : 0;
  return /\b(images?|portraits?|references?)\b/i.test(text.slice(start)) ? text.slice(0, start).trimEnd() : text;
}

type Drew = Pick<Run, "seeds" | "pictures">;
/** The pictures both runs drew of one scene at the same place in their seeds, each pair's sides shuffled so X is A or B by chance. */
export function pairUp(a: Drew, b: Drew, random: () => number) {
  const at = (run: Drew, { world, message, seed }: Drawn) => `${world}-M${message}-${run.seeds.indexOf(seed)}`;
  return a.pictures.flatMap((drawn) => {
    const other = b.pictures.find((each) => at(b, each) === at(a, drawn));
    return other ? [{ a: drawn, b: other, x: random() < 0.5 ? ("A" as const) : ("B" as const) }] : [];
  });
}

/** A PNG without its text chunks, where ComfyUI writes the graph it ran (models, seed), which would tell the judge the run. */
export function plainPng(bytes: Uint8Array) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((byte, at) => bytes[at] === byte)) return bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const end = at + 12 + view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (!["tEXt", "iTXt", "zTXt"].includes(type)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  return Buffer.concat(kept);
}

const readRun = (name: string): Run => {
  const folder = existsSync(join(name, "prompts.json")) ? name : join(RUNS, name);
  if (!existsSync(join(folder, "prompts.json"))) fail(`No picture run at ${name}.`);
  return { ...JSON.parse(readFileSync(join(folder, "prompts.json"), "utf8")), folder };
};

function judgePairs(nameA: string, nameB: string) {
  const [a, b] = [readRun(nameA), readRun(nameB)] as (Run & { folder: string })[];
  const folder = join(RUNS, `judge-${safe(basename(a!.folder))}-${safe(basename(b!.folder))}`);
  // Shuffled afresh, so a new key would read old verdicts wrong.
  if (existsSync(folder)) fail(`${folder} is there already: delete it to judge again.`);
  mkdirSync(join(folder, "portraits"), { recursive: true });
  const pairs = pairUp(a!, b!, Math.random);
  if (pairs.length === 0) fail("The two runs drew no picture in common.");
  const set = PictureSet.parse(JSON.parse(readFileSync(a!.set, "utf8")));
  const key: Key[] = [];
  const lines = [JUDGE_BRIEF];
  let scene = "";
  for (const [index, { a: drawnA, b: drawnB, x }] of pairs.entries()) {
    const pair = index + 1;
    const [X, Y] = x === "A" ? [drawnA, drawnB] : [drawnB, drawnA];
    const [bytesA, bytesB] = [readFileSync(join(a!.folder, drawnA.file)), readFileSync(join(b!.folder, drawnB.file))];
    const [bytesX, bytesY] = x === "A" ? [bytesA, bytesB] : [bytesB, bytesA];
    key.push({ pair, file: drawnA.file, x, same: Buffer.compare(bytesA, bytesB) === 0 });
    const [fileX, fileY] = [`p${pair}-X.${extension(bytesX)}`, `p${pair}-Y.${extension(bytesY)}`];
    // A judge could tell the runs apart by their files' formats, so whoever runs it is told.
    if (extension(bytesX) !== extension(bytesY)) console.warn(`Pair ${pair}: the runs drew in different formats, which the judge can see.`);
    writeFileSync(join(folder, fileX), plainPng(bytesX));
    writeFileSync(join(folder, fileY), plainPng(bytesY));
    if (scene !== `${drawnA.world}-${drawnA.message}`) {
      scene = `${drawnA.world}-${drawnA.message}`;
      lines.push(...sceneHeader(set, drawnA.world, drawnA.message, folder));
    }
    lines.push(`### Pair ${pair}`, "");
    if (X.prompt !== Y.prompt) lines.push(`Prompt for X: ${X.prompt}`, "", `Prompt for Y: ${Y.prompt}`, "");
    lines.push(`- X: ${fileX}`, `- Y: ${fileY}`, "");
  }
  writeFileSync(join(folder, "pairs.md"), lines.join("\n"));
  writeFileSync(keyOf(folder), JSON.stringify({ a: a!.folder, b: b!.folder, pairs: key }, null, 2));
  console.log(`${pairs.length} pairs in ${join(folder, "pairs.md")}; ${key.filter(({ same }) => same).length} are the same picture on both sides.`);
  console.log(`Give a blind judge only that folder's pairs.md and pictures, then: bun bench pictures tally ${folder}`);
}

// Beside the judge's folder, not in it, so the judge never sees which side is which.
const keyOf = (folder: string) => `${resolve(folder)}.key.json`;

/**
 * A portrait's file for the judge, named by its real format, as an upload can be a JPEG or WebP that some readers refuse as .png,
 * and by its id, as two names `safe` folds alike, such as "Anne Marie" and "Anne-Marie", would overwrite each other.
 */
export const portraitFile = (world: string, person: string | null, ref: number, bytes: Uint8Array) =>
  `portraits/${safe(world)}-${safe(person ?? "pc")}-${ref}.${extension(bytes)}`;

const opened = new Map<string, ReturnType<typeof openSaves>>();
/** The scene's story, prompt and people, once before its pairs. */
function sceneHeader(set: z.infer<typeof PictureSet>, world: string, message: number, folder: string) {
  const { saves, id } = opened.get(world) ?? opened.set(world, openSaves(set.worlds[world]?.saves ?? fail(`The set has no world ${world}.`))).get(world)!;
  const { pc, artStyle } = saves.read(id);
  const state = saves.snapshot(id, message);
  const prompt = saves.gallery(id).find(({ kind, ref }) => kind === "scene" && ref === message)?.prompt ?? "";
  const people = (saves.pictured(id, { kind: "scene", ref: message }) ?? []).map((person) => {
    const looks =
      person === null
        ? pcLooks(pcNow(pc, state), state.inventory.wearing)
        : (state.npcs.find(({ name }) => name === person)?.appearance ?? "(not in the Lore)");
    const portrait = saves.portraitOf(id, person);
    // Matched by exact name, as portraitOf matches.
    const ref = saves.portraits(id).find(({ npc }) => npc === person)?.id ?? 0;
    const file = portrait ? portraitFile(world, person, ref, portrait.bytes) : "";
    if (portrait) writeFileSync(join(folder, file), plainPng(portrait.bytes));
    return `- ${person ?? `${pc.name} (the PC)`}: ${looks}${portrait ? ` Portrait: ${file}` : " (no portrait)"}`;
  });
  const narration = saves.messages(id).find(({ id: each }) => each === message)?.text ?? "";
  return [
    `## ${world}, Message ${message}`,
    "",
    `Art Style: ${artStyle}`,
    "",
    "The moment:",
    "",
    ...narration.split("\n").map((line) => `> ${line}`),
    "",
    `Prompt: ${prompt}`,
    "",
    "People pictured, with their looks at this moment:",
    ...people,
    "",
  ];
}

const JUDGE_BRIEF = `# Picture pairs

Each pair is two pictures drawn from the same prompt for the same moment of a story, X and Y. Judge each pair on its own,
against the moment, the prompt, the people's looks and portraits, and the Art Style.

For each picture, list its faults first, each major or minor:
- the wrong person, the wrong number of people, or two people merged into one
- looks or clothing against the looks or the portrait, or marks (scars, tattoos, beards) nobody has
- the wrong place, moment or light
- the Art Style not held
- artifacts: extra limbs or fingers, broken faces or hands, text the prompt doesn't ask for; look closely along each picture's
  edges and corners for small text, such as a painter's signature or a watermark, and name its corner (a minor)

Then a verdict: X, Y or tie, with one line why. A tie is right when neither is clearly better.

Save your verdicts as verdicts.json in this folder, one entry per pair:

[{ "pair": 1, "X": { "majors": ["..."], "minors": ["..."] }, "Y": { "majors": [], "minors": [] }, "verdict": "X", "why": "..." }]
`;

type Count = { pairs: number; a: number; b: number; ties: number; aMajors: number; bMajors: number; aMinors: number; bMinors: number };
const zero = (): Count => ({ pairs: 0, a: 0, b: 0, ties: 0, aMajors: 0, bMajors: 0, aMinors: 0, bMinors: 0 });

/** The judge's X and Y turned back into A and B, counted for each world, each scene and all. */
export function tally(key: Key[], verdicts: z.infer<typeof Verdicts>) {
  const worlds: Record<string, Count> = {};
  const scenes: Record<string, Count> = {};
  const all = zero();
  for (const { pair, X, Y, verdict } of verdicts) {
    const keyed = key.find((each) => each.pair === pair);
    if (!keyed) throw new Error(`No pair ${pair} in the key.`);
    const [sideA, sideB] = keyed.x === "A" ? [X, Y] : [Y, X];
    // The same picture on both sides can't be better, whatever the judge said.
    const winner = verdict === "tie" || keyed.same ? "ties" : (verdict === "X") === (keyed.x === "A") ? "a" : "b";
    const world = keyed.file.replace(/-M\d+-s\d+\.\w+$/, "");
    const scene = keyed.file.replace(/-s\d+\.\w+$/, "");
    worlds[world] ??= zero();
    scenes[scene] ??= zero();
    for (const count of [all, worlds[world], scenes[scene]]) {
      count.pairs++;
      count[winner]++;
      count.aMajors += sideA.majors.length;
      count.bMajors += sideB.majors.length;
      count.aMinors += sideA.minors.length;
      count.bMinors += sideB.minors.length;
    }
  }
  return { worlds, scenes, all };
}

/** The net wins one run needs: two standard deviations of the net under pure noise. Under noise each decided pair adds ±1, so the
 *  net's variance is the decided count; pairs of one scene share its prompt and people, so when scenes split it is the sum of each
 *  scene's net squared, the larger of the two. At least 1, so no decided pair is never a win. */
export function marginOf(all: Count, scenes: Record<string, Count>) {
  const spread = Object.values(scenes).reduce((sum, { a, b }) => sum + (a - b) ** 2, 0);
  return Math.max(1, Math.ceil(2 * Math.sqrt(Math.max(all.a + all.b, spread))));
}

/** Which run drew better: winning by the margin with no more majors, or neither. */
export function better({ a, b, aMajors, bMajors }: Count, margin: number) {
  if (b - a >= margin && bMajors <= aMajors) return "B";
  if (a - b >= margin && aMajors <= bMajors) return "A";
  return "neither";
}

function tallyJudged(folder: string) {
  const key = JSON.parse(readFileSync(keyOf(folder), "utf8")) as { a: string; b: string; pairs: Key[] };
  const verdicts = Verdicts.parse(JSON.parse(readFileSync(join(folder, "verdicts.json"), "utf8")));
  const judged = verdicts.map(({ pair }) => pair).toSorted((a, b) => a - b);
  if (judged.join() !== key.pairs.map(({ pair }) => pair).join()) fail(`verdicts.json must judge each of the ${key.pairs.length} pairs once.`);
  const { worlds, scenes, all } = tally(key.pairs, verdicts);
  const row = (name: string, { pairs, a, b, ties, aMajors, bMajors, aMinors, bMinors }: Count) =>
    [name.padEnd(12), ...[pairs, a, b, ties, aMajors, bMajors, aMinors, bMinors].map((value) => String(value).padStart(8))].join(" ");
  console.log(`A: ${key.a}\nB: ${key.b}`);
  console.log(
    ["world".padEnd(12), ...["pairs", "A wins", "B wins", "ties", "A major", "B major", "A minor", "B minor"].map((head) => head.padStart(8))].join(" "),
  );
  for (const [world, count] of Object.entries(worlds)) console.log(row(world, count));
  console.log(row("all", all));
  const margin = marginOf(all, scenes);
  const ahead = (side: "a" | "b") => Object.values(scenes).filter((count) => count[side] > count[side === "a" ? "b" : "a"]).length;
  const byScene = { a: ahead("a"), b: ahead("b"), even: Object.keys(scenes).length - ahead("a") - ahead("b") };
  console.log(`${all.a + all.b} pairs decided, net ${all.b - all.a} for B; better needs a net of ${margin} with no more majors.`);
  console.log(`By scene (${Object.keys(scenes).length}): A ahead in ${byScene.a}, B in ${byScene.b}, even in ${byScene.even}.`);
  const winner = better(all, margin);
  console.log(winner === "neither" ? "Neither run drew better than chance." : `${winner} drew better.`);
  const loser = winner === "A" ? "b" : "a";
  if (winner !== "neither")
    for (const [world, count] of Object.entries(worlds)) if (count[loser] > count[winner === "A" ? "a" : "b"]) console.log(`But ${winner} lost in ${world}.`);
  writeFileSync(join(folder, "tally.json"), JSON.stringify({ worlds, all, decided: all.a + all.b, margin, byScene, scenes, better: winner }, null, 2));
}

export async function pictures(args: string[]) {
  // So Ctrl+C still clears the temporary copies, of the Settings' keys among them.
  process.on("SIGINT", () => process.exit(130));
  if (args[0] === "judge") return judgePairs(args[1] ?? fail("Give two runs."), args[2] ?? fail("Give two runs."));
  if (args[0] === "tally") return tallyJudged(args[1] ?? fail("Give the judge folder."));
  return drawSet(args);
}
