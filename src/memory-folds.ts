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
 * The runs of Scene Memories to fold, oldest first: any an edit took out of their fold, which go as they are until folded again,
 * then batches of FOLD_SIZE after the last fold while the memories sent are over `ceiling`.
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
      // Cut short, as a summary that started the story again was cut to a third: a fold under a twentieth of what it stands for lost most of it.
      .refine((text) => countWords(text) * 20 >= sourceWords, "folded_memory leaves out most of the memories"),
  });

/**
 * The Folded Memories due, each written from its memories alone, in parallel beside the Turn so the player waits no longer. A fold
 * that fails is left out, and its memories go as they are until the next Turn asks again. `times` dates each memory by its first Message.
 */
export async function nextFolds(
  textProvider: TextProvider,
  state: Pick<State, "sceneMemories" | "foldedMemories">,
  times: Record<number, string>,
  signal: AbortSignal,
  ceiling = benchCeiling(),
): Promise<SceneMemory[]> {
  const folded = state.foldedMemories ?? [];
  const folds = await Promise.all(
    foldsDue(state, ceiling).map(async (batch) => {
      const first = batch[0]!.firstMessage;
      if (benchDrops()) return { firstMessage: first, lastMessage: batch.at(-1)!.lastMessage, text: "" };
      const previous = folded.findLast(({ lastMessage }) => lastMessage < first)?.text;
      const memories = batch.map((memory) => datedMemory(memory, times));
      try {
        const { folded_memory } = await askForJson(
          textProvider,
          foldPrompt(memories, previous),
          FoldReply(countWords(batch.map(({ text }) => text).join(" "))),
          "The model refused to fold memories.",
          signal,
          {
            call: "memoryFold",
          },
        );
        const fold = { firstMessage: first, lastMessage: batch.at(-1)!.lastMessage, text: folded_memory };
        log.info("turn", "Scene Memories folded", {
          firstMessage: fold.firstMessage,
          lastMessage: fold.lastMessage,
          memories: batch.length,
          tokensIn: tokensOf(batch),
          tokensOut: estimateTokens(fold.text),
          words: countWords(fold.text),
        });
        return fold;
      } catch (cause) {
        log.warning("turn", "Scene Memories not folded", { firstMessage: first, reason: cause instanceof Error ? cause.message : "unknown" });
        return null;
      }
    }),
  );
  return folds.filter((fold) => fold !== null);
}

/** `folds` in place of any fold over the same Messages, oldest first. */
export const withFolds = (foldedMemories: SceneMemory[] = [], folds: SceneMemory[]) =>
  [...foldedMemories.filter(({ firstMessage }) => !folds.some((fold) => fold.firstMessage === firstMessage)), ...folds].toSorted(
    (a, b) => a.firstMessage - b.firstMessage,
  );
