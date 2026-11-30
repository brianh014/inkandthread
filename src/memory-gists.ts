import { z } from "zod";
import { countWords, withinLimit } from "./limits";
import { log } from "./logger";
import { estimateTokens } from "./lore-activation";
import { GIST_WORDS, memoryPrompt } from "./prompt-assembler";
import type { Message } from "./save-store";
import { memoryCeiling, type SceneMemory } from "./state-applier";
import { askForJson, type TextProvider } from "./turn-engine";
import { readable } from "./web/chat-style";

/** A Scene Memory's gist, refused over its limit. */
export const Gist = z
  .string()
  .trim()
  .min(1)
  .refine((text) => withinLimit(text, GIST_WORDS), `the gist is over ${GIST_WORDS} words`);

/**
 * The oldest Scene Memory with no gist that would go as one, while the memories are past the ceiling: a memory from before gists,
 * or one whose gist was left out, so an old long story is bounded too. Never one the player edited, whose own words always go.
 */
export function gistDue(sceneMemories: SceneMemory[], ceiling = memoryCeiling()) {
  let size = sceneMemories.reduce((sum, { text }) => sum + estimateTokens(text), 0);
  for (const memory of sceneMemories) {
    if (size <= ceiling) return undefined;
    if (memory.gist === undefined) return memory;
    if (memory.gist) size -= estimateTokens(memory.text) - estimateTokens(memory.gist);
  }
  return undefined;
}

/**
 * A gist for the memory due one, written beside the Turn from that memory's own Messages, as a new memory's is. One a Turn and one
 * try, as the Turn waits for it: a story far past the ceiling gets one a Turn, and one that fails is asked again the next Turn.
 */
export async function nextGist(textProvider: TextProvider, messages: Message[], sceneMemories: SceneMemory[], signal: AbortSignal) {
  const memory = gistDue(sceneMemories);
  if (!memory) return null;
  const batch = readable(messages.filter(({ id }) => id >= memory.firstMessage && id <= memory.lastMessage));
  if (batch.length === 0) return null;
  const previous = sceneMemories[sceneMemories.indexOf(memory) - 1]?.text;
  try {
    const { gist } = await askForJson(textProvider, memoryPrompt(batch, previous), z.object({ gist: Gist }), "The model refused a batch of Messages.", signal, {
      call: "memoryGist",
      once: true,
    });
    log.info("turn", "Scene Memory gist written", {
      firstMessage: memory.firstMessage,
      tokensIn: estimateTokens(memory.text),
      tokensOut: estimateTokens(gist),
      words: countWords(gist),
    });
    return { firstMessage: memory.firstMessage, gist };
  } catch (cause) {
    log.warning("turn", "Scene Memory gist missed", { firstMessage: memory.firstMessage, reason: cause instanceof Error ? cause.message : "unknown" });
    return null;
  }
}
