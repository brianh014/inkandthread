import { z } from "zod";
import { countWords, withinLimit } from "./limits";
import { log } from "./logger";
import { estimateTokens } from "./lore-activation";
import { GIST_WORDS, gistPrompt } from "./prompt-assembler";
import type { Message } from "./save-store";
import { memoriesDrop, memoryCeiling, type SceneMemory } from "./state-applier";
import { askForJson, type TextProvider } from "./turn-engine";
import { readable } from "./web/chat-style";

/** A Scene Memory's gist, refused over its limit. */
export const Gist = z
  .string()
  .trim()
  .min(1)
  .refine((text) => withinLimit(text, GIST_WORDS), `the gist is over ${GIST_WORDS} words`);

/** A gist for the memory starting at `firstMessage`; empty when none could be written, so it goes whole from then on. */
export type Gisted = { firstMessage: number; gist: string };

/** Tries a memory's gist gets before it goes whole for good, so one the model always refuses never holds the others whole. */
const GIST_TRIES = 3;
// shortcut: counted in memory, so a restart gives each memory its tries again; keep them in the Save if a refused one costs much.
const misses = new Map<string, number>();

/**
 * The oldest Scene Memory with no gist that would go as one, while the memories are past the ceiling: a memory from before gists,
 * or one whose gist was left out, so an old long story is bounded too. Never one the player edited, whose own words always go, and
 * none for the bench's control, which drops them.
 */
export function gistDue(sceneMemories: SceneMemory[], ceiling = memoryCeiling()) {
  if (memoriesDrop()) return undefined;
  let size = sceneMemories.reduce((sum, { text }) => sum + estimateTokens(text), 0);
  for (const memory of sceneMemories) {
    if (size <= ceiling) return undefined;
    if (memory.gist === undefined) return memory;
    if (memory.gist) size -= estimateTokens(memory.text) - estimateTokens(memory.gist);
  }
  return undefined;
}

/**
 * A gist for the memory due one, written beside the Turn from that memory's own Messages, with one try, so a story far past the
 * ceiling gets one a Turn and one that fails is asked again the next Turn. `latest` is the Save's newest state, whose gist a
 * Regenerate or Rewrite keeps rather than paying for it again, as `sceneMemories` is the state the Turn replaces.
 */
export async function nextGist(
  textProvider: TextProvider,
  id: string,
  messages: Message[],
  sceneMemories: SceneMemory[],
  latest: SceneMemory[],
  signal: AbortSignal,
): Promise<Gisted | null> {
  const memory = gistDue(sceneMemories);
  if (!memory) return null;
  const { firstMessage } = memory;
  const written = latest.find((each) => each.firstMessage === firstMessage && each.lastMessage === memory.lastMessage)?.gist;
  if (written !== undefined) return { firstMessage, gist: written };
  const key = `${id}/${firstMessage}`;
  const batch = readable(messages.filter(({ id: at }) => at >= firstMessage && at <= memory.lastMessage));
  if (batch.length === 0 || (misses.get(key) ?? 0) >= GIST_TRIES) {
    log.info("turn", "Scene Memory left whole", { firstMessage, reason: batch.length === 0 ? "no Messages" : "no gist after tries" });
    misses.delete(key);
    return { firstMessage, gist: "" };
  }
  const previous = sceneMemories[sceneMemories.indexOf(memory) - 1]?.text;
  try {
    const { gist } = await askForJson(textProvider, gistPrompt(batch, previous), z.object({ gist: Gist }), "The model refused a batch of Messages.", signal, {
      call: "memoryGist",
      once: true,
    });
    misses.delete(key);
    log.info("turn", "Scene Memory gist written", {
      firstMessage,
      tokensIn: estimateTokens(memory.text),
      tokensOut: estimateTokens(gist),
      words: countWords(gist),
    });
    return { firstMessage, gist };
  } catch (cause) {
    if (signal.aborted) return null;
    misses.set(key, (misses.get(key) ?? 0) + 1);
    log.warning("turn", "Scene Memory gist missed", { firstMessage, tries: misses.get(key), reason: cause instanceof Error ? cause.message : "unknown" });
    return null;
  }
}
