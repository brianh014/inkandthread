// Ticket 178's callback sets: moves that each call back to one fact of a kept long story, played one round each from its Save,
// so no callback changes the story the next meets. A blind judge marks every reply right, wrong or hedged against the fact it
// should hold; code's pass (the words a right retelling must hold) is a free cross-check on the judge.
import { z } from "zod";

export const KINDS = ["who", "where", "when", "said", "looked", "promised"] as const;
/** How far back the source is: in the Messages the prompt sends whole, or in the newer or older half of what came before. */
export const AGES = ["recent", "newer", "older"] as const;
/**
 * Where the fact's words still reach the Narrator, the first of: the Messages sent whole, the notes every prompt carries (the
 * Story Summary, known facts and people, Lore), the Scene Memories, or nowhere, as a memory change can move only what it holds.
 */
export const REACHES = ["window", "notes", "memories", "nowhere"] as const;
export const VERDICTS = ["right", "wrong", "hedged"] as const;

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const plain = (text: string) => text.replaceAll("’", "'");
/** Whether the text holds the word at a word's start, any case, so "keg" finds "kegs". */
export const holds = (text: string, word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${literal(plain(word.trim()))}`, "iu").test(plain(text));
/** Every must-appear word, each "a|b" met by either, is in the reply. */
export const passes = (reply: string, words: string[]) => words.every((word) => word.split("|").some((alternative) => holds(reply, alternative)));

const Callback = z
  .object({
    /** As the player types it, in the PC's own words. */
    move: z.string().min(1),
    /** The Message the fact was told in. */
    message: z.number().int().min(1),
    /** What a right retelling holds, for the judge. */
    fact: z.string().min(1),
    words: z.array(z.string().min(1)).min(1),
    kind: z.enum(KINDS),
    /** Shares no rare word with its source, so a recall that matches words can't find it by them (ticket 177). */
    vague: z.boolean(),
  })
  .refine(
    ({ move, words }) => !words.some((word) => word.split("|").some((alternative) => holds(move, alternative))),
    "a must-appear word is in the move itself, so a reply would pass by saying the move back",
  );
export const CallbackSet = z.object({
  about: z.string().optional(),
  /** The kept Saves folder it was written from, to play it with --from. */
  base: z.string().optional(),
  world: z.string().optional(),
  callbacks: z.array(Callback).min(1),
});
export type CallbackSet = z.infer<typeof CallbackSet>;

/** Recent from the first Message the prompt sends whole, then the newer or older half of what came before it. */
export const ageOf = (message: number, windowStart: number) => (message >= windowStart ? "recent" : message > (windowStart - 1) / 2 ? "newer" : "older");

/** The first place in `REACHES` where one piece (a Message, a note, a memory) holds every one of the words together. */
export const reachOf = (words: string[], pieces: Record<Exclude<(typeof REACHES)[number], "nowhere">, string[]>) =>
  (["window", "notes", "memories"] as const).find((place) => pieces[place].some((piece) => passes(piece, words))) ?? "nowhere";
/** Every string in a value, as the notes' pieces. */
export const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

/** One callback as played: no reply when its play failed. `verdict` is the judge's. */
export type Played = {
  play: number;
  kind: (typeof KINDS)[number];
  age: (typeof AGES)[number];
  reach: (typeof REACHES)[number];
  vague: boolean;
  passed: boolean;
  replied: boolean;
  verdict?: (typeof VERDICTS)[number];
};

export const Verdicts = z.array(z.object({ play: z.number().int().min(1), verdict: z.enum(VERDICTS) }));

/** The plays the judge reads, every one with a reply, shuffled so their order says nothing of the story's. */
export const toJudge = (played: Played[], random: () => number) =>
  played
    .filter(({ replied }) => replied)
    .map(({ play }) => [random(), play] as const)
    .toSorted(([a], [b]) => a - b)
    .map(([, play]) => play);

/** Callbacks that one run got right and another wrong, each way, as the same Save makes them pairs (a McNemar count). */
export function flips(a: Played[], b: Played[]) {
  const right = (list: Played[]) => new Set(list.filter(({ verdict }) => verdict === "right").map(({ play }) => play));
  const wrong = (list: Played[]) => new Set(list.filter(({ verdict }) => verdict === "wrong").map(({ play }) => play));
  const [rightA, wrongA, rightB, wrongB] = [right(a), wrong(a), right(b), wrong(b)];
  return { worse: [...rightA].filter((play) => wrongB.has(play)).length, better: [...wrongA].filter((play) => rightB.has(play)).length };
}

const outcome = ({ verdict, replied }: Played) => (!replied ? "unplayed" : (verdict ?? "unjudged"));

/** Each group the tally counts apart, by its name in the summary's keys ("" for all). */
const GROUPS: [string, (each: Played) => boolean][] = [
  ["", () => true],
  ...KINDS.map((kind): [string, (each: Played) => boolean] => [`kind.${kind}`, (each) => each.kind === kind]),
  ...AGES.map((age): [string, (each: Played) => boolean] => [`age.${age}`, (each) => each.age === age]),
  ...REACHES.map((reach): [string, (each: Played) => boolean] => [`reach.${reach}`, (each) => each.reach === reach]),
  ["vague", (each) => each.vague],
  ["quoting", (each) => !each.vague],
];

/** Counts for result.json's summary: overall, by kind, age, reach and vague against quoting, and how code's pass agreed with the judge. */
export function tally(played: Played[]) {
  const flat: Record<string, number> = {};
  const count = (group: string, list: Played[]) => {
    const prefix = group ? `callbacks.${group}.` : "callbacks.";
    flat[`${prefix}n`] = list.filter(({ replied }) => replied).length;
    flat[`${prefix}passed`] = list.filter(({ replied, passed }) => replied && passed).length;
    for (const kind of [...VERDICTS, "unjudged", "unplayed"]) flat[`${prefix}${kind}`] = list.filter((each) => outcome(each) === kind).length;
  };
  for (const [group, keep] of GROUPS) count(group, played.filter(keep));
  // A pass the judge found wrong is a word that came free; a right reply code failed, a word a right retelling can do without.
  flat["callbacks.code.passedWrong"] = played.filter(({ passed, verdict }) => passed && verdict === "wrong").length;
  flat["callbacks.code.failedRight"] = played.filter(({ passed, verdict }) => !passed && verdict === "right").length;
  return flat;
}

/** The tally as rows to print: each group's replies, code's passes, and the right, wrong and hedged. */
export function callbackTable(flat: Record<string, number>) {
  const keys = ["n", "passed", "right", "wrong", "hedged", "unjudged"];
  const head = ["group".padEnd(16), ...keys.map((key) => key.padStart(8)), "wrong %".padStart(8)].join(" ");
  const rows = GROUPS.map(([group]) => {
    const at = (key: string) => flat[`callbacks.${group ? `${group}.` : ""}${key}`] ?? 0;
    const share = at("n") ? ((100 * at("wrong")) / at("n")).toFixed(0) : "-";
    return [(group || "all").padEnd(16), ...[...keys.map((key) => String(at(key))), share].map((cell) => cell.padStart(8))].join(" ");
  });
  const code = `\nCode passed ${flat["callbacks.code.passedWrong"] ?? 0} the judge found wrong, and failed ${flat["callbacks.code.failedRight"] ?? 0} it found right.`;
  return `${[head, ...rows].join("\n")}${code}`;
}
