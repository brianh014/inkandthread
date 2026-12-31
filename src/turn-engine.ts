import { z } from "zod";
import { type Check, CheckRequest, type Dice, resolveCheck } from "./check-resolver";
import { type ImagePipeline, movedScene, passingLooks, portraitsDue, restyledBy, type Scene } from "./image-pipeline";
import { promptStyle } from "./graph-builder";
import { withArtStyleFor } from "./web/art-styles";
import { errorFields, errorType, log } from "./logger";
import { type Moment, momentOf } from "./moment";
import {
  assembleTurn,
  chapterTitlePrompt,
  isContinueInput,
  editInstruction,
  handover,
  secretsAbout,
  journalChange,
  memoryDue,
  memoryPrompt,
  OPENING_INPUT,
  REPLY_WORDS,
  plainMessage,
  type Prompt,
  replacementInstruction,
  resultInstruction,
  narratorReplies,
  SET_SCENE_NOTE,
  threadLabel,
  worldSigns,
} from "./prompt-assembler";
import { readsPage } from "./pages-read";
import { type Message, type Reply, type SaveStore, SharedHistory, StaleTurn } from "./save-store";
import { modelName, patience, reviewerSettings, type SettingsStore } from "./settings-store";
import type { NarratorTurn, UsageStore } from "./usage-store";
import {
  alike,
  applyOperations,
  clockOf,
  closestThread,
  endPassingLooks,
  findNamed,
  findPerson,
  givenName,
  introduce,
  MAX_PLOT_THREADS,
  memoriesSent,
  nameForms,
  Person,
  type SceneMemory,
  type State,
  StateOperation,
  TITLES,
  type WorldEdit,
} from "./state-applier";
import { comingDoer, duePlan, nearPc, offeredEarlier, PAST_HOURS, planOffered, planOnPage, plansRest, replyBefore } from "./due-plans";
import { countWords, withinLimit } from "./limits";
import { EVERYDAY, knownChoices, leftSent, secretWords, unreadIn, withoutLeftBehind, withoutTheDead, withoutUnread, writeChoices } from "./known-choices";
import { estimateTokens, wholeWord } from "./lore-activation";
import { keepLateUpkeep, MOVED_ON, stopLateUpkeep, UPKEEP_LIMIT, type Upkeep, upkeepOperations } from "./state-upkeep";
import { keepSummary, summaryDue } from "./story-summary";
import { readable, withoutStrayMarks } from "./web/chat-style";
import { applyWorldChange } from "./world-creation";
import { foldKnows } from "./knowledge-folds";
import { Gist, type Gisted, nextGist } from "./memory-gists";
import { closeLooseEnds, dropOutdatedFacts, landFacts, stopFactsCheck } from "./loose-ends-check";
import { growLore } from "./lore-growth";
import {
  forgetUnread,
  laterDeed,
  MOVE_LIMIT,
  moveDue,
  moveSoon,
  moveWorldOn,
  planShown,
  planWithinHours,
  sameDeed,
  storyPace,
  turnThreadChanges,
} from "./world-moves-on";
import { threadPeople } from "./thread-people";

// Each Save's move of the world still running, which the next Turn waits for, so it reads the world as moved.
const moving = new Map<string, Promise<void>>();
// What stops each one, as a Revert takes away the reply it was made from.
const movers = new Map<string, AbortController>();

/** The token counts and cost a server reports for one reply, in the OpenAI shape. OpenRouter adds `cost`. */
export type TextUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
  cost?: number;
};

/** Throws ContentRefused when the content is refused. Anything else it throws is a network or API error. */
export type TextProvider = (
  prompt: Prompt,
  /**
   * `onGeneration` hears the provider's id for this reply, the one way to find a reply no Save keeps.
   * `onUsage` hears what the server reported the reply used, if it did: once the call ends, or later for a reply that
   * ended before its usage came.
   */
  request: {
    schema?: object;
    /** What the call is for, such as "turn" or "upkeep", a fixed name for the log's "Text reply", so token use can be told apart. */
    call?: string;
    /** An Image Prompt's call, which has its own thinking limit. */
    picture?: boolean;
    /** How many times the Settings' thinking limit a call that writes far more than a Turn gets, such as a whole world, with room for it in the reply. */
    thinkingScale?: number;
    /** How many levels below the player's Thinking to ask for, after a reply thought past the limit. */
    lessThinking?: number;
    /**
     * Tokens of thinking, sent in place of the level to a model whose provider takes a budget, for a call with a hard time limit.
     * For any other model, the stream is stopped with ThinkingBudgetReached once it has thought for `thinkingMs` from its first thinking token,
     * or, once thinking, for twice that from the ask. `thinkingMs` without a budget stops by time alone, from the ask, a model whose next try can go without thinking.
     */
    thinkingBudget?: number;
    thinkingMs?: number;
    /** Asks for no thinking at all, where the model takes that, as a hurried try after thinking was cut. */
    thinkingOff?: boolean;
    /** How long to wait for the reply's first line before asking once more, for a call with a hard time limit. */
    firstByteMs?: number;
    onText: (text: string) => void;
    onGeneration?: (id: string) => void;
    onUsage?: (usage: TextUsage) => void;
    /** Hears the id this call's log lines carry, before it is sent, so a line about its reply can name it too. */
    onCall?: (id: string) => void;
    signal: AbortSignal;
  },
) => Promise<string>;

/** `reply` carries the reply's final text, sent before its follow-ups (State Upkeep, Choices) run, and never changed after. */
export type TurnEvents = (event: "narration" | "restart" | "reply" | "choices", data: object) => void;

/** When a reply's work began, and how long each follow-up took once the reply was shown, for the Server Log. */
type FollowUpTimes = { started: number; upkeep?: number; choices?: number };

export class ContentRefused extends Error {}
/** A failure whose message is fit to show the player. */
export class TextProviderFailed extends Error {}
/** A fault in the player's Settings, such as a key, model or address the provider refused, which no wait mends. `said` is the provider's own words. */
export class SettingsFault extends TextProviderFailed {
  constructor(
    message: string,
    readonly said = "",
  ) {
    super(message);
  }
}
/** A provider limiting how often it's asked (HTTP 429). */
export class ProviderBusy extends TextProviderFailed {}
/** A reply that sent nothing at all, neither text nor thinking, before the silence limit. */
export class SilentFromStart extends TextProviderFailed {}
/** The reply reached the token limit and was cut off. */
export class ReplyCutOff extends TextProviderFailed {}
/** A model stuck thinking, which a fresh try mostly isn't, so every call retries it. */
export class ThoughtTooLong extends ReplyCutOff {
  override name = "ThoughtTooLong";
}
/** A call thought past the budget it was given, which its model couldn't take as a parameter, so the stream was stopped. */
export class ThinkingBudgetReached extends ReplyCutOff {
  override name = "ThinkingBudgetReached";
}
class InvalidResponse extends Error {}

/**
 * An abort reason for a reply stopped on purpose, as it has given all that's needed: logged by its words, and never a failure.
 * `finish` lets OpenRouter write the rest unheard, for a reply soon over, as it bills one cut off with nothing read from the cache.
 */
export class StoppedOnPurpose {
  constructor(
    readonly why: string,
    readonly finish = false,
  ) {}
}

const RAN_ON = "ran on far too long";
const OVERTHOUGHT = "thought far too long";
// Told to the model as the reason, so it answers at once: a call that already thought at length mostly has its answer.
const OVER_BUDGET = "you thought past the time this answer has, so give it now with little or no more thinking";
const RATED = "rated for a Check, so the rest isn't needed";
const DECLINED_MESSAGE =
  "The AI wouldn't write how this turned out, which usually means its content rules block it. Nothing was saved: try another move, or another AI.";
// Twice the longest real reply in players' logs, so only a model stuck in a loop reaches it, long before the token limit. An
// opening introduces the world's people and places, so it gets twice as much. Thinking a local model streams isn't counted.
// shortcut: one fixed size for every model, measured on one player's DeepSeek logs; make it a Setting if real replies reach it.
const RUNAWAY_CHARS = 24_000;

/** The Turn wrote nothing. `input` is the player's text, so they can edit it or send it again. */
export class TurnFailed extends Error {
  constructor(
    message: string,
    /** `unreviewed`: a new world was written but its review failed, so it is held for another review. */
    readonly failure: "refused" | "retryable" | "unreviewed",
    readonly input: string,
    options: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A new world the Narrator wrote whose review failed, kept in `written` so only the review need run again. */
export class WorldUnreviewed extends TurnFailed {
  constructor(
    message: string,
    readonly written: unknown,
    options: ErrorOptions,
  ) {
    super(message, "unreviewed", "", options);
  }
}

// set_summary was offered once, and a model that still sends it, such as one with no schema mode, would write what the Scribe does.
// A Turn no longer adds a Plot Thread, which is World Moves On's: Turns added threads that restated what the PC knew or were
// the PC's own goals. A model that still sends one has it dropped, not the reply.
// Nor removes a Lore Entry, as the removes were filler in run-on lists, and deleted live entries in two plays and nine of a
// world's ten in a third; update_lore_entry corrects one, and a World Change can still remove one.
// Nor resolves a thread, which was only ever a request to World Moves On: looped resolves ran on past whole replies, 537 in one
// 30-Turn play, and a move decides by its own answer to each thread's question.
// Nor says who a known person is, which is State Upkeep's, as the Narrator's words told the player a secret.
// Nor writes the Journal's facts and Loose Ends, for the same reason: of twelve entries the page never showed, all were the Narrator's.
// Nor takes them out, as left with those alone it named in them what it would have added, 37 in one looping reply.
const JOURNAL_OPS = ["add_known_fact", "update_known_fact", "remove_known_fact", "add_loose_end", "resolve_loose_end"];
const RETIRED = ["set_summary", "add_plot_thread", "remove_lore_entry", "resolve_plot_thread", "set_known_npc_summary", ...JOURNAL_OPS];
// Nor is asked for the PC's inventory and status, which State Upkeep reads off the reply, as their rules and schema were about 1k
// tokens of every reply's prompt (ticket 174). One a model sends anyway is still applied, as it reads them in the state.
const STATUS_OPS = ["set_health", "add_status", "remove_status"];
const RECORD_OPS = ["add_item", "remove_item", ...STATUS_OPS];
// DeepSeek filled its operations with placeholders, such as resolving a thread named "x", "none" or "", which failed whole Turns,
// and saved an item named "x" and a known fact that was only a name, such as "Silas Grout", to the Journal.
const PLACEHOLDER = /^[\s_]*(?:none|nonexistent|unused|placeholder|n\/a|null|\p{L})?[\s_]*$/iu;
export const isJunk = (operation: Record<string, unknown>) =>
  Object.values(operation).some((value) => typeof value === "string" && PLACEHOLDER.test(value)) ||
  (operation.op === "add_known_fact" && typeof operation.fact === "string" && /^\p{Lu}\p{L}*(?:\s+\p{Lu}\p{L}*)+$/u.test(operation.fact.trim()));
/**
 * The operations without retired ones and placeholders.
 */
export const usableOperations = (operations: unknown) => {
  if (!Array.isArray(operations)) return operations;
  const kept = operations.filter((operation) => !RETIRED.includes(operation?.op ?? "") && !(operation && typeof operation === "object" && isJunk(operation)));
  const retired = operations.filter((operation) => RETIRED.includes(operation?.op ?? "")).length;
  const dropped = operations.length - kept.length;
  if (dropped > 0) log.info("turn", "Operations dropped", { placeholders: dropped - retired, retired });
  return kept;
};
const TurnOperation = z.discriminatedUnion(
  "op",
  StateOperation.options.filter(({ shape }) => !RETIRED.includes(shape.op.value)) as unknown as typeof StateOperation.options,
);
const AskedOperation = z.discriminatedUnion(
  "op",
  StateOperation.options.filter(({ shape }) => ![...RETIRED, ...RECORD_OPS].includes(shape.op.value)) as unknown as typeof StateOperation.options,
);

// Real replies held at most 16 operations, and openings 23; a model stuck in a loop sent up to 138, mostly one thread updated
// again and again. An opening gets twice as many, as it does twice the work.
const MAX_OPERATIONS = 30;
type TurnOperation = z.infer<typeof TurnOperation>;
// What an operation gives the record it names, so two that change one record are one however each words the change.
const NEW_VALUES = ["replacement", "now", "plan", "truth", "content", "keywords", "appearance", "summary"];
/**
 * The operations without a second of the same operation on the same record, such as a thread updated again, and at most
 * `limit` of them. A rewrite of what an earlier
 * one wrote goes too, so a record changes once, as a looping reply rewrote one thread 14 times, A to B to C, and lost what it hid.
 * shortcut: records are told apart by their exact words, so a loop that rewords its quote each time gets through; match them as closestThread does if that shows up.
 */
export function withoutLoop(operations: TurnOperation[], limit: number) {
  const seen = new Set<string>();
  return operations
    .filter((operation) => {
      const key = JSON.stringify(Object.entries(operation).filter(([field]) => !NEW_VALUES.includes(field)));
      if (seen.has(key)) return false;
      seen.add(key);
      if (operation.op !== "update_plot_thread") return true;
      const { thread: old, truth: next } = operation;
      // Each link's new words are noted even when it goes, so the rest of the chain goes too. A thread's identity is its truth.
      if (next && next !== old) seen.add(`${operation.op}\n${next}`);
      return !seen.has(`${operation.op}\n${old}`);
    })
    .slice(0, limit);
}
/**
 * A reply stopped as it ran on, closed after its last whole operation, when its narration came before its operations, as the
 * runaways were models repeating operations after a whole narration. What follows them, such as scene_changed, is lost.
 * shortcut: a "}," inside an operation's text would cut there; the cut reply then fails to parse and is written again, as before.
 */
export function closedAtLastOperation(reply: string) {
  const start = reply.indexOf('"state_operations"');
  const narration = reply.indexOf('"narration"');
  if (start < 0 || narration < 0 || narration > start) return undefined;
  const whole = reply.slice(start).match(/^[\s\S]*\}(?=\s*,)/)?.[0];
  return whole ? `${reply.slice(0, start)}${whole}]}` : undefined;
}
const Want = z.object({ name: z.string(), want: z.string() });
const FinishedTurn = z.object({
  wants: z.array(Want).catch([]),
  // Whether it has words is checked once it's parsed, so a Check's result without any is told as declined.
  narration: z.string().trim().min(1),
  state_operations: z.preprocess(usableOperations, z.array(TurnOperation).default([])),
  people: z.array(Person).catch([]),
  // No longer asked for, as State Upkeep writes it (ticket 174); one a model sends anyway stands where Upkeep gives none.
  recent_summary: z.string().nullish().catch(""),
  scene_changed: z.boolean().nullish(),
  visual_description: z.string().nullish(),
  chapter_ends: z.boolean().nullish(),
  // Without this, narration beside an invalid difficulty would pass as a finished Turn and dodge the Check.
  check: z.null().optional(),
  // Checked by usableChoices, as a reply with bad Choices still holds a Turn worth keeping.
  choices: z.unknown().optional(),
});
// An action rated None or Easy needs no roll, so it reads as a finished Turn: Easy stays a choice, so those moves don't drift to
// Moderate, but rolling it spent a third of a play's Checks on trivia, and a 1 threw the PC out for sitting quietly.
const NONE = "None";
// Easy only with its narration, as one sent unnarrated, awaiting a roll, came back with none and was written again.
const unrated = (reply: unknown) => {
  const { check, narration } = (reply ?? {}) as { check?: { difficulty?: unknown }; narration?: unknown };
  const told = typeof narration === "string" && narration.trim() !== "";
  if (check?.difficulty === "Easy" && told) log.info("turn", "Check rated Easy, narrated without a roll", { difficulty: "Easy" });
  return check?.difficulty === NONE || (check?.difficulty === "Easy" && told) ? { ...(reply as object), check: null } : reply;
};
const NarratorResponse = z.preprocess(unrated, z.union([z.object({ check: CheckRequest }), FinishedTurn]));
/** The player wrote the narration of an Edit, so the reply holds only what follows from it. */
const EditedTurn = FinishedTurn.extend({ narration: z.string().nullish() });

/** A schema to send to a model. Strict schema modes refuse some keywords, so those are left to validating the reply. */
export function jsonSchemaOf(schema: z.ZodType) {
  const { $schema, ...sendable } = z.toJSONSchema(schema, {
    io: "output",
    override: ({ jsonSchema }) => {
      delete jsonSchema.minLength;
      delete jsonSchema.minItems;
      if (jsonSchema.oneOf) {
        jsonSchema.anyOf = jsonSchema.oneOf;
        delete jsonSchema.oneOf;
      }
    },
  });
  return sendable;
}

/**
 * The operations with each thread named by its truth, from the label a narrating call names it by, however a provider that
 * ignored the schema wrote it ("#2", "Thread 2:"). A reply not handed the truths (`handed`) can't amend one it never read, nor
 * write the first now of a thread whose people it can't see, so those go. A reply that quoted words is matched as before.
 */
/** The dead without those who speak on the page and didn't die in it, as one who only seemed dead was lost to the story. */
export function stillDead(narration: string, { npcs, dead }: Pick<State, "npcs" | "dead">, operations: StateOperation[]) {
  const speakers = [...narration.matchAll(/^\[([^[\]]+)\]:/gm)].map(([, speaker]) => findNamed(npcs, speaker!.trim())?.name);
  const diedNow = new Set(operations.flatMap((operation) => (operation.op === "npc_dies" ? [findNamed(npcs, operation.name)?.name] : [])));
  return dead.filter((name) => !speakers.includes(name) || diedNow.has(name));
}

// A death told, in the sentence that names someone or the next, as "He was dead" follows the one naming him.
const DYING =
  /\b(?:dies|died|dying|dead|death|killed|slain|lifeless|corpse|murdered|drowned|bled out|stopped breathing|no pulse|breathed his last|breathed her last)\b/i;
// Not a death that is only said or believed, as a man "reported dead" a month before was marked dead on meeting the PC.
const HEARSAY = /\b(?:thought|reported|believed|presumed|feared|supposed|said to be|left for|given up for|not)\s+(?:to be\s+|him\s+|her\s+)?dead\b/gi;
// Nor a sound or light dying away, or "dead" for very, as a woman was marked dead for laughter that "died away" in her sentence.
// Only at a clause's end, as "died out there on the moor" is a death, and never "dead still" or "dead weight", which can be a body.
const IDIOM =
  /\b(?:died|dies|dying)\s+(?:away|down|out|off|back)(?=\s*(?:[,.;:!?…"”]|again\b|$))|\bdead\s+(?:of\s+(?:night|winter)|silence|calm|tired|end|set|centre|center|straight|level)\b/gi;

// A death word before what it describes, "the dead beast", "Corl's murdered brother", never "a dead weight" nor "left her dead on".
const DEAD_THING =
  /\b(?:the|an?|his|her|their|its|that|this|\p{L}+['’]s)\s+(?:dead|dying|slain|murdered|drowned|lifeless|killed)\s+(?!(?:weight|still|on|in|at|by|beside|before|when|and|with|from|for|as|to|of)\b)([\p{L}-]+)/giu;
// Someone as the one who kills, the verb straight after their name, as "Tamsin, killed outright" and "Tamsin was killed" are deaths.
const doer = (form: string) =>
  new RegExp(
    `(?<![\\p{L}])${RegExp.escape(form)}(?:\\s+(?:had|has|then|\\p{L}+ly))*\\s+(?:killed|murdered|slew|shot|stabbed)\\b(?!\\s+(?:himself|herself|themselves|by|dead)\\b)`,
    "u",
  );

/**
 * The operations without each npc_dies the narration never shows, as a Narrator offered the operation marked everyone in a
 * scene dead, the PC among them, Turn after Turn. Dropped, never refused, as the reply stands either way.
 * A death the reply tells naming no one stands for the reply's only npc_dies, when its person is in view and never named or
 * heard in it, as a rider who bled out told only as "him" stayed alive in the state.
 * shortcut: an unnamed death long past ("She was dead by midnight") lets one false mark for someone in view and unnamed through; tie it to the Turn if that shows.
 */
export function deathsShown<Operation extends StateOperation>(
  operations: Operation[],
  narration: string,
  npcs: { name: string }[],
  unnamed?: { inView: string[]; pcName: string },
) {
  // Never by a speaker's label, as a man's own line about "two dead dogs" marked him dead.
  const sentences = narration
    .replace(HEARSAY, "")
    .replace(IDIOM, "")
    .replace(/^\[[^[\]]*\]:/gm, "")
    .split(/(?<=[.!?…"”])\s+|\n+/);
  let dropped = 0;
  let keptUnnamed = 0;
  // A sentence telling someone's death, by a pronoun, that names no one, the PC included. By a pronoun, as "My brother died
  // at sea" or "The camel died" is no one in view.
  const named = unnamed ? [...npcs.map(({ name }) => name), unnamed.pcName].filter(Boolean).flatMap(nameForms) : [];
  const dying = operations.flatMap((operation) => (operation.op === "npc_dies" ? [findNamed(npcs, operation.name)?.name ?? operation.name] : []));
  const unnamedDeath =
    unnamed !== undefined &&
    new Set(dying).size === 1 &&
    sentences.some(
      (sentence) =>
        DYING.test(sentence.replace(DEAD_THING, "")) &&
        /\b(?:he|she|him|her|they|them)\b/i.test(sentence) &&
        !named.some((form) => wholeWord(form, "u").test(sentence)),
    );
  const kept = operations.filter((operation) => {
    if (operation.op !== "npc_dies") return true;
    const name = findNamed(npcs, operation.name)?.name ?? operation.name;
    const forms = nameForms(name);
    const own = new Set(name.toLowerCase().match(/\p{L}+/gu) ?? []);
    const shown = sentences.some((sentence, at) => {
      if (!forms.some((form) => wholeWord(form, "u").test(sentence))) return false;
      // Not one where they are the killer, as "Tamsin killed the camel" marked Tamsin dead.
      if (forms.some((form) => doer(form).test(sentence))) return false;
      // Nor a death word for something else in their sentence, as "Tamsin stood at the dead beast's shoulder" marked her dead.
      const theirs = sentence.replace(DEAD_THING, (phrase, noun: string) => (own.has(noun.toLowerCase()) ? phrase : ""));
      return DYING.test(`${theirs} ${sentences[at + 1] ?? ""}`);
    });
    // Never named anywhere in it, a speaker's label included, as one named without a death beside the name is no death.
    const stands =
      shown ||
      (unnamedDeath &&
        !!unnamed?.inView.some((seen) => (findPerson(npcs, seen)?.name ?? seen) === name) &&
        !forms.some((form) => wholeWord(form, "u").test(narration)));
    if (shown !== stands) keptUnnamed++;
    if (!stands) dropped++;
    return stands;
  });
  return { kept, dropped, keptUnnamed };
}

export function threadsByLabel<Operation extends StateOperation>(
  operations: Operation[],
  state: Pick<State, "plotThreads" | "threadsNow">,
  handed: ReadonlySet<string>,
) {
  const truths = state.plotThreads.slice(0, MAX_PLOT_THREADS);
  const dropped = { unmatched: 0, blind: 0 };
  const kept = operations.flatMap((operation) => {
    if (operation.op !== "update_plot_thread") return [operation];
    const label = /^\W*(?:plot\s+)?(?:thread\s*)?#?\s*(\d+)\W*$/i.exec(operation.thread)?.[1];
    const truth = label ? truths[Number(label) - 1] : closestThread(truths, operation.thread);
    if (truth === undefined) dropped.unmatched++;
    else if (!handed.has(truth) && !state.threadsNow[truth]) dropped.blind++;
    else return [{ ...operation, thread: truth, ...(!handed.has(truth) && { truth: null }) }];
    return [];
  });
  return { operations: kept, dropped };
}

/** The secrets for a reply that earned them, logged by counts only. */
function handedOver(state: State, by: "check" | "edit", about?: string) {
  const secrets = secretsAbout(state, about);
  if (secrets.threads.length + secrets.hidden.length > 0)
    log.info("turn", "Secrets handed over", { by, threads: secrets.threads.length, hidden: secrets.hidden.length });
  return { prompt: handover(secrets), truths: new Set(secrets.threads.map(([, truth]) => truth)) };
}

/** What a Check rests on, for the secrets it may earn: its action and stakes, and the player's move. */
const checkAbout = ({ action, stakes }: Check, move: string) => [action, stakes ?? "", move].join("\n");

/**
 * `schema` with every thread an operation names held to the open truths, as models misquoted the long truths they were told to copy
 * and the change was lost. Only the sent schema, so a provider that ignores it still gets closestThread's match.
 */

export const threadsHeld = (schema: object, threads: string[]): object =>
  threads.length === 0
    ? schema
    : JSON.parse(JSON.stringify(schema), (key, value) => (key === "thread" && value?.type === "string" ? { ...value, enum: threads } : value));

// What the Narrator is asked for. It is flat because strict schema modes refuse a union at the root, and check
// comes first so that a streamed reply shows it is not a Check request before any narration arrives.
// Every action is rated, as a check the Narrator could leave null was left null even for a move that plainly needed one.
const ResponseShape = z.object({
  // Stakes before difficulty, as a model that went straight to a difficulty rated even a move it called unwarned Easy.
  check: z.object({
    action: CheckRequest.shape.action.describe(
      "the PC's action as the player's move has the PC say or do it, never what someone asked of the PC or where the scene is heading",
    ),
    stakes: z
      .string()
      .describe("in a few words, what could go wrong in the doing itself, not in what it leads to, and how anyone it touches would truly take it"),
    at_most: z
      .string()
      .nullable()
      .describe("in a few words, the most anyone it touches would truly give or allow, however well it goes, or null when it rests on no one"),
    // The odds beside the names, as a model that wrote stakes of real harm still chose Moderate, not knowing what it meant.
    difficulty: z
      .enum([NONE, ...CheckRequest.shape.difficulty.options])
      .describe(
        "from the stakes: None when it can't fail and nothing rides on it, Easy when it almost always works, Moderate when it usually works but might not, Hard when it usually fails or would rarely be welcomed, Very Hard when only rare luck makes it work or welcome. None and Easy are narrated at once",
      ),
  }),
  // Before the narration, as a reply is written in order: each person commits to an aim of their own before the scene is, as people
  // who were only answering the PC sat through a long talk with nothing of their own to push for. Only those who speak or act, and
  // few, as the whole list is written before the first line of story the player sees.
  wants: z
    .array(Want)
    .describe(
      "each person other than the PC who speaks or acts in this reply, at most five, and in a few words what they want right now in this scene, which the narration has them act on",
    ),
  narration: z.string().nullable(),
  state_operations: z.array(AskedOperation),
  // Described here for the same reason as chapter_ends: speakers kept going missing from it.
  people: z
    .array(Person)
    .describe(
      "everyone the narration names or has speak, other than the PC, even someone only mentioned, each with their name, and appearance empty for anyone already in the state's npcs. Someone new never gets a name, or a first name, that the PC or anyone in the state already has, as people are matched by name",
    ),
  scene_changed: z.boolean().nullable(),
  // The length beside the field too, as the Narrator writes the people's looks itself and a rule mid-prompt gets ignored.
  visual_description: z
    .string()
    .nullable()
    .describe("the picture's prompt, written as the rules say and kept within their word limit with each person's looks counted in it"),
  // Defined here, beside the field, as a rule mid-prompt is the kind Narrators ignore.
  chapter_ends: z
    .boolean()
    .nullable()
    .describe(
      "true only when a Scene has just resolved and the story is about to move to a new place, a new time, or a new stage in a Plot Thread, which suggests ending the chapter here",
    ),
});
// For the Choices, written apart from the reply in a call that sees no secret, and beside their field, as a rule mid-prompt gets ignored.
// None only gets ready, as 36% of the Choices on 288 pages arranged who stands where or put the deed off (ticket 308), but one may
// stay in the moment: with none allowed to, 44% of a player's Choices were questions, while about one in five of the moves they made
// carried on, watched or kept a thought.
export const CHOICES_RULE =
  "exactly three things the PC might say, do or think next, each one first-person sentence of at most 25 words naming the deed, thought or what is asked, not repeating the details of what the PC knows, built only on what the replies show has happened and the PC knows, naming no event, place or thing they don't show, and never stating as fact a name, amount, cause or link the PC was never given, which the PC may ask about or guess at instead, fitting what they now hold, wear and have just done, never one offering again a deed the PC has finished, though one that failed may be tried a different way, nor an ask someone refused, stopped or put off unless something new gives reason to ask again, and each taking a clearly different approach: at most one only asks a question; one, unless the moment presses the PC to act, stays in it, the PC carrying on with what they are doing, letting others act, or having a feeling or thought they keep to themselves, in a few plain words; none of the others only watches, waits, sends word, puts off or gets ready for a deed the PC could do now; and at least one moves the story on toward what comes next that the PC knows of, such as setting out, acting on a plan, facing what waits, letting the hours pass until what the PC expects, or taking up what someone offers or the PC wants. Never hint at risk, difficulty, dice or a Check";
// Once a Check is rolled, or none can be, the schema itself forbids one and asks for the story, as the prompt's "Do not request another check" was ignored three times running.
// Never with Choices, as Choices the Narrator wrote beside the secrets in its prompt named them in everyday words.
// Described, as a strict mode drops minLength and a Check's result call came back with an empty narration twice in 48 Checks.
const SCHEMAS = {
  any: jsonSchemaOf(ResponseShape),
  noCheck: jsonSchemaOf(ResponseShape.extend({ check: z.null(), narration: z.string().describe("the story's next moment, never empty") })),
  // An Edit's narration is the player's, so no one's aims are asked for a story the model doesn't write.
  edit: jsonSchemaOf(ResponseShape.omit({ wants: true }).extend({ check: z.null(), narration: z.string().describe("the story's next moment, never empty") })),
};
// The prompt's copy without its required lists and additionalProperties, 1,500 characters a Turn (ticket 174): every field is
// required and no other allowed, which the prompt says in words, for a provider that takes no schema; one that does is sent it
// whole. shortcut: drops a field named so too; none is.
const SCHEMA_TEXT = JSON.stringify(SCHEMAS.any, (key, value) => (key === "required" || key === "additionalProperties" ? undefined : value));

/**
 * A text field without JSON punctuation or invisible characters a model left at its end, such as `:null,`, `]]}` or `"],`.
 * A closing quote alone stays, as a Choice may end on speech, and one the marks took is put back when the text opened it, as is
 * a brace, as a picture's likeness sentence in braces ends its field.
 */
export function withoutJsonTail(text: string) {
  const visible = text.replace(/[​-‍⁠﻿]+$/u, "");
  const tail = visible.match(/(?::\s*null)?[\s"\]}{[,:​-‍⁠﻿]*$/u)![0];
  if (!/[\]}{[,:]/.test(tail)) return visible.trim();
  let kept = visible.slice(0, visible.length - tail.length).trim();
  if (tail.includes('"') && (kept.match(/"/g)?.length ?? 0) % 2 === 1) kept += '"';
  return tail.includes("}") && /\{[^{}]*$/.test(kept) ? `${kept}}` : kept;
}

// What the PC says or sends word of, to its clause's end: from "say", or from a "that" or colon a few words past a telling
// word, so "tell Nour that…" still names her as the one told. Not a bare "that" or colon, as "I see that Nell is pale" and
// "I grab the rope: Nell is slipping" are written as someone else, nor a dash, as models set asides between dashes. The clause
// ends as the told-the-PC check in World Moves On ends it, and before "to", "at", "with" or "while", so "say goodbye to Nell"
// names her; case-sensitive so a capital after "and" is a name, but not "I", as "and I pull Nell back" is a new clause.
const TELLING = String.raw`\b(?:[Ss]a(?:y|ys|id|ying)|[Tt]ell|[Tt]ells|[Tt]old|[Tt]elling|[Ww]ord|[Ss]wear|[Ss]wore|[Aa]nswer|[Ii]nsist|[Ee]xplain|[Pp]romise|[Aa]dmit)\b(?:\s+[^\s,:;.!?]+){0,3}?`;
const SPOKEN = new RegExp(
  String.raw`(?:\b[Ss]a(?:y|ys|id|ying)\b|(?<=${TELLING}\s+)that\b|(?<=${TELLING}\s*):).*?(?=[,:;.!?]|\s(?:to|at|with|while)\s|\s(?:and|but|then)\s+(?!(?!I\b)\p{Lu})|$)`,
  "gu",
);
/**
 * Without a Choice that names the PC, as one written as someone else, "I crouch beside Nell and tell her…", was offered to Nell
 * as her own move. The PC's name only with its capital, so a name that is also a word isn't taken for it. The rest stay, even
 * if fewer than three, as asking again costs a call for one bad Choice. The PC giving their own name, "I tell him I'm Sol", is
 * theirs, as dropping it left a bench play one Choice for three rounds. So is their name in what they say or send word of
 * ("say Qiao Yan of the copying room", "tell the Lady that Nour is here", "tell it right: Danica Zorić, the singer"), as those
 * were all 8 Turns of 3,123 kept bench Turns that offered only two Choices.
 * shortcut: a "that" after a telling word is taken as what the PC tells, so "I tell Rhea that Nell is hurt and carry her" and
 * "tell Ash what that means for Nell" are kept, and "ask whether Nour goes" is still dropped; a single-word PC name in "I'm a
 * fool, Ash, forgive me" is kept too. Parse the clause if any of these costs fair Choices or lets bad ones through.
 *
 * `others` is every other name the story knows, people's and Lore titles, taken out where a Choice holds one, as a play whose PC
 * was Qiao Yan lost 12 Choices to a Yan Ru. Only with a word beside the shared one, so "Nour" alone is still the PC.
 */
export function forThePc(choices: string[] | undefined, pcName: string, others: string[] = []) {
  if (!choices || !pcName) return choices;
  const names = [pcName, ...pcName.split(" ").filter((part) => part.length > 2 && /^\p{Lu}/u.test(part))];
  const holds = (text: string, name: string) => wholeWord(name, "u").test(text);
  const theirs = others.filter((name) => !holds(name, pcName) && !holds(pcName, name) && names.some((part) => holds(name, part)));
  // A run of capitalised words, as "Widow Yan" of the title "Widow Yan of South Market" or "Master Yan Ru" round the name "Yan Ru".
  const withoutOthers = (choice: string) =>
    choice.replace(/\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)+/gu, (run) =>
      !holds(run, pcName) && theirs.some((name) => holds(name, run) || holds(run, name)) ? "" : run,
    );
  // "I am a candidate, Meghana Kulkarni" too, by the full name only, as "I'm a fool, Nour, forgive me" calls her by her given
  // name. No other words after "I'm", as "I'm going to drag Ash out" is written as someone else.
  const apposition = "(?: (?:a|an|the) [^,.;!?]{0,30},)?";
  const ownName = (name: string) =>
    new RegExp(`(?:\\bI(?:['’]m| am)${name === pcName ? apposition : ""}|\\bme|\\bname is|\\bname['’]s|\\bit['’]s) ${RegExp.escape(name)}`, "giu");
  // Every form of their own name taken out first, full name before its parts, so "I'm Sol Varga" isn't dropped for "Varga".
  const unnamed = (choice: string) => names.reduce((text, name) => text.replace(ownName(name), ""), withoutOthers(choice)).replace(SPOKEN, "");
  const kept = choices.filter((choice) => !names.some((name) => wholeWord(name, "u").test(unnamed(choice))));
  if (kept.length < choices.length) log.info("turn", "Choices naming the PC dropped", { count: choices.length - kept.length });
  return kept.length > 0 ? kept : undefined;
}

/**
 * Three different Choices, or none if the reply hasn't that many, up to `most` for New Choices, which ask for more than three so
 * one dropped still leaves three. One-word Choices that differ only by a number at the end count as one, as a model once
 * offered "next", "next2" and "next3".
 */
export function usableChoices(choices: unknown, most = 3) {
  const parsed = z.array(z.string()).safeParse(choices);
  const sameAs = (choice: string) => (/\s/.test(choice) ? choice : choice.replace(/\d+$/, ""));
  const byKind = new Map<string, string>();
  // Within CHOICES_RULE's 25 words, as a model once wrote each Choice as the rule restated and all three numbered after it.
  const fits = (choice: string) => /\p{L}/u.test(choice) && withinLimit(choice, 25);
  for (const choice of (parsed.data ?? []).map(withoutJsonTail)) if (fits(choice) && !byKind.has(sameAs(choice))) byKind.set(sameAs(choice), choice);
  const distinct = [...byKind.values()];
  return distinct.length >= 3 ? distinct.slice(0, most) : undefined;
}
// A model that won't write a Check's result can't refuse in words when the provider holds it to the schema, so it sends
// something that isn't a story: replies came back as a lone comma, a single name and the rating written out.
const DECLINED = "a story the AI declined to write";
const RATING_TALK = /\bdifficulty"?\s*:\s*(?:none|easy|moderate|hard|very hard)\b|"difficulty"\s*:\s*"|\bwhat['’]?s at stake\s*:/i;
const declined = (narration: string) => (narration.match(/\p{L}+/gu)?.length ?? 0) < 2 || RATING_TALK.test(narration);
// Words, not just punctuation, as a reply once came back as a lone comma.
const NO_WORDS = "a story with no words";
const hasWords = (narration: string) => /\p{L}{2}/u.test(narration);
// A reply once came back as "offer seen" and passed every check. The shortest real replies on the bench run past 80 words, and a
// short one that ends a sentence can still be a beat of story, so only a few words that end none are taken for a fragment.
// shortcut: by length and a closing mark; a fragment that ends in a full stop gets through, so add a word floor alone if one does.
const FRAGMENT = "a fragment far too short to be a reply";
const isFragment = (narration: string) => countWords(narration) < 15 && !/[.!?…]["”’)]?\s*$/u.test(narration);
// A result reply once came back as one line about the Turn awaiting its roll, shown as the story.
// Prose speaks of dice and turns too, as at a game, so only a short reply naming two of these, one of them the app's own
// reply, check or result, is taken for such a note.
const NOTE_ABOUT_TURN = "a note about the Turn instead of story";
const isNoteAboutTurn = (narration: string) => {
  const named = new Set(narration.toLowerCase().match(/\b(?:turn|reply|check|dice|roll|rolled|result)\b/g));
  return countWords(narration) < 30 && named.size >= 2 && ["reply", "check", "result"].some((word) => named.has(word));
};
// A reply once left a bare "state_operations:[]" line in its narration, which was saved as the story. The fields come after the
// narration, so such a line starts a tail that isn't story, and the narration ends before it. A line that starts with a field
// whose name no prose has, as "state_operations has more ops" did, needs no colon, nor a word's end, as one ran on into
// "state_operationsotechnologies_dne:[],".
// With what some models still send.
// Wants comes before the narration, so only its quoted form is taken for a field's tail, never a story line opening "wants:".
const FIELDS = [...Object.keys(ResponseShape.shape).filter((field) => field !== "wants"), "choices", "summary", "recent_summary"];
// A line that is only a field's name at any depth, as an opening once began on ">date" and ended on "date", a set_time field,
// then two notes and a lone "{". Lowercase as sent, so a story line of one capitalised word stands, and only as the reply's last
// line or before at most three short lines and a lone brace, so a lone "now" with story after it stands.
const keysOf = (schema: unknown): string[] =>
  typeof schema !== "object" || schema === null
    ? []
    : Object.entries(schema).flatMap(([key, value]) => [
        ...(key === "properties" && value && typeof value === "object" ? Object.keys(value) : []),
        ...keysOf(value),
      ]);
// With the operations' fields no longer asked for, such as an item's slot, which a model may still send.
const NAMES = [...new Set([...keysOf(SCHEMAS.any), ...keysOf(jsonSchemaOf(z.array(TurnOperation))), ...FIELDS])].filter((name) => name !== "wants");
const NAME_LINE = String.raw`[ \t]*>?[ \t]*"?(?:${NAMES.join("|")})"?:?[ \t]*(?=\r?\n|$)`;
const NAME_TAIL = new RegExp(String.raw`^${NAME_LINE}(?:(?:\s*\n[^\n]{1,60}){0,3}\s*\n[ \t]*[{}])?\s*(?![\s\S])`, "m");
const OPENING_NAME = new RegExp(String.raw`^\s*${NAME_LINE}\s*`);
// A field's name in brackets alone on the reply's first line, as "[check]" once opened a narration, goes with no tail, as no
// story opens so. Only the schema's names, so a sound such as "[silence]" stands.
const OPENING_TAG = new RegExp(String.raw`^\s*\[(?:${NAMES.join("|")})\][ \t]*(?:\r?\n|$)\s*`);
const FIELD_LINE = new RegExp(
  String.raw`^\s*(?:"wants"\s*:|"?(?:(?:${FIELDS.join("|")})"?\s*:|(?:${FIELDS.filter((field) => field.includes("_")).join("|")})))`,
  "m",
);
// A reply also once ended its narration with its JSON's closing brace and a tool-call tag, as "}</arg_value>", and once on an
// opening brace alone on its line.
const JSON_TAIL = /\s*(?:\}|\n[ \t]*\{)?(?:\s*<\/\w+>)*\s*$/;
// And once on a speaker tag with no words, which the tidying of marks keeps at the very end, as a tag still streaming.
const DANGLING_TAG = /\s*\n[ \t]*\[[^[\]\n]+\]:[ \t]*$/;
const withoutFields = (reply: string) => {
  const tail = reply.search(NAME_TAIL);
  // Its opening name goes only with such a tail, as a story may open on a lowercase word.
  const narration = (tail < 0 ? reply : reply.slice(0, tail).replace(OPENING_NAME, "")).replace(OPENING_TAG, "");
  const at = narration.search(FIELD_LINE);
  const story = at < 0 ? narration : narration.slice(0, at);
  // Whole JSON is left for isJsonObject to refuse.
  return story.trimStart().startsWith("{") ? story.trimEnd() : story.replace(JSON_TAIL, "").replace(DANGLING_TAG, "");
};
// A model once put its Check request in narration, which was saved as the story.
const JSON_NARRATION = "JSON for narration";
// And after a Check's rating, the rest of the rating or of a field, from the comma or colon after it, whatever value follows,
// as no story starts on either. A brace needs a field after it, as a story may open on a quoted word and a colon.
const JSON_START = /^\s*(?:[,:]|\{[\s,:{]*"[a-z_]+"\s*:)/;
const isJsonObject = (narration: string) => {
  const text = narration.trim();
  if (JSON_START.test(text)) return true;
  if (!text.startsWith("{")) return false;
  try {
    return typeof JSON.parse(text) === "object";
  } catch {
    return false;
  }
};

// The check a reply opens with: null, or the rating's flat object of strings, or null for at_most. One pattern, so streaming and the early stop agree.
// shortcut: a reply in another key order or after prose shows no narration until the Turn is done, loosen this only if real models do that often.
const OPENING_CHECK = String.raw`^\s*(?:\x60\x60\x60(?:json)?\s*)?\{\s*"check"\s*:\s*(null|\{(?:\s*"[a-z_]+"\s*:\s*(?:null|"(?:[^"\\]|\\.)*")\s*,?)*\s*\})`;
const CHECK_START = new RegExp(OPENING_CHECK);

/** Where the JSON value at `from` ends, by its brackets outside strings, or -1 while it is unfinished. */
function valueEnd(text: string, from: number) {
  const scalar = text.slice(from).match(/^(?:null|true|false|-?\d[\d.eE+-]*|"(?:[^"\\]|\\.)*")/);
  if (scalar) return from + scalar[0].length;
  let depth = 0;
  let quoted = false;
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char === "\\") at++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "[" || char === "{") depth++;
    else if ((char === "]" || char === "}") && --depth === 0) return at + 1;
  }
  return -1;
}

/**
 * Where a visible reply's narration text starts, past its check and any wants, whatever they hold, as they come between the two;
 * -1 while it hasn't come.
 */
function narrationStart(reply: string) {
  const check = reply.match(CHECK_START);
  if (!check) return -1;
  let at = check[0].length;
  const wants = reply.slice(at).match(/^\s*,\s*"wants"\s*:\s*/);
  if (wants) {
    at = valueEnd(reply, at + wants[0].length);
    if (at < 0) return -1;
  }
  const narration = reply.slice(at).match(/^\s*,\s*"narration"\s*:\s*"/);
  return narration ? at + narration[0].length : -1;
}
// biome-ignore lint/suspicious/noControlCharactersInRegex: JSON strings may not hold raw control characters, so this matches what they can.
const COMPLETE_JSON_CHARACTERS = /^(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*/;

// A model's thoughts can hold stray JSON, or a draft that differs from its reply. A chat template may supply the
// opening tag, and a reply can be cut off before the closing one.
export const withoutThinking = (reply: string) => reply.replace(/^[\s\S]*<\/think>/, "").replace(/<think>[\s\S]*$/, "");

/** The check a visible reply opens with, once it's complete: null, or the rating as sent. Undefined until then. */
function openingCheck(reply: string): unknown {
  const found = reply.match(CHECK_START)?.[1];
  if (!found) return undefined;
  try {
    return JSON.parse(found);
  } catch {
    return undefined;
  }
}

const isNone = (opened: unknown) => opened === null || [NONE, "Easy"].includes((opened as { difficulty?: unknown }).difficulty as string);

/** The narration in a visible reply whose check is known to be None or null. */
function narrationSoFar(reply: string) {
  const start = narrationStart(reply);
  if (start < 0) return "";
  return JSON.parse(`"${reply.slice(start).match(COMPLETE_JSON_CHARACTERS)![0]}"`) as string;
}

// The first try plus two automatic retries.
const MAX_ATTEMPTS = 3;

type Narrated = {
  /** For the Server Log. */
  kind: "turn" | "opening" | "rewrite" | "regenerate" | "edit";
  prompt: Prompt;
  /** The text a failure hands back to the player. */
  input: string;
  /** The player's move the reply answers, whose own quoted words the PC may say. */
  move?: string;
  refusal: string;
  pcName: string;
  /** The PC's looks as the story began, which pcAppearance in the state replaces once set. */
  pcTraits: string;
  /** The PC as the player made them and the story's theme, for the Choices. */
  about?: ReturnType<typeof aboutPc>;
  /** The state the reply starts from. */
  before: State;
  /** Left out when there's no reviewer to keep the state, as in a test's script. */
  upkeep?: Upkeep;
  /** Whether the Choices are written, which every Turn does in the app. */
  offerChoices?: boolean;
  /** The story before this reply. */
  messages?: Message[];
  /** All the player has read so far, the Starting Hook and the Messages, so a Choice is never built on what the PC hasn't. Built only when asked, as a long story's is large. */
  seen?: () => string;
  /** For the opening, the Important Characters its Starting Hook names. One it leaves out is only logged, as they may arrive later. */
  hookPeople?: string[];
  /** The Save's Important Characters' names, who join the state when named, with looks or not. */
  cast?: string[];
  /** The player's own words for an Edit, which stand in for whatever narration the reply holds. */
  narration?: string;
  /** The Scene Memory this Turn adds, if one is due and came back, and an older memory's gist, if one is due and came back. */
  memory: Promise<Remembered>;
  /** The place the PC has been in for many replies, if they have stayed in one. */
  settledIn?: string;
  /** Whether the open Chapter is long enough that a new Scene suggests ending it, as most Narrators never end one in a story that stays in one place. */
  longChapter?: boolean;
  /**
   * What State Upkeep reads in place of the narration and the story before it: an Edit's added words after the response they add
   * to, as Upkeep handed the whole response again put back things the PC had already given away.
   */
  upkeepReads?: { narration: string; messages: Message[] };
  /** The player's moves before this one, which no Choice offers again. */
  recentMoves?: string[];
  /** The hidden plan the reply was asked to bring on, which goes once it has. */
  due?: string;
  /** Whether a Turn before this one was offered this plan, as only then can play have passed it by. */
  wasOffered: (plan: string) => boolean;
  /** Whether a due plan was kept from this Turn, as another came on just before it. */
  plansRested: boolean;
  /** Left out when no new roll is allowed, which makes a Check request an invalid reply. */
  rollCheck?: (request: z.infer<typeof CheckRequest>) => Check;
  commit: (narration: string, check: Check | undefined, advance: (state: State) => State, choices: string[] | undefined) => Reply[];
  /** Runs once the Turn is committed, so image work is never part of its transaction. */
  committed: (messageId: number, scene: Scene) => void;
  /** Takes what an Upkeep that outlasts the Turn finds, once the Turn is saved. */
  late: LateUpkeep;
  /** Tallies a committed player's Turn for the Narrator report. */
  counted?: (turn: NarratorTurn) => void;
  times: FollowUpTimes;
};

type LateUpkeep = {
  /** Keeps the Upkeep to be stopped by the next move. */
  keep: (stop: AbortController, work: Promise<unknown>) => void;
  /** Writes it to the saved reply, if the story still stands there. */
  land: (messageId: number, text: string, advance: (state: State) => State, operations: number) => void;
};

/** Lands what State Upkeep found after its Turn was saved, with the portraits the new looks ask for. */
const lateUpkeep = (saves: SaveStore, images: ImagePipeline, id: string): LateUpkeep => ({
  keep: (stop, work) => keepLateUpkeep(id, stop, work),
  land(messageId, text, advance, operations) {
    const before = saves.latestState(id);
    if (!saves.amendTurn(id, messageId, text, advance)) return log.info("turn", "Late Upkeep not kept", { save: id, message: messageId, reason: MOVED_ON });
    log.info("turn", "Late Upkeep kept", { save: id, message: messageId, operations });
    const after = saves.latestState(id);
    images.sceneChanged(id, messageId, {
      // Never the scene's picture, which was asked for or left out as the Turn was saved.
      changed: false,
      moved: false,
      description: "",
      location: after.scene.location,
      npcs: after.npcs,
      inView: after.scene.visibleCast,
      wearing: after.inventory.wearing,
      portraits: portraitsDue(before, after),
      restyled: restyledBy(before, after),
    });
  },
});

/** The prompt for a Turn's reply, and the Scene Memory due alongside it. Settings are read once, so the whole prompt comes from one copy. */
function turnPrompt(
  saves: SaveStore,
  settings: SettingsStore,
  id: string,
  signal: AbortSignal,
  textProvider: TextProvider,
  {
    state,
    messages,
    input,
    directions,
    journalEdits,
    picture,
    written = false,
    moment,
  }: Pick<Parameters<typeof assembleTurn>[0], "state" | "messages" | "input" | "directions" | "journalEdits"> & {
    moment?: Moment;
    picture: boolean;
    /** Whether the player has written the reply, which nothing can be brought on in. */
    written?: boolean;
  },
) {
  const current = settings.read();
  const signs = worldSigns(journalEdits ?? []).length;
  if (signs > 0) log.info("turn", "World Change sign sent", { save: id, signs });
  const memoryStart = saves.memoryStart(id);
  const save = saves.read(id);
  // Found for a reply the player writes too, as one that still tells the deed has played it.
  const due =
    input === OPENING_INPUT ? undefined : duePlan(id, state, save.pc.name, replyBefore(messages), storyPace(saves, id, messages, clockOf(state.storyTime)));
  const coming = due && comingDoer(state, save.pc.name ?? "", due);
  if (due && !written)
    log.info("world", "Due plan offered", {
      save: id,
      thread: state.plotThreads.findIndex((truth) => state.threadsPlan[truth] === due),
      ...(coming && { doerAway: true }),
    });
  const pageRead = !written && readsPage(input, messages.findLast(({ role }) => role === "narrator")?.text ?? "");
  if (pageRead) log.info("turn", "Page read", { save: id });
  const { prompt, shown } = assembleTurn({
    save: withArtStyleFor(save, current),
    state,
    messages,
    memoryStart,
    windowMessages: current.textRecentMessages,
    modelInstructions: current.modelInstructions,
    imageInstructions: current.imageInstructions,
    directions,
    journalEdits,
    duePlan: written ? undefined : due,
    comingDoer: coming,
    pageRead,
    // A plan that comes due, or something the PC reads, needs the room it needs, whatever the move.
    moment: due || pageRead ? undefined : moment,
    memoryTimes: saves.storyTimesAt(
      id,
      state.sceneMemories.map(({ firstMessage }) => firstMessage),
    ),
    input,
    responseSchema: SCHEMA_TEXT,
    promptStyle: picture ? promptStyle(current) : null,
    scenePeople: current.scenePeople,
    // Only the window's are read, and it starts after the latest Scene Memory, if any.
    shownBefore: saves.shown(id, state.sceneMemories.at(-1)?.lastMessage ?? 0),
  });
  // Tokens by part, counts only, so a long story's log shows which part of the prompt grew.
  log.info("turn", "Prompt size", () => {
    const tokens = (items: unknown) => estimateTokens(JSON.stringify(items));
    const [front, ...rest] = prompt;
    return {
      save: id,
      total: tokens(prompt.map(({ content }) => content)),
      // The cached front: the rules and Scene Memories. The Plot Threads went to the late block in 0.8.3 (ticket 131), so an older log's front holds them, and the agency, knowledge and prose rules came to it from the tail in 0.8.4 (ticket 148).
      front: tokens(front?.content),
      // Whether earlier lines were sent for how anyone in view talks, as only long stories have them.
      voices: rest.some(({ role, content }) => role === "system" && content.includes('"how_they_speak"')),
      recent: tokens(rest.filter(({ role }) => role !== "system").map(({ content }) => content)),
      // The fresh tail alone: the segment's notes are system messages too, and come under segment.
      latest: tokens(prompt.at(-2)?.content),
      // What is sent: the Scene Memories that go whole, and the gists that stand in for the oldest.
      sceneMemories: tokens(
        memoriesSent(state.sceneMemories)
          .filter(({ gisted }) => !gisted)
          .map(({ text }) => text),
      ),
      gists: tokens(
        memoriesSent(state.sceneMemories)
          .filter(({ gisted }) => gisted)
          .map(({ text }) => text),
      ),
      plotThreads: tokens([state.plotThreads, state.threadsNow, state.threadsPlan]),
      npcs: tokens(state.npcs),
      npcKnows: tokens(state.npcKnows),
      known: tokens(state.pcKnown),
      looseEnds: tokens(state.looseEnds),
      // The whole World Bible, then what the segment's notes hold of it, which is what costs (ticket 173).
      lore: tokens(state.worldBible),
      loreSent: tokens(
        rest.filter(({ role }) => role === "system").flatMap(({ content }) => content.split("\n").filter((line) => line.startsWith("Lore Entries:"))),
      ),
      notes: tokens(
        rest
          .slice(0, -2)
          .filter(({ role }) => role === "system")
          .map(({ content }) => content),
      ),
      // The part a provider's cache can keep from the last Turn: the front and the Messages with what earlier Turns added to them.
      segment: tokens(prompt.slice(0, prompt.length - 2).map(({ content }) => content)),
      // What this Turn added to a segment it carries on, or the whole view when it starts one (newSegment).
      added: tokens(shown.parts),
      newSegment: !!shown.full,
    };
  });
  return {
    prompt,
    shown,
    due,
    memory: rememberWith(
      nextMemory(textProvider, messages, state.sceneMemories, memoryStart, current.textRecentMessages, signal),
      nextGist(textProvider, id, messages, state.sceneMemories, saves.latestState(id).sceneMemories, signal),
    ),
    settledIn: settledIn(saves, id, messages),
    longChapter: openChapter(state, messages) >= LONG_CHAPTER_MESSAGES,
    // The player's moves before this one, so the Choices are ones this PC would make, and offer none again, as the same safe beat was
    // offered three times in nine rounds.
    recentMoves: messages
      .filter(({ role, text }) => role === "player" && text !== OPENING_INPUT)
      .slice(-RECENT_MOVES)
      .map((message) => plainMessage(message).text),
  };
}

// Messages in the open Chapter from which a new Scene suggests ending it: about 40 Turns, within the 50 to 120 Messages an
// adventure's Narrator ended its Chapters at, so it rarely comes before the Narrator's own.
const LONG_CHAPTER_MESSAGES = 80;

/** The Messages in the open Chapter: none when one was closed after the latest, which the next Turn's Messages follow. */
function openChapter({ chapters }: Pick<State, "chapters">, messages: Pick<Message, "id">[]) {
  const last = chapters.at(-1);
  if (last?.lastMessage === null) return 0;
  return messages.filter(({ id }) => id > (last?.lastMessage ?? 0)).length;
}

// Replies in one place after which the Choices are asked for one that moves on. By place and not by the clock, as an hour in
// six replies was every long talk, half of all Turns, and the longer a play stayed in one place the fewer Choices left it.
const SETTLED_REPLIES = 8;
// The most story hours that may have passed since a plan's hour for it to wait as its doer comes into view, past which a skip passed it.
const PUT_OFF_HOURS = 0.5;
// Enough to show how the player plays the PC. The Choices are told to repeat none of the last four alone, as a habit may come back.
const RECENT_MOVES = 20;
const samePlace = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
/**
 * The place every one of the last replies was in, undefined when the PC has moved or the story is short.
 * shortcut: by the place's exact words, so one named another way counts as a move and only asks for less; compare the words if
 * long stays are missed.
 */
function settledIn(saves: SaveStore, id: string, messages: Message[]) {
  const recent = messages.filter(({ role }) => role === "narrator").slice(-SETTLED_REPLIES);
  if (recent.length < SETTLED_REPLIES) return undefined;
  const [place, ...others] = saves.placesBetween(id, recent[0]!.id, recent.at(-1)!.id);
  return place && others.every((other) => samePlace(other, place)) ? place : undefined;
}

/** Every name the story knows, for `forThePc` to tell someone who shares the PC's from the PC. */
const knownNames = ({ npcs, pcKnown, worldBible }: State) => [...npcs.map(({ name }) => name), ...pcKnown.npcs, ...worldBible.map(({ title }) => title)];

const lastNarration = (messages: Message[]) => messages.findLast(({ role }) => role === "narrator")?.text ?? "";

// Older ones are let go, as catching up on many would run out of time in its turn.
const MOST_MISSED = 3;
/** The latest replies State Upkeep never recorded, oldest first, each with the move it answered, and the last reply before them. */
export function unrecorded(messages: Message[], count: number) {
  const missed: { player_move: string; reply: string }[] = [];
  let rest = messages;
  while (missed.length < Math.min(count, MOST_MISSED)) {
    const at = rest.findLastIndex(({ role }) => role === "narrator");
    if (at < 0) break;
    const move = rest[at - 1];
    missed.unshift({ player_move: move?.role === "player" ? plainMessage(move).text : "", reply: rest[at]!.text });
    rest = rest.slice(0, at);
  }
  return { missed, recorded: lastNarration(rest) };
}

/**
 * Waits for the Save's move of the world still running, if any, so what follows reads the world as moved: a World Change read
 * alongside one rewrote a thread the move had just rewritten, which came out twice. Stop ends the wait, as a move can run two minutes.
 */
export async function worldMoved(id: string, signal: AbortSignal) {
  const move = moving.get(id);
  signal.throwIfAborted();
  if (!move) return;
  log.info("world", "Waiting for the world to move on");
  await Promise.race([move, new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
  signal.throwIfAborted();
}

/** Stops the Save's move of the world still running, as it could only fail once its reply is reverted, and the next Turn would wait for it. */
export function stopMoves(id: string) {
  stopLateUpkeep(id);
  forgetUnread(id);
  stopFactsCheck(id);
  const mover = movers.get(id);
  if (!mover) return;
  mover.abort();
  // Not waited for even while it stops, as it can write nothing: what it was made from is gone.
  moving.delete(id);
  // Taken as made when it began, so the next Turn makes it instead.
  moveSoon(id);
  log.info("world", "World Moves On stopped", { save: id, reason: "reverted" });
}

/**
 * Runs `work` after the Save's moves of the world, and holds the next Turn until it's done, as World Moves On does. Never
 * throws, as nothing awaits it but that Turn.
 */
export function afterMoves(id: string, work: () => Promise<void>) {
  const move: Promise<void> = (moving.get(id) ?? Promise.resolve())
    .then(work)
    .catch((error) => log.error("world", "Work after World Moves On failed", { save: id, ...errorType(error) }))
    .finally(() => moving.get(id) === move && moving.delete(id));
  moving.set(id, move);
  return move;
}

/** Logs once a committed reply's pictures and any World Moves On are done, with each follow-up's time. Never throws, as the Turn is saved. */
function followedUp(id: string, kind: string, images: ImagePipeline, times: FollowUpTimes) {
  const from = Date.now();
  const since = () => Date.now() - from;
  const took = (work: Promise<unknown>) => work.then(since, since);
  const move = moving.get(id);
  // shortcut: waits for every picture the Save has queued, a later Turn's too if the player moves on first; time per Turn if that muddles the log.
  void Promise.all([took(Promise.resolve().then(() => images.drawn(id))), move && took(move)]).then(([pictures, worldMoved]) =>
    log.info("turn", "Follow-ups done", { save: id, kind, ms: Date.now() - times.started, upkeep: times.upkeep, choices: times.choices, pictures, worldMoved }),
  );
}

/** What a World Change needs: the Narrator, the reviewer and the pictures a change can restyle. */
type WorldContext = {
  textProvider: TextProvider;
  settings: SettingsStore;
  images: ImagePipeline;
  reviewProvider?: TextProvider;
  /** Whether each Turn writes Choices: on in the app and the bench, off in tests, whose scripted Narrator would answer them. */
  offerChoices?: boolean;
};

/**
 * Brings the hidden world in line with the player's Journal edits in a call of its own, as a Turn busy writing the
 * story can skip state changes. `stateOf` reads the state the reply starts from, and a stale request throws there,
 * before any call. Any other failure only skips it, as the reply is still told of the edits.
 */
async function settleJournal(saves: SaveStore, context: WorldContext, id: string, signal: AbortSignal, stateOf: () => State) {
  // First, as every new reply comes through here, and reads the state as it now stands.
  stopLateUpkeep(id);
  await worldMoved(id, signal);
  const change = journalChange(saves.pendingEdits(id));
  if (!change) return;
  stateOf();
  try {
    await applyWorldChange(context, saves, context.images, id, change, signal, { mayKeep: true, stateOf, settles: true });
  } catch (error) {
    if (signal.aborted) throw error;
    log.warning("world", "Journal edits weren't settled before the Turn", errorType(error));
  }
}

/**
 * Brings the hidden world in line with a Rewrite's direction before the replacement is written, as a plan the direction rules out
 * came back on the next Turn: a Turn can't change plans, only World Moves On and a World Change do. Only where there is a plan,
 * as the Turn's own operations reach the rest. Any failure only skips it, as the replacement still carries the direction.
 * Returns the edits it made, which a replacement that never commits takes back, so the old response isn't played on a changed world.
 */
async function directWorld(saves: SaveStore, context: WorldContext, id: string, messageId: number, feedback: string, signal: AbortSignal) {
  const stateOf = () => saves.turnToReplace(id, messageId, true).state;
  if (Object.keys(stateOf().threadsPlan).length === 0) return [];
  const before = saves.pendingEdits(id).length;
  // The rejected response too, as a direction such as "don't have her betray him" names no one.
  const rejected = saves.turnToReplace(id, messageId, true).narration;
  const change = `The player rejected the latest response, given here as JSON: ${JSON.stringify(rejected)}. They gave this out-of-character direction for the one replacing it: ${JSON.stringify(feedback)}. Change the hidden world only where it rules something out or asks for something new, above all a thread's plan it no longer wants, which would otherwise still come about. If it only asks how the response is written, leave every list empty and every other field null.`;
  try {
    await applyWorldChange(context, saves, context.images, id, change, signal, { mayKeep: true, stateOf, settles: true });
    log.info("world", "Rewrite direction applied to the world", { save: id });
  } catch (error) {
    if (signal.aborted) {
      saves.takeBackEdits(id, saves.pendingEdits(id).slice(before));
      throw error;
    }
    log.warning("world", "Rewrite direction wasn't applied to the world", errorType(error));
  }
  return saves.pendingEdits(id).slice(before);
}

export async function playTurn(
  saves: SaveStore,
  {
    textProvider,
    dice,
    nearMissMargin,
    settings,
    images,
    usage,
    reviewProvider,
    moveWorld,
    offerChoices,
  }: {
    textProvider: TextProvider;
    dice: Dice;
    nearMissMargin: number;
    settings: SettingsStore;
    images: ImagePipeline;
    usage?: UsageStore;
    reviewProvider?: TextProvider;
    /** Whether the world moves on at natural pauses. See `moveWorldOn`. */
    moveWorld?: boolean;
    offerChoices?: boolean;
  },
  id: string,
  input: string,
  signal: AbortSignal,
  emit: TurnEvents = () => {},
  mayCheck = true,
) {
  const times = { started: Date.now() };
  const size = () => momentOf(reviewProvider && { provider: reviewProvider, settings }, id, saves.messages(id), input, signal);
  // Before the world settles, as the player waits for both. After it on a local server, as the two would share its one graphics card: in a
  // 60-round play, 14 of 61 moves ran out of time beside World Moves On, which the Turn waits for anyway.
  const sizing = patience(reviewerSettings(settings)) > 1 ? undefined : size();
  await settleJournal(saves, { textProvider, settings, images, reviewProvider }, id, signal, () => saves.latestState(id));
  const moment = await (sizing ?? size());
  const basedOn = saves.latestMessageId(id);
  const state = saves.latestState(id);
  const messages = saves.messages(id);
  const { prompt, shown, due, memory, settledIn, longChapter, recentMoves } = turnPrompt(saves, settings, id, signal, textProvider, {
    state,
    messages,
    input,
    directions: saves.directions(id, basedOn),
    journalEdits: saves.pendingEdits(id),
    picture: images.ready(),
    moment,
  });
  const kind = input === OPENING_INPUT ? "opening" : "turn";
  // Read before the call, as it's the model asked. shortcut: a Rewrite, Regenerate, Edit or Revert keeps the first reply's counts (a Revert restarts the counts since), recount them if the report needs to match the story exactly.
  const model = modelName(settings.read());
  const played = await narrate(textProvider, signal, emit, {
    kind,
    prompt,
    input,
    move: kind === "turn" ? input : undefined,
    refusal: "The Narrator refused this message. Edit it and try again.",
    pcName: saves.read(id).pc.name,
    pcTraits: saves.read(id).pc.physicalTraits ?? "",
    cast: (saves.read(id).importantCharacters ?? []).map(({ name }) => name),
    about: aboutPc(saves.read(id)),
    before: state,
    upkeep: reviewProvider && { provider: reviewProvider, settings, input, held: ownLines([...saves.playersEdits(id), ...saves.pendingEdits(id)]) },
    offerChoices,
    messages,
    seen: () => [saves.read(id).startingHook ?? "", ...messages.map(({ text }) => text)].join("\n"),
    hookPeople:
      kind === "opening"
        ? ((save) => (save.importantCharacters ?? []).map(({ name }) => name).filter((name) => peopleLeftOut(save.startingHook ?? "", [name]).length === 0))(
            saves.read(id),
          )
        : [],
    memory,
    due,
    wasOffered: (plan) => offeredEarlier(id, plan, replyBefore(messages)),
    plansRested: plansRest(id, replyBefore(messages), storyPace(saves, id, messages, clockOf(state.storyTime))),
    settledIn,
    longChapter,
    recentMoves,
    // The PC attempts nothing in a Continue, so there is nothing to roll for.
    rollCheck: mayCheck && !isContinueInput(input) ? (request) => resolveCheck(request, dice, nearMissMargin) : undefined,
    commit: (narration, check, advance, choices) => saves.commitTurn(id, basedOn, input, narration, check, advance, choices, shown),
    committed: (messageId, scene) => images.sceneChanged(id, messageId, scene),
    late: lateUpkeep(saves, images, id),
    // Only what the player did counts, so not the opening or a Continue, which have nothing to check.
    counted: kind === "turn" && !isContinueInput(input) ? (turn) => usage?.turn(id, model, turn) : undefined,
    times,
  });
  // Only now, as a Turn that failed or was stopped brought nothing on.
  if (due) planOffered(id, due, replyBefore(messages));
  // Here, with this Turn committed and no other able to run, the known facts a check found since.
  landFacts(saves, id);
  const replies = narratorReplies(messages) + 1;
  const summarise = moveWorld && reviewProvider && summaryDue(saves.latestState(id), replies - 1) ? reviewProvider : undefined;
  if (moveWorld && kind === "turn" && moveDue(id, state, saves.latestState(id), replies)) {
    // Not awaited, as it runs while the player reads; its own signal, as the Turn's request has ended.
    // Lore and the folds beside the move, by the Scribe, as Upkeep is, so the next Turn waits on them all at most one MOVE_LIMIT, never one after the other.
    const mover = new AbortController();
    movers.set(id, mover);
    // As long as the slower of the two needs, as they share it.
    const slower = Math.max(patience(settings), patience(reviewerSettings(settings)));
    const limit = AbortSignal.any([mover.signal, AbortSignal.timeout(MOVE_LIMIT.ms * slower)]);
    // Settled both, as a move that threw let the next Turn start while the Lore was still being written, which then came too late.
    const move = Promise.allSettled([
      moveWorldOn(textProvider, settings, saves, id, limit, Object.values(state.threadsNow)),
      reviewProvider && growLore(reviewProvider, saves, id, limit),
      reviewProvider && foldKnows(reviewProvider, saves, id, limit),
      reviewProvider && closeLooseEnds(reviewProvider, saves, id, limit),
    ])
      .then(() => undefined)
      .finally(() => movers.get(id) === mover && movers.delete(id))
      // Only its own, as work queued after it, such as World Changes made again after a Revert, must still be waited for.
      .finally(() => moving.get(id) === move && moving.delete(id));
    moving.set(id, move);
    // Apart from the move, as nothing waits for it, and it thought on past the move's limit.
    if (reviewProvider) dropOutdatedFacts(reviewProvider, saves, id);
  }
  // Never waited for, as it lands whenever it comes, and a slow Scribe held the player.
  if (summarise) void keepSummary({ provider: summarise, narrator: textProvider, settings }, saves, id);
  followedUp(id, kind, images, times);
  return played;
}

/** The Narrator's first Message, which the player has done nothing to earn a Check in. A story already open is stale. */
export function playOpening(saves: SaveStore, engine: Parameters<typeof playTurn>[1], id: string, signal: AbortSignal, emit?: TurnEvents) {
  if (saves.latestMessageId(id) !== 0) throw new StaleTurn();
  return playTurn(saves, engine, id, OPENING_INPUT, signal, emit, false);
}

/**
 * Rewrite, when there is `feedback`, or Regenerate. The move is rated afresh, as a new Turn's is, and a Check it asks for is
 * rolled again: the stored one may have rated a misread move, and a story, not a game, lets the player try for another result.
 */
export async function replaceResponse(
  saves: SaveStore,
  { textProvider, settings, images, reviewProvider, offerChoices, dice, nearMissMargin }: WorldContext & { dice: Dice; nearMissMargin: number },
  id: string,
  messageId: number,
  feedback: string | undefined,
  signal: AbortSignal,
  emit: TurnEvents = () => {},
) {
  const times = { started: Date.now() };
  await settleJournal(saves, { textProvider, settings, images, reviewProvider }, id, signal, () => saves.turnToReplace(id, messageId, true).state);
  const directed = feedback === undefined ? [] : await directWorld(saves, { textProvider, settings, images, reviewProvider }, id, messageId, feedback, signal);
  const { input, narration, check, state, messages, sceneImage, journalEdits, movesDropped } = saves.turnToReplace(id, messageId, true);
  const taken = saves.latestState(id);
  // The old picture goes with its response, so the new one always gets its own, whatever the Narrator decides.
  const hadPicture = !!sceneImage || images.sceneDrawing(id, messageId);
  const { prompt, shown, due, memory, settledIn, longChapter, recentMoves } = turnPrompt(saves, settings, id, signal, textProvider, {
    state,
    messages,
    input,
    // The response being replaced keeps its own, which a Regenerate carries over.
    directions: saves.directions(id, messageId),
    journalEdits,
    picture: images.ready(),
    // Not in a Rewrite, whose direction may ask for more or less.
    moment: feedback === undefined ? await momentOf(reviewProvider && { provider: reviewProvider, settings }, id, messages, input, signal) : undefined,
  });
  const kind = feedback === undefined ? "regenerate" : "rewrite";
  // As in playTurn: nothing is attempted in the opening or a Continue.
  const mayRate = input !== OPENING_INPUT && !isContinueInput(input);
  // A replacement refused, stopped or failed leaves the old response, so the world its direction changed goes back too.
  const replaced = await narrate(textProvider, signal, emit, {
    kind,
    prompt: [...prompt, ...replacementInstruction(feedback === undefined ? undefined : { narration, feedback }, hadPicture && images.ready(), mayRate)],
    input: feedback ?? "",
    move: input,
    refusal: "The Narrator refused this, so the response stays as it was.",
    pcName: saves.read(id).pc.name,
    pcTraits: saves.read(id).pc.physicalTraits ?? "",
    cast: (saves.read(id).importantCharacters ?? []).map(({ name }) => name),
    about: aboutPc(saves.read(id)),
    before: state,
    upkeep: reviewProvider && { provider: reviewProvider, settings, input, held: ownLines([...saves.playersEdits(id), ...journalEdits]) },
    offerChoices,
    messages,
    seen: () => [saves.read(id).startingHook ?? "", ...messages.map(({ text }) => text)].join("\n"),
    memory,
    due,
    wasOffered: (plan) => offeredEarlier(id, plan, replyBefore(messages)),
    plansRested: plansRest(id, replyBefore(messages), storyPace(saves, id, messages, clockOf(state.storyTime))),
    settledIn,
    longChapter,
    recentMoves,
    rollCheck: mayRate ? (request) => resolveCheck(request, dice, nearMissMargin) : undefined,
    commit: (text, rolled, advance, choices) => {
      if (mayRate)
        log.info("turn", "Replacement re-rated", {
          kind,
          check: rolled ? (check ? "rerolled" : "rolled") : check ? "dropped" : "none",
          difficulty: rolled?.difficulty,
          roll: rolled?.roll,
          outcome: rolled?.outcome,
        });
      const replies = saves.replaceTurn(id, messageId, text, rolled, advance, feedback?.trim() || undefined, choices, shown);
      if (movesDropped > 0) {
        moveSoon(id);
        log.info("world", "World move dropped with the replaced response", { save: id, kind, moves: movesDropped });
      }
      return replies;
    },
    committed: (replacement, scene) => {
      images.forget(id, messageId - 1, kind);
      // shortcut: a Narrator that writes no prompt gets the old one, which shows the old moment and draws with no portraits. Retry the reply if real models do this.
      const description = scene.description || withoutFieldNotes(sceneImage?.prompt ?? "");
      if (hadPicture) log.info("turn", "Replaced Turn's Scene Image forced", { message: replacement });
      if (hadPicture && !scene.description && sceneImage) log.warning("turn", "Replacement drawn from the old image's prompt", { message: replacement });
      images.sceneChanged(id, replacement, hadPicture ? { ...scene, changed: true, description } : scene);
      images.takenBack(id, taken, state);
    },
    late: lateUpkeep(saves, images, id),
    times,
  }).catch((error) => {
    if (directed.length > 0) {
      saves.takeBackEdits(id, directed);
      log.info("world", "Rewrite direction taken back from the world", { save: id, edits: directed.length });
    }
    throw error;
  });
  followedUp(id, kind, images, times);
  return replaced;
}

/** An Edit: the player's words replace the latest response's, and the Narrator brings the state in line with them. The picture and any Check stay. */
export async function editResponse(
  saves: SaveStore,
  { textProvider, settings, images, reviewProvider, offerChoices }: WorldContext,
  id: string,
  messageId: number,
  text: string,
  signal: AbortSignal,
  emit: TurnEvents = () => {},
) {
  const times = { started: Date.now() };
  await settleJournal(saves, { textProvider, settings, images, reviewProvider }, id, signal, () => saves.turnToReplace(id, messageId).state);
  const turn = saves.turnToReplace(id, messageId);
  const { input, messages, journalEdits } = turn;
  // An Edit that keeps the response whole starts from the state the response left, so the Narrator records only what the added
  // words change, as rebuilding it all again lost Loose Ends, looks and Lore the response had changed.
  const replaced = saves.messages(id).find((message) => message.id === messageId)?.text ?? "";
  // Nothing added is no Edit that adds, as one saved unchanged sent the Narrator and State Upkeep empty words to record.
  const added = (replaced && text.includes(replaced) ? text.split(replaced).join("\n").trim() : undefined) || undefined;
  const taken = saves.latestState(id);
  const state = added === undefined ? turn.state : taken;
  if (added !== undefined) log.info("turn", "Edit adds to the response", { save: id, message: messageId });
  const { prompt, due, memory, settledIn, longChapter, recentMoves } = turnPrompt(saves, settings, id, signal, textProvider, {
    state,
    messages,
    input,
    // Without a World Change's sign, as the player wrote this response, so nothing can be brought on in it.
    journalEdits: journalEdits.map((edit) => (edit.edit === "world" ? { ...edit, sign: undefined } : edit)),
    // No picture is drawn, so the Narrator needn't write a prompt for one.
    picture: false,
    written: true,
  });
  const done = await narrate(textProvider, signal, emit, {
    kind: "edit",
    // With the secrets, as the player wrote this response, so nothing can leak, and it may set the threads right.
    // Every secret, as nothing can leak from the player's own words, and it may set any thread right.
    prompt: [...prompt, ...handedOver(state, "edit").prompt, editInstruction(text, added)],
    input: text,
    refusal: "The Narrator refused this edit, so the response stays as it was.",
    pcName: saves.read(id).pc.name,
    pcTraits: saves.read(id).pc.physicalTraits ?? "",
    cast: (saves.read(id).importantCharacters ?? []).map(({ name }) => name),
    about: aboutPc(saves.read(id)),
    before: state,
    upkeep: reviewProvider && { provider: reviewProvider, settings, input, held: ownLines([...saves.playersEdits(id), ...journalEdits]) },
    offerChoices,
    messages,
    seen: () => [saves.read(id).startingHook ?? "", ...messages.map(({ text }) => text)].join("\n"),
    narration: text,
    memory,
    due,
    wasOffered: (plan) => offeredEarlier(id, plan, replyBefore(messages)),
    plansRested: plansRest(id, replyBefore(messages), storyPace(saves, id, messages, clockOf(state.storyTime))),
    settledIn,
    longChapter,
    recentMoves,
    ...(added !== undefined && { upkeepReads: { narration: added, messages: saves.messages(id) } }),
    commit: (narration, _check, advance, choices) => saves.editTurn(id, messageId, narration, advance, choices, added !== undefined),
    // Only portraits for anyone new, as the Scene Image stays.
    committed: (edited, scene) => {
      images.sceneChanged(id, edited, { ...scene, changed: false });
      images.takenBack(id, taken, state);
    },
    late: lateUpkeep(saves, images, id),
    times,
  });
  followedUp(id, "edit", images, times);
  return done;
}

// The Choices each Save's latest response offered before New Choices took their place, so none comes back, by its text too, as
// an Edit keeps the id. shortcut: in memory, one entry a Save never cleared, so a restart lets an old set return and a deleted
// Save's entry stays; keep them on the Message if players notice.
// Asked for, of which the first three left are kept: a set of three lost one in each of two asks in a row, to a reworded repeat
// and an ordinary word taken for a secret's.
const NEW_CHOICES_ASKED = 5;
const offeredBefore = new Map<string, { message: number; text: string; choices: string[]; asked: number }>();

/**
 * New Choices: three others for the latest response, asked of the Narrator alone and held to the checks a Turn's are, unlike any
 * offered for it before. Undefined when fewer than three are left, which keeps the ones there, as asking again holds the player.
 */
/** The most offered Choices a New Choices call is sent: three presses' worth. */
const OFFERED_SENT = 9;

export async function newChoices(
  saves: SaveStore,
  { textProvider, settings, reviewProvider }: Pick<WorldContext, "textProvider" | "settings" | "reviewProvider">,
  id: string,
  messageId: number,
  signal: AbortSignal,
) {
  const messages = saves.messages(id);
  const reply = messages.at(-1);
  if (reply?.id !== messageId || reply.role !== "narrator") throw new StaleTurn();
  const save = saves.read(id);
  // Before the call, as one the Save can't keep is paid for all the same.
  if (messageId <= save.sharedUntil) throw new SharedHistory();
  const kept = offeredBefore.get(id);
  const before = kept?.message === messageId && kept.text === reply.text ? kept : { choices: [], asked: 0 };
  const offered = [...new Set([...before.choices, ...(saves.latestChoices(id) ?? [])])];
  const state = saves.latestState(id);
  const about = aboutPc(save);
  const earlier = messages.slice(0, -1);
  const move = earlier.findLast(({ role }) => role === "player");
  const settled = settledIn(saves, id, earlier);
  const storyInLog = settings.read().storyInLog;
  const written = await writeChoices(
    reviewProvider ?? textProvider,
    reply.text,
    signal,
    lastNarration(earlier),
    move ? plainMessage(move).text : "",
    {
      about,
      facts: state.pcKnown.facts,
      looseEnds: state.looseEnds,
      summary: state.summary,
      recentSummary: state.recentSummary,
      storyTime: state.storyTime,
      // Those before the move, as a Turn sends them.
      moves: earlier
        .filter(({ role }) => role === "player")
        .slice(0, -1)
        .filter(({ text }) => text !== OPENING_INPUT)
        .slice(-RECENT_MOVES)
        .map((message) => plainMessage(message).text),
      settled: settled !== undefined && samePlace(settled, state.scene.location),
      pc: {
        name: save.pc.name,
        wearing: state.inventory.wearing,
        carrying: state.inventory.carrying,
        place: state.scene.location,
        present: state.scene.visibleCast.filter((name) => state.pcKnown.npcs.includes(name)),
        ...(state.dead.some((name) => state.pcKnown.npcs.includes(name)) && { dead: state.dead.filter((name) => state.pcKnown.npcs.includes(name)) }),
        ...leftSent(state),
      },
      // The latest only, as every press adds three and the prompt must stay lean; code checks against them all below.
      offered: offered.slice(-OFFERED_SENT),
    },
    { throws: true, count: NEW_CHOICES_ASKED, slower: patience(reviewProvider ? reviewerSettings(settings) : settings) },
  ).catch((error) => {
    // Its own line, as the route's failure log alone read as a Turn that failed.
    if (!signal.aborted) log.warning("turn", "New Choices failed", { save: id, message: messageId, asked: before.asked + 1, ...errorFields(error) });
    throw error;
  });
  const alive = written && withoutLeftBehind(withoutTheDead(written, state, storyInLog), state, reply.text, storyInLog);
  const seen = [save.startingHook ?? "", ...earlier.map(({ text }) => text), about.pc, about.theme].join("\n");
  // Unlike each other too, as five asked for can hold the same approach in other words.
  const unlike = forThePc(alive && knownChoices(alive, state, seen, reply.text, storyInLog), save.pc.name, knownNames(state))
    ?.filter((choice) => !offered.some((other) => sameApproach(choice, other)))
    .filter((choice, at, all) => !all.slice(0, at).some((other) => sameApproach(choice, other)));
  const fresh = unlike?.slice(0, 3);
  const asked = before.asked + 1;
  log.info("turn", "New Choices written", {
    save: id,
    message: messageId,
    asked,
    offered: offered.length,
    sent: written?.length ?? 0,
    kept: unlike?.length ?? 0,
  });
  const usable = fresh && fresh.length >= 3;
  if (usable) saves.setChoices(id, messageId, reply.text, fresh);
  offeredBefore.set(id, { message: messageId, text: reply.text, choices: usable ? offered : before.choices, asked });
  if (!usable) return undefined;
  if (storyInLog) log.story("turn", "Choices offered", { choices: fresh });
  return fresh;
}

async function narrate(
  textProvider: TextProvider,
  signal: AbortSignal,
  emit: TurnEvents,
  {
    kind,
    prompt,
    input,
    move = "",
    refusal,
    pcName,
    pcTraits,
    about,
    before,
    upkeep,
    offerChoices,
    messages: earlier = [],
    seen,
    hookPeople = [],
    cast = [],
    narration: edited,
    memory: pendingMemory,
    due,
    wasOffered,
    plansRested,
    settledIn,
    longChapter = false,
    recentMoves,
    upkeepReads,
    rollCheck,
    commit,
    committed,
    late,
    counted,
    times,
  }: Narrated,
) {
  const previous = lastNarration(earlier);
  const { missed, recorded } = unrecorded(upkeepReads?.messages ?? earlier, before.upkeepMissed);
  const labels = before.plotThreads.slice(0, MAX_PLOT_THREADS).map((_, at) => threadLabel(at));
  const schemas = { any: threadsHeld(SCHEMAS.any, labels), noCheck: threadsHeld(SCHEMAS.noCheck, labels), edit: threadsHeld(SCHEMAS.edit, labels) };
  // Kept across attempts, so an invalid reply can never change the outcome.
  let check: Check | undefined;
  // What a success was handed, worked out once with its roll.
  let handed: ReturnType<typeof handedOver> | undefined;
  // A Turn is rated once, as a retry rated the move afresh and rolled for an act the first reply had called None.
  let ratedNone = false;
  let narrationSent = 0;
  let retry = "";
  let unplacedBefore = false;
  // Why the last reply failed, told to the Narrator, as a retry with the same prompt mostly repeated the fault.
  let why: Prompt = [];
  // The PC's lines refused so far, as a retry gave one to someone else nearly word for word.
  const refusedLines: string[] = [];
  for (let attempt = 1; ; attempt++) {
    // Without a reason the player sees text vanish, which looks like a glitch.
    if (narrationSent > 0) emit("restart", { reason: retry });
    narrationSent = 0;
    let generation: string | undefined;
    let id: string | undefined;
    let partial = "";
    const runaway = new AbortController();
    // Stops an Upkeep that outlasts the Turn, once the story moves on.
    const stopUpkeep = new AbortController();
    // A model asked to hold its narration for the roll mostly writes it anyway, which is thrown away, so the reply stops at the rating.
    const early = new AbortController();
    let rated: z.infer<typeof CheckRequest> | undefined;
    // Worked out once the reply's check is complete, and never looked at again: only a None or null check lets narration stream.
    let opened: unknown;
    let none = false;
    if (ratedNone) log.info("turn", "Rating kept for a retry", { attempt });
    const onText = (text: string) => {
      partial += text;
      const visible = withoutThinking(partial);
      if (visible.length > RUNAWAY_CHARS * (kind === "opening" ? 2 : 1)) runaway.abort(RAN_ON);
      if (opened === undefined) {
        opened = openingCheck(visible);
        none = opened !== undefined && isNone(opened);
        if (opened !== undefined && !none && !check && rollCheck) {
          // shortcut: OpenRouter gives a stopped call's usage; other providers' stopped rating calls go uncounted in Usage, add a lookup if one offers it.
          rated = CheckRequest.safeParse(opened).data;
          if (rated) early.abort(new StoppedOnPurpose(RATED, true));
        }
      }
      if (edited !== undefined || !none) return;
      // Without an opening field's name in brackets, as when saved, so it never shows and then goes.
      const narration = narrationSoFar(visible).replace(OPENING_TAG, "");
      // Held, as no story starts so and isJsonObject refuses it, so the player never sees it stream and restart.
      // Nor bare space, which would start the stream before the mark is seen, nor a lowercase word in brackets until its line ends.
      if (!narration.trim() || /^\s*(?:[,:{]|\[[a-z_]*\]?[ \t]*$)/.test(narration)) return;
      if (narration.length <= narrationSent) return;
      emit("narration", { text: narration.slice(narrationSent) });
      narrationSent = narration.length;
    };
    try {
      const reply: string = await askNarrator(
        textProvider,
        [...prompt, ...(check ? [...(handed?.prompt ?? []), resultInstruction(check)] : []), ...(unplacedBefore ? [SET_SCENE_NOTE] : []), ...why],
        {
          schema: edited !== undefined ? schemas.edit : check || !rollCheck || ratedNone ? schemas.noCheck : schemas.any,
          call: kind,
          onText,
          onGeneration: (each) => (generation = each),
          onCall: (each) => (id = each),
          signal: AbortSignal.any([signal, runaway.signal, early.signal]),
        },
        input,
        refusal,
        runaway.signal,
      ).catch((cause: unknown): string => {
        if (rated && !signal.aborted) return JSON.stringify({ check: rated });
        const closed = runaway.signal.aborted && !signal.aborted ? closedAtLastOperation(withoutThinking(partial)) : undefined;
        if (!closed) throw cause;
        log.warning("turn", "Run-on reply kept", { attempt, generation, sent: withoutThinking(partial).length, kept: closed.length });
        return closed;
      });
      const response = parseReply<z.infer<typeof NarratorResponse | typeof EditedTurn>>(reply, edited === undefined ? NarratorResponse : EditedTurn);
      if (response.check) {
        if (check || !rollCheck || ratedNone) throw new InvalidResponse();
        check = rollCheck(response.check);
        // Logged once here, as the result call it goes with may be asked again.
        if (check.outcome === "success") handed = handedOver(before, "check", checkAbout(check, move));
        attempt = 0; // The result call gets its own retries.
        why = [];
        continue;
      }
      if (!check && rollCheck) ratedNone = true;
      const { people, recent_summary, scene_changed, visual_description, chapter_ends, wants } = response;
      // Kept without the loop, not written again, as DeepSeek's whole narration was lost to a retry eight times in one 30-round play.
      const operationLimit = MAX_OPERATIONS * (kind === "opening" ? 2 : 1);
      // Only the threads this reply was handed may have their truth amended; an Edit was handed every one.
      const named = threadsByLabel(response.state_operations, before, edited !== undefined ? new Set(before.plotThreads) : (handed?.truths ?? new Set()));
      if (named.dropped.unmatched + named.dropped.blind > 0) log.info("turn", "Thread changes dropped by label", { attempt, generation, ...named.dropped });
      let state_operations = withoutLoop(named.operations, operationLimit);
      const looping = state_operations.length < named.operations.length;
      // Later replies copy marks like these, so they never reach a Save.
      const marked = withoutStrayMarks(response.narration as string);
      if (marked !== response.narration && edited === undefined) log.info("turn", "Stray marks tidied", { attempt, generation });
      const unlabelled = withoutFields(marked);
      const cut = marked.trim().length - unlabelled.trim().length;
      if (cut > 0) log.info("turn", "Field lines cut", { attempt, generation, chars: cut });
      const speakers = [
        ...before.npcs.map(({ name }) => name),
        ...state_operations.flatMap((operation) => (operation.op === "add_npc" ? [operation.name] : [])),
      ];
      const fullLabels = withKnownSpeakers(unlabelled, [...new Set(speakers)]);
      if (fullLabels !== unlabelled && edited === undefined) log.info("turn", "Speaker labels given in full", { attempt, generation });
      // Before `read` is built below, so a secret name only on a dropped label doesn't count as one the page has named.
      // Not when the reply gives no one an aim, as the label is then all that says who speaks.
      const listed = (wants ?? []).length > 0;
      const absent = withoutAbsentSpeakers(fullLabels, listed ? before.worldBible : [], [
        pcName,
        ...speakers,
        ...before.scene.visibleCast,
        ...(wants ?? []).map(({ name }) => name),
        ...state_operations.flatMap((operation) => (operation.op === "set_scene" ? operation.visible_cast : [])),
      ]);
      if (absent.dropped > 0 && edited === undefined)
        log.info("turn", "Speaker labels of people not in the scene dropped", { attempt, generation, dropped: absent.dropped });
      const cleaned = absent.text;
      // A bare quoted line is left as written: no rule told the PC's from someone else's, and dropping them cut an NPC's question.
      const narration = edited ?? cleaned;
      // The last attempt keeps such a reply, as losing the Turn costs more than a long speech.
      // A picture without set_scene would be drawn from the last scene's place and people, which may have moved on. State Upkeep
      // brings the scene up to date, so with it the picture is kept; without it the reply is written again, then the picture dropped.
      // Never kept, even on the last attempt, as what isn't a story is no Turn.
      if (edited === undefined && check && declined(narration)) throw new InvalidResponse(undefined, { cause: DECLINED });
      if (edited === undefined && !hasWords(narration)) throw new InvalidResponse(undefined, { cause: NO_WORDS });
      // Before the fragment test, so a short rating is told why it was refused.
      if (edited === undefined && isJsonObject(narration)) throw new InvalidResponse(undefined, { cause: JSON_NARRATION });
      if (edited === undefined && isFragment(narration)) throw new InvalidResponse(undefined, { cause: FRAGMENT });
      // Never kept either, as the Turn then never happens, nor the Check's result it was asked to tell.
      if (edited === undefined && previous && copiesPrevious(narration, previous)) throw new InvalidResponse(undefined, { cause: COPIED });
      const unplaced = scene_changed && !state_operations.some(({ op }) => op === "set_scene") ? "a picture without set_scene" : undefined;
      const relabelled = edited === undefined && copiesRefusedLine(narration, refusedLines);
      if (relabelled) log.info("turn", "Refused line given to another", { attempt, generation });
      const spoken = edited === undefined ? (relabelled ? PC_LINE : spokenLineFault(narration, pcName, move, speakers)) : undefined;
      const pcLines = spokenLines(narration, (speaker) => isPc(speaker, pcName, speakers));
      const echoes = pcLines.filter((line) => movesWords(move).includes(line));
      if (spoken === PC_LINE) refusedLines.push(...pcLines.filter((line) => !echoes.includes(line)));
      else if (edited === undefined && echoes.length > 0)
        log.info("turn", "PC line passed as the move's own words", { attempt, generation, lines: echoes.length });
      // The opening sets the book's voice, which every reply copies, so speech it leaves in the prose is written again there alone:
      // checked on every reply, it doubled a Turn's calls on a model that writes speech in the prose, and the retry didn't change it.
      const inline = edited === undefined && kind === "opening" && speechOutsideLines(fullLabels) ? INLINE_SPEECH : undefined;
      // A long speech is only logged, as rewriting it restarted too many Turns the player could see.
      const noted = edited === undefined && isNoteAboutTurn(narration) ? NOTE_ABOUT_TURN : undefined;
      const fault = attempt < MAX_ATTEMPTS ? (noted ?? (upkeep ? undefined : unplaced) ?? (spoken === LONG_SPEECH ? undefined : spoken) ?? inline) : undefined;
      unplacedBefore = fault === unplaced && !!unplaced;
      if (fault) throw new InvalidResponse(undefined, { cause: fault });
      if (spoken === LONG_SPEECH) log.warning("turn", "Long speech kept", { attempt, generation });
      if (looping) log.warning("turn", "Looping operations dropped", { attempt, generation, sent: named.operations.length, kept: state_operations.length });
      const story = seen?.() ?? "";
      // With the move, as the player has read their own words, and the Messages don't hold it yet.
      const read = `${story}\n${move}\n${narration}`;
      // Someone of the hidden world the page never names isn't known to the PC, as a looping reply listed a man off in his own
      // town, who then stood in the player's Journal. They still join the state, as those met by their trade alone must.
      const hidden = (name: string) => seen !== undefined && unnamedSecret(name, before.worldBible, read);
      const told = [...people, ...state_operations.filter((operation) => operation.op === "add_known_npc")].map(
        ({ name }) => findNamed(before.npcs, name)?.name ?? name,
      );
      const unread = new Set(told.filter((name) => !before.pcKnown.npcs.includes(name) && hidden(name))).size;
      if (unread > 0) log.info("turn", "People the page never names kept out of the Journal", { attempt, generation, count: unread });
      // Checked before State Upkeep, so a reply that will be written again costs no call.
      const introducedBefore = introduce(before, people, pcName, state_operations, hidden, cast);
      const narrated = applyOperations(introducedBefore.state, introducedBefore.operations, pcTraits);
      const clashesBefore = attempt < MAX_ATTEMPTS ? introducedBefore.refused : [];
      if (clashesBefore.length > 0 || narrated.refused.length > 0) throw new InvalidResponse(undefined, { cause: [...clashesBefore, ...narrated.refused] });
      // Only logged, never written again: the hook says how the story starts, and who it names may come as the player's moves reach them.
      const leftOut = edited === undefined && kind === "opening" ? peopleLeftOut(narration, hookPeople).length : 0;
      if (leftOut > 0) log.info("turn", "Opening left out people its Starting Hook names", { attempt, generation, count: leftOut });
      // Both together, as a reply that did so had started the story over, while either alone was a sound reply's slip.
      const restarted = narrated.repeats > 0 && narrated.ignored.some(({ reason }) => reason === "earlier than now");
      if (restarted && attempt < MAX_ATTEMPTS) throw new InvalidResponse(undefined, { cause: RESTARTED });
      const written = withoutJsonTail(visual_description ?? "");
      // Never the Narrator's notes on its own fields, as "I set visual_description null" was drawn as fog and a hedge.
      const description = withoutFieldNotes(written);
      if (description !== written) log.info("turn", "Field names left out of a picture's prompt", { attempt, generation, left: countWords(description) });
      const threads = turnThreadChanges(state_operations, before, narration);
      if (Object.keys(threads.dropped).length > 0) log.info("turn", "Thread changes dropped", { attempt, generation, ...threads.dropped });
      state_operations = threads.kept;
      // Those who come into view in this Turn too, as one can ride in and die in the same reply.
      const arrived = state_operations.flatMap((operation) => (operation.op === "set_scene" ? operation.visible_cast : []));
      const deaths = deathsShown(state_operations, narration, before.npcs, { inView: [...before.scene.visibleCast, ...arrived], pcName });
      if (deaths.dropped > 0) log.info("turn", "Deaths the page never shows dropped", { attempt, generation, dropped: deaths.dropped });
      if (deaths.keptUnnamed > 0) log.info("turn", "Deaths told without a name kept", { attempt, generation, kept: deaths.keptUnnamed });
      state_operations = deaths.kept;
      const amended = state_operations.filter((operation) => operation.op === "update_plot_thread" && operation.truth).length;
      if (amended > 0) log.info("turn", "Thread truths amended", { attempt, generation, amended });
      // The text is final here, so the player reads it while the follow-ups below run, and nothing after changes it.
      emit("reply", { text: narration });
      const shown = Date.now();
      log.info("turn", "Reply shown", { kind, attempts: attempt, ms: shown - times.started });
      // A Stop once the reply is shown skips only the follow-ups left, as the player has read it.
      const followUp = <T>(name: "upkeep" | "choices", work: Promise<T> | T): Promise<T | undefined> =>
        Promise.resolve(work)
          .catch((error: unknown) => {
            if (!signal.aborted) throw error;
            log.info("turn", "Follow-up stopped, reply kept", { followUp: name });
            return undefined;
          })
          .finally(() => {
            times[name] = Date.now() - shown;
          });
      // Moved, not only asked, as a set_story_time the state refuses as earlier than now moved no time, and Upkeep wasn't asked.
      const timed = JSON.stringify(narrated.next.storyTime) !== JSON.stringify(introducedBefore.state.storyTime);
      // As the Turn will save it, without one marked dead who speaks in this reply.
      const dead = stillDead(narration, narrated.next, state_operations);
      const knownDead = dead.filter((name) => narrated.next.pcKnown.npcs.includes(name));
      const slower = upkeep ? patience(reviewerSettings(upkeep.settings)) : 1;
      const alone = () =>
        // The Scribe's, as the Choices see no secrets and are short, and a Narrator that can't think less, as Gemini 4 Neon,
        // thought about 900 tokens and 10 s on each at twice the Scribe's price.
        writeChoices(
          upkeep?.provider ?? textProvider,
          narration,
          signal,
          previous,
          plainMessage({ role: "player", text: upkeep?.input ?? input }).text,
          {
            about,
            facts: narrated.next.pcKnown.facts,
            looseEnds: narrated.next.looseEnds,
            summary: narrated.next.summary,
            // The last one, as State Upkeep writes this reply's beside the Choices, which read the reply itself.
            recentSummary: narrated.next.recentSummary,
            storyTime: narrated.next.storyTime,
            moves: recentMoves,
            settled: settledIn !== undefined && samePlace(settledIn, narrated.next.scene.location),
            pc: {
              name: pcName,
              wearing: narrated.next.inventory.wearing,
              carrying: narrated.next.inventory.carrying,
              place: narrated.next.scene.location,
              // Only those the PC knows by name, as a name the page never gave is a secret too.
              present: narrated.next.scene.visibleCast.filter((name) => narrated.next.pcKnown.npcs.includes(name)),
              // So a Choice dropped for asking something of one isn't written again. Only once someone has died, to keep the call lean.
              ...(knownDead.length > 0 && { dead: knownDead }),
              ...leftSent(narrated.next),
            },
          },
          { slower },
        ).then((written) => {
          const storyInLog = upkeep?.settings.read().storyInLog ?? false;
          const alive = written && withoutLeftBehind(withoutTheDead(written, { ...narrated.next, dead }, storyInLog), narrated.next, narration, storyInLog);
          // Held to what the PC knows, as a Choice may still build on a word only the secrets hold.
          return alive && upkeep && seen !== undefined
            ? knownChoices(alive, narrated.next, [seen(), about?.pc ?? "", about?.theme ?? ""].join(" "), narration, storyInLog)
            : alive;
        });
      // Merged with what each ask kept, up to two asks, as taking one set or the other offered two Choices when each had lost one to a leak.
      const refilled = async (kept: string[]) => {
        for (let ask = 0; ask < 2 && kept.length < 3; ask++) {
          const written = await alone();
          if (!written) break;
          const fresh = written.filter((choice) => !kept.some((other) => sameApproach(choice, other)));
          if (fresh.length < written.length) log.info("turn", "Choices repeating a kept one dropped", { count: written.length - fresh.length });
          kept = [...new Set([...kept, ...fresh])].slice(0, 3);
        }
        return kept;
      };
      // Side by side, as neither needs the other, so a slow reviewer holds the Choices back once, not twice.
      let upkeptSummary: string | undefined;
      const keeping = upkeep
        ? upkeepOperations(
            { ...upkeep, traits: pcTraits, missed },
            pcName,
            narrated.next,
            check,
            recorded,
            upkeepReads?.narration ?? narration,
            AbortSignal.any([signal, stopUpkeep.signal]),
            timed,
            before.storyTime,
            before.scene.location,
          ).then((result) => {
            if (!result) return result;
            upkeptSummary = result.recentSummary;
            const ops = result.operations;
            // An opening by what Upkeep is told one is, as an Edit of one gives no opening's move. As many for replies it catches up on.
            const opening = !recorded || missed.length > 0;
            // Secrets first, as a fact reworded and then dropped for one had already taken another note's place.
            const open = seen ? journalRead(ops, narrated.next, read) : ops;
            const told = groundedNotes(open, { ...narrated.next, npcKnows: before.npcKnows }, read, opening, pcName);
            return withoutRelearned(told, state_operations, narrated.next);
          })
        : undefined;
      let lagging = false;
      const [upkept, offered, onPage] = await Promise.all([
        followUp(
          "upkeep",
          keeping &&
            new Promise<Awaited<typeof keeping>>((done, failed) => {
              const timer = setTimeout(() => {
                lagging = true;
                done(undefined);
              }, UPKEEP_LIMIT.ms * slower);
              keeping.then(done, failed).finally(() => clearTimeout(timer));
            }),
        ),
        // Always asked for alone, in a call that sees no secret, as the Narrator's own named its secrets in everyday words.
        followUp(
          "choices",
          // Every Turn, whether or not the player shows them, so turning Choices on never leaves a reply without them.
          offerChoices
            ? refilled([]).then((kept) => {
                log.info("turn", "Choices written apart from the reply", { kept: kept.length });
                const shown = forThePc(kept, pcName, knownNames(narrated.next));
                // Sent now, so the player can pick one while State Upkeep finishes; the move waits for the Turn to save.
                if (shown) emit("choices", { choices: shown });
                return shown;
              })
            : undefined,
        ),
        due !== undefined && upkeep ? planOnPage(upkeep, due, narration, signal) : undefined,
      ]);
      const dropped = !!unplaced && !upkept;
      if (dropped) log.warning("turn", "Picture dropped without set_scene", { attempt, generation });
      let upkeepRefused = 0;
      let upkeepRetold = 0;
      let upkeepDropped: Refusal[] = [];
      const { scene: memory, gist: gistNow } = await pendingMemory;
      let gist: Gisted | null = null;
      let moved = false;
      let location = "";
      let npcs: Scene["npcs"] = [];
      let inView: string[] = [];
      let wearing: Scene["wearing"] = [];
      let portraits: Scene["portraits"] = [];
      let restyled: Scene["restyled"] = [];
      let repeated = 0;
      let ignored: Refusal[] = [];
      let overtakenPlans = 0;
      let plansOfDead = 0;
      let revived = 0;
      let plansPutOff = 0;
      let plansShown = 0;
      let shownByWords = false;
      let planRestKept = 0;
      let atNewScene = false;
      let plansHeld = 0;
      const messages = commit(
        narration,
        check,
        (state) => {
          const introduced = introduce(state, people, pcName, state_operations, hidden, cast);
          const {
            next: told,
            refused,
            ignored: harmless,
            repeats,
            cut,
            putDown,
            added,
            secretsTold,
          } = applyOperations(introduced.state, introduced.operations, pcTraits);
          // Dropping one would leave narration that disagrees with the state, so the whole Turn is invalid.
          // A shared name is kept on the last attempt, as losing the Turn costs more.
          const clashes = attempt < MAX_ATTEMPTS ? introduced.refused : [];
          if (clashes.length > 0 || refused.length > 0) throw new InvalidResponse(undefined, { cause: [...clashes, ...refused] });
          // After the Narrator's own, which it corrects. One the state code refuses is only dropped, as the reply already stands.
          // With what the Narrator put down, as its remove and Upkeep's add of the same jars by another count left both in the state.
          const kept = applyOperations(told, upkept ?? [], pcTraits, putDown, added);
          upkeepDropped = [...kept.refused, ...kept.ignored];
          upkeepRefused = upkeepDropped.length;
          upkeepRetold = kept.retold;
          const next = kept.next;
          const passingEnded = endPassingLooks(state, next, [...state_operations, ...(upkept ?? [])]);
          const living = stillDead(narration, next, state_operations);
          revived = next.dead.length - living.length;
          if (revived > 0) next.dead = living;
          // A plan whose hour came while its doer is with the PC was overtaken by play, as it could not happen off the page and
          // moves put it off again and again: it goes, and the next move gives its thread another.
          const { doer, doerIn, doerIsOne } = threadPeople(next);
          const clock = next.storyTime?.hours;
          // A plan with no hour counts as come, as moves read it as due.
          // By its words, as the reply that plays it is the likeliest to amend its thread's truth.
          const dueThread = due === undefined ? undefined : Object.keys(next.threadsPlan).find((truth) => next.threadsPlan[truth] === due);
          shownByWords = due !== undefined && planShown(due, state, next, narration);
          const played = (onPage ?? shownByWords) ? dueThread : undefined;
          const reached = Object.keys(next.threadsPlan).filter(
            (truth) =>
              truth !== played &&
              clock !== undefined &&
              (next.threadsDue[truth] === undefined || next.threadsDue[truth]! <= clock) &&
              doerIn(next.threadsPlan[truth]!, next.scene.visibleCast),
          );
          const intos = new Map(
            [...state_operations, ...(upkept ?? [])].flatMap((operation) => (operation.op === "merge_npc" ? [[operation.name, operation.into] as const] : [])),
          );
          const castBefore = state.scene.visibleCast.flatMap((name) => [name, intos.get(name) ?? name]);
          // Not one whose doer was with the PC all along but whose hour a reply passed before any Turn was offered it, as one went
          // unplayed so: it keeps its hour, and the next Turn brings it on. Only one that Turn can offer, and never one this reply
          // told anyway, which would play twice. Held once, by an hour this very reply passed, as the next Turn offers one plan at most, or for as long as plans rest.
          // shortcut: offers are kept in memory, so after a restart one offered before is held and offered again; store them if one plays twice.
          const started = clockOf(state.storyTime) ?? Number.POSITIVE_INFINITY;
          const near = nearPc(next, pcName);
          const come = reached.filter((truth) => {
            const plan = next.threadsPlan[truth]!;
            const hour = next.threadsDue[truth];
            const waits = hour !== undefined && (hour > started || plansRested) && hour > clock! - PAST_HOURS && near(plan) > 0 && doerIn(plan, castBefore);
            return !waits || plan === due || wasOffered(plan) || sameDeed(plan, narration);
          });
          plansHeld = reached.length - come.length;
          // One whose hour came in this very reply, its doer only now in view, waits a little instead, as one was lost in the reply
          // that had its doer speak of it. Its hour moved, as left at it the move this Turn brings could only drop it too. Never
          // one the reply played out, by two of its own words unless the Scribe said it wasn't shown, nor one a skip of hours passed.
          // shortcut: a plan's words keep its old hour, which the Narrator then reads as come; reword them if it plays it too soon.
          const putOff = come.filter((truth) => {
            const hour = next.threadsDue[truth];
            const plan = next.threadsPlan[truth]!;
            const told = !(plan === due && onPage === false) && sameDeed(plan, narration);
            return hour !== undefined && hour > started && clock! - hour <= PUT_OFF_HOURS && !doerIn(plan, castBefore) && !told;
          });
          // And one whose doer has died, which can no longer happen.
          const doerDead = Object.keys(next.threadsPlan).filter((truth) => truth !== played && doerIsOne(next.threadsPlan[truth]!, next.dead));
          const overtaken = [...new Set([...come.filter((truth) => !putOff.includes(truth)), ...doerDead, ...(played ? [played] : [])])];
          for (const truth of putOff) next.threadsDue[truth] = clock! + planWithinHours();
          plansPutOff = putOff.length;
          // A played plan's second deed stays, due now, so the next Turn brings it on; only while its doer is still with the PC, as
          // a move would tell one gone from the scene as done out of sight.
          const doerName = doer(due ?? "")?.toSorted((one, other) => other.length - one.length)[0];
          const rest =
            played && clock !== undefined && doerIn(due!, next.scene.visibleCast) && !doerIsOne(due!, next.dead)
              ? laterDeed(due!, doerName, narration)
              : undefined;
          next.threadsPlan = Object.fromEntries(Object.entries(next.threadsPlan).filter(([truth]) => !overtaken.includes(truth)));
          next.threadsDue = Object.fromEntries(Object.entries(next.threadsDue).filter(([truth]) => !overtaken.includes(truth)));
          if (rest) {
            next.threadsPlan[played!] = rest;
            next.threadsDue[played!] = clock!;
          }
          planRestKept = rest ? 1 : 0;
          plansOfDead = doerDead.length;
          overtakenPlans = overtaken.length - plansOfDead - (played ? 1 : 0);
          plansShown = played ? 1 : 0;
          repeated = repeats;
          ignored = harmless;
          // shortcut: Upkeep's summary isn't held to what the PC has read as its notes are, as it sees only what npc_knows still
          // holds of a secret; filter it as journalRead does if one leaks.
          const summed = upkeptSummary ?? recent_summary?.trim();
          if (summed) next.recentSummary = summed;
          // Words added to a response it had missed are the same reply still.
          next.upkeepMissed = upkept || !upkeep ? 0 : upkeepReads ? Math.max(1, state.upkeepMissed) : state.upkeepMissed + 1;
          if (memory) next.sceneMemories.push(memory);
          // Whatever has come back by now, as the Turn never waits for an older memory's gist. Never over one the player edited
          // meanwhile, whose gist is empty.
          const back = gistNow();
          gist = back;
          if (back)
            next.sceneMemories = next.sceneMemories.map((each) =>
              each.firstMessage === back.firstMessage && each.gist === undefined ? { ...each, gist: back.gist } : each,
            );
          // A long Chapter is offered to end where the Narrator starts a new Scene, as most never set chapter_ends in a story
          // that stays in one place. A new place too, by the Narrator's own set_scene, as with pictures off scene_changed is always false
          // and Upkeep often renames the place the PC never left.
          atNewScene = longChapter && !chapter_ends && ((!!scene_changed && !dropped) || told.scene.location !== state.scene.location);
          next.chapterReady = !!chapter_ends || atNewScene;
          moved = movedScene(state, next);
          location = next.scene.location;
          npcs = next.npcs;
          inView = next.scene.visibleCast;
          wearing = next.inventory.wearing;
          portraits = portraitsDue(
            state,
            next,
            [...narration.matchAll(/^\[([^[\]]+)\]:/gm)].map(([, speaker]) => speaker!.trim()),
          );
          restyled = restyledBy(state, next);
          const passing = passingLooks([...state_operations, ...(upkept ?? [])]).size;
          if (passing > 0) log.info("images", "Portraits left for a passing change", { count: passing });
          if (passingEnded > 0) log.info("turn", "Passing looks ended", { count: passingEnded });
          // Sentences of Lore Entries' secrets a rewrite told, no longer kept from the Narrator.
          if (secretsTold + kept.secretsTold > 0) log.info("turn", "Lore secrets told", { narrator: secretsTold, upkeep: kept.secretsTold });
          if (introduced.cut + cut + kept.cut > 0) log.info("turn", "Looks filter cut", { narrator: introduced.cut + cut, upkeep: kept.cut });
          if (introduced.bare > 0) log.info("turn", "Important Characters added without looks", { count: introduced.bare });
          if (introduced.waiting > 0) log.info("turn", "Important Characters held back as maybe someone already there", { count: introduced.waiting });
          if (introduced.shared > 0) log.info("turn", "People added who share a first word with someone", { count: introduced.shared });
          return next;
        },
        offered,
      );
      // The Turn is saved by now, so image trouble must not report it failed, or the player would send it again.
      try {
        committed(messages.at(-1)!.id, {
          changed: moved || (!!scene_changed && !dropped),
          moved,
          description: dropped ? "" : description,
          location,
          npcs,
          inView,
          wearing,
          portraits,
          restyled,
          // By the name the person had, as a merge may name them by part of it.
          merged: [...state_operations, ...(upkept ?? [])].flatMap((operation) =>
            operation.op === "merge_npc"
              ? [[findNamed(introducedBefore.state.npcs, operation.name)?.name ?? operation.name, operation.into] as [string, string]]
              : [],
          ),
        });
      } catch (error) {
        log.error("turn", "Image work after commit failed", errorFields(error));
      }
      if (lagging && keeping) {
        const saved = messages.at(-1)!;
        log.info("turn", "Turn saved before State Upkeep", { message: saved.id });
        const landing = keeping
          .then((found) => {
            if (!found || stopUpkeep.signal.aborted) return;
            const advance = (state: State) => {
              const { next, refused, ignored } = applyOperations(state, found, pcTraits, narrated.putDown, narrated.added);
              if (refused.length + ignored.length > 0) log.info("turn", "Upkeep operations dropped", { reason: refusalText([...refused, ...ignored]) });
              endPassingLooks(state, next, found);
              if (upkeptSummary) next.recentSummary = upkeptSummary;
              next.upkeepMissed = 0;
              return next;
            };
            late.land(saved.id, saved.text, advance, found.length);
          })
          // Nothing awaits it, and the reply stands without it, for the next Upkeep to catch up on.
          .catch((error: unknown) => {
            if (stopUpkeep.signal.aborted) log.info("turn", "Late Upkeep stopped", { message: saved.id, reason: MOVED_ON });
            else log.warning("turn", "Late Upkeep lost", { message: saved.id, ...errorType(error) });
          });
        late.keep(stopUpkeep, landing);
      }
      if (repeated > 0) log.info("turn", "Repeats ignored", { count: repeated });
      if (ignored.length > 0) log.warning("turn", "Operations ignored", { reason: refusalText(ignored) });
      // Why, as the count alone hid State Upkeep repeating what NPCs learned.
      if (upkeepDropped.length > 0) log.info("turn", "Upkeep operations dropped", { reason: refusalText(upkeepDropped) });
      const operations = state_operations.map(({ op }) => op);
      // With the Journal's entries, which State Upkeep writes.
      const inPlace = (upkept ?? []).map(({ op }) => op).filter((op) => JOURNAL_OPS.includes(op) || STATUS_OPS.includes(op));
      counted?.({ difficulty: check?.difficulty, operations: [...operations, ...inPlace] });
      // Counts only, so that the log never repeats the story: a Check's action is the player's words, so it's left out.
      log.info("turn", "Turn committed", () => ({
        kind,
        message: messages.at(-1)!.id,
        attempts: attempt,
        check: check ? { difficulty: check.difficulty, roll: check.roll, outcome: check.outcome, degree: check.degree } : false,
        narration: narration.length,
        recentSummary: upkeptSummary ? "upkeep" : recent_summary?.trim() ? "narrator" : false,
        ...(memory && {
          memoryFirst: memory.firstMessage,
          memoryLast: memory.lastMessage,
          memoryLength: memory.text.length,
          gistLength: memory.gist?.length ?? 0,
        }),
        // An older memory's gist this Turn kept, empty when it goes whole for good.
        ...(gist && { olderGistFor: gist.firstMessage, olderGistLength: gist.gist.length }),
        people: people.length,
        wants: wants.length,
        operations,
        ...(upkeep && { upkeep: (upkept ?? []).map(({ op }) => op), upkeepRefused, ...(upkeepRetold > 0 && { upkeepAddsRetold: upkeepRetold }) }),
        sceneChanged: !!scene_changed,
        chapterEnds: !!chapter_ends,
        ...(atNewScene && { chapterAtNewScene: true }),
        // Plans dropped as overtaken, their hour come while their doer was with the PC.
        ...(overtakenPlans > 0 && { plansOvertaken: overtakenPlans }),
        ...(plansOfDead > 0 && { plansOfDead }),
        ...(revived > 0 && { revived }),
        ...(plansPutOff > 0 && { plansPutOff }),
        // Plans whose hour the reply passed before a Turn was offered them, kept for the next.
        ...(plansHeld > 0 && { plansHeld }),
        // Who said whether it was shown, and whether the plan's words would have said otherwise.
        ...(due && {
          planOffered: 1,
          plansShown,
          planJudge: onPage === undefined ? "words" : "scribe",
          ...(onPage !== undefined && onPage !== shownByWords && { wordsDiffer: 1 }),
        }),
        // A played plan whose second deed was kept for the next Turn.
        ...(planRestKept > 0 && { planRestKept }),
      }));
      return messages;
    } catch (cause) {
      // As its reply is thrown away. A no-op for one that has ended.
      stopUpkeep.abort();
      retry = `${retryIfInvalid(cause, attempt, input, { id, generation })}, so the Narrator is writing it again (try ${attempt + 1} of ${MAX_ATTEMPTS}).`;
      const reason = whyInvalid(cause as InvalidResponse);
      why = reason === OVERTHOUGHT ? [] : [couldNotUse(reason)];
    }
  }
}

const choiceWords = (text: string) => new Set(text.toLowerCase().match(/\p{L}[\p{L}']{3,}/gu) ?? []);
/**
 * Whether two Choices take one approach in other words: four words of four letters or more shared, half the shorter's, as a
 * Choice asked for alone offered "pull back the sheet and examine" beside a kept "turn back the sheet and examine".
 */
export const sameApproach = (one: string, other: string) => {
  const [a, b] = [choiceWords(one), choiceWords(other)];
  const shared = [...a].filter((word) => b.has(word)).length;
  return one === other || (shared >= 4 && shared * 2 >= Math.min(a.size, b.size));
};
const NAMES_A_FIELD = new RegExp(String.raw`\b(?:${FIELDS.filter((field) => field.includes("_")).join("|")})\b`, "i");
/**
 * A picture's prompt up to a field of the reply it names, as a JSON tail is, or nothing where it is the Narrator's notes on them.
 * shortcut: notes are told by "I", "my", "null" or "JSON" beside a field's name; add a word when others are drawn.
 */
const withoutFieldNotes = (text: string) => {
  // A word for no picture is none, as "None" was drawn as abstract noise.
  if (/^\W*(?:none|null|nil|n\/a|nothing|empty|no (?:picture|image|scene))\W*$/i.test(text)) return "";
  // Its own field's name is a label, not a note, and a placeholder of no letters is no prompt.
  const prompt = /\p{L}/u.test(text) ? text.replace(/^[\s"{]*visual_description"?\s*:\s*"?/i, "") : "";
  if (prompt !== text && /^(?:null|none|I|my|JSON)\b/.test(prompt)) return "";
  const at = prompt.search(NAMES_A_FIELD);
  if (at < 0) return prompt;
  // A JSON tail's "null" is no note.
  const tail = /^\w+"\s*:/.test(prompt.slice(at));
  return !tail && /\b(?:I|my|null|JSON)\b/.test(prompt)
    ? ""
    : prompt
        .slice(0, at)
        .replace(/[\s"{},:]+$/, "")
        .trim();
};
// The player's notes on the PC a Choice may be coloured by, what they want first.
// shortcut: its first words only, and a script without spaces isn't cut; raise it, or cut by characters, if notes that matter are lost.
const ABOUT_WORDS = 300;
const aboutPc = ({ pc, theme }: Pick<ReturnType<SaveStore["read"]>, "pc" | "theme">) => ({
  pc: [pc.personality, pc.other, pc.background]
    .map((text) => text?.trim())
    .filter(Boolean)
    .join(" ")
    .split(/\s+/)
    .slice(0, ABOUT_WORDS)
    .join(" "),
  theme: theme?.trim() ?? "",
});
/** The people whose line in the Journal the player has written, which Upkeep leaves as they wrote it. */
const ownLines = (edits: WorldEdit[]) => {
  const lines = edits.flatMap((edit) => (edit.edit === "npcSummary" ? [edit] : []));
  // By the line too, as a person renamed or merged takes it along, in this very reply or before.
  return ({ pcKnown }: State) => [
    ...lines.map(({ name }) => name),
    ...Object.entries(pcKnown.summaries ?? {}).flatMap(([name, line]) => (lines.some(({ text }) => text === line) ? [name] : [])),
  ];
};
/** The operations without a Journal entry naming a secret, logging how many of each kind were dropped. */
function journalRead<Operation extends StateOperation>(operations: Operation[], state: State, read: string) {
  const kept = withoutUnread(operations, state, read);
  const ends = (list: Operation[]) => list.filter(({ op }) => op === "add_loose_end").length;
  const dropped = ends(operations) - ends(kept);
  const lines = (list: Operation[]) => list.filter(({ op }) => op === "set_known_npc_summary").length;
  const facts = operations.length - kept.length - dropped - (lines(operations) - lines(kept));
  if (facts > 0) log.info("turn", "Known facts naming secrets dropped", { dropped: facts });
  if (lines(kept) < lines(operations)) log.info("turn", "Lines on people naming secrets dropped", { dropped: lines(operations) - lines(kept) });
  if (dropped > 0) log.info("turn", "Loose Ends with unknown words dropped", { dropped, kept: ends(kept) });
  return kept;
}

/** The most facts and Loose Ends State Upkeep may add to one reply's Journal, and twice as many to an opening's, which tells a whole world. */
const MOST_NOTES = { add_known_fact: 2, add_loose_end: 1 } as const;
/**
 * State Upkeep's operations with only the Journal entries holding nothing the player has read nowhere that someone knows, as Upkeep
 * also reads what people know, and none that says again what the Journal holds once these operations are done. Never by whether its
 * reply has its words, which lost a third of them, nearly all true: what Upkeep is sent, no thread or lore, is what keeps them to the page.
 */
export function groundedNotes<Operation extends StateOperation>(
  upkept: Operation[],
  { pcKnown, looseEnds, npcKnows, npcs }: State,
  read: string,
  opening = false,
  pcName = "",
) {
  const known = Object.values(npcKnows).flat().join("\n");
  const unread = unreadIn(read);
  const told = upkept.filter((each) => {
    const operation: StateOperation = each;
    // What only someone's knowledge holds never reaches the player in a line on a person or a fact reworded either.
    const reworded = operation.op === "set_known_npc_summary" ? operation.summary : operation.op === "update_known_fact" ? operation.replacement : "";
    const words = secretWords(reworded, known, read, unread);
    // But the player has the words of the fact it rewords, if the Journal holds it, as one it doesn't hold is added.
    return (
      words.length === 0 ||
      (operation.op === "update_known_fact" && pcKnown.facts.includes(operation.fact) && words.every((word) => !unreadIn(operation.fact)(word)))
    );
  });
  const given: StateOperation[] = told;
  const gone = new Set(
    given.flatMap((each) =>
      each.op === "remove_known_fact" || each.op === "update_known_fact" ? [each.fact] : each.op === "resolve_loose_end" ? [each.loose_end] : [],
    ),
  );
  const held = {
    add_known_fact: [
      ...pcKnown.facts.filter((fact) => !gone.has(fact)),
      ...given.flatMap((each) => (each.op === "update_known_fact" ? [each.replacement] : [])),
    ],
    add_loose_end: looseEnds.filter((end) => !gone.has(end)),
  };
  // Someone or somewhere a fact names that the one held doesn't, as "Pei Yuan brought the struck sheet" was dropped as a repeat of
  // "the sheet came already struck". Someone met by any name that is theirs alone, and any other capitalised word but one opening a
  // sentence, a day or a month. Never the PC, whom facts name at will. Facts only, as about half the Loose Ends this kept were repeats.
  const people = npcs.map(({ name }) => nameForms(name).filter((form) => findNamed(npcs, form)?.name === name));
  const met = [pcName, ...npcs.map(({ name }) => name)].join(" ");
  const namesNew = (fact: string, other: string) => {
    const holds = (text: string, word: string, flags = "iu") => wholeWord(word, flags).test(text);
    if (people.some((names) => names.some((name) => holds(fact, name, "u")) && !names.some((name) => holds(other, name)))) return true;
    // Without the stop of "Mr.", which would have the name after it open a sentence.
    const untitled = fact.replace(/(\p{L}+)\.(?=\s)/gu, (stopped, word: string) => (TITLES.has(word.toLowerCase()) ? word : stopped));
    const words = untitled.match(/(?<!\p{L}|[.!?:;"“”‘(]\s*|^[\s"“‘]*)\p{Lu}\p{L}+/gu) ?? [];
    return words.some((word) => !TITLES.has(word.toLowerCase()) && !EVERYDAY.has(word.toLowerCase()) && !holds(`${other} ${met}`, word));
  };
  const added = { add_known_fact: 0, add_loose_end: 0 };
  const dropped = { secret: upkept.length - told.length, repeated: 0, overMost: 0 };
  let redated = 0;
  // One Loose End set for a coming day may come over the cap, as a question the same reply opened would push it out.
  let datedOver = 0;
  const kept = told.filter((each) => {
    const operation: StateOperation = each;
    if (operation.op !== "add_known_fact" && operation.op !== "add_loose_end") return true;
    const { op } = operation;
    const note = operation.op === "add_known_fact" ? operation.fact : operation.loose_end;
    const dated = operation.op === "add_loose_end" && operation.in_days != null;
    // A day for one already open, given again in its exact words, as its rule asks.
    // Of those open before this reply, as one sent twice in it is a repeat.
    if (dated && looseEnds.includes(note) && !gone.has(note)) {
      redated++;
      return true;
    }
    if (secretWords(note, known, read, unread).length > 0) dropped.secret++;
    else if (held[op].some((other) => sameApproach(note, other) && !(op === "add_known_fact" && namesNew(note, other)))) dropped.repeated++;
    else if (added[op] >= MOST_NOTES[op] * (opening ? 2 : 1) && !(dated && datedOver++ === 0)) dropped.overMost++;
    else {
      held[op].push(note);
      added[op]++;
      return true;
    }
    return false;
  });
  if (kept.length < upkept.length) log.info("turn", "Upkeep's Journal entries dropped", dropped);
  if (redated > 0) log.info("turn", "Loose Ends given a day", { count: redated });
  return kept;
}

/**
 * State Upkeep's operations without an npc_learns that says again in other words what the Narrator's own gave that person in
 * the same Turn, as Upkeep repeated them most Turns of a bench play.
 */
export function withoutRelearned<Operation extends StateOperation>(
  upkept: Operation[],
  narrated: StateOperation[],
  { npcs, npcParts }: Pick<State, "npcs" | "npcParts">,
) {
  const who = (name: string) => findNamed(npcs, name)?.name ?? name;
  const learned = narrated.flatMap((operation) => (operation.op === "npc_learns" ? [operation] : []));
  // Nor the part of a thread they hold already, which Upkeep isn't sent, so it looks new as they tell it.
  const holds = (name: string, fact: string) => Object.hasOwn(npcParts, name) && npcParts[name]!.some((part) => alike(part, fact));
  const kept = upkept.filter(
    (operation) =>
      operation.op !== "npc_learns" ||
      (!holds(who(operation.name), operation.fact) &&
        !learned.some(({ name, fact }) => who(name) === who(operation.name) && sameApproach(fact, operation.fact))),
  );
  if (kept.length < upkept.length) log.info("turn", "Upkeep's repeats of what someone learned dropped", { count: upkept.length - kept.length });
  return kept;
}
/** Whether four in five of a reply's words are in sentences of eight words or more from the previous reply, as one came back as the last reply whole after ": ". */
const copiesPrevious = (text: string, previous: string) =>
  countWords(
    text
      .split(/(?<=[.!?…]["”]?)\s+/)
      .map((sentence) => sentence.replace(/^[\s:;,-]+/, ""))
      .filter((sentence) => countWords(sentence) >= 8 && previous.includes(sentence))
      .join(" "),
  ) *
    5 >=
  countWords(text) * 4;
const COPIED = "the previous reply written again";
const RESTARTED = "the story started over, its clock set back and what the PC knew added again";

/**
 * Why the spoken lines break the reply's shape, if they do: a tag missing its "[", a line for the PC, or someone speaking more than three times.
 * A PC line that only repeats words the player quoted in `move` is no fault, as nothing is said the player didn't choose.
 */
export function spokenLineFault(narration: string, pcName: string, move = "", npcs: string[] = []) {
  const said = movesWords(move);
  const lines = new Map<string, number>();
  for (const line of narration.split("\n").map((text) => text.trim())) {
    if (/^[^[\]\s][^[\]]*\]:/.test(line)) return TAG_WITHOUT_BRACKET;
    const [, label, words = ""] = line.match(/^\[([^[\]]+)\]:(.*)$/) ?? [];
    const speaker = label?.trim();
    // The player alone writes what the PC says, and the prompt saying so was ignored.
    if (speaker && isPc(speaker, pcName, npcs)) {
      if (said.includes(wordsOf(words))) continue;
      return PC_LINE;
    }
    if (speaker) lines.set(speaker, (lines.get(speaker) ?? 0) + 1);
  }
  return [...lines.values()].some((count) => count > 3) ? LONG_SPEECH : undefined;
}
// By their given name only where the label ends in a word of their name or its initial, as a relative "Nie An" shares the PC
// "Nie Yuzhen"'s first word, or by a word findNamed takes as theirs, as "Yuzhen" is the PC where the family name comes first.
// Never a label that could name someone else known or added in the reply, as "Nie" could be any Nie.
const isPc = (speaker: string, pcName: string, npcs: string[] = []) => {
  if (!pcName || speaker.toLowerCase() === pcName.toLowerCase()) return !!pcName;
  if (npcs.some((name) => name !== pcName && findNamed([{ name }], speaker))) return false;
  const last = speaker.toLowerCase().split(/\s+/).at(-1)!.replace(/\.$/, "");
  const own = pcName.toLowerCase().split(/\s+/);
  return (
    ((givenName(speaker) ?? "") === givenName(pcName) && own.some((word) => word === last || (last.length === 1 && word.startsWith(last)))) ||
    !!findNamed([{ name: pcName }], speaker)
  );
};

/**
 * Each speaker label of two words or more that shortens one known name, word by word or to an initial, written as that name,
 * as "[Reverend Amos T.]" was kept for Reverend Amos Thorne. A lone word is left, as a first name alone is a fair label.
 */
export const withKnownSpeakers = (narration: string, names: string[]) =>
  narration.replace(/^([ \t]*)\[([^[\]\n]+)\]:/gm, (line, indent: string, label: string) => {
    const words = label.trim().split(/\s+/);
    const shortens = (name: string) => {
      const full = name.split(/\s+/);
      return (
        name !== label.trim() &&
        words.length >= 2 &&
        words.length <= full.length &&
        words.every((word, index) => {
          const bare = word.replace(/\.$/, "").toLowerCase();
          const whole = full[index]!.toLowerCase();
          return bare === whole || (bare.length === 1 && whole.startsWith(bare));
        })
      );
    };
    const matches = names.filter(shortens);
    return matches.length === 1 ? `${indent}[${matches[0]}]:` : line;
  });

/**
 * Each speaker label naming someone of the World Bible whom `here` (the PC, those met, those the reply puts in the scene or gives
 * an aim) doesn't hold and the reply's words never name, taken off so the line stays as prose, as a woman's words were labelled
 * with a secret man off in his office. Of two words or more, as a lone "[Guard]" is an extra, not "The City Guard".
 */
// shortcut: anyone met counts as here wherever they are, so a far-off met person's name on a stranger's line stays; use the scene alone if that shows up.
export function withoutAbsentSpeakers(narration: string, worldBible: State["worldBible"], here: string[]) {
  const present = here.filter(Boolean).map((name) => ({ name }));
  const lore = worldBible.map(({ title }) => ({ name: title }));
  const words = narration.replace(/^[ \t]*\[[^[\]\n]+\]:/gm, "");
  let dropped = 0;
  const text = narration.replace(/^([ \t]*)\[([^[\]\n]+)\]:[ \t]*/gm, (line, indent: string, label: string) => {
    const name = label.trim();
    const secret = name.split(/\s+/).length >= 2 ? findNamed(lore, name) : undefined;
    if (!secret || findNamed(present, name) || peopleLeftOut(words, [name, secret.name]).length < 2) return line;
    dropped++;
    return indent;
  });
  return { text, dropped };
}

/** The words of `text` in lower case, without punctuation. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .match(/\p{L}+(?:['’]\p{L}+)*/gu)
    ?.join(" ") ?? "";
/** The words of each quote in a move, and of the whole move, as a bare quote may come without its marks. */
const movesWords = (move: string) => [...[...move.matchAll(/["“”]([^"“”]+)["“”]/g)].map(([, quote]) => quote!), move].map(wordsOf).filter(Boolean);
/** The words of each [Name]: line whose speaker `whose` picks, in lower case. */
const spokenLines = (narration: string, whose: (speaker: string) => boolean) =>
  narration.split("\n").flatMap((line) => {
    const [, speaker = "", said = ""] = line.trim().match(/^\[([^[\]]+)\]:(.*)$/) ?? [];
    return speaker && whose(speaker.trim()) ? [wordsOf(said)] : [];
  });
/** Whether any spoken line holds four in five of the words of a line refused as the PC's, whoever it is now given to. */
const copiesRefusedLine = (narration: string, refused: string[]) =>
  refused.length > 0 &&
  spokenLines(narration, () => true).some((line) => {
    const words = new Set(line.split(" "));
    return refused.some((old) => {
      const oldWords = old.split(" ").filter(Boolean);
      return oldWords.length >= 4 && oldWords.filter((word) => words.has(word)).length * 5 >= oldWords.length * 4;
    });
  });
const LONG_SPEECH = "someone speaks more than three times";
const INLINE_SPEECH = "speech in the prose, not on a speaker line";

/** Whether someone with a Lore Entry of their own has been named nowhere in what the player has read. */
const unnamedSecret = (name: string, worldBible: State["worldBible"], read: string) =>
  worldBible.some(({ title, alwaysOn }) => !alwaysOn && nameForms(title).some((form) => nameForms(name).includes(form))) &&
  !nameForms(name).some((form) => wholeWord(form, form === name ? "iu" : "u").test(read));
/** Who of `people` the narration never names, by their full name or any capitalised part of it, such as a surname. */
export const peopleLeftOut = (narration: string, people: string[]) =>
  people.filter((name) => !nameForms(name).some((part) => wholeWord(part, "u").test(narration)));

/** Whether a line of prose, not a [Name]: line, holds quoted speech, as in 'Come here,' she said. An apostrophe isn't a quote. */
export const speechOutsideLines = (narration: string) =>
  narration
    .split("\n")
    .map((line) => line.trim())
    // Speech ends on its own punctuation inside the quote, which a sign or a title, such as "THE RED LION". doesn't.
    .some((line) => !line.startsWith("[") && /(^|[\s(—-])(“[^”]{2,}[.,!?…—-]”|"[^"]{2,}[.,!?…—-]"|['‘]\p{Lu}[^'‘’]*[.,!?…—-]['’](?!\p{L}))/u.test(line));
const TAG_WITHOUT_BRACKET = "a speaker tag without its [";
export const PC_LINE = "a spoken line for the PC";

type Refusal = { op: string; reason: string };
const refusalText = (refusals: Refusal[]) => refusals.map(({ op, reason }) => `${op}: ${reason}`).join(", ");

/** What was wrong with a reply, without any of its text. */
function whyInvalid({ cause }: InvalidResponse) {
  if (typeof cause === "string") return cause;
  // A custom check's message is the app's own fixed words, never the reply's, so it may name what failed.
  // No path for a fault of the whole reply, as its empty one printed ": : ".
  if (cause instanceof z.ZodError)
    return cause.issues.map(({ path, code, message }) => `${path.length > 0 ? `${path.join(".")}: ` : ""}${code === "custom" ? message : code}`).join(", ");
  if (Array.isArray(cause)) return `refused operations: ${refusalText(cause)}`;
  // Not the parser's message, which quotes the reply.
  return cause instanceof SyntaxError ? "not JSON" : "a Check request where none is allowed";
}

/** What a check says to the model alone, in its issue's `params.told`, as it may quote the story, which the log must not hold. */
const toldModel = (cause: unknown): string[] =>
  cause instanceof InvalidResponse && cause.cause instanceof z.ZodError
    ? cause.cause.issues.flatMap((issue) => (issue.code === "custom" && typeof issue.params?.told === "string" ? [issue.params.told] : []))
    : [];

/** What a player is told of an invalid reply, never quoting it, as a reply may hold secrets. */
function playerReason({ cause }: InvalidResponse) {
  if (cause === TAG_WITHOUT_BRACKET) return "A spoken line in the last reply was missing its speaker";
  if (cause === PC_LINE) return "The last reply spoke for your character";
  if (cause === INLINE_SPEECH) return "The story's opening didn't set out who says what";
  if (cause === "a picture without set_scene") return "The last reply moved to a new scene without saying where";
  if (cause === DECLINED) return "The last reply wasn't a story, which can mean the AI's content rules block this";
  if (cause === NOTE_ABOUT_TURN) return "The last reply was a note about the story instead of the story";
  if (cause === RAN_ON) return "The last reply ran on far too long";
  if (cause === OVERTHOUGHT || cause === OVER_BUDGET) return "The AI thought for too long before writing";
  if (Array.isArray(cause)) return "The last reply changed the story in a way that doesn't fit what's already true";
  if (cause === undefined) return "The last reply asked for a second dice roll";
  return "The last reply came back garbled";
}

/**
 * After the prompt, so the provider's cache still holds, and in the app's own words, never the reply's. It names the reply just
 * written, as "your last reply" led a Narrator to rewrite the story's last Message in place of answering the player's move.
 */
const couldNotUse = (reason: string): Prompt[number] => ({
  role: "system",
  content: `The reply you just wrote to this couldn't be used: ${reason}. Write that reply again, fixing that.`,
});

/** The ids a failed call's log lines carry: the app's own, and the provider's when it sent one. */
type CallIds = { id?: string; generation?: string };

/** Returns, if another attempt should run, why it's needed in the player's words. Anything but an invalid reply goes on up. */
function retryIfInvalid(cause: unknown, attempt: number, input: string, { id, generation }: CallIds, by = "Narrator") {
  if (!(cause instanceof InvalidResponse)) throw cause;
  const reason = whyInvalid(cause);
  log.warning("turn", `Unusable ${by} reply`, { attempt, of: MAX_ATTEMPTS, reason, id, generation });
  if (attempt === MAX_ATTEMPTS) {
    // Told plainly as a block, with the move kept to change, as a provider's own refusal is.
    if (reason === DECLINED) throw new TurnFailed(DECLINED_MESSAGE, "refused", input, { cause: new Error(reason) });
    throw new TurnFailed("The Narrator gave no usable response", "retryable", input, { cause: new Error(reason) });
  }
  return playerReason(cause);
}

async function askNarrator(
  textProvider: TextProvider,
  prompt: Prompt,
  request: Parameters<TextProvider>[1],
  input: string,
  refusal: string,
  runaway?: AbortSignal,
) {
  try {
    return await textProvider(prompt, request);
  } catch (cause) {
    // In a Turn, a runaway is a model stuck in a loop, which a fresh try mostly isn't, so it gets the retries a garbled reply does.
    // Any other call that reaches the token limit would likely reach it again, so it fails at once and says why.
    // The reason is the cause, as whyInvalid and playerReason read it: given the error, a runaway was logged as a Check request.
    if (cause instanceof ThoughtTooLong) throw new InvalidResponse(undefined, { cause: OVERTHOUGHT });
    if (cause instanceof ThinkingBudgetReached) throw new InvalidResponse(undefined, { cause: OVER_BUDGET });
    if (runaway && (runaway.aborted || cause instanceof ReplyCutOff)) throw new InvalidResponse(undefined, { cause: RAN_ON });
    if (cause instanceof ContentRefused) {
      throw new TurnFailed(refusal, "refused", input, { cause });
    }
    // A stream line that isn't JSON is a garbled reply, so it gets the same retries as one.
    if (cause instanceof SyntaxError) throw new InvalidResponse(undefined, { cause });
    const message = cause instanceof TextProviderFailed ? cause.message : "The Text Provider request failed";
    throw new TurnFailed(message, "retryable", input, { cause });
  }
}

/** `gist` gives an older memory's gist if it has come back yet, read as the Turn is saved. */
type Remembered = { scene: SceneMemory | null; gist: () => Gisted | null };

/** The memory, awaited, and the gist, never: one back too late is asked for again the next Turn. */
function rememberWith(memory: Promise<SceneMemory | null>, gisting: Promise<Gisted | null>): Promise<Remembered> {
  let gist: Gisted | null = null;
  void gisting.then((done) => {
    gist = done;
  });
  return memory.then((scene) => ({ scene, gist: () => gist }));
}

/** One reply matching `schema`, with the retries and failures of a Turn. Nothing streams, as a reply may hold secrets. */
// The gist required in the schema the model is sent, as DeepSeek left an optional one out of every memory, but caught, so a reply
// without one still keeps its memory, whose gist is then written when needed.
const SceneMemoryReply = z.object({ scene_memory: z.string().refine((text) => text.trim() !== ""), gist: z.string().catch("") });

/**
 * The memory and its gist, which is left out when it breaks its limit, so the memory still comes and the next Turn writes the gist
 * when it is needed. Throws as askForJson does.
 */
async function askForMemory(textProvider: TextProvider, batch: Message[], previous: string | undefined, signal: AbortSignal) {
  const { scene_memory, gist } = await askForJson(
    textProvider,
    memoryPrompt(batch, previous),
    SceneMemoryReply,
    "The model refused a batch of Messages.",
    signal,
    {
      call: "memory",
    },
  );
  const kept = Gist.safeParse(gist);
  return { text: scene_memory.trim(), ...(kept.success && { gist: kept.data }) };
}

const ChapterTitleReply = z.object({ title: z.string().trim().min(1).max(80) });

/** Throws as askForJson does. */
export async function askForChapterTitle(textProvider: TextProvider, memories: string[], recent: Message[], signal: AbortSignal) {
  const { title } = await askForJson(textProvider, chapterTitlePrompt(memories, recent), ChapterTitleReply, "The model refused to title the chapter.", signal, {
    call: "chapterTitle",
  });
  return title;
}

/** Runs beside the Turn, so the player waits no longer. A missed memory costs nothing: the window keeps its Messages, and the next Turn asks again. */
async function nextMemory(
  textProvider: TextProvider,
  messages: Message[],
  sceneMemories: SceneMemory[],
  memoryStart: number,
  windowMessages: number,
  signal: AbortSignal,
) {
  const range = memoryDue(messages, sceneMemories, memoryStart, windowMessages);
  if (!range) return null;
  const batch = readable(messages.filter(({ id }) => id >= range.firstMessage && id <= range.lastMessage));
  try {
    return { ...range, ...(await askForMemory(textProvider, batch, sceneMemories.at(-1)?.text, signal)) };
  } catch (cause) {
    log.warning("turn", "Scene Memory missed", { reason: cause instanceof Error ? cause.message : "unknown" });
    return null;
  }
}

export async function askForJson<T>(
  textProvider: TextProvider,
  prompt: Prompt,
  schema: z.ZodType<T>,
  refusal: string,
  signal: AbortSignal,
  /**
   * `lessThinking` asks for that many levels below the player's Thinking from the first attempt. `reviewer` names the call's
   * model in the log. `hurried: false` fails a reply stopped at its thinking budget rather than ask for it with little thinking.
   * `call` names what the call is for in the log, as each call's token use is counted by it. `onOverthought` hears of a try that
   * thought past the limit, and has the next one think not at all, rather than a level less. `retryUnthinking`, asked after a
   * reply refused for what it holds, has every try from then on think not at all when it says so. `thinkingOff` has the first try
   * think not at all too, and `onOverBudget` hears of a try stopped at its thinking budget. `onText` hears each try's reply as it
   * streams, with the try's number.
   */
  {
    call,
    picture = false,
    thinkingScale,
    onOverthought,
    onOverBudget,
    onText,
    retryUnthinking,
    thinkingOff: unthinking = false,
    lessThinking: fewer = 0,
    thinkingBudget,
    thinkingMs,
    firstByteMs,
    reviewer = false,
    hurried = true,
    once = false,
  }: {
    call: string;
    picture?: boolean;
    thinkingScale?: number;
    onOverthought?: () => void;
    onOverBudget?: () => void;
    retryUnthinking?: () => boolean;
    onText?: (text: string, attempt: number) => void;
    thinkingOff?: boolean;
    lessThinking?: number;
    thinkingBudget?: number;
    thinkingMs?: number;
    firstByteMs?: number;
    reviewer?: boolean;
    hurried?: boolean;
    /** No second try, for a call the player waits on that the next Turn asks again. */
    once?: boolean;
  },
) {
  let generation: string | undefined;
  let id: string | undefined;
  let lessThinking = fewer;
  let thinkingOff = unthinking;
  let asked = prompt;
  for (let attempt = 1; ; attempt++) {
    const request = {
      schema: jsonSchemaOf(schema),
      call,
      picture,
      thinkingScale,
      lessThinking,
      thinkingBudget,
      thinkingMs,
      thinkingOff,
      firstByteMs,
      onText: (text: string) => onText?.(text, attempt),
      onGeneration: (each: string) => (generation = each),
      onCall: (each: string) => (id = each),
      signal,
    };
    try {
      return parseReply(await askNarrator(textProvider, asked, request, "", refusal), schema);
    } catch (cause) {
      if (!hurried && cause instanceof InvalidResponse && cause.cause === OVER_BUDGET) throw new ThinkingBudgetReached(OVER_BUDGET);
      // With why, as an unusable reply's own message is empty.
      if (once) throw cause instanceof InvalidResponse ? new Error(whyInvalid(cause), { cause }) : cause;
      retryIfInvalid(cause, attempt, "", { id, generation }, reviewer ? "reviewer" : "Narrator");
      const reason = whyInvalid(cause as InvalidResponse);
      // The same level would most likely think past the limit again.
      if (reason === OVERTHOUGHT) {
        lessThinking++;
        // A level lower too, for a model that must think, and as thinking left to the model is turned off only once lowered.
        thinkingOff ||= !!onOverthought;
        onOverthought?.();
      } else {
        asked = [...prompt, couldNotUse([reason, ...toldModel(cause)].join("; "))];
        if (retryUnthinking?.()) thinkingOff = true;
      }
      // Sent without thinking, as hurried tries sent at Low thought past the budget again (11 State Upkeeps in one bench play).
      if (reason === OVER_BUDGET) {
        thinkingOff = true;
        onOverBudget?.();
      }
    }
  }
}

function parseReply<T>(reply: string, schema: z.ZodType<T>) {
  // shortcut: this takes a code fence or prose around the JSON, but braces in that prose fail validation and retry, parse balanced braces if real models do that.
  const text = withoutThinking(reply);
  try {
    return schema.parse(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch (cause) {
    throw new InvalidResponse(undefined, { cause });
  }
}
