import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { estimateTokens } from "../src/lore-activation";
import { gistDue } from "../src/memory-gists";
import type { Prompt } from "../src/prompt-assembler";
import { saveStore } from "../src/save-store";
import { MEMORY_CEILING, memoriesSent, type SceneMemory } from "../src/state-applier";
import { ContentRefused, type TextProvider } from "../src/turn-engine";
import { cachedSave, logOf, narration, scriptedDice, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp>;
let prompts: Prompt[];
let gistsFail: boolean;

const MEMORY_ASK = "Set scene_memory to";
const GIST_ASK = "Set gist to";
const GIST = "Ash met Mara at the drowned ferry and lost the boat.";

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
  prompts = [];
  gistsFail = false;
  // Answers by what is asked, as a gist is written beside the Turn and may come in any order.
  const textProvider: TextProvider = async (prompt) => {
    prompts.push(prompt);
    if (prompt[0]!.content.startsWith(MEMORY_ASK)) return JSON.stringify({ scene_memory: "A new memory.", gist: GIST });
    if (!prompt[0]!.content.startsWith(GIST_ASK)) return narration("Rain falls.");
    if (gistsFail) throw new ContentRefused();
    return JSON.stringify({ gist: GIST });
  };
  app = startApp(savesDir, textProvider, scriptedDice(20));
});

afterEach(async () => {
  await app.stop();
  folder.remove();
});

const MEMORIES = 80;
/** About 200 tokens each, as long stories' memories run, so eighty pass the ceiling. */
const memoryText = (at: number) => `Memory ${at}. ${"Ash walked the flooded street to the ferry. ".repeat(18)}`.trim();
const store = () => saveStore(savesDir);

/** A story whose eighty memories cover its first 160 Messages, two each, with four Messages since; the oldest `missing` from before gists. */
const longStory = (missing = 0) =>
  cachedSave(savesDir, `eighty memories ${missing}`, () => {
    const saves = store();
    const id = saves.create({ worldBrief: "A drowned city", pc: { name: "Ash" } });
    for (let turn = 0; turn < 82; turn++)
      saves.commitTurn(id, saves.latestMessageId(id), `Action ${turn}.`, `Reply ${turn}.`, undefined, (state) =>
        turn < 81
          ? state
          : {
              ...state,
              sceneMemories: Array.from({ length: MEMORIES }, (_, at) => ({
                firstMessage: at * 2 + 1,
                lastMessage: at * 2 + 2,
                text: memoryText(at),
                ...(at >= missing && { gist: `Gist ${at}.` }),
              })),
            },
      );
    return id;
  });

const turn = async (id: string) => (await app.post(`/saves/${id}/turns`, { input: "I wait." })).text();
const turnPrompts = () => prompts.filter((prompt) => !/^Set (scene_memory|gist) to/.test(prompt[0]!.content));
const lastFront = () => turnPrompts().at(-1)![0]!.content;
const gistCalls = () => prompts.filter((prompt) => prompt[0]!.content.startsWith(GIST_ASK));
const sentTokens = (memories: SceneMemory[]) => memoriesSent(memories).reduce((sum, { text }) => sum + estimateTokens(text), 0);

test("past the ceiling the oldest memories go as their gists and the newest whole, while the Save and the Journal keep every memory", async () => {
  const id = longStory();

  await turn(id);

  const front = lastFront();
  expect(front).toContain('"Gist 0."');
  expect(front).not.toContain("Memory 0.");
  expect(front).toContain(memoryText(MEMORIES - 1));
  expect(sentTokens(store().latestState(id).sceneMemories)).toBeLessThanOrEqual(MEMORY_CEILING);
  expect(gistCalls()).toHaveLength(0);
  const { sceneMemories } = (await (await app.get(`/saves/${id}/journal`)).json()) as { sceneMemories: SceneMemory[] };
  expect(sceneMemories).toHaveLength(MEMORIES);
  expect(JSON.stringify(sceneMemories)).not.toContain("Gist 0.");
});

test("an old Save's memories get gists a Turn at a time, oldest first, each from its own Messages, and go as gists once all have one", async () => {
  const id = longStory(2);

  const log = await logOf(() => turn(id));

  expect(gistCalls()).toHaveLength(1);
  expect(gistCalls()[0]!.at(-1)!.content).toContain("Action 0.");
  expect(gistCalls()[0]!.at(-1)!.content).not.toContain("Action 1.");
  expect(store().latestState(id).sceneMemories[0]).toEqual({ firstMessage: 1, lastMessage: 2, text: memoryText(0), gist: GIST });
  expect(store().latestState(id).sceneMemories[1]!.gist).toBeUndefined();
  expect(log).toContain("Scene Memory gist written");
  expect(log).not.toContain("flooded street");

  // Whole until the last gist is written, so the cached front changes once rather than every Turn.
  expect(lastFront()).toContain("Memory 0.");
  expect(lastFront()).not.toContain('"Gist 2."');

  await turn(id);
  expect(store().latestState(id).sceneMemories[1]!.gist).toBe(GIST);
  expect(lastFront()).toContain("Memory 0.");
  await turn(id);

  expect(lastFront()).toContain(GIST);
  expect(lastFront()).toContain('"Gist 2."');
  expect(lastFront()).not.toContain("Memory 0.");
  expect(gistCalls()).toHaveLength(2);
});

test("a memory the player edits always goes whole, and gets no gist", async () => {
  const id = longStory();

  expect((await app.post(`/saves/${id}/edits`, { edit: "sceneMemory", firstMessage: 1, text: "Ash never reached the ferry." })).status).toBe(200);
  await turn(id);

  expect(lastFront()).toContain("Ash never reached the ferry.");
  expect(lastFront()).toContain('"Gist 1."');
  expect(gistCalls()).toHaveLength(0);
  expect(store().latestState(id).sceneMemories[0]!.gist).toBe("");
});

test("a missed gist leaves the memory whole, and the next Turn asks again", async () => {
  const id = longStory(2);
  gistsFail = true;

  await turn(id);
  await turn(id);

  expect(store().latestState(id).sceneMemories[0]!.gist).toBeUndefined();
  expect(lastFront()).toContain("Memory 0.");
  expect(gistCalls()).toHaveLength(2);
});

test("a memory whose gist fails three times goes whole for good, and the others go on", async () => {
  const id = longStory(2);
  gistsFail = true;

  for (let tries = 0; tries < 4; tries++) await turn(id);

  expect(store().latestState(id).sceneMemories[0]!.gist).toBe("");
  expect(gistCalls()).toHaveLength(3);
  gistsFail = false;
  await turn(id);
  await turn(id);

  expect(store().latestState(id).sceneMemories[1]!.gist).toBe(GIST);
  expect(lastFront()).toContain("Memory 0.");
  expect(lastFront()).toContain(GIST);
});

test("a memory saved unchanged in the Journal keeps its gist", async () => {
  const id = longStory();

  expect((await app.post(`/saves/${id}/edits`, { edit: "sceneMemory", firstMessage: 1, text: memoryText(0) })).status).toBe(200);

  expect(store().latestState(id).sceneMemories[0]!.gist).toBe("Gist 0.");
});

test("a Revert to before the Turn that wrote a gist takes it away", async () => {
  const id = longStory(2);
  const before = store().latestMessageId(id);
  await turn(id);

  store().revert(id, before);

  expect(store().latestState(id).sceneMemories[0]!.gist).toBeUndefined();
});

test("only the oldest go as gists, and only while the memories are over the ceiling", () => {
  const memories: SceneMemory[] = Array.from({ length: 4 }, (_, at) => ({
    firstMessage: at * 20 + 1,
    lastMessage: at * 20 + 20,
    text: "x".repeat(400),
    gist: `g${at}`,
  }));

  // 400 tokens in all: over 250, the oldest two go as gists, which brings it under.
  expect(memoriesSent(memories, 250).map(({ text }) => text.slice(0, 2))).toEqual(["g0", "g1", "xx", "xx"]);
  expect(memoriesSent(memories, 1000).every(({ gisted }) => !gisted)).toBe(true);
  // One that should go as a gist and has none yet sends every memory whole.
  expect(memoriesSent([memories[0]!, { ...memories[1]!, gist: undefined }, ...memories.slice(2)], 250).some(({ gisted }) => gisted)).toBe(false);
  expect(gistDue([{ ...memories[0]!, gist: undefined }, ...memories.slice(1)], 250)).toEqual({ ...memories[0]!, gist: undefined });
  expect(gistDue([{ ...memories[0]!, gist: "" }, ...memories.slice(1)], 250)).toBeUndefined();
});
