import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { MEMORY_CEILING, foldsDue } from "../src/memory-folds";
import { datedMemory, type Prompt } from "../src/prompt-assembler";
import { saveStore } from "../src/save-store";
import { FOLD_SIZE, memoriesSent, type SceneMemory } from "../src/state-applier";
import { estimateTokens } from "../src/lore-activation";
import { ContentRefused, type TextProvider } from "../src/turn-engine";
import { cachedSave, logOf, narration, scriptedDice, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp>;
let prompts: Prompt[];
let foldsFail: boolean;

const FOLD_ASK = "Set folded_memory to";
const FOLD =
  `Ash and Mara crossed the drowned quarter over many days. ${"They traded with the ferrymen, lost a boat and found the old archive. ".repeat(6)}`.trim();

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
  prompts = [];
  foldsFail = false;
  // Answers by what is asked, as the folds run beside the Turn and may come in any order.
  const textProvider: TextProvider = async (prompt) => {
    prompts.push(prompt);
    if (!prompt[0]!.content.startsWith(FOLD_ASK)) return narration("Rain falls.");
    if (foldsFail) throw new ContentRefused();
    return JSON.stringify({ folded_memory: FOLD });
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

/** A story whose eighty memories cover its first 160 Messages, two each, with four Messages since. */
const longStory = () =>
  cachedSave(savesDir, "eighty memories", () => {
    const saves = store();
    const id = saves.create({ worldBrief: "A drowned city", pc: { name: "Ash" } });
    for (let turn = 0; turn < 82; turn++)
      saves.commitTurn(id, saves.latestMessageId(id), `Action ${turn}.`, `Reply ${turn}.`, undefined, (state) =>
        turn < 81
          ? state
          : {
              ...state,
              sceneMemories: Array.from({ length: MEMORIES }, (_, at) => ({ firstMessage: at * 2 + 1, lastMessage: at * 2 + 2, text: memoryText(at) })),
            },
      );
    return id;
  });

const turn = async (id: string) => (await app.post(`/saves/${id}/turns`, { input: "I wait." })).text();
const turnPrompts = () => prompts.filter((prompt) => !prompt[0]!.content.startsWith(FOLD_ASK));
const lastFront = () => turnPrompts().at(-1)![0]!.content;
const foldCalls = () => prompts.filter((prompt) => prompt[0]!.content.startsWith(FOLD_ASK));
const sentTokens = (id: string) => memoriesSent(store().latestState(id)).reduce((sum, { text }) => sum + estimateTokens(text), 0);

test("past the ceiling a Turn folds the oldest memories, and the next sends the folds and the newest word for word, while the Save keeps all", async () => {
  const id = longStory();

  const log = await logOf(() => turn(id));

  const { foldedMemories = [], sceneMemories } = store().latestState(id);
  expect(foldedMemories.length).toBeGreaterThan(0);
  expect(foldedMemories[0]).toEqual({ firstMessage: 1, lastMessage: FOLD_SIZE * 2, text: FOLD });
  expect(sentTokens(id)).toBeLessThanOrEqual(MEMORY_CEILING);
  expect(sceneMemories).toHaveLength(MEMORIES);
  expect(log).toContain("Scene Memories folded");
  expect(log).not.toContain("flooded street");
  // Each fold is sent its memories alone, oldest first, and the fold before it for context.
  expect(foldCalls()[0]!.at(-1)!.content).toContain("Memory 0.");
  expect(foldCalls()[0]!.at(-1)!.content).not.toContain(`Memory ${FOLD_SIZE}.`);

  await turn(id);

  expect(lastFront()).toContain(FOLD);
  expect(lastFront()).not.toContain("Memory 0.");
  expect(lastFront()).toContain(memoryText(MEMORIES - 1));
  expect(foldCalls()).toHaveLength(foldedMemories.length);
  expect(((await (await app.get(`/saves/${id}/journal`)).json()) as { sceneMemories: SceneMemory[] }).sceneMemories).toHaveLength(MEMORIES);
});

test("an edit to a folded memory sends its batch as it stands, and the next Turn folds it again", async () => {
  const id = longStory();
  await turn(id);
  const folds = store().latestState(id).foldedMemories!.length;

  expect((await app.post(`/saves/${id}/edits`, { edit: "sceneMemory", firstMessage: 3, text: "Ash never reached the ferry." })).status).toBe(200);
  await turn(id);

  expect(lastFront()).toContain("Ash never reached the ferry.");
  expect(lastFront()).toContain("Memory 0.");
  expect(foldCalls().at(-1)!.at(-1)!.content).toContain("Ash never reached the ferry.");
  expect(store().latestState(id).foldedMemories).toHaveLength(folds);
});

test("a failed fold sends every memory, and the next Turn asks again", async () => {
  const id = longStory();
  foldsFail = true;

  await turn(id);
  await turn(id);

  expect(store().latestState(id).foldedMemories).toEqual([]);
  expect(lastFront()).toContain("Memory 0.");
  expect(foldCalls().length).toBeGreaterThan(foldsDue({ sceneMemories: store().latestState(id).sceneMemories }).length);
});

test("a Revert to before the Turn that folded takes its folds away", async () => {
  const id = longStory();
  const before = store().latestMessageId(id);
  await turn(id);

  store().revert(id, before);

  expect(store().latestState(id).foldedMemories).toEqual([]);
});

test("a fold is dated from its first memory to its last, and an empty one stands for nothing", () => {
  const memories: SceneMemory[] = Array.from({ length: FOLD_SIZE + 1 }, (_, at) => ({ firstMessage: at * 20 + 1, lastMessage: at * 20 + 20, text: `m${at}` }));
  const sent = memoriesSent({ sceneMemories: memories, foldedMemories: [{ firstMessage: 1, lastMessage: FOLD_SIZE * 20, text: "fold" }] });

  expect(sent.map(({ text }) => text)).toEqual(["fold", `m${FOLD_SIZE}`]);
  expect(datedMemory(sent[0]!, { 1: "day 1, dawn", [(FOLD_SIZE - 1) * 20 + 1]: "day 4, dusk" })).toBe("day 1, dawn to day 4, dusk: fold");
  expect(memoriesSent({ sceneMemories: memories, foldedMemories: [{ firstMessage: 1, lastMessage: FOLD_SIZE * 20, text: "" }] })).toHaveLength(1);
});
