import { z } from "zod";
import { countWords, withinLimit } from "./limits";
import { log } from "./logger";
import { estimateTokens } from "./lore-activation";
import { datedMemory, FOLD_WORDS, foldPrompt } from "./prompt-assembler";
import { FOLD_SIZE, memoriesSent, type SceneMemory, type State } from "./state-applier";
import { askForJson, type TextProvider } from "./turn-engine";

/**
 * The tokens of memories past which the oldest are folded, about 1,200 Messages in. Counted as estimateTokens counts, about a tenth
 * under a model's own count. A soft ceiling: the prompt is over it only while a fold is missed.
 * shortcut: one number for every model, set from the bench; size it by the model's context if small local models need less.
 */
export const MEMORY_CEILING = 11_000;
/**
 * The bench's switches, set by its --memory-ceiling and --memory-drop: a lower ceiling, so a story it can afford to play folds, and its
 * control, which writes each fold empty, so its memories are dropped rather than folded.
 */
const benchCeiling = () => Number(process.env.INKANDTHREAD_MEMORY_CEILING) || MEMORY_CEILING;
const benchDrops = () => process.env.INKANDTHREAD_MEMORY_DROP === "1";
// What a fold is expected to come to, so a story far past the ceiling folds as many batches as it needs at once.
const FOLD_TOKENS = Math.round(FOLD_WORDS * 1.3);

const tokensOf = (memories: { text: string }[]) => memories.reduce((sum, { text }) => sum + estimateTokens(text), 0);

/**
 * The runs of Scene Memories to fold, oldest first: any an edit took out of a fold older than the newest, which go as they are until
 * folded again, then batches of FOLD_SIZE after the last fold while the memories sent are over `ceiling`, which takes in the newest
 * fold's memories once an edit has dropped it.
 */
export function foldsDue({ sceneMemories, foldedMemories = [] }: Pick<State, "sceneMemories" | "foldedMemories">, ceiling = MEMORY_CEILING) {
  const lastFolded = foldedMemories.at(-1)?.lastMessage ?? Number.NEGATIVE_INFINITY;
  const inFold = (memory: SceneMemory) =>
    foldedMemories.some(({ firstMessage, lastMessage }) => memory.firstMessage >= firstMessage && memory.lastMessage <= lastMessage);
  const batches: SceneMemory[][] = [];
  let index = -1;
  for (const [at, memory] of sceneMemories.entries()) {
    if (memory.lastMessage > lastFolded || inFold(memory)) continue;
    const run = batches.at(-1);
    if (run && at === index + 1 && run.length < FOLD_SIZE) run.push(memory);
    else batches.push([memory]);
    index = at;
  }
  let size = tokensOf(memoriesSent({ sceneMemories, foldedMemories })) - batches.reduce((saved, batch) => saved + tokensOf(batch) - FOLD_TOKENS, 0);
  const rest = sceneMemories.filter(({ lastMessage }) => lastMessage > lastFolded);
  for (let at = 0; size > ceiling && at + FOLD_SIZE <= rest.length; at += FOLD_SIZE) {
    const batch = rest.slice(at, at + FOLD_SIZE);
    batches.push(batch);
    size -= tokensOf(batch) - FOLD_TOKENS;
  }
  return batches;
}

const FoldReply = (sourceWords: number) =>
  z.object({
    folded_memory: z
      .string()
      .trim()
      .min(1)
      .refine((text) => withinLimit(text, FOLD_WORDS), `folded_memory is over ${FOLD_WORDS} words`)
      // Cut short, as a summary that started the story again was cut to a third: a fold under a twentieth of what it stands for lost most
      // of it. Never more than half its own words, so memories the player lengthened can still fold.
      .refine((text) => countWords(text) >= Math.min(sourceWords / 20, FOLD_WORDS / 2), "folded_memory leaves out most of the memories"),
  });

/**
 * The next Folded Memory due, or null, written from its memories alone beside the Turn. One a Turn and one try, as the Turn waits
 * for it: one runs beside the Narrator at no cost in time, while many at once queued on a rate-limited key or a one-slot local
 * server, so a Save far past the ceiling catches up a batch a Turn. A fold that fails is left out, and its memories go as they are
 * until the next Turn asks again. `times` dates each memory by its first Message.
 */
export async function nextFold(
  textProvider: TextProvider,
  state: Pick<State, "sceneMemories" | "foldedMemories">,
  times: Record<number, string>,
  signal: AbortSignal,
  ceiling = benchCeiling(),
): Promise<SceneMemory | null> {
  const [batch] = foldsDue(state, ceiling);
  if (!batch) return null;
  const range = { firstMessage: batch[0]!.firstMessage, lastMessage: batch.at(-1)!.lastMessage };
  if (benchDrops()) {
    log.info("turn", "Scene Memories dropped", { ...range, memories: batch.length });
    return { ...range, text: "" };
  }
  const previous = (state.foldedMemories ?? []).findLast(({ lastMessage }) => lastMessage < range.firstMessage)?.text;
  try {
    const { folded_memory } = await askForJson(
      textProvider,
      foldPrompt(
        batch.map((memory) => datedMemory(memory, times)),
        previous,
      ),
      FoldReply(countWords(batch.map(({ text }) => text).join(" "))),
      "The model refused to fold memories.",
      signal,
      // No thinking, as a fold only retells what it is sent, and DeepSeek thought past its limit on a third of them.
      { call: "memoryFold", once: true, thinkingOff: true },
    );
    log.info("turn", "Scene Memories folded", {
      ...range,
      memories: batch.length,
      tokensIn: tokensOf(batch),
      tokensOut: estimateTokens(folded_memory),
      words: countWords(folded_memory),
    });
    return { ...range, text: folded_memory };
  } catch (cause) {
    log.warning("turn", "Scene Memories not folded", { firstMessage: range.firstMessage, reason: cause instanceof Error ? cause.message : "unknown" });
    return null;
  }
}

/** `fold` in place of any fold over the same Messages, oldest first. */
export const withFold = (foldedMemories: SceneMemory[] = [], fold: SceneMemory) =>
  [...foldedMemories.filter(({ firstMessage }) => firstMessage !== fold.firstMessage), fold].toSorted((a, b) => a.firstMessage - b.firstMessage);
