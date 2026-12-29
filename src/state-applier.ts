import { z } from "zod";
import { estimateTokens } from "./lore-activation";
import { TONE_MAX } from "./tones";

/** `content` is common knowledge, what a stranger would see or be told for the asking; `hidden`, whatever some keep from others, never reaches a narrating call unearned. */
export type LoreEntry = { title: string; keywords: string[]; content: string; hidden?: string; alwaysOn: boolean };

/** All an entry holds, for the calls that keep secrets rather than tell them. */
export const loreText = ({ content, hidden }: Pick<LoreEntry, "content" | "hidden">) => (hidden ? `${content}\n${hidden}` : content);

export type SetAside = { item: string; slot: "wearing" | "carrying"; place: string };

/**
 * `gist`: one line of the same scene, written with it from its Messages, sent in its place once a long story's memories pass the
 * ceiling (memory-gists.ts). Empty once the player edits the memory, whose own words then always go; none in a memory from before it.
 */
export type SceneMemory = { firstMessage: number; lastMessage: number; text: string; gist?: string };

/**
 * The tokens of Scene Memories past which the oldest go as their gists, about 1,200 Messages in, counted as estimateTokens counts. A
 * soft ceiling: a memory with no gist yet goes whole until one is written (memory-gists.ts).
 * shortcut: one number for every model, set from the bench; size it by the model's context if small local models need less.
 */
export const MEMORY_CEILING = 11_000;
/**
 * The bench's switches, set by its --memory-ceiling and --memory-drop: a lower ceiling, so a story it can afford to play is past it,
 * and its control, which drops the oldest memories rather than sending their gists.
 */
export const memoryCeiling = () => {
  const set = process.env.INKANDTHREAD_MEMORY_CEILING;
  const tokens = set === undefined || set === "" ? Number.NaN : Number(set);
  return Number.isFinite(tokens) && tokens >= 0 ? tokens : MEMORY_CEILING;
};
export const memoriesDrop = () => process.env.INKANDTHREAD_MEMORY_DROP === "1";

/** A Scene Memory as every prompt is sent it, `gisted` when its gist stands in for it. */
export type SentMemory = SceneMemory & { gisted?: true };

/**
 * The Scene Memories every prompt is sent: oldest first, each with a gist goes as its gist while the memories are over `ceiling`, so
 * a long story's prompt grows slowly. One the player edited goes whole. While one that would go as a gist has none yet, as in a Save
 * from before them catching up a gist a Turn, every memory goes whole, so the cached front changes once, not every Turn.
 */
export function memoriesSent(sceneMemories: SceneMemory[], ceiling = memoryCeiling()): SentMemory[] {
  const drop = memoriesDrop();
  let size = sceneMemories.reduce((sum, { text }) => sum + estimateTokens(text), 0);
  const sent: SentMemory[] = [];
  for (const memory of sceneMemories) {
    if (size <= ceiling || memory.gist === "") sent.push(memory);
    else if (drop) size -= estimateTokens(memory.text);
    else if (memory.gist === undefined) return sceneMemories;
    else {
      size -= estimateTokens(memory.text) - estimateTokens(memory.gist);
      sent.push({ ...memory, text: memory.gist, gisted: true });
    }
  }
  return sent;
}

export type State = {
  /**
   * `setAside`: what the PC took off or put down, newest last, with where, so what goes back on is what came off, as boots
   * taken off never came back and a put-back uniform changed colour. A Save from before it has none.
   */
  inventory: { wearing: string[]; carrying: string[]; setAside?: SetAside[] };
  status: { health: string; injuries: string[]; conditions: string[] };
  /**
   * `was`: their looks before a change dropped part of them, such as clothes taken off, until most of it is back. `usual`: their
   * lasting looks while `appearance` has a passing change, such as wet hair or something held, until they reach a new place.
   */
  npcs: { name: string; appearance: string; was?: string; usual?: string }[];
  /** What each NPC has learned or lived through in play, newest last, by name. Hidden from the player, as it can hold what the PC never saw. */
  npcKnows: Record<string, string[]>;
  scene: { location: string; visibleCast: string[] };
  /** Who has died in play, by name, so no one paints, plans for or asks a part of them. A Save from before it has none. */
  dead: string[];
  /** `summaries` says who each known NPC is, as the PC understands it. A Save from before them has none. */
  pcKnown: { facts: string[]; npcs: string[]; summaries?: Record<string, string> };
  /** What the PC knows is still unresolved. Unlike a Plot Thread, the player reads these. */
  looseEnds: string[];
  /**
   * The story day (storyTime's day) each Loose End set for a coming day falls on, by its words, so the Narrator is told the days to go,
   * as an exam "in a week" was sat the next morning while its date lived only in prose. A Save from before it has none.
   */
  looseEndsDay: Record<string, number>;
  /** The story's older Messages in about 100 words each, oldest first. The server sets each range, so a wrong memory can be traced to its source. */
  sceneMemories: SceneMemory[];
  worldBible: LoreEntry[];
  worldRules: string[];
  /** Each Plot Thread's truth: what really happened, who is behind it, what they want and what is hidden. It changes only when play reveals it. */
  plotThreads: string[];
  /**
   * Each Plot Thread's now, by its truth: what its people have done out of the PC's sight, which is true. World Moves On
   * rewrites it freely, as rewriting a thread's one text lost who was behind it and what it hid. A Save from before it has none.
   */
  threadsNow: Record<string, string>;
  /**
   * Each Plot Thread's plan, by its truth: the deed its people mean to do next and by when, which hasn't happened, apart from
   * the now, as a planned deed read as done had someone act on news the PC had outrun. A Save from before it has none, so its
   * now, which held both, reads as done.
   */
  threadsPlan: Record<string, string>;
  /**
   * Each Plot Thread's question, by its truth: what it turns on, fixed once when it begins, so each move asks only whether play has
   * answered it, as a question rewritten every move moved on with play and no thread closed in 160 rounds. A Save from before it has none.
   */
  threadsQuestion: Record<string, string>;
  /** Each Plot Thread's plan's due hour on storyTime's hours, by its truth, so code tells a move whose plan is due. */
  threadsDue: Record<string, number>;
  /**
   * By each Plot Thread's truth, who World Moves On gave their own part of it, kept in npcKnows. Apart from what they learn in
   * play, as a move took anything in npcKnows for their part and never gave the people with only that one. A Save from before it has none.
   */
  threadParts: Record<string, string[]>;
  /** By name, the words of each part World Moves On gave them, which the npcKnows cap keeps, as dropping the oldest lost people their own secrets. */
  npcParts: Record<string, string[]>;
  /**
   * By each Plot Thread's truth, who World Moves On gave only what they don't know of it, which npcKnows keeps nothing of, so
   * they count as given their part and aren't asked for it every move. A Save from before it has none.
   */
  threadUnknowing: Record<string, string[]>;
  summary: string;
  /** How many of the Narrator's replies the summary covers, as it is written only every few replies. 0 in a Save from before it, so its next reply writes one. */
  summaryReplies: number;
  /** Just the last few scenes, for the player. The Narrator never reads it back. */
  recentSummary: string;
  /** How many of the latest replies State Upkeep never recorded, as it failed or ran out of time, so the next one is sent them too. 0 in a Save from before it. */
  upkeepMissed: number;
  directorsNotes: string[];
  /** Here rather than on the Save, so a Revert undoes an edit to it. */
  worldBrief: string;
  /** The Tone the story is told in, as `Name: description` or the player's own, empty for none. Here so a Revert undoes a change. */
  tone: string;
  /** Closed Chapters, oldest first. A null `lastMessage` was closed after the latest Message, and the next Turn fills it in. */
  chapters: Chapter[];
  /** Whether the latest Narrator reply suggested ending the open Chapter. */
  chapterReady: boolean;
  /** Null until the Narrator first sets it, as in a Save from before Story Time. */
  storyTime: StoryTime | null;
  /** How the PC's body and face look now, once the story changes them. Empty until then, when the PC's own physicalTraits stand. */
  pcAppearance: string;
  /** The real era and region every picture resembles, set once so pictures don't drift between eras. Empty until the Narrator sets it. */
  era: string;
};

/**
 * `day` counts days since the Opening, as Narrators add whole numbers far better than they work an in-world calendar. `hours` counts
 * story hours since then, code adding up each reply's hours_passed, so it holds in any world's calendar. The player sees neither.
 */
export type StoryTime = { day: number; date: string; timeOfDay: string; hours?: number; dateDue?: boolean };

export type Chapter = { lastMessage: number | null; title: string };

export const openingState: State = {
  inventory: { wearing: [], carrying: [] },
  status: { health: "unhurt", injuries: [], conditions: [] },
  npcs: [],
  npcKnows: {},
  scene: { location: "", visibleCast: [] },
  dead: [],
  pcKnown: { facts: [], npcs: [] },
  looseEnds: [],
  looseEndsDay: {},
  sceneMemories: [],
  worldBible: [],
  worldRules: [],
  plotThreads: [],
  threadsNow: {},
  threadsPlan: {},
  threadsQuestion: {},
  threadsDue: {},
  threadParts: {},
  npcParts: {},
  threadUnknowing: {},
  summary: "",
  summaryReplies: 0,
  recentSummary: "",
  upkeepMissed: 0,
  directorsNotes: [],
  worldBrief: "",
  tone: "",
  chapters: [],
  chapterReady: false,
  storyTime: null,
  pcAppearance: "",
  era: "",
};

const stringList = z.array(z.string());

/** What each Snapshot section must hold, for a Save that comes from outside the app. */
export const StateSections = {
  inventory: z.object({
    wearing: stringList,
    carrying: stringList,
    setAside: z.array(z.object({ item: z.string(), slot: z.enum(["wearing", "carrying"]), place: z.string() })).optional(),
  }),
  status: z.object({ health: z.string(), injuries: stringList, conditions: stringList }),
  npcs: z.array(z.object({ name: z.string(), appearance: z.string(), was: z.string().optional(), usual: z.string().optional() })),
  npcKnows: z.record(z.string(), stringList),
  scene: z.object({ location: z.string(), visibleCast: stringList }),
  dead: stringList,
  pcKnown: z.object({ facts: stringList, npcs: stringList, summaries: z.record(z.string(), z.string()).optional() }),
  looseEnds: stringList,
  looseEndsDay: z.record(z.string(), z.number().int()),
  sceneMemories: z.array(z.object({ firstMessage: z.number().int(), lastMessage: z.number().int(), text: z.string(), gist: z.string().optional() })),
  worldBible: z.array(z.object({ title: z.string(), keywords: stringList, content: z.string(), hidden: z.string().optional(), alwaysOn: z.boolean() })),
  worldRules: stringList,
  plotThreads: stringList,
  threadsNow: z.record(z.string(), z.string()),
  threadsPlan: z.record(z.string(), z.string()),
  threadsQuestion: z.record(z.string(), z.string()),
  threadsDue: z.record(z.string(), z.number()),
  threadParts: z.record(z.string(), stringList),
  npcParts: z.record(z.string(), stringList),
  threadUnknowing: z.record(z.string(), stringList),
  summary: z.string(),
  summaryReplies: z.number().int().nonnegative(),
  recentSummary: z.string(),
  upkeepMissed: z.number().int().nonnegative(),
  directorsNotes: stringList,
  worldBrief: z.string(),
  tone: z.string(),
  chapters: z.array(z.object({ lastMessage: z.number().int().nullable(), title: z.string() })),
  chapterReady: z.boolean(),
  storyTime: z
    .object({ day: z.number().int(), date: z.string(), timeOfDay: z.string(), hours: z.number().optional(), dateDue: z.boolean().optional() })
    .nullable(),
  pcAppearance: z.string(),
  era: z.string(),
} satisfies { [Section in keyof State]: z.ZodType<State[Section]> };

const nonEmpty = z.string().min(1);
const statusKind = z.enum(["injuries", "conditions"]);

/** The most story hours ahead a plan may fall due, as one timed for days off would stand while play made it absurd. */
export const MAX_PLAN_HOURS = 12;

/** How a reply moves Story Time on: set_story_time without its op, which State Upkeep gives as a field of its own. */
export const StoryTimeMove = z.object({
  days_passed: z.number().int().min(0),
  // Missing reads as unknown, so a reply from before it still moves the clock by its words.
  hours_passed: z.preprocess((hours) => hours ?? null, z.number().min(0).nullable()),
  date: nonEmpty.nullable(),
  time_of_day: nonEmpty,
});
export const StateOperation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_item"), slot: z.enum(["wearing", "carrying"]), item: nonEmpty }),
  z.object({ op: z.literal("remove_item"), item: nonEmpty }),
  z.object({ op: z.literal("set_health"), health: nonEmpty }),
  z.object({ op: z.literal("add_status"), kind: statusKind, text: nonEmpty }),
  z.object({ op: z.literal("remove_status"), kind: statusKind, text: nonEmpty }),
  z.object({ op: z.literal("add_npc"), name: nonEmpty, appearance: nonEmpty }),
  z.object({
    op: z.literal("update_npc"),
    name: nonEmpty,
    appearance: nonEmpty,
    // A redraw costs a picture, and the looks change for wet hair or a mark the scene picture needs but the portrait doesn't.
    portrait: z
      .boolean()
      .nullable()
      .default(null)
      .describe(
        "true only for a change their portrait should show: clothes put on, taken off or changed, a haircut or new hair colour, a scar, a lasting wound or a change of build; false for what passes with the scene, such as wet hair, a mark that fades or dirt",
      ),
  }),
  z.object({ op: z.literal("merge_npc"), name: nonEmpty, into: nonEmpty }),
  z.object({
    op: z.literal("npc_dies"),
    name: nonEmpty.describe("only an NPC whose death this narration shows, as the state names them, never one who is just there"),
  }),
  z.object({
    op: z.literal("npc_learns"),
    name: nonEmpty,
    fact: nonEmpty.describe(
      "one short sentence of what this NPC learned or lived through in play, in the third person, naming everyone in it as they know them",
    ),
  }),
  z.object({ op: z.literal("set_scene"), location: nonEmpty, visible_cast: z.array(nonEmpty) }),
  z.object({ op: z.literal("add_known_fact"), fact: nonEmpty }),
  z.object({ op: z.literal("update_known_fact"), fact: nonEmpty, replacement: nonEmpty }),
  z.object({ op: z.literal("remove_known_fact"), fact: nonEmpty }),
  z.object({ op: z.literal("add_known_npc"), name: nonEmpty }),
  z.object({ op: z.literal("set_known_npc_summary"), name: nonEmpty, summary: nonEmpty }),
  z.object({
    op: z.literal("add_loose_end"),
    loose_end: nonEmpty,
    // State Upkeep's alone, as the Narrator no longer adds Loose Ends. A bad one loses only the day, not the Loose End. Never 0, as
    // given 0, a fast Scribe dated 13 of 15 Loose Ends that were only open now, each passing the cap.
    in_days: z
      .number()
      .int()
      .min(1)
      .nullable()
      .default(null)
      .catch(null)
      .describe(
        "only for one set for a later day, the days from where the reply ends until it; to date one loose_ends holds that days_to_go lacks, or move one the reply moves to another day, give it again copied exactly; otherwise null",
      ),
  }),
  z.object({ op: z.literal("resolve_loose_end"), loose_end: nonEmpty }),
  z.object({
    op: z.literal("add_lore_entry"),
    title: nonEmpty,
    keywords: z.array(nonEmpty).min(1),
    content: nonEmpty,
  }),
  z.object({
    op: z.literal("update_lore_entry"),
    title: nonEmpty,
    keywords: z.array(nonEmpty).min(1),
    content: nonEmpty,
  }),
  z.object({
    op: z.literal("update_plot_thread"),
    thread: nonEmpty,
    now: nonEmpty,
    truth: nonEmpty.nullable().default(null),
  }),
  z.object({ op: z.literal("set_pc_appearance"), appearance: nonEmpty }),
  z.object({ op: z.literal("set_era"), era: nonEmpty }),
  z.object({ op: z.literal("set_story_time"), ...StoryTimeMove.shape }),
]);
export type StateOperation = z.infer<typeof StateOperation>;

/** How a portrait shows someone: their lasting looks, without a passing change. */
export const usualLooks = ({ appearance, usual }: State["npcs"][number]) => usual ?? appearance;

const findNpc = (state: State, name: string) => state.npcs.find((npc) => npc.name === name);

export const named = (full: string, mark: string) => full.toLowerCase() === mark.toLowerCase() || full.toLowerCase().split(" ").includes(mark.toLowerCase());

/** How many letters must change to turn one word into the other. */
function editDistance(one: string, other: string) {
  let row = Array.from({ length: other.length + 1 }, (_, at) => at);
  for (let at = 1; at <= one.length; at++) {
    const next = [at];
    for (let to = 1; to <= other.length; to++) next[to] = Math.min(row[to]! + 1, next[to - 1]! + 1, row[to - 1]! + (one[at - 1] === other[to - 1] ? 0 : 1));
    row = next;
  }
  return row[other.length]!;
}

/** Narrators shorten names, so part of one counts when it can only mean one person. */
export function findPerson<Npc extends { name: string }>(npcs: Npc[], mark: string) {
  const exact = npcs.find(({ name }) => name === mark);
  if (exact) return exact;
  // Or every word of it a name of theirs, as a speaker named without their title was added as a second person and portrait.
  // Its title left out where a full name remains, as a thread's "Reverend Amos Thorne" and a page's "Amos Thorne" were kept as two
  // people, but not from "Mrs. Owen", who is no Owen Kade.
  const untitled = mark.split(/\s+/).filter((word) => !TITLES.has(word.toLowerCase().replace(/\.$/, "")));
  const words = untitled.length >= 2 ? untitled : mark.split(/\s+/);
  // Or a lowercase particle of the name before any epithet, such as "al-Fahmy" or "bint", in any case, as "Yusuf al-Fahmy" wasn't
  // found as "Yusuf al-Fahmy, the Drowned Apprentice" and his scene marks were drawn as a stranger's, unchecked (#226).
  const ofName = (name: string, word: string) =>
    nameForms(name).includes(word) ||
    name
      .split(",")[0]!
      .split(/\s+/)
      .some((part) => /^\p{Ll}/u.test(part) && part.toLowerCase() === word.toLowerCase());
  const partly = npcs.filter(({ name }) => named(name, mark) || (nameForms(name).includes(words[0]!) && words.every((word) => ofName(name, word))));
  if (partly.length === 1) return partly[0];
  // Or, matching no one, every word after its first where two or more remain, as a garbled "Rerend Amos Thorne" became a
  // second person.
  const rest = mark.split(/\s+/).slice(1);
  const byRest =
    partly.length === 0 && rest.length >= 2 ? npcs.filter(({ name }) => nameForms(name).includes(rest[0]!) && rest.every((word) => ofName(name, word))) : [];
  return byRest.length === 1 ? byRest[0] : undefined;
}

/**
 * Whether two names may be one person: one a form of the other, either way, each tested alone, as findPerson finds no one for a
 * short name two people share. Only with one given name, so siblings sharing every later name ("Maria Garcia Lopez", "Juan
 * Garcia Lopez") and a name that is only a word of a description ("Grey", "Man in grey coat") are two people.
 */
export const samePerson = (one: string, other: string) =>
  givenName(one) !== undefined && givenName(one) === givenName(other) && (!!findPerson([{ name: other }], one) || !!findPerson([{ name: one }], other));

const nameWords = (name: string) =>
  name
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[,.;:!?]+$/u, "").replace(/['’]s$/u, ""));

/**
 * Who a state operation names, by findPerson, but a shorter name only where it holds their given name or is their surname
 * alone, as a son "Owen Price" not yet added took his father "Thomas Owen Price"'s looks, place in view and Journal entry.
 */
export function findNamed<Npc extends { name: string }>(npcs: Npc[], mark: string) {
  const found = findPerson(npcs, mark);
  if (!found || found.name.toLowerCase() === mark.toLowerCase()) return found;
  // Their name before any epithet, as in "Hamid, keeper of the sluice", without an initial, as in "J. Robert Oppenheimer".
  const full = found.name.split(",")[0]!;
  const untitled = nameWords(full).filter((word) => !TITLES.has(word) && word.length > 1);
  // And without epithets and titles that are also names while two words remain, as "Prince Aldric Varn" and "Old Tom Barker"
  // weren't found as "Aldric" and "Tom", but "Earl Hines" is still Earl (#268).
  const plain = untitled.filter((word) => !LEADING.has(word));
  const own = plain.length >= 2 ? plain : untitled;
  const words = nameWords(mark);
  // Or their surname alone, the last word before a trailing epithet too, as "Owen Kade the Elder" is Kade, and anyone named by
  // titles alone, as "The Captain".
  const surnames = [own.at(-1), nameWords(full.split(/\s+the\s+/i)[0]!).at(-1)];
  return own.length === 0 || words.includes(own[0]!) || (words.length === 1 && surnames.includes(words[0])) ? found : undefined;
}

// Epithets and titles that are also names (Old Man, Neil Young, Earl Hines, Duke Ellington), so kept out of TITLES.
// shortcut: a short English-leaning list, add a word if a short name of someone it leads is refused.
const LEADING = new Set(
  "old young big little king queen prince duke baron earl major general chief mayor master judge abbot sheriff marshal warden ser don madame nurse agent elder".split(
    " ",
  ),
);

const itemWords = (item: string) =>
  ` ${
    item
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") ?? ""
  } `;
/** Whether two items are one: the same words, or one holding all of the other's two words or more in a row. */
export const sameItem = (held: string, item: string) => {
  const [shorter, longer] = [itemWords(held), itemWords(item)].sort((a, b) => a.length - b.length) as [string, string];
  return shorter === longer || (shorter.trim().includes(" ") && longer.includes(shorter));
};

const COUNT = /^ (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|some|\p{N}+) /u;
/** An item's words without its count or plurals, as "two clay jars" told again is "one clay jar". */
const uncounted = (item: string) =>
  itemWords(item)
    .replace(COUNT, " ")
    .replace(/(s|x|z|ch|sh)es /g, "$1 ")
    .replace(/(\p{L}{3,})s /gu, "$1 ")
    .replace(/ s /g, " ");
/** Whether an item added is one put down a moment before, told again with another count: never one only sharing words, as a grey cloak changed for a blue one. */
const restates = (was: string, item: string) => uncounted(was) === uncounted(item);
const SMALL_WORDS = new Set(["a", "an", "the", "of", "and", "in", "on", "with", "by", "from", "for", "to", "at"]);
/** Whether the shorter of two items, three words or more, has all its words but one in eight in the other, never a key named for another room, as "sealed copy of the bond" told again as "sealed copy of the bond, in her hand". */
const mostWordsOf = (one: string, other: string) => {
  // Without the small words, as "of" and "the" made an original and its copy look alike.
  const [shorter, longer] = [uncounted(one), uncounted(other)]
    .map((words) =>
      words
        .trim()
        .split(" ")
        .filter((word) => !SMALL_WORDS.has(word)),
    )
    .sort((a, b) => a.length - b.length) as [string[], string[]];
  return shorter.length >= 3 && shorter.filter((word) => longer.includes(word)).length >= shorter.length * 0.85;
};
/** Whether a remove names a held thing in fewer words, two or more, as "uniform boots" for "black uniform boots"; never in more, as "a letter from the captain" isn't the PC's own letter. */
const shortFor = (held: string, item: string) => {
  const named = uncounted(item);
  return named.trim().includes(" ") && uncounted(held).includes(named);
};

/** How many words of someone's looks a change must drop for the old looks to be kept, as one word is rewording. */
const DROPPED_WORDS = 3;
/** The most set-aside things kept, newest last. */
const ASIDE_KEPT = 8;
const looksWords = (looks: string) => looks.toLowerCase().match(/\p{L}{4,}/gu) ?? ([] as string[]);
// Every word, as "red hair" and "tan hair" differ by a short one.
// Every word in order, as "red hair" and "tan hair" differ by a short one, and "grey hair, black beard" isn't "black hair, grey beard".
const allWords = (looks: string) => (looks.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
const sameWords = (one: string, other: string) => allWords(one) === allWords(other);
const mostlyIn = (was: string, now: string) => {
  const words = looksWords(was);
  return words.filter((word) => looksWords(now).includes(word)).length >= words.length * 0.7;
};
/** Keeps what the PC took off or put down, with where, as removing it lost it for good. */
function setAside(state: State, item: string, slot: SetAside["slot"]) {
  const kept = (state.inventory.setAside ?? []).filter((thing) => !sameItem(thing.item, item));
  state.inventory.setAside = [...kept, { item, slot, place: state.scene.location }].slice(-ASIDE_KEPT);
}

/** The days of the Loose Ends still open, as one taken off and later written again in the same words never gets its old day back. */
const daysStillOpen = (looseEnds: string[], days: Record<string, number>) =>
  Object.fromEntries(Object.entries(days).filter(([end]) => looseEnds.includes(end)));

function take(list: string[], value: string) {
  const index = list.indexOf(value);
  if (index === -1) return false;
  list.splice(index, 1);
  return true;
}

// Status reads as words in the story, never as points or percentages.
// shortcut: spelled-out numbers pass and only the Narrator prompt stops them, screen them if models write them.
export const hasNumber = (text: string) => /\p{N}/u.test(text);

/** The most injuries, and the most conditions, the PC keeps, so the status the player reads stays a line or two. */
export const MAX_STATUS = 3;

/** The most Plot Threads the Narrator keeps open, so it isn't pulling on a dozen at once. A world starts with three to six. */
export const MAX_PLOT_THREADS = 8;

/** Past this many, the Scribe folds the oldest of what an NPC knows into one entry, so the lists of a crowded scene stay a few lines each. */
export const FOLD_NPC_KNOWS = 12;
/** The most an NPC's list keeps, dropping the oldest, only reached when folding fails. */
export const MAX_NPC_KNOWS = 20;
// Of those, how many may be parts of threads, which the cap keeps.
// Five, as with a fold's summary and the newest facts more would be due for folding again at once.
const MAX_PARTS = 5;

// Saying what someone doesn't know, which an NPC's list read as what they do, and which goes stale once they learn it.
// Any verb of knowing or learning denied, or with nothing or no one as what is known, as "has not heard of", "heard nothing of"
// and "knows of no" reached the lists.
const UNKNOWING =
  /\b(?:(?:does|did|do|has|have|had|is|was|were)(?:n't| not)(?: yet)? (?:know|heard|seen|learned|learnt|been told|aware)|(?:knows?|knew|heard|seen|saw|learned|learnt|been told)(?: yet)? (?:nothing|none|of no(?:ne|thing)?|no one|of no one)|knows? no\b|but nothing (?:yet )?(?:of|about)|(?:has|have|had) (?:never|no idea)|never (?:learned|learnt|heard|knew|saw|been told)|no idea|unaware|but not (?:what|who|whom|where|when|why|how|whether|that|of|about)\b)/i;
// Clauses split where a fact goes on, keeping the joining word with the clause it starts. "But" without a comma too, as "has
// the evidence but has heard nothing of" was one clause.
const CLAUSES = /(\s*;\s*|,\s+(?=(?:but|and|though|yet|while|nor)\b)|\s+(?=but\b))/i;

/** What someone learns as it is kept: without a trailing run of symbols, as a reviewer's "+#+#+#" was kept and sent in every prompt after, and as knownOnly has it. */
export const cleanKnown = (fact: string) => knownOnly(fact.replace(/[^\p{L}\p{N}\s.!?"'’)]{3,}$/u, "").trim());

/** A fact an NPC learns without its clauses saying what they don't know, or "" when that is all it says. */
export function knownOnly(fact: string) {
  if (!UNKNOWING.test(fact)) return fact;
  const pieces = fact.split(CLAUSES);
  const kept: string[] = [];
  for (let at = 0; at < pieces.length; at += 2) {
    const clause = pieces[at]!;
    if (UNKNOWING.test(clause) || /^nor\b/i.test(clause)) continue;
    kept.push(kept.length === 0 ? clause.replace(/^(?:but|and|though|yet|while)\s+/i, "") : `${pieces[at - 1]}${clause}`);
  }
  const text = kept.join("").trim();
  if (!/\p{L}{2}/u.test(text)) return "";
  return `${text[0]!.toUpperCase()}${text.slice(1).replace(/[\s,;:]+$/, "")}${/[.!?]$/.test(text) ? "" : "."}`;
}

function addOnce(list: string[], value: string) {
  if (list.includes(value)) return false;
  list.push(value);
  return true;
}

/**
 * Puts `replacement` where `value` was, or on the end if `value` isn't there, as a long text is easily miscopied and
 * that isn't worth a whole response. If `replacement` is already there, the two versions become one.
 */
function replaceOnce(list: string[], value: string, replacement: string) {
  const index = list.indexOf(value);
  take(list, value);
  if (!list.includes(replacement)) list.splice(index === -1 ? list.length : index, 0, replacement);
}

// Words shorter than four letters are skipped too, so these are only the common longer ones.
const COMMON_WORDS = new Set([
  "that",
  "this",
  "with",
  "from",
  "they",
  "their",
  "them",
  "have",
  "been",
  "will",
  "into",
  "when",
  "what",
  "were",
  "than",
  "then",
  "there",
  "about",
  "would",
  "which",
  "while",
]);
const wordsOf = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu)
      ?.filter((word) => !COMMON_WORDS.has(word)),
  );

/**
 * The thread `text` names: itself, or else the one sharing most of its words, as Narrators paraphrase a long thread they
 * were told to copy. Threads in one story share names, so it takes half the longer one's words, and a tie is no match.
 */
export function closestThread(threads: string[], text: string) {
  if (threads.includes(text)) return text;
  const words = wordsOf(text);
  const scored = threads.map((thread) => {
    const theirs = wordsOf(thread);
    return { thread, score: [...words].filter((word) => theirs.has(word)).length / Math.max(words.size, theirs.size, 1) };
  });
  const [best, next] = scored.sort((a, b) => b.score - a.score);
  return best && best.score >= 0.5 && best.score !== next?.score ? best.thread : undefined;
}

/**
 * Makes `name` and `into` one person, or renames `name` if `into` isn't in the state. Someone already gone is no reason to
 * lose a response. Portraits stay as they are, so a Revert needs nothing undone: the known list hides the merged one's.
 */
function mergeNpc(state: State, mark: string, into: string) {
  // By the name in the state, as a reply may shorten it, and the portrait follows that name.
  const npc = findNamed(state.npcs, mark);
  if (!npc || npc.name === into) return;
  const { name } = npc;
  const { pcKnown, scene } = state;
  // The merged one's looks where the kept one has none, as an Important Character may be added without looks.
  const kept = findNpc(state, into);
  const bare = kept && !usualLooks(kept).trim();
  if (kept) state.npcs = state.npcs.filter((other) => other !== (bare ? kept : npc));
  if (!kept || bare) npc.name = into;
  if (pcKnown.npcs.includes(name)) replaceOnce(pcKnown.npcs, name, into);
  if (scene.visibleCast.includes(name)) replaceOnce(scene.visibleCast, name, into);
  if (state.dead.includes(name)) state.dead = [...new Set(state.dead.map((dead) => (dead === name ? into : dead)))];
  const { [name]: summary, ...summaries } = pcKnown.summaries ?? {};
  if (summary !== undefined) pcKnown.summaries = { [into]: summary, ...summaries };
  mergeNpcKnows(state, name, into);
}

/** At most MAX_NPC_KNOWS of what someone knows, dropping the oldest, but never their parts, as those were their secrets. */
const capped = (knows: string[], parts: string[] = []) => {
  const learned = knows.filter((fact) => !parts.includes(fact));
  const room = learned.slice(Math.max(0, learned.length - Math.max(0, MAX_NPC_KNOWS - (knows.length - learned.length))));
  return knows.filter((fact) => parts.includes(fact) || room.includes(fact));
};
const own = (record: Record<string, string[]>, name: string) => (Object.hasOwn(record, name) ? record[name]! : []);

const denies = (text: string) => /\b(?:not|never|no|nothing|none|nobody)\b|n't\b/i.test(text);
// Names and numbers in order, which the same fact in other words keeps, as "Kit saw Ann" and "Kit saw Tom" share every longer word.
const namesOf = (text: string) => (text.match(/\p{N}+|\p{Lu}\p{L}*/gu) ?? []).join(" ");
/**
 * The same fact in other words: three or more of its words shared, most of them, the same names and numbers in the same order,
 * and both saying or both denying it, as reworded repeats got past an exact match while "is alive" and "is not alive" are a
 * correction, not a repeat.
 */
export function alike(a: string, b: string) {
  const [one, two] = [wordsOf(a), wordsOf(b)];
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared >= 3 && shared / new Set([...one, ...two]).size >= 0.7 && namesOf(a) === namesOf(b) && denies(a) === denies(b);
}

/**
 * `fact` added to what someone knows as the newest, in place of all it says again in other words, and so in their parts, as
 * the newer has it as it now stands and a part reworded must stay one.
 */
function relearn(knows: string[], parts: string[], fact: string) {
  const old = knows.filter((other) => other !== fact && alike(other, fact));
  const wasPart = old.some((other) => parts.includes(other));
  return {
    knows: [...knows.filter((other) => other !== fact && !old.includes(other)), fact],
    parts: wasPart ? [...parts.filter((part) => !old.includes(part)), fact] : parts,
  };
}

function mergeNpcKnows(state: State, name: string, into: string) {
  // Who holds a thread's part under the new name too, by another form of the old as World Moves On wrote it, unless that form
  // could name someone else, met or not, as "Old Tam" shares no word with "Ferryman" and was asked for his part again.
  const others = [...state.npcs.map((npc) => npc.name), ...Object.keys(state.npcKnows), ...Object.keys(state.npcParts)].filter(
    (other) => other !== name && other !== into,
  );
  const names = (one: string, other: string) => findPerson([{ name: one }], other) !== undefined || findPerson([{ name: other }], one) !== undefined;
  const theirs = (entry: string) => entry === name || (names(name, entry) && !others.some((other) => names(other, entry)));
  const renamed = (record: Record<string, string[]>) =>
    Object.fromEntries(Object.entries(record).map(([truth, names]) => [truth, [...new Set(names.map((entry) => (theirs(entry) ? into : entry)))]]));
  state.threadParts = renamed(state.threadParts);
  state.threadUnknowing = renamed(state.threadUnknowing);
  if (Object.hasOwn(state.npcParts, name)) {
    const { [name]: given = [], ...parts } = state.npcParts;
    state.npcParts = { ...parts, [into]: [...new Set([...own(parts, into), ...given])] };
  }
  if (!Object.hasOwn(state.npcKnows, name)) return;
  const { [name]: knew = [], ...knows } = state.npcKnows;
  // The kept one's own last, shared ones too, so the cap drops the other's first, and either's reworded repeats once.
  let merged = { knows: knew.filter((fact) => !own(knows, into).includes(fact)), parts: own(state.npcParts, into) };
  for (const fact of own(knows, into)) merged = relearn(merged.knows, merged.parts, fact);
  if (merged.parts !== own(state.npcParts, into)) state.npcParts = { ...state.npcParts, [into]: merged.parts };
  state.npcKnows = { ...knows, [into]: capped(merged.knows, merged.parts) };
}

/** The truth this reply amended each Plot Thread's to. */
/** `putDown`, the items this reply removed, and `renamed`, those an add gave a fuller name, by their words; `addedBefore`, what operations before these in the same Turn added. */
type ThreadsSoFar = {
  became: Map<string, string>;
  held?: Set<string>;
  putDown?: Set<string>;
  renamed?: Set<string>;
  addedBefore?: Set<string>;
  retold?: number;
  secretsTold?: number;
};

/**
 * The open thread `text` names, followed to what this reply made of it, so that a thread already changed is never matched
 * to another that shares its words.
 */
function namedThread(state: State, text: string, { became }: ThreadsSoFar) {
  // Only those the prompt showed, as a Save from before the limit can hold more.
  const shown = state.plotThreads.slice(0, MAX_PLOT_THREADS);
  // Once each, as a thread in two lists would tie with itself and match nothing.
  const named = closestThread([...new Set([...shown, ...became.keys()])], text);
  if (named === undefined || shown.includes(named)) return named;
  let now: string | undefined = named;
  // A few steps at most, in case a reply rewrites a thread back and forth.
  for (let step = 0; now !== undefined && !shown.includes(now) && became.has(now) && step < MAX_PLOT_THREADS; step++) now = became.get(now);
  return now;
}

/** Changes `state` and returns nothing, or returns why `operation` is disproved, having changed nothing. The reason goes to the Server Log, so it never quotes the operation. */
function apply(state: State, operation: StateOperation, threads: ThreadsSoFar = { became: new Map() }, pcTraits = ""): string | undefined {
  switch (operation.op) {
    case "add_item": {
      // As the Narrator wrote who the PC met, or brought along, into what they wear and carry.
      // And a whole sentence, as State Upkeep wrote notes on what others did into what the PC carries.
      if (isPerson(state, operation.item) || /[.!?]$/.test(operation.item.trim())) return NOT_AN_ITEM;
      // What was set aside comes back in its own words and slot, as a uniform put back on came back another colour.
      const aside = state.inventory.setAside ?? [];
      // Put down earlier in this same reply, it is that thing moved or told again, in the add's words and slot, as a count restated
      // by a remove and an add left two jars set aside where none were left.
      const again = aside.findIndex(({ item }) => threads.putDown?.has(item) && restates(item, operation.item));
      if (again >= 0) {
        threads.putDown!.delete(aside.splice(again, 1)[0]!.item);
        state.inventory.setAside = aside;
        state.inventory[operation.slot].push(operation.item);
        return;
      }
      const back = aside.findIndex(({ item }) => sameItem(item, operation.item));
      const held = [...state.inventory.wearing, ...state.inventory.carrying].some((item) => sameItem(item, operation.item));
      if (back >= 0 && !held) {
        const [thing] = aside.splice(back, 1);
        state.inventory.setAside = aside;
        state.inventory[thing!.slot].push(thing!.item);
        return;
      }
      // Worn or carried, the same thing held twice was the same notebook three times and a shawl both worn and carried. A fuller
      // name replaces the old where it is, as models restate what is held with how it is now.
      // The same words twice in one reply may be two of a thing, as "two lengths of rope" are, so only one held before it repeats.
      for (const list of [state.inventory.wearing, state.inventory.carrying]) {
        const at = list.findIndex((held) => sameItem(held, operation.item));
        if (at < 0) continue;
        if (itemWords(list[at]!) !== itemWords(operation.item)) {
          list[at] = operation.item;
          threads.renamed?.add(operation.item);
        } else if (!threads.held?.has(itemWords(operation.item))) break;
        else return "already there";
        return;
      }
      // Most of the words of a thing the Narrator added this Turn is State Upkeep telling it again, as each kept its own wording
      // of one paper and the PC carried three twice. Only across the two, so one reply's two like things stay two.
      // Only where one thing so matches, as two would be a guess.
      const alike = (["wearing", "carrying"] as const).flatMap((slot) =>
        state.inventory[slot].filter((held) => threads.addedBefore?.has(held) && mostWordsOf(held, operation.item)).map((held) => ({ slot, held })),
      );
      if (alike.length === 1) {
        const { slot, held } = alike[0]!;
        // In the slot the add gives, as one told again may be the same cloak put on.
        state.inventory[slot].splice(state.inventory[slot].indexOf(held), 1);
        state.inventory[operation.slot].push(operation.item);
        threads.renamed?.add(operation.item);
        threads.retold = (threads.retold ?? 0) + 1;
        return;
      }
      state.inventory[operation.slot].push(operation.item);
      return;
    }
    case "remove_item": {
      for (const slot of ["carrying", "wearing"] as const)
        if (take(state.inventory[slot], operation.item)) {
          setAside(state, operation.item, slot);
          threads.putDown?.add(operation.item);
          return;
        }
      const near = (["carrying", "wearing"] as const).flatMap((slot) =>
        state.inventory[slot].filter((held) => sameItem(held, operation.item)).map((held) => ({ slot, held })),
      );
      // The old name of what an add just gave a fuller one, as a reply adds the new and removes the old: it is the same thing, still held.
      if (near.some(({ held }) => threads.renamed?.has(held))) return;
      // Otherwise the one thing held under a fuller name, as removes so named were dropped and a covenant locked away came back.
      if (near.length === 1 && shortFor(near[0]!.held, operation.item)) {
        const { slot, held } = near[0]!;
        take(state.inventory[slot], held);
        setAside(state, held, slot);
        threads.putDown?.add(held);
        return;
      }
      return near.length > 0 ? undefined : isPerson(state, operation.item) ? NOT_AN_ITEM : "not held";
    }
    case "set_health":
      if (hasNumber(operation.health)) return "has a number";
      state.status.health = operation.health;
      return;
    case "add_status":
      if (hasNumber(operation.text)) return "has a number";
      if (othersBody(state, operation.kind, operation.text)) return OTHERS_BODY;
      if (!addOnce(state.status[operation.kind], operation.text)) return "already there";
      // The oldest goes, as Narrators often forget to remove what has passed.
      state.status[operation.kind] = state.status[operation.kind].slice(-MAX_STATUS);
      return;
    case "remove_status":
      if (take(state.status[operation.kind], operation.text)) return undefined;
      return othersBody(state, operation.kind, operation.text) ? OTHERS_BODY : "not there";
    case "add_npc": {
      // No two people share a name, so adding someone already there gives them the looks they now have, as update_npc would.
      // By another form of a full name with a title too, as a garbled speaker label, "Rerend Amos Thorne", was added as a second
      // person and portrait. Only three words or more, so a short name spelled otherwise, "mara" beside "Mara", stays its own.
      const titled = operation.name.split(/\s+/).length >= 3;
      const found = titled ? findPerson(state.npcs, operation.name) : undefined;
      // Only where its first word is a title, or a misspelling of one or of their own name, so a father "Thomas Owen Price" isn't
      // taken for Owen Price.
      const first = operation.name.split(/\s+/)[0]!.toLowerCase().replace(/\.$/, "");
      const forms = [...TITLES, ...(found?.name.toLowerCase().split(/\s+/) ?? [])];
      const same = found && (TITLES.has(first) || forms.some((word) => word.length >= 5 && first.length >= 5 && editDistance(first, word) <= 2));
      const npc = findNpc(state, operation.name) ?? (same ? found : undefined);
      if (npc) {
        npc.appearance = lasting(operation.appearance);
        delete npc.usual;
      } else state.npcs.push({ name: operation.name, appearance: lasting(operation.appearance) });
      // What World Moves On gave them to know before they were met, under the name a thread gave them.
      const unmet = Object.keys(state.npcKnows).find(
        (name) => name !== operation.name && !findNpc(state, name) && (findPerson([{ name }], operation.name) || findPerson([{ name: operation.name }], name)),
      );
      if (unmet) mergeNpcKnows(state, unmet, operation.name);
      return;
    }
    case "update_npc": {
      // By a shorter form of their name too, as a reply's "Shen" for "Shen Yü" was refused as no such NPC.
      const npc = findNamed(state.npcs, operation.name);
      if (!npc) return "no such NPC";
      const appearance = lasting(operation.appearance);
      // A passing change, or one told again in much the same words without saying the portrait should show it, as State Upkeep,
      // sent the passing looks, restated them and they stayed for good. Never someone's first looks, which would pass back to none.
      const passing =
        (operation.portrait === false && usualLooks(npc).trim() !== "") ||
        (npc.usual !== undefined && operation.portrait !== true && mostlyIn(appearance, npc.appearance) && mostlyIn(npc.appearance, appearance));
      // The looks before a change dropped words of them, kept until most are back, as clothes taken off came back invented.
      // shortcut: by words, so looks reworded rather than reduced keep a stale `was` a while; compare by meaning if one misleads.
      if (npc.was && mostlyIn(npc.was, appearance)) delete npc.was;
      // Against their lasting looks, so a passing change never becomes what goes back on.
      else if (!npc.was && looksWords(usualLooks(npc)).filter((word) => !looksWords(appearance).includes(word)).length >= DROPPED_WORDS)
        npc.was = usualLooks(npc);
      // A passing change keeps the lasting looks aside, as one stored for good, a jacket held shut over letters, was repeated in
      // every prompt after and pulled the letters back into it.
      if (passing) npc.usual ??= npc.appearance;
      else delete npc.usual;
      npc.appearance = appearance;
      return;
    }
    case "merge_npc":
      mergeNpc(state, operation.name, operation.into);
      return;
    case "npc_dies": {
      // Their state name, as the narration may shorten it, and none for a stranger, as a reply can't be refused for one.
      // shortcut: the Narrator's alone, not State Upkeep's, which reads only the page and would mark a faked death; add it there if deaths go unrecorded.
      const name = findNamed(state.npcs, operation.name)?.name;
      if (!name) return "no such NPC";
      addOnce(state.dead, name);
      return;
    }
    case "npc_learns": {
      // A reply squeezed by its schema can send a scrap here, and then they just know less.
      const name = findNamed(state.npcs, operation.name)?.name;
      if (!name) return "no such NPC";
      if (!/\p{L}/u.test(operation.fact)) return "no words";
      const fact = cleanKnown(operation.fact);
      if (!fact) return "only what they don't know";
      // Own keys only, as a name such as "constructor" would find what every object has.
      const knows = Object.hasOwn(state.npcKnows, name) ? state.npcKnows[name]! : [];
      if (knows.includes(fact)) return "already there";
      const next = relearn(knows, own(state.npcParts, name), fact);
      if (next.parts !== own(state.npcParts, name)) state.npcParts = { ...state.npcParts, [name]: next.parts };
      state.npcKnows = { ...state.npcKnows, [name]: capped(next.knows, next.parts) };
      return;
    }
    case "set_scene": {
      // The cast only steers images, so a name the state lacks is left out rather than failing the Turn.
      // By their names in the state, as a shorter one left them out of the picture.
      const visibleCast = [...new Set(operation.visible_cast.flatMap((name) => findNamed(state.npcs, name)?.name ?? []))];
      state.scene = { location: operation.location, visibleCast };
      return;
    }
    // A repeat is already true, so it costs nothing, and refusing one would throw away a whole response.
    case "add_known_fact":
      addOnce(state.pcKnown.facts, operation.fact);
      return;
    case "update_known_fact":
      replaceOnce(state.pcKnown.facts, operation.fact, operation.replacement);
      return;
    case "remove_known_fact":
      take(state.pcKnown.facts, operation.fact);
      return;
    case "add_known_npc": {
      const npc = findNamed(state.npcs, operation.name);
      if (!npc) return "no such NPC";
      addOnce(state.pcKnown.npcs, npc.name);
      return;
    }
    case "set_known_npc_summary": {
      const name = findNamed(state.npcs, operation.name)?.name ?? operation.name;
      if (!state.pcKnown.npcs.includes(name)) return "NPC not known";
      state.pcKnown.summaries = { ...state.pcKnown.summaries, [name]: operation.summary };
      return;
    }
    case "add_loose_end": {
      const { loose_end, in_days } = operation;
      if (in_days != null) state.looseEndsDay = { ...state.looseEndsDay, [loose_end]: (state.storyTime?.day ?? 1) + in_days };
      addOnce(state.looseEnds, loose_end);
      return;
    }
    case "resolve_loose_end":
      if (!take(state.looseEnds, operation.loose_end)) return "not there";
      state.looseEndsDay = daysStillOpen(state.looseEnds, state.looseEndsDay);
      return;
    case "add_lore_entry": {
      const { title, keywords, content } = operation;
      // The Narrator only sees activated entries, so it can repeat a title innocently: keep the first, not fail the Turn.
      if (state.worldBible.some((entry) => entry.title === title)) return;
      // Always-on entries bypass the token budget, so the Narrator can only add keyword-activated ones.
      state.worldBible.push({ title, keywords, content, alwaysOn: false });
      return;
    }
    case "update_lore_entry": {
      const { title, keywords, content } = operation;
      const entry = state.worldBible.find((lore) => lore.title === title);
      // Always-on entries bypass the token budget, so the Narrator can't grow one.
      if (entry?.alwaysOn) return;
      if (entry) Object.assign(entry, { keywords, content });
      else state.worldBible.push({ title, keywords, content, alwaysOn: false });
      // Each sentence of a secret the content now tells, most of its words and at least two in it, is no longer kept, so play
      // can settle it; the rest stays kept, as dropping the whole lost what was never told. Not by the title's words, which a
      // short sentence about the entry's own always shares. shortcut: splits at . ! ? then a space, but not after a short
      // capitalised word ("Mr."), and a quote's end joins sentences, the safe side; split better if an untold part goes with a told one.
      if (entry?.hidden) {
        const own = wordsOf(title);
        const told = wordsOf(content).difference(own);
        const pieces = entry.hidden.split(/(?<=[.!?])(?<!\b\p{Lu}\p{Ll}{0,2}\.)(\s+)/u);
        let dropped = 0;
        for (let at = 0; at < pieces.length; at += 2) {
          const secret = [...wordsOf(pieces[at]!).difference(own)];
          const shared = secret.filter((word) => told.has(word)).length;
          if (shared < 2 || shared * 2 < secret.length) continue;
          pieces[at] = pieces[at + 1] = "";
          dropped++;
        }
        const kept = pieces.join("").trim();
        if (kept) entry.hidden = kept;
        else delete entry.hidden;
        threads.secretsTold = (threads.secretsTold ?? 0) + dropped;
      }
      return;
    }
    case "update_plot_thread": {
      const thread = namedThread(state, operation.thread, threads);
      // Not added, as a Turn adds no thread: World Moves On does. A DeepSeek Turn's unmatched rewrites took three threads to six.
      if (thread === undefined) return "matches no thread";
      const truth = operation.truth ?? thread;
      const { [thread]: _was, ...others } = state.threadsNow;
      state.threadsNow = { ...others, [truth]: operation.now };
      // The plan and its hour stay, renamed with the truth, as only World Moves On writes plans: a Turn's own re-timed them.
      const { [thread]: planned, ...otherPlans } = state.threadsPlan;
      if (planned) state.threadsPlan = { ...otherPlans, [truth]: planned };
      const { [thread]: due, ...otherDue } = state.threadsDue;
      if (due !== undefined) state.threadsDue = { ...otherDue, [truth]: due };
      const { [thread]: question, ...otherQuestions } = state.threadsQuestion;
      if (question) state.threadsQuestion = { ...otherQuestions, [truth]: question };
      const { [thread]: parts, ...otherParts } = state.threadParts;
      if (parts) state.threadParts = { ...otherParts, [truth]: parts };
      const { [thread]: unknowing, ...otherUnknowing } = state.threadUnknowing;
      if (unknowing) state.threadUnknowing = { ...otherUnknowing, [truth]: unknowing };
      replaceOnce(state.plotThreads, thread, truth);
      if (thread !== truth) threads.became.set(thread, truth);
      return;
    }
    case "set_pc_appearance":
      if (looksOfAnother(state, operation.appearance, pcTraits)) return SOMEONE_ELSE;
      // Not the looks they have now told again, as the first restating of the player's own words redrew the PC's portrait.
      if (sameWords(operation.appearance, state.pcAppearance || pcTraits)) return "already there";
      state.pcAppearance = operation.appearance;
      return;
    case "set_era":
      // Set once, as changing it later is the drift it exists to stop.
      if (state.era) return "already there";
      state.era = operation.era;
      return;
    case "set_story_time": {
      const { time_of_day } = operation;
      const before = state.storyTime;
      const back = lastNight(before, operation.date, time_of_day);
      if (back) {
        state.storyTime = back;
        return;
      }
      // A new day only where the hours or the words reach one, as a ten-yard walk from a quarter to six to a quarter past was given
      // a day and the next date, and a date once moved on never comes back. Not a date the clock is waiting on, nor a clock it lacks.
      const [from, to] = fromTo(before, time_of_day, operation.hours_passed);
      // Not from a late hour to only "night", as "nearly midnight" to "late at night" goes nowhere back.
      // An hour or so either way where only one names its hour, as "afternoon" then "a little past two" isn't going back.
      const vague = exactHour(before?.timeOfDay ?? "") !== exactHour(time_of_day) ? 1.5 : 0;
      // Nor a clock time half a day behind the count, a morning said for an afternoon, which is set right below.
      const halfDay =
        clockTimeOf(time_of_day) !== undefined &&
        before?.hours !== undefined &&
        Math.abs((before.hours % 24) + (operation.hours_passed ?? 0) - to! - 12) <= DRIFT_HOURS;
      const wentBack = from !== undefined && to !== undefined && to < from - vague && !halfDay && !(from >= 20 && to >= 20 && !exactHour(time_of_day));
      // Two days or more that the dates bear out is meant, never that slip, as a reply going on to "Saturday came in grey" two
      // days later gave five hours with it and the story stayed on Thursday.
      const skipped = daysSkipped(before, operation.days_passed, operation.date);
      const reached =
        operation.days_passed === 0 ||
        skipped !== undefined ||
        !before ||
        before.dateDue ||
        before.hours === undefined ||
        operation.hours_passed === null ||
        wentBack ||
        Math.floor((before.hours + operation.hours_passed) / 24) > Math.floor(before.hours / 24) ||
        // Or an hour into a day past the story's own, as hours run past midnight with words still before it left day 1 on
        // Monday, and the real night that followed lost its day and date; not minutes past, which over-counted talk reaches.
        before.hours + operation.hours_passed >= before.day * 24 + 1;
      const date = (reached ? operation.date : null) ?? before?.date;
      if (date === undefined) return "no date";
      // The date wins over days_passed when they disagree, as models gave the day count there, doubling it each time (day 280 in
      // 30 rounds); and a day the clock already rolled, waiting on its date, isn't counted again when the date comes.
      const claimed = !reached || operation.date === before?.date ? 0 : (skipped ?? operation.days_passed);
      const days = before?.dateDue && date !== before.date ? Math.max(0, claimed - 1) : claimed;
      // Not by hours that go with other days than the dates', as three days' put the clock a day past the day.
      const hoursPassed = skipped === undefined || skipped === operation.days_passed ? operation.hours_passed : null;
      const byCount = clockHours(before, (before?.day ?? 1) + days, time_of_day, hoursPassed);
      // On to words well ahead of a count this reply moved little, as a reply passing the night to "the window greying" gave 0.3
      // hours and the clock said past midnight, which the next reply then wrote. To a bare hour itself, or the start of a part of
      // the day's span; never back, as "deep in the night" at three is no going back to ten, nor on past words a reply's own
      // over-counted hours left behind, words left as they were, or words going back from the day to a morning, which are
      // refused below; not a clock time, which is set right below.
      const target =
        before?.hours === undefined ||
        clockTimeOf(time_of_day) !== undefined ||
        sameWords(time_of_day, before.timeOfDay) ||
        byCount - before.hours > DRIFT_HOURS ||
        (from !== undefined && to !== undefined && to < from && !nightWraps(from, to))
          ? undefined
          : hourAhead(time_of_day, byCount % 24);
      const ahead = target === undefined ? 0 : (((target - byCount) % 24) + 24) % 24;
      const lagged = ahead > DRIFT_HOURS && ahead < 12;
      // Never past an hour the words haven't reached, as the count ran to six past ten under "a little before ten" and a plan due
      // at ten fell while the page was still before it: held at any time of the words off the hour, "nearly noon" or "half past
      // nine", once the count passes the next whole hour. Only within half an hour past it, as a longer reply under the same words
      // left them stale, and the clock would never move while they repeat; never by what's still to come, "an hour before dawn";
      // and never back from the clock as it was, nor before the day the reply reached.
      const short = lagged ? undefined : hourOf(time_of_day.toLowerCase().replace(UNTIL, ""), byCount % 24);
      const over = short === undefined ? 0 : (((byCount - short) % 24) + 24) % 24;
      const whole = short === undefined ? 0 : Math.ceil(short) - short;
      // Nor on talk's minutes under words only said again, as each reply's would be held back and the clock stand still through a scene.
      const talk = operation.hours_passed !== null && operation.hours_passed < TALK_HOURS && sameWords(time_of_day, before?.timeOfDay ?? "");
      const held = whole > 0 && !talk && over >= whole && over < whole + HELD_HOURS && byCount - over >= ((before?.day ?? 1) - 1 + days) * 24;
      const hours = lagged ? byCount + ahead - (exactHour(time_of_day) ? 0 : 1) : held ? Math.max(before?.hours ?? 0, byCount - over) : byCount;
      // Past midnight on the clock is a new day, as a reply from ten at night to three in the morning gave no days or date, and
      // the story stayed on Monday to the end.
      // Only where the words go back past midnight, or, naming no hour, where this reply's own hours crossed it, as hours
      // over-counted on talk would put an afternoon on the next day.
      // And always where the count was moved on to the words, as the words before may have been as far ahead.
      const crossed = (operation.hours_passed !== null || lagged) && Math.floor(hours / 24) > Math.floor((before?.hours ?? hours) / 24);
      const wordsRoll = (lagged && crossed) || (from !== undefined && to !== undefined ? to < from : crossed);
      // A night's words going back past midnight are the next day whatever the count, as one a hair short of it at "just past
      // midnight" never rolled, and "one in the morning" then set the clock back a whole day, where it stayed to the end.
      // Only from a day's second half, as "late at night" said of the small hours is the night already turned.
      const late = before && (before.hours === undefined || before.hours - (before.day - 1) * 24 >= 12);
      const overnight = late && from !== undefined && to !== undefined && to < from && nightWraps(from, to) ? before.day + 1 : 0;
      const day = Math.max((before?.day ?? 1) + days, wordsRoll ? Math.floor(hours / 24) + 1 : 0, overnight);
      // Back to a clock time the words give, where far from the count, so it never drifts from what the page says; never to
      // words alone, as "three in the morning" reads as morning's nine.
      const at = clockTimeOf(time_of_day);
      const named = at === undefined ? undefined : (day - 1) * 24 + at;
      // Nor to words half a day behind the count, a morning said for an afternoon, as "a quarter to one in the morning" after six
      // minutes to twelve set noon back to midnight. Only behind the clock the day began this reply at, as half a day ahead may be a sleep
      // and hours over-counted on a night's are still set back to its morning.
      const slipped =
        named !== undefined && before?.hours !== undefined && day === before.day && named < before.hours && Math.abs(hours - named - 12) <= DRIFT_HOURS;
      const counted = named !== undefined && !slipped && Math.abs(hours - named) > DRIFT_HOURS ? named : hours;
      // Never before the day it is now.
      const clock = day > (before?.day ?? 1) ? Math.max(counted, (day - 1) * 24) : counted;
      const newDay = day > (before?.day ?? 1);
      // Never back within a day, as a reply that did so had started the story over from its first morning.
      const [was, now] = [dayPart(before?.timeOfDay), dayPart(time_of_day)];
      // From night on, the small hours and the next morning come after, as "past midnight" refused them all for five rounds.
      const wraps = was !== undefined && was >= NIGHT && now !== undefined && (now >= NIGHT || now <= MORNING);
      // By the hours too, as clock times such as "3 pm" to "9 am" have no part of the day in words to compare.
      const hoursBack = wentBack && !nightWraps(from!, to!);
      if (!newDay && date === before?.date && ((was !== undefined && now !== undefined && now < was && !wraps) || hoursBack)) return "earlier than now";
      // A new day with no date of its own keeps the old one until a Turn names it, as code can't reckon a world's calendar.
      const dateDue = (newDay || before?.dateDue) && date === before?.date;
      // Slipped words go too, as the next reply's hours are told by them; those before say less, but nothing wrong.
      const timeOfDay = slipped ? before!.timeOfDay : withoutDate(time_of_day, date);
      state.storyTime = { day, date, timeOfDay, hours: clock, ...(dateDue && { dateDue: true }) };
      return;
    }
  }
}

/** The time of day without the parts that only repeat the date, as "mid-morning, Tuesday 16th October" showed the date twice. */
function withoutDate(timeOfDay: string, date: string) {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const inDate = new Set(words(date));
  const parts = timeOfDay.split(/\s*,\s*/).filter((part) => !words(part).every((word) => inDate.has(word)));
  return parts.length > 0 ? parts.join(", ") : timeOfDay;
}

// First match wins, so "afternoon" isn't read as "noon" nor "midnight" as "night".
const DAY_PARTS: [RegExp, number][] = [
  [/midnight/i, 7],
  [/afternoon/i, 4],
  [/evening|dusk|sunset/i, 5],
  [/night/i, 6],
  [/noon|midday/i, 3],
  [/dawn|sunrise|daybreak|first light|early morning/i, 1],
  [/morning/i, 2],
];
// What someone holds, or where they are or what they are doing, which passes with the scene, as a looks of "hat in hand, gone
// out into the rain" redrew a portrait. The weather and the road's dirt too, as "rain-dark shoulders" redrew one soaked, and a
// passing pallor, bonds or a garment taken off and put down, as "coat folded over a barrel" redrew one coatless, or carried on
// an arm, as another man's coat "under his arm" stayed in a constable's looks.
// Bare feet too, as a man was drawn barefoot in the morning from the night before, and rain running or beading on someone.
// Something set down by them, on their knee or at their feet too, as a radio "hanging from his chair arm" and a page "held flat in
// both hands" stayed in looks.
// shortcut: by these words; add one when another passing state sticks.
const PASSING =
  /\b(?:holding|carrying|carried|clutch(?:ing|ed)|gripp(?:ing|ed)|kneeling|crouching|sitting|seated|lying|leaning|standing (?:at|in|by|on|beside|over|before)|gone (?:out|off|away|into|to|back)|(?<!(?:tremor|shake|scars?|calluses|stains?) )in (?:his|her|their|one|both) (?:other |left |right )?hands?|in hand|held (?:high|low|up|out|flat|upright|against)(?! by)|(?<!patch\w* )on (?:his|her|their) (?:knees?|lap)|(?:across|in) (?:his|her|their) (?:knees|lap)|(?<!(?:pool|puddl|trail|fall|brush|sweep)\w* )(?:at (?:his|her|their) feet|on the floor)|(?:laid|set|propped) (?:on|upon|beside|by|against|before) (?:the|him|her|them)\b(?! (?:back|side|top|crown) of)|(?:beside|before|in front of) (?:him|her|them)(?!\s+[a-z])|on the (?:counter|table|desk|ground|bench|bank|bar|shelf)|hanging from (?:his|her|their|the) (?:fingers|hand|chair)|from (?:his|her|their) chair|(?<!(?:bandage|linen|cloth|rag)s? )wound (?:round|around) (?:one|his|her|their|both) (?:hands?|fingers)|soaked|sodden|drenched|dripping|damp|rain-\w+|mud-(?!brown|colou?red)\w+|windblown|caked|crusted|drained|ashen|flushed|(?:wrists|hands|arms|ankles) (?:bound|tied)|(?:bound|tied) (?:before|behind)|manacled|shackled|in irons|(?:taken|pulled|shrugged) off|(?:coat|jacket|cloak|hat|cap|shirt|boots|gloves?) off|bare-?foot(?:ed)?|folded (?:over|on|across)(?! (?:one|his|her|their|both) shoulders?)|left (?:below|behind)|(?:under|over|across) (?:his|her|their|one|an?) arms?|under the other|rain\s+\w+ing|tucked(?! into (?:[\w'-]+ ){0,3}(?:boots|trousers|breeches|skirts?|pants|jeans)\b))\b/i;
// What is worn, so the words before something held are kept only when they name it.
const WORN =
  /\b(?:wearing|dressed|in (?:an?|his|her|their)|coat|jacket|jerkin|tunic|shirt|blouse|robe|mantle|cloak|cape|dress|gown|skirt|trousers|breeches|hose|kirtle|boots|sandals|shoes|hat|cap|helmet|hood|scarf|shawl|belt|sash|vest|waistcoat|apron|smock|uniform|armou?r|gloves|collar|necklace|pendant|earrings?|at (?:his|her|their) (?:waist|belt|hip|throat|neck)|on an? (?:chain|cord|thong|strap))\b/i;
// Dirt, wet and how a garment sits for now, which say nothing of what comes before them, so only they go.
const FOR_NOW = /\b(?:wet|dusty(?!-)|dust(?!-(?:gr[ae]y|brown|colou?red))|muddied|bare feet|hood (?:up|down)|rime)\b/i;
// Dirt and wet on what the next words name, as a "dusty blue officer's coat" lost the whole coat from looks in five plays, and a
// "soaked river-blue tunic" and "mud-caked leather sandals" a man's clothes. Several in a row too, as "soaked, mud-caked boots".
const SOIL = String.raw`(?:dusty|muddied|soaked|sodden|drenched|dripping|damp|(?:mud|dust|snow|sand|rain)-(?!colou?red)\w+ed)`;
const SOILED = new RegExp(
  String.raw`((?:^|,\s*|\b(?:an?|and|his|her|their|the|in|over|under|wearing|with|of|from)\s))${SOIL}(?:(?:,|\s+and)\s+${SOIL})*\s+(?!(?:a|an|the|at|with|from|to|through|in|on|of|by|and|now|up|down|after|about|around|past|into|onto|over|under|along|across|below|above|beneath|behind|still)\b)(\p{L})`,
  "giu",
);
// Dirt told after what it is on, up to what the clause says next, as a plait "greyed with ash at the tip" redrew a blonde woman grey.
const DIRT = String.raw`(?:ash(?:es)?|soot|dust|mud|sand|snow|frost|sweat|rain)(?![-\w])`;
// Only the dirt and a body part or edge it is told on, as any more took a garment with it, and never a colour, as ash blonde.
const DIRTIED = new RegExp(
  String.raw`\s+(?:and\s+)?(?:grey|greyed|gray|grayed|white|whitened|black|blackened|dark|darkened|stiff|smudged|smeared|streaked|dusted|grimed|powdered) with ${DIRT}(?!\s(?:blonde?|brown|gr[ae]y|white|black)\b)(?:\s+and\s+(?:${DIRT}|(?:grape )?must|water|grease|oil|blood|grime)(?![-\w]))?(?:\s(?:at|on|across|from|up to|to|around|along)\s(?:the|his|her|their|one|both)\s(?:(?:left|right)\s)?(?:tips?|ends?|roots|parting|temples?|brow|collar|neck|shoulders?|chest|sleeves?|elbows?|wrists?|cuffs?|hem|waist|thighs?|knees?|ankles|toes?|heels?|nails|edges?|road)\b)*`,
  "gi",
);
/**
 * The looks without what passes: a word of dirt on its own, then what a clause says of now, held, put off or bound, from its
 * "and" or "with", so the clothes it opens with stay. As written if nothing else is left.
 */
const lasting = (appearance: string) => {
  const kept = appearance
    .replace(DIRTIED, "")
    .replace(
      SOILED,
      (_, before: string, letter: string) =>
        // Its article still fits the word that now follows it.
        (/^an?\s$/i.test(before) ? (/[aeio]/i.test(letter) ? before[0] + "n " : before[0] + " ") : before) + letter,
    )
    .split(",")
    .flatMap((clause) => {
      // Before a named owner's thing too, as "a mantle with Yusuf's cord tucked inside it" lost the mantle.
      const parts = clause.split(/(?=\s(?:and|with (?:an?|the|his|her|their|wet|rime|bare|hood|\p{Lu}[\p{L}'’]*))\s)/u);
      // From the first part that passes, until one is worn again, so the clothes before a thing held stay, as a key at the
      // waist went with the casket under one arm. A list held together goes whole, as "a sword and shield in hand", where
      // nothing before what is held is worn. shortcut: "his hat and gloves under his arm" keeps "his hat", as a kept
      // garment costs less than clothes lost; tell held lists apart better if one shows in a portrait.
      let passing = false;
      const kept: string[] = [];
      for (const part of parts) {
        if (!passing && PASSING.test(part) && !WORN.test(kept.join(""))) kept.length = 0;
        if (PASSING.test(part) || FOR_NOW.test(part)) passing = true;
        else if (/^\s+and\s+(?:wearing|dressed|in)\s/i.test(part)) passing = false;
        if (!passing) kept.push(part);
      }
      // Without its "and" or "with" where what came before it went.
      const text = kept[0] === parts[0] ? kept.join("") : kept.join("").replace(/^\s+(?:and|with)\s+/i, " ");
      return text.trim() ? [text] : [];
    })
    .join(",")
    .trim();
  return kept || appearance;
};

const NOT_AN_ITEM = "a person or a sentence, not an item";
// Exactly as named, as amber isn't Amber.
const isPerson = (state: State, item: string) => state.npcs.some(({ name }) => name === item);

const OTHERS_BODY = "someone else's body";
const BODY_PART =
  "(?:(?:arm|forearm|elbow|wrist|hand|finger|thumb|knuckle|palm|shoulder|collarbone|chest|breast|torso|trunk|side|flank|rib|back|spine|belly|abdomen|stomach|gut|groin|waist|hip|thigh|leg|knee|shin|ankle|heel|toe|neck|throat|head|skull|scalp|temple|face|brow|forehead|cheek|cheekbone|jaw|chin|nose|mouth|lip|ear|eye|eyelid)s?|foot|feet|calf|calves)";
/**
 * Whether an injury is another's: an NPC who "has" or "is" it, or whose body a weapon or wound is in, as "Barra has a crossbow
 * bolt through the thigh" stood as the PC's. Never one that speaks of the PC too. shortcut: by these forms only, and a PC who
 * shares a name word with an NPC is taken for them; add a form when another's wound shows.
 */
const othersBody = (state: State, kind: string, text: string) =>
  kind === "injuries" &&
  !/\b(?:you|your|me|my)\b/i.test(text) &&
  state.npcs.some(({ name }) =>
    nameForms(name).some((form) =>
      new RegExp(
        String.raw`^(?:The\s+)?${RegExp.escape(form)}\s+(?:has|is)\b|^(?:\p{L}+\s+){0,2}(?i:bolt|arrow|bullet|ball|blade|knife|wound|cut|gash|burn)s?\s+(?:in|through|on|to|across)\s+${RegExp.escape(form)}['’]s\s+(?:\p{L}+\s+){0,2}${BODY_PART}\b`,
        "u",
      ).test(text),
    ),
  );
const SOMEONE_ELSE = "someone else's looks";
// What most people's looks say, which tells no one apart.
const ANYONES = new Set(
  "with that this hair eyes face skin years about over under wearing woman young tall short long slim dark pale light brown black grey gray white blue green".split(
    " ",
  ),
);
/**
 * Whether looks given the PC are an NPC's, by five or more words that tell someone apart and most of those, as a reply gave the PC
 * the constable's walrus moustache and coat and their portrait was drawn so. shortcut: by words, so a PC dressed and built as an
 * NPC is refused too; give the PC their own words if one shows.
 */
function looksOfAnother(state: State, appearance: string, pcTraits: string) {
  const wordsOf = (looks: string): string[] => looks.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  // Never the words the PC has already, as one built like an NPC could never be given a new look.
  const own = new Set([...wordsOf(state.pcAppearance), ...wordsOf(pcTraits)]);
  const telling = (looks: string) => new Set(wordsOf(looks).filter((word) => !ANYONES.has(word)));
  const matches = (looks: string, npc: string, most: number) => {
    const [words, theirs] = [telling(looks), telling(npc)];
    const shared = [...words].filter((word) => theirs.has(word) && !own.has(word)).length;
    return shared >= 5 && shared >= words.size * 0.6 && shared >= theirs.size * most;
  };
  // Without what passes too, as theirs are kept, where that is nearly all of theirs, as a frosted man's looks given the PC whole
  // matched too little of what was kept of his.
  return state.npcs.some((npc) => matches(appearance, npc.appearance, 0) || matches(lasting(appearance), lasting(npc.appearance), 0.8));
}

/**
 * Whether going from one hour back to an earlier one is the night running on past midnight: from night, about eight on, to the
 * next morning, as the words' own check has it, so evening to mid-morning is still a story starting over.
 */
const nightWraps = (from: number, to: number) => from >= 20 && to < 12;

// Hours the count may stray from a clock time the words give before it is set back to it.
const DRIFT_HOURS = 3;
// Less than this is a reply of talk, by its length.
const TALK_HOURS = 0.05;
// How far past a whole hour its words are short of the count is held back to them, as one reply's talk.
const HELD_HOURS = 0.5;
/** The day of the month a date gives, and the words that tell its month or season, as dates are any world's words. */
const dateParts = (date: string) => ({
  day: Number(date.match(/\b([12]?\d|3[01])(?:st|nd|rd|th)?\b/)?.[1] ?? Number.NaN),
  month: (date.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((word) => !/^(?:the|day|and|year)$|^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/.test(word)),
});
/** Days in a month, near enough for any calendar. */
const MONTH = 30;
/**
 * The clock put back over midnight, where a time names the date before's and is no more than half a day ago: the player had a reply
 * written again at eleven the night before, and the clock went on 22 hours to the next eleven. Undefined for any other time.
 */
function lastNight(before: StoryTime | null | undefined, date: string | null, timeOfDay: string): StoryTime | undefined {
  if (before?.hours === undefined || before.day < 2 || before.dateDue || !date) return undefined;
  const [from, to] = [dateParts(before.date), dateParts(date)];
  const sameMonth = from.month.join() === to.month.join();
  if (sameMonth ? to.day !== from.day - 1 : from.day !== 1 || !(to.day >= 28)) return undefined;
  const hour = hourOf(timeOfDay);
  if (hour === undefined) return undefined;
  const hours = (before.day - 2) * 24 + hour;
  if (hours >= before.hours || before.hours - hours > 12) return undefined;
  return { day: before.day - 1, date, timeOfDay: withoutDate(timeOfDay, date), hours };
}
/**
 * The days a skip of two or more is, or undefined where its new date doesn't bear it out, which leaves it to the hours. Within a
 * month the dates' own count, as three days with a date four on lost them all; into another, which code can't reckon, the days
 * given, as a winter from one season's 19th to another's was no time at all and the hidden plots stood still for it. Not the
 * day count given as days passed, before the skip or after, unless the days of the month bear it out.
 */
function daysSkipped(before: StoryTime | null | undefined, days: number, date: string | null) {
  // A date still due is behind the day by days no one kept count of.
  if (days < 2 || !before || before.dateDue || !date) return undefined;
  const [from, to] = [dateParts(before.date), dateParts(date)];
  const apart = to.day - from.day;
  if (Number.isNaN(apart)) return undefined;
  // The same month with its year or weekday left out too. From its last days to its first is into the next, its name left as it was.
  const sameMonth = from.month.every((word) => to.month.includes(word)) || to.month.every((word) => from.month.includes(word));
  if (sameMonth && apart >= -20) return apart >= 2 ? apart : undefined;
  const on = (apart + MONTH) % MONTH;
  const dayCount = days === before.day || days === before.day + 1 || Math.abs(days - before.day - on) <= 1;
  return dayCount && Math.abs(days - on) > 1 ? undefined : days;
}

/**
 * The story hours since the Opening: the clock's, or for a time with none yet, such as an opening before its first set_story_time,
 * the hour its day and words give, which that first set_story_time counts on from, so plans timed before it fall due on time.
 */
export const clockOf = (time: StoryTime | null | undefined) => (time ? (time.hours ?? ((time.day ?? 1) - 1) * 24 + (hourOf(time.timeOfDay) ?? 12)) : undefined);

/**
 * The story hours since the Opening after a set_story_time: the old count plus the reply's hours_passed, or the hours its words
 * moved on when it gives none, never short of the days passed. A Save from before it starts from its day and time of day.
 */
function clockHours(was: StoryTime | null, day: number, timeOfDay: string, passed: number | null) {
  // A first Story Time starts at its own hour of day 1.
  const start = clockOf(was) ?? hourOf(timeOfDay) ?? 12;
  const [from, to] = fromTo(was, timeOfDay, passed);
  // Forward within the day, or on through the night into the small hours, as words going back from evening to the next morning
  // are a story starting over, not a night passing, but "11 pm" to "1 am" is two hours.
  const step = from === undefined || to === undefined ? 0 : to >= from ? to - from : nightWraps(from, to) ? to + 24 - from : 0;
  // Less what the clock already ran past the old words, as a clock at eleven under "night" (ten) moved on to "night, hours before
  // dawn" (eleven) landed on midnight with the day unrolled.
  const lead = from === undefined || was?.hours === undefined ? 0 : wrap(was.hours - from);
  const byWords = Math.max(0, step - (lead < 12 ? lead : 0));
  // More than the days passed allow is the running total, as a reply gave 29.65 hours since the opening for a quarter hour's talk.
  const fits = passed !== null && passed <= (day - (was?.day ?? 1) + 1) * 24;
  // A first Story Time is its own hour, as hours_passed then counts from nothing the clock had.
  const hours = start + (!was ? 0 : fits ? passed : day === was.day ? byWords : 0);
  // A new day the hours didn't reach, as days_passed is the surer of the two, at the hour its words give.
  const dayStart = (day - 1) * 24;
  return hours >= dayStart ? hours : dayStart + (day > (was?.day ?? 1) ? (to ?? 0) : 0);
}

// Checked in order, as "afternoon" holds "noon" and "midnight" holds "night".
const BEFORE_WORDS = "to|before|nearly|almost|close to|close on|towards?|near|not yet|short of";
const BEFORE = new RegExp(`\\b(?:${BEFORE_WORDS}) (?:\\p{L}+ )?`, "u");
const HOURS: [RegExp, number][] = [
  // Before it, as "a few minutes to midnight" read as past it would be the next day.
  [new RegExp(`${BEFORE.source}midnight`, "u"), 23.5],
  [/midnight/, 0],
  // Just before noon, as "past noon" then "before the noon tide" both read as twelve and the time went back unrefused. Past noon
  // stays twelve, as noon said after "just past noon" isn't going back; and a hair before it, as a quarter to twelve then
  // "nearly noon" isn't either.
  [new RegExp(`${BEFORE.source}(?:noon|midday)`, "u"), 11.95],
  // Before "night", as a horror opening's "small hours, dark" was read as noon.
  [/small hours/, 2],
  [/afternoon/, 15],
  [/noon|midday/, 12],
  [/dawn|sunrise|daybreak|first light/, 6],
  [/morning/, 9],
  [/dusk|sunset|twilight/, 18],
  [/evening/, 19],
  [/night/, 22],
];

// Grey light in the night is the dawn coming, as "the window greying" after midnight named no hour; at dusk or in rain it isn't,
// nor before ten, as grey rain at half past eight rolled the day to the next dawn.
const DAWN_GREY = /\bgr[ae]y(?:ing\b| light| dawn)|first gr[ae]y/;
// A part of the day said only as what's to come, as "night, hours before dawn" isn't dawn.
const UNTIL_WORDS = String.raw`\b(?:before|until|till|towards?|short of|not yet|waiting for) (?:the )?(?:\p{L}+ )?`;
const PARTS_AHEAD = "dawn|first light|daybreak|sunrise|morning|dusk|sunset|twilight|evening|night";
const UNTIL = new RegExp(`${UNTIL_WORDS}(?:${PARTS_AHEAD}|noon|midday|midnight)\\b`, "gu");
// But midnight and noon, which HOURS reads as a hair before them, the late night or late morning.
const STILL_AHEAD = new RegExp(`${UNTIL_WORDS}(?:${PARTS_AHEAD})\\b`, "gu");

/** The hour new words say the story has reached at least, for moving on a count left behind them, or undefined where they don't say. */
function hourAhead(timeOfDay: string, now: number) {
  const words = timeOfDay.toLowerCase().replace(UNTIL, "");
  // The start of the morning, as "early morning, still dark" in the small hours read as nine.
  if (/\bearly morning\b/.test(words)) return 6;
  return hourOf(words, now) ?? ((now >= 22 || now < 5) && DAWN_GREY.test(words) ? 5.5 : undefined);
}

const NUMBER_WORDS = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"];
const MINUTE_WORDS: Record<string, number> = { five: 5, ten: 10, "a quarter": 15, quarter: 15, twenty: 20, "twenty-five": 25, half: 30, "three quarters": 45 };
// An hour in words with its part of the day, such as "a quarter to twelve in the morning", as Narrators write most times so,
// and a clock reading only digits set "four in the morning" to noon and stayed eight hours out.
// The hour is the number word nearest its part of the day, so "five minutes to nine" is nine.
const WORDED = new RegExp(
  `\\b(?:(${Object.keys(MINUTE_WORDS).join("|")})(?: minutes)? (past|to) )?(${NUMBER_WORDS.join("|")})(?: o'clock)?\\b(?:(?!\\b(?:${NUMBER_WORDS.join("|")})\\b)[^,])*?\\b(in the morning|in the afternoon|in the evening|at night)\\b`,
  "i",
);

/** The hour a time of day gives as a clock time, such as "9:30 pm" or "half past nine at night", or undefined. */
function clockTimeOf(timeOfDay: string) {
  const clock = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b/i.exec(timeOfDay);
  if (clock) return (Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === "p" ? 12 : 0) + Number(clock[2] ?? 0) / 60;
  const worded = WORDED.exec(timeOfDay);
  if (!worded) return undefined;
  const [, minutes, side, number, part] = worded;
  const past = MINUTE_WORDS[minutes?.toLowerCase() ?? ""] ?? 0;
  const to = side?.toLowerCase() === "to";
  // "A quarter to twelve in the morning" is in the hour before twelve, so the morning or night is that hour's.
  const hour = (NUMBER_WORDS.indexOf(number!.toLowerCase()) + (to ? 11 : 0)) % 12;
  // At night, twelve to four are the small hours.
  const pm = /afternoon|evening/i.test(part!) || (/night/i.test(part!) && hour > 4);
  return hour + (pm ? 12 : 0) + (to ? 60 - past : past) / 60;
}

/**
 * The hour a time of day names, by its clock time or its words, or undefined when it names neither. A bare hour, such as "dusk,
 * past eight", is that hour of the part of the day its words name, or with none, as "a little past six", the one nearer `near`.
 */
export function hourOf(timeOfDay: string, near?: number) {
  const clock = clockTimeOf(timeOfDay);
  if (clock !== undefined) return clock;
  const words = timeOfDay.toLowerCase();
  // The part of the day the words are in, not one they say is still to come, as "night, hours before dawn" at eleven read as dawn
  // and rolled the day; that one only where they name no other. Between the two, the hour `near` itself, as that night is the
  // small hours too; outside them, whichever is nearer it. Not where the part they're in comes after it, as "early morning, before
  // dawn" isn't nine.
  const part = partOf(words.replace(STILL_AHEAD, ""));
  const coming = part === undefined ? undefined : partOf(words.match(STILL_AHEAD)?.join(" ") ?? "");
  const until = coming !== undefined && wrap(coming - part!) <= 12 ? coming : undefined;
  let named = until === undefined ? partOf(words) : part;
  if (until !== undefined && near !== undefined) {
    const now = wrap(near);
    named = wrap(now - part!) < wrap(until - part!) ? now : apart(part!, now) <= apart(until, now) ? part : until;
  }
  const bare = bareHourOf(words);
  // A bare hour between the two, as "night, before dawn, about five" is five in the morning and "about eleven" eleven at night.
  const between = bare !== undefined && until !== undefined ? [bare, bare + 12].find((hour) => wrap(hour - part!) <= wrap(until - part!)) : undefined;
  if (between !== undefined) return between;
  const by = named ?? near;
  if (bare === undefined || by === undefined) return named;
  // Morning's or evening's, whichever is nearer round the clock.
  return apart(bare, by) <= apart(bare + 12, by) ? bare : bare + 12;
}
/** An hour round the clock, from 0 to 24. */
const wrap = (hours: number) => ((hours % 24) + 24) % 24;
/** How many hours apart two hours are round the clock. */
const apart = (hour: number, from: number) => {
  const gap = Math.abs(hour - wrap(from));
  return Math.min(gap, 24 - gap);
};
/** The hour of the first part of the day words name, or undefined for none. */
function partOf(words: string) {
  for (const [pattern, hour] of HOURS) {
    const found = pattern.exec(words);
    // A hair before the hour words said before it, as "a little past mid-morning" then "a little before mid-morning" both read
    // as nine and the time went back unrefused. Past it stays the hour, as "just past noon" then "noon" isn't going back.
    if (found) return hour - (JUST_BEFORE.test(words.slice(0, found.index)) ? 0.05 : 0);
  }
  return undefined;
}
const JUST_BEFORE = new RegExp(`${BEFORE.source}(?:mid-?)?$`, "u");

// An hour with no part of the day, after a word that makes it one or with o'clock, as "a little past six" or "after six" read as
// no hour and a time going back by them was never refused. Only where the hour ends its words, as "two hours past dusk" or
// "by two lamps" isn't two o'clock.
const BARE = new RegExp(
  `\\b(?:(${Object.keys(MINUTE_WORDS).join("|")})(?: minutes)? (past|to) |(${BEFORE_WORDS}|nearer|approaching|past|after|gone|about|around|just|at|by|until|till) )?(${NUMBER_WORDS.join("|")})( o'clock)?(?=$|[,;.]| in the\\b| at night\\b| and\\b| or\\b)`,
  "u",
);
/** A bare hour's place on a twelve-hour clock, or undefined for words with none. */
function bareHourOf(words: string) {
  const found = BARE.exec(words);
  if (!found) return undefined;
  const [, minutes, side, lead, number, oclock] = found;
  if (!minutes && !lead && !oclock) return undefined;
  const past = MINUTE_WORDS[minutes ?? ""] ?? 0;
  const to = side === "to";
  const before = lead !== undefined && BEFORE.test(`${lead} `);
  const hour = ((NUMBER_WORDS.indexOf(number!) + (to ? 11 : 0)) % 12) + (to ? 60 - past : past) / 60 - (before ? 0.05 : 0);
  return (hour + 12) % 12;
}
/** Whether a time of day names an hour to the minute, by a clock time or a bare hour, not only a part of the day. */
const exactHour = (timeOfDay: string) => clockTimeOf(timeOfDay) !== undefined || bareHourOf(timeOfDay.toLowerCase()) !== undefined;

/**
 * The hours a set_story_time goes from and to by words: the old time near the clock's hour, the new near that hour moved on by
 * the hours passed, so a bare hour reads as the part of the day the story is in.
 */
function fromTo(was: StoryTime | null | undefined, timeOfDay: string, passed: number | null) {
  const now = was?.hours === undefined ? undefined : was.hours % 24;
  return [hourOf(was?.timeOfDay ?? "", now), hourOf(timeOfDay, now === undefined ? undefined : now + (passed ?? 0))] as const;
}

const [MORNING, NIGHT] = [2, 6];
/** Where in the day a time of day falls, in order, or undefined for words that don't say. */
export const dayPart = (timeOfDay = "") => DAY_PARTS.find(([words]) => words.test(timeOfDay))?.[1];

const isRepeat = ({ pcKnown, looseEnds, npcs }: State, operation: StateOperation) =>
  (operation.op === "add_known_fact" && pcKnown.facts.includes(operation.fact)) ||
  (operation.op === "add_known_npc" && pcKnown.npcs.includes(findNamed(npcs, operation.name)?.name ?? operation.name)) ||
  // Never one given a day, as that moves the day of one open.
  (operation.op === "add_loose_end" && operation.in_days == null && looseEnds.includes(operation.loose_end));

// None of these contradict the narration, so they aren't worth a whole response. Someone nameless is added once they're named.
const IGNORABLE: StateOperation["op"][] = ["resolve_loose_end", "add_known_npc", "set_known_npc_summary", "set_story_time", "npc_learns", "npc_dies"];
const isHarmless = ({ op, reason }: { op: StateOperation["op"]; reason: string }) =>
  IGNORABLE.includes(op) ||
  reason === "already there" ||
  reason === SOMEONE_ELSE ||
  reason === OTHERS_BODY ||
  reason === NOT_AN_ITEM ||
  // As a remove of something already gone retried a whole Turn in the player's path, though the reply stood either way.
  reason === "not held" ||
  reason === "matches no thread";

/** Applies operations in order, so each is judged against the ones before it. */
/** `pcTraits` is how the player described the PC, whose own words are never someone else's looks. */
/** `putDown`, what operations applied before these in the same Turn put down, so an add here can tell it again; it gains these ones'. */
/** `added`, what they added, so an add here telling one again in other words replaces it; it gains these ones'. */
export function applyOperations(state: State, operations: StateOperation[], pcTraits = "", putDown = new Set<string>(), added = new Set<string>()) {
  const next = structuredClone(state);
  let repeats = 0;
  const threads: ThreadsSoFar = {
    became: new Map(),
    held: new Set([...state.inventory.wearing, ...state.inventory.carrying].map(itemWords)),
    putDown,
    renamed: new Set(),
    addedBefore: new Set(added),
  };
  // Each time the Looks filter took something out of looks it stored, for its log line.
  let cut = 0;
  const refusals = operations.flatMap(({ ...operation }) => {
    if (isRepeat(next, operation)) repeats++;
    const reason = apply(next, operation, threads, pcTraits);
    if (!reason && operation.op === "add_item") added.add(operation.item);
    if (!reason && (operation.op === "add_npc" || operation.op === "update_npc") && lasting(operation.appearance) !== operation.appearance.trim()) cut++;
    return reason ? [{ op: operation.op, reason }] : [];
  });
  return {
    next,
    refused: refusals.filter((refusal) => !isHarmless(refusal)),
    ignored: refusals.filter(isHarmless),
    repeats,
    cut,
    putDown,
    added,
    retold: threads.retold ?? 0,
    secretsTold: threads.secretsTold ?? 0,
  };
}

/**
 * Ends the passing changes to looks of a Turn that went from `before` to `after`, in place, at a new place, a new day or the
 * person leaving view, but not one the Turn's `operations` gave. Once a Turn, after the Narrator's operations and State Upkeep's,
 * as each alone would end what the other gave. Returns how many ended.
 */
export function endPassingLooks(before: State, after: State, operations: StateOperation[]) {
  const given = new Set(
    operations.flatMap((operation) => (operation.op === "update_npc" ? [findNamed(after.npcs, operation.name)?.name ?? operation.name] : [])),
  );
  const moved = () =>
    after.scene.location !== before.scene.location || (!!before.storyTime && !!after.storyTime && after.storyTime.day !== before.storyTime.day);
  let ended = 0;
  for (const npc of after.npcs)
    if (npc.usual !== undefined && !given.has(npc.name) && (moved() || !after.scene.visibleCast.includes(npc.name))) {
      npc.appearance = npc.usual;
      delete npc.usual;
      if (npc.was && mostlyIn(npc.was, npc.appearance)) delete npc.was;
      ended++;
    }
  return ended;
}

export type World = Pick<State, "worldBible" | "worldRules" | "plotThreads">;

const words = z.string().trim().min(1);
// Untrimmed, as a quote must match what a Turn stored, and Turns store text as it came.
const quote = z.string().min(1);
export const namesSomething = (change: { old: string | null; new: string | null }) => change.old !== null || change.new !== null;

export const LoreEntryReply = z.object({ title: words, keywords: z.array(words).min(3), content: words });
/** For the calls that hold the whole world. Null keeps an entry's hidden part as it is. */
// A blank one is null, as models write "" for nothing and one would refuse the whole world.
export const SecretLoreEntryReply = LoreEntryReply.extend({
  hidden: z.preprocess((value) => (typeof value === "string" && !value.trim() ? null : value), words.nullable()).default(null),
});

/** An entry without an empty hidden part, so a null never reaches a Save. */
export const withHidden = <T extends { hidden?: string | null }>({ hidden, ...entry }: T) => ({ ...entry, ...(hidden ? { hidden } : {}) });

/** One entry of a list: replaces `old`, or adds when `old` is null, or removes it when `new` is null. */
export const ListChange = z.object({ old: quote.nullable(), new: words.nullable() }).refine(namesSomething);
export type ListChange = z.infer<typeof ListChange>;

/** A change to a world already written, holding only what changes, so a reply can't lose an entry by leaving it out. Each Lore Entry is added, or replaces the one with its exact title. */
export const WorldUpdate = z.object({
  lore_entries: z.array(SecretLoreEntryReply),
  removed_lore: z.array(quote),
  world_rules: z.array(ListChange),
  plot_threads: z.array(ListChange),
});
export type WorldUpdate = z.infer<typeof WorldUpdate>;

/** An edit can outlive the entry it names, when a replaced response took that entry away, so a missing `old` adds rather than failing. */
export function changeList(list: string[], change: ListChange) {
  const at = change.old === null ? -1 : list.indexOf(change.old);
  const added = change.new === null ? [] : [change.new];
  return [...new Set(at < 0 ? [...list, ...added] : list.toSpliced(at, 1, ...added))];
}

// Hidden parts optional, so a caller with none, such as lore growth from the page, leaves them as they are.
export function mergeWorldUpdate(
  world: World,
  update: Omit<WorldUpdate, "lore_entries"> & { lore_entries: (z.infer<typeof LoreEntryReply> & { hidden?: string | null })[] },
): World {
  const written = new Map(update.lore_entries.map((entry) => [entry.title, entry]));
  const kept = world.worldBible.filter(({ title }) => !update.removed_lore.includes(title));
  const added = update.lore_entries.filter(({ title }) => !kept.some((entry) => entry.title === title));
  return {
    worldBible: [
      ...kept.map((entry) => {
        const rewrite = written.get(entry.title);
        return rewrite ? withHidden({ ...entry, ...rewrite, hidden: rewrite.hidden ?? entry.hidden }) : entry;
      }),
      // Always-on entries bypass the token budget, so the Narrator can only add keyword-activated ones.
      ...added.map((entry) => withHidden({ ...entry, alwaysOn: false })),
    ],
    worldRules: update.world_rules.reduce(changeList, world.worldRules),
    plotThreads: update.plot_threads.reduce(changeList, world.plotThreads),
  };
}

/** What the player can change directly, which is all text they can already read. */
export const VisibleEdit = z.discriminatedUnion("edit", [
  z.object({ edit: z.literal("worldBrief"), text: words }),
  // Empty for none.
  z.object({ edit: z.literal("tone"), text: z.string().trim().max(TONE_MAX) }),
  z.object({ edit: z.literal("summary"), text: words }),
  z.object({ edit: z.literal("recentSummary"), text: words }),
  z.object({ edit: z.literal("fact"), old: quote.nullable(), new: words.nullable() }).refine(namesSomething),
  z.object({ edit: z.literal("looseEnd"), old: quote.nullable(), new: words.nullable() }).refine(namesSomething),
  z.object({ edit: z.literal("npcSummary"), name: words, text: words }),
  // Text only: the range stays the server's. Never give a Narrator reply this edit, as no model rewrites a stored memory.
  z.object({ edit: z.literal("sceneMemory"), firstMessage: z.number().int(), text: words }),
  // The place in `chapters`, as titles needn't be unique.
  z.object({ edit: z.literal("chapterTitle"), index: z.number().int().min(0), title: words }),
  // Never the day count, which only measures the days played.
  z.object({ edit: z.literal("storyTime"), date: words, timeOfDay: words }),
]);

export type VisibleEdit = z.infer<typeof VisibleEdit>;

/** A change made between Messages. Snapshots are immutable, so these wait on the Save for the next Message to store. */
export const WorldEdit = z.discriminatedUnion("edit", [
  ...VisibleEdit.options,
  // `made` counts the edits just before it that the same World Change wrote, which a Save from before it lacks.
  // `moved` marks World Moves On's, which settles none of the player's Journal edits and rests on the reply it followed.
  // `now` sets the now of each thread it names by its truth, after `update`, which a Save from before it lacks, and `plan` the
  // plan of each, which a thread whose now it sets without one loses.
  z.object({
    edit: z.literal("world"),
    update: WorldUpdate,
    now: z.record(z.string(), z.string()).optional(),
    plan: z.record(z.string(), z.string()).optional(),
    // World Moves On's: by truth, the question of each thread that had none; and its or a World Change's due hour for each plan on storyTime's hours.
    question: z.record(z.string(), z.string()).optional(),
    due: z.record(z.string(), z.number()).optional(),
    made: z.number().int().min(0).optional(),
    moved: z.boolean().optional(),
    // A player's World Change: the first sign of it the PC meets, which the next Turn brings on, as a now alone never reached the page.
    sign: z.string().optional(),
    // A player's World Change: their own words, so a Revert past it makes it again on the story as it then stands, as one
    // replayed from its result could carry what the reverted Turns did. A Save from before it lacks them, and loses the change.
    asked: z.string().optional(),
    // World Moves On's: by name, each person's own part of the threads it wrote, kept as what they know.
    knows: z.record(z.string(), z.array(z.string())).optional(),
    // By truth, who those parts went to.
    parts: z.record(z.string(), z.array(z.string())).optional(),
    // By truth, who were given only what they don't know of it.
    unknowing: z.record(z.string(), z.array(z.string())).optional(),
    // The Scribe's at a pause: by name, the entries of what someone knows folded into one.
    folded: z.record(z.string(), z.object({ knew: z.array(z.string()), into: z.string() })).optional(),
    // The Scribe's at a pause: the Loose Ends the story has settled.
    settled: z.array(z.string()).optional(),
    // The Scribe's at a pause: the known facts that repeat another, are no longer true or tell of a moment now over.
    outdated: z.array(z.string()).optional(),
    // The Scribe's: the story's summary, and how many replies it covers, never the newest.
    story: z.object({ summary: z.string(), replies: z.number().int().nonnegative() }).optional(),
  }),
  // Whole lists, as a World Change rewrites what the player says is wrong rather than one item at a time.
  z.object({ edit: z.literal("inventory"), wearing: z.array(z.string()), carrying: z.array(z.string()) }),
  z.object({ edit: z.literal("status"), health: z.string(), injuries: z.array(z.string()), conditions: z.array(z.string()) }),
  // Hidden like the rest of an NPC's looks, so only a World Change writes it. For a name no one has, it adds them, unmet.
  z.object({ edit: z.literal("npcLooks"), name: z.string(), appearance: z.string() }),
  z.object({ edit: z.literal("pcLooks"), appearance: z.string() }),
  // Only the server closes a Chapter, as it writes the title.
  z.object({ edit: z.literal("closeChapter"), title: z.string() }),
]);
export type WorldEdit = z.infer<typeof WorldEdit>;

/** The edits the player made themselves, leaving out each World Change and the edits it wrote. */
export function playersOwn(edits: WorldEdit[]) {
  const own: WorldEdit[] = [];
  for (const edit of edits) {
    if (edit.edit === "world") own.splice(own.length - (edit.made ?? 0));
    else own.push(edit);
  }
  return own;
}

export function applyEdit(state: State, edit: WorldEdit): State {
  switch (edit.edit) {
    case "worldBrief":
      return { ...state, worldBrief: edit.text };
    case "tone":
      return { ...state, tone: edit.text };
    case "summary":
      return { ...state, summary: edit.text };
    case "recentSummary":
      return { ...state, recentSummary: edit.text };
    case "fact":
      return { ...state, pcKnown: { ...state.pcKnown, facts: changeList(state.pcKnown.facts, edit) } };
    case "looseEnd": {
      // shortcut: the player's rewording drops the day, as its new words may move it; carry it here if dated ones lose theirs.
      const looseEnds = changeList(state.looseEnds, edit);
      return { ...state, looseEnds, looseEndsDay: daysStillOpen(looseEnds, state.looseEndsDay) };
    }
    case "npcSummary":
      return { ...state, pcKnown: { ...state.pcKnown, summaries: { ...state.pcKnown.summaries, [edit.name]: edit.text } } };
    // A replaced response can take the memory away, and with it what this names, so a miss changes nothing.
    case "sceneMemory":
      return {
        ...state,
        // Its gist no longer says what the memory now does, and the player's own words always go whole. Not one saved unchanged.
        sceneMemories: state.sceneMemories.map((memory) =>
          memory.firstMessage === edit.firstMessage && memory.text !== edit.text ? { ...memory, text: edit.text, gist: "" } : memory,
        ),
      };
    case "world": {
      const merged = mergeWorldUpdate(state, edit.update);
      // A truth a World Change rewrites starts with no now, as the old one may no longer fit it, until the world next moves on.
      const now = { ...state.threadsNow, ...edit.now };
      const threadsNow = Object.fromEntries(merged.plotThreads.flatMap((truth) => (Object.hasOwn(now, truth) ? [[truth, now[truth]!]] : [])));
      const plans = Object.fromEntries(Object.entries(state.threadsPlan).filter(([truth]) => !Object.hasOwn(edit.now ?? {}, truth)));
      const plan = { ...plans, ...edit.plan };
      const threadsPlan = Object.fromEntries(merged.plotThreads.flatMap((truth) => (Object.hasOwn(plan, truth) ? [[truth, plan[truth]!]] : [])));
      // A truth a World Change rewrites keeps its question and who holds its parts, as the Turn's rewrite does, or they were asked again.
      const rewrites = edit.update.plot_threads.flatMap(({ old, new: truth }) => (old !== null && truth !== null && old !== truth ? [{ old, truth }] : []));
      const rekeyed = <T>(record: Record<string, T>, join: (kept: T | undefined, moved: T) => T) =>
        rewrites.reduce((byTruth, { old, truth }) => {
          if (!Object.hasOwn(byTruth, old)) return byTruth;
          const { [old]: moved, ...others } = byTruth;
          return { ...others, [truth]: join(others[truth], moved!) };
        }, record);
      // A question once set stays, and a due hour goes with the now or plan an edit rewrote.
      const question = { ...edit.question, ...rekeyed(state.threadsQuestion, (kept, moved) => kept ?? moved) };
      const threadsQuestion = Object.fromEntries(merged.plotThreads.flatMap((truth) => (Object.hasOwn(question, truth) ? [[truth, question[truth]!]] : [])));
      // A plan given as it was keeps its hour, as a World Change copies the plans of threads it rewrites.
      const rewritten = (truth: string) =>
        Object.hasOwn(edit.now ?? {}, truth) || (Object.hasOwn(edit.plan ?? {}, truth) && edit.plan![truth] !== state.threadsPlan[truth]);
      const due = { ...Object.fromEntries(Object.entries(state.threadsDue).filter(([truth]) => !rewritten(truth))), ...edit.due };
      const threadsDue = Object.fromEntries(merged.plotThreads.flatMap((truth) => (Object.hasOwn(due, truth) ? [[truth, due[truth]!]] : [])));
      const partTakers = new Set(Object.values(edit.parts ?? {}).flat());
      const npcKnows = { ...state.npcKnows };
      const npcParts = { ...state.npcParts };
      for (const [name, parts] of Object.entries(edit.knows ?? {})) {
        const key = findPerson(state.npcs, name)?.name ?? name;
        const knew = own(npcKnows, key);
        const known = parts.map(knownOnly).filter((part) => part && !knew.includes(part));
        // A part given again in other words replaces the old, as a move that reads more of the story restated parts every time.
        let next = { knows: knew, parts: own(npcParts, key) };
        for (const part of known) next = relearn(next.knows, next.parts, part);
        // Even one they knew word for word already, so a part given is always held, as World Moves On asks again for one that isn't.
        const held = parts.map(knownOnly).filter((part) => part && next.knows.includes(part) && !next.parts.includes(part));
        const theirs = partTakers.has(name) && held.length > 0 ? [...next.parts, ...new Set(held)] : next.parts;
        // shortcut: the last few parts only, so a long story's turnover of threads can't fill the cap with them; keep more if old secrets go missing.
        if (theirs !== own(npcParts, key)) npcParts[key] = theirs.slice(-MAX_PARTS);
        if (known.length > 0 || knew.length > 0) npcKnows[key] = capped(next.knows, own(npcParts, key));
      }
      // Oldest first, where the entries it stands for were.
      for (const [name, { knew, into }] of Object.entries(edit.folded ?? {}))
        if (Object.hasOwn(npcKnows, name))
          npcKnows[name] = [into, ...npcKnows[name]!.filter((fact) => fact !== into && (!knew.includes(fact) || own(npcParts, name).includes(fact)))];
      // Under the name of someone met, or as named until they are, when add_npc takes it up.
      const byThread = (record: Record<string, string[]>, added: Record<string, string[]> = {}) => {
        const old = rekeyed(record, (kept = [], moved) => [...kept, ...moved]);
        return Object.fromEntries(
          merged.plotThreads.flatMap((truth) => {
            const names = [...new Set([...own(old, truth), ...own(added, truth)])];
            return names.length > 0 ? [[truth, names]] : [];
          }),
        );
      };
      const threadParts = byThread(state.threadParts, edit.parts);
      const threadUnknowing = byThread(state.threadUnknowing, edit.unknowing);
      const settled = new Set(edit.settled);
      const looseEnds = state.looseEnds.filter((looseEnd) => !settled.has(looseEnd));
      const outdated = new Set(edit.outdated);
      const pcKnown = { ...state.pcKnown, facts: state.pcKnown.facts.filter((fact) => !outdated.has(fact)) };
      const told = edit.story && { summary: edit.story.summary, summaryReplies: edit.story.replies };
      const looseEndsDay = daysStillOpen(looseEnds, state.looseEndsDay);
      return {
        ...state,
        ...merged,
        threadsNow,
        threadsPlan,
        threadsQuestion,
        threadsDue,
        npcKnows,
        npcParts,
        threadParts,
        threadUnknowing,
        looseEnds,
        looseEndsDay,
        pcKnown,
        ...told,
      };
    }
    case "inventory":
      // What's set aside stays, so it's found again when it's taken back.
      return { ...state, inventory: { ...state.inventory, wearing: edit.wearing, carrying: edit.carrying } };
    case "pcLooks":
      return { ...state, pcAppearance: edit.appearance };
    case "npcLooks":
      if (!state.npcs.some(({ name }) => name === edit.name)) return { ...state, npcs: [...state.npcs, { name: edit.name, appearance: edit.appearance }] };
      return { ...state, npcs: state.npcs.map((npc) => (npc.name === edit.name ? { name: npc.name, appearance: edit.appearance } : npc)) };
    case "status":
      return { ...state, status: { health: edit.health, injuries: edit.injuries.slice(-MAX_STATUS), conditions: edit.conditions.slice(-MAX_STATUS) } };
    case "storyTime": {
      // A new time of day takes the clock with it, read from the day and those words, so plans fall due by the time the player set.
      const back = lastNight(state.storyTime, edit.date, edit.timeOfDay);
      if (back) return { ...state, storyTime: back };
      const { hours, ...time } = state.storyTime ?? { day: 1 };
      const kept = edit.timeOfDay === state.storyTime?.timeOfDay && hours !== undefined ? { hours } : {};
      return { ...state, storyTime: { ...time, ...kept, day: time.day ?? 1, date: edit.date, timeOfDay: edit.timeOfDay, dateDue: undefined } };
    }
    case "chapterTitle":
      return { ...state, chapters: state.chapters.map((chapter, index) => (index === edit.index ? { ...chapter, title: edit.title } : chapter)) };
    // A second close before any new Message would make an empty Chapter.
    case "closeChapter":
      return state.chapters.at(-1)?.lastMessage === null
        ? state
        : { ...state, chapters: [...state.chapters, { lastMessage: null, title: edit.title }], chapterReady: false };
  }
}

export const Person = z.object({ name: z.string().trim().min(1), appearance: z.string() });

/**
 * Makes everyone a response names a known NPC, as Narrators often forget to, ahead of `operations`, so that those can
 * use the new names. Returns the state and what's left of `operations` once anything this already did is taken out.
 */
export function introduce(
  state: State,
  people: z.infer<typeof Person>[],
  pcName: string,
  operations: StateOperation[],
  /** Whether someone has been named nowhere the player has read, so they aren't known to the PC. */
  unread: (name: string) => boolean = () => false,
  /** The Save's Important Characters' names. */
  cast: string[] = [],
) {
  // Someone shortened to a name only one person has is that person, not someone new.
  const known = (name: string) => findNamed(state.npcs, name)?.name;
  // An Important Character listed with no looks joins anyway, by their full name, their looks to come by update_npc, as one whose
  // Lore Entry the Narrator could see was taken as already there and went unrecorded for thirty Messages. Not one the reply adds.
  // Nor one listed again with looks, or who may be someone already there under another name. By any form of their name, as an
  // add of a short one beside the full one would be refused. Someone this reply adds, or another listed here, counts too, as
  // only the reply's own adds are the Narrator's to answer for.
  const castMember = (name: string) =>
    findPerson(
      cast.map((each) => ({ name: each })),
      name,
    )?.name;
  const addedNames = [
    ...operations.flatMap((operation) => (operation.op === "add_npc" ? [operation.name] : [])),
    ...people.flatMap((person) => (person.appearance.trim() ? [person.name] : [])),
  ];
  // A full name learned later is added and the short one merged into it, as the prompt asks, so the one merged away gives up
  // their name and the one merged into takes it, both before anything is applied. Only a merge of someone there, found
  // as apply finds them, after the reply's adds. Not one into the PC, which was never refused.
  // shortcut: ignores the order of operations, so a merge before its source's add or a chain of merges counts as if in order; read them in order if one misleads.
  const merges = operations.flatMap((operation) => {
    if (operation.op !== "merge_npc" || named(pcName, operation.into)) return [];
    const name = addedNames.includes(operation.name) ? operation.name : findNamed(state.npcs, operation.name)?.name;
    // A target that is another form of the merge's own name only renames within it, so it adds no clash.
    const renamed = !samePerson(operation.name, operation.into);
    return name && name !== operation.into ? [{ name, into: operation.into, renamed }] : [];
  });
  const stays = (name: string) => !merges.some((merge) => merge.name === name);
  const held = [pcName, ...state.npcs.map(({ name }) => name), ...addedNames].filter(stays);
  // Those held back as maybe someone already there.
  const waiting = new Set<string>();
  const important = (name: string) => {
    const full = castMember(name);
    if (!full) return undefined;
    const added = operations.some((operation) => operation.op === "add_npc" && findPerson([{ name: full }], operation.name));
    if (added || people.some((person) => person.appearance.trim() && castMember(person.name) === full)) return undefined;
    if (held.some((other) => samePerson(other, full))) {
      waiting.add(full);
      return undefined;
    }
    held.push(full);
    return full;
  };
  // A list of people is never worth a Turn, so anyone else with no looks waits until they're named again. Each name once, the
  // first listing, as a second add_npc would give them its looks.
  const listed = new Set<string>();
  const introductions = people
    .flatMap((person) => {
      const name = known(person.name) || person.appearance.trim() ? person.name : important(person.name);
      return name && !named(pcName, name) ? [{ name, appearance: person.appearance }] : [];
    })
    .filter(({ name }) => !listed.has(name) && listed.add(name))
    .flatMap(({ name, appearance }): StateOperation[] => {
      const kept = known(name) ?? name;
      return [
        ...(known(name) ? [] : [{ op: "add_npc" as const, name, appearance }]),
        ...(state.pcKnown.npcs.includes(kept) || unread(kept) ? [] : [{ op: "add_known_npc" as const, name: kept }]),
      ];
    });
  // A second record for someone already there would split them in two. Not one who only shares a first word, as relatives do in
  // names written family name first ("Nie Yuzhen", "Nie An"), whom refusing cost Turns their retries and was let through anyway.
  const taken = [pcName, ...state.npcs.map(({ name }) => name)].filter(stays);
  let shared = 0;
  // Each name once, as a reply often lists someone in people and adds them in its operations too.
  const added = new Set(
    [
      ...[...introductions, ...operations].flatMap((operation) => (operation.op === "add_npc" ? [operation.name] : [])),
      ...merges.flatMap(({ into, renamed }) => (renamed ? [into] : [])),
    ].filter((name) => !findNpc(state, name) && stays(name) && !merges.some((merge) => !merge.renamed && merge.into === name)),
  );
  const refused = [...added].flatMap((name) => {
    const given = givenName(name);
    if (!given) return [];
    if (taken.some((other) => samePerson(other, name))) return [{ op: "add_npc" as const, reason: "another form of a name someone already has" }];
    if (taken.some((other) => givenName(other) === given)) shared++;
    taken.push(name);
    return [];
  });
  const introduced = applyOperations(state, introductions);
  return {
    state: introduced.next,
    // For the Looks filter's log line, as the people a reply names are added here.
    cut: introduced.cut,
    // For its log line: Important Characters added with no looks.
    bare: introductions.filter((operation) => operation.op === "add_npc" && !operation.appearance.trim()).length,
    // For its log line: Important Characters held back as maybe someone already there.
    waiting: waiting.size,
    // For its log line: people added who share a first word with someone.
    shared,
    operations: operations.filter(
      (operation) =>
        // By the name it will be known by, as apply takes a shorter one for the whole, among those this reply adds too.
        // Each name once, as someone met and listed again with looks was two people to a short name, so found as neither.
        (operation.op !== "add_known_npc" ||
          !unread(
            findNamed(
              [...new Set([...state.npcs.map(({ name }) => name), ...addedNames])].map((name) => ({ name })),
              operation.name,
            )?.name ?? operation.name,
          )) &&
        // Not one held back, as an update would be refused and a short name would find the other with it, but someone named so exactly.
        (operation.op === "add_npc" ||
          !("name" in operation) ||
          !waiting.has(castMember(operation.name) ?? "") ||
          [...state.npcs.map(({ name }) => name), ...addedNames].includes(operation.name)) &&
        !introductions.some((done) => done.op === operation.op && "name" in done && "name" in operation && done.name === operation.name),
    ),
    refused,
  };
}

// Articles and titles only: words such as "old" describe someone rather than stand before their name.
export const TITLES = new Set(
  "the a an mr mrs ms miss mx dr doctor sir dame lady lord madam officer detective captain father mother sister brother aunt uncle reverend rev sergeant inspector lieutenant colonel commander admiral professor constable corporal princess duchess baroness count countess emperor empress".split(
    " ",
  ),
);
const PARTICLES = new Set(["van", "von", "de", "der", "den", "del", "della", "di", "da", "du", "la", "le", "bin", "ibn", "al", "el", "y", "dos", "das"]);

/**
 * The first word of a name after any title, or none for a description such as "Man in grey windbreaker", which has
 * lowercase words that aren't part of a name.
 */
// shortcut: titles and name particles are short English-leaning lists, add to them if a real name is refused or a description clashes.
export function givenName(name: string) {
  const words = name.trim().split(/\s+/);
  if (words.some((word, at) => at > 0 && /^\p{Ll}/u.test(word) && !PARTICLES.has(word))) return undefined;
  return words.map((word) => word.toLowerCase().replace(/\.$/, "")).find((word) => !TITLES.has(word));
}

/**
 * A name and each word of it that tells it apart, so "Dacre" names Mr Dacre and "Crane" names Crane's cottage, as a phrase
 * matched whole dropped writing that shortened it. A word counts if capitalised, past two letters and not a title.
 */
/**
 * Whether someone is named as a body, or their own Lore Entry is keyed as one. shortcut: by name and keyword, as an NPC has no
 * alive or dead, so one who dies in play still counts as alive; add a field if that misleads.
 */
export const isBody = (state: Pick<State, "worldBible"> & Partial<Pick<State, "dead">>, name: string) =>
  DEAD.test(name) ||
  (state.dead ?? []).includes(name) ||
  state.worldBible.some(({ title, keywords }) => title === name && keywords.some((keyword) => DEAD.test(keyword)));
const DEAD = /\b(body|corpse|remains)\b/i;

export const nameForms = (name: string) => [
  name,
  ...name
    .split(" ")
    // Without punctuation after it, as "Hamid, keeper of the sluice" was looked for as "Hamid," and never found.
    .map((part) => part.replace(/[,.;:!?]+$/u, "").replace(/['’]s$/u, ""))
    .filter((part) => part.length > 2 && /^\p{Lu}/u.test(part) && !TITLES.has(part.toLowerCase().replace(/\.$/, ""))),
];
