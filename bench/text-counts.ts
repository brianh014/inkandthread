// What code can count on a play's page without a judge: worn words, repeats, rules kept and Checks, by thirds of the story,
// as rates to compare run against run, never faults or a pass mark (a count is not quality).
import { existsSync, readFileSync } from "node:fs";
import { CheckRequest, resolveCheck } from "../src/check-resolver";
import { countWords } from "../src/limits";
import { REPLY_WORDS } from "../src/prompt-assembler";
import { PC_LINE, spokenLineFault } from "../src/turn-engine";

type Message = { id: number; role: string; text: string };
type Check = { messageId: number; difficulty: string; outcome: string };
export type Logged = (message: string) => Record<string, unknown>[];

/** The log's lines of one message, as their fields: none if the log isn't there, as a Saves folder kept alone has none. */
export function readLogged(file: string): Logged {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return (message) =>
    lines.flatMap((line) => {
      const at = line.indexOf(` ${message} {`);
      return at === -1 ? [] : [JSON.parse(line.slice(at + message.length + 2)) as Record<string, unknown>];
    });
}

/** A Check's difficulty as 1 (Easy) to 4 (Very Hard), not its target, which the app retunes (Moderate went to 8). */
export const difficultyRank = (difficulty: string) => CheckRequest.shape.difficulty.options.indexOf(difficulty as never) + 1;

/** The bench's near-miss margin, as the bench server rolls with it. */
export const NEAR_MISS = 3;
/** A difficulty's chance of failing on a fair d20, by the app's own resolver, so it follows any retune of the targets. */
export const failChance = (difficulty: string, margin = NEAR_MISS) =>
  difficultyRank(difficulty) === 0
    ? 0
    : Array.from({ length: 20 }, (_, at) => resolveCheck({ action: "-", difficulty: difficulty as never }, () => at + 1, margin)).filter(
        ({ outcome }) => outcome === "failure",
      ).length / 20;

const SPEAKER = /^\s*\[([^[\]]+)\]:(.*)$/;
const words = (text: string) =>
  text
    .toLowerCase()
    .match(/\p{L}+(?:['’]\p{L}+)*/gu)
    ?.map((word) => word.replaceAll("’", "'")) ?? [];
const withoutTags = (text: string) => text.replace(/^\s*\[[^[\]]+\]:/gm, "");
const runs = (list: string[], size: number) => list.slice(size - 1).map((_, at) => list.slice(at, at + size).join(" "));
/** Whether a run of words holds one not common to all English, as "i don't know" says nothing of a voice. */
const telling = (gram: string) => gram.split(" ").some((word) => !STOP.has(word));
/** A speaker's label without its epithet, as "Yusuf, the Apprentice" and "Yusuf" are one person. */
const speakerOf = (label: string) => label.split(",")[0]!.trim().toLowerCase();

// shortcut: a word list of arrivals and interruptions, crude; compare the rate run against run, never read it as a fault.
const ARRIVAL =
  /\b(knock\w*|footsteps?|footfalls?|arriv\w*|interrupt\w*|burst\w*|appear\w*|(came|comes|stepped|steps|strode|strides|hurried|hurries|ran|runs) (in|into|through|up|over)|a voice (called|came|rang|cut)|door (opened|opens|swung|swings|banged|bangs))\b/i;
// "Not X but Y" and "wasn't X but Y", up to six words apart; sometimes natural speech, so a rate, never a fault.
const NOT_BUT = /\b(?:not|\p{L}+n['’]t)\b(?:[\s,]+[^\s.!?;:—]+){1,6}?[\s,]+but\b/giu;

function ending(text: string) {
  const paragraphs = text.trim().split(/\n\s*\n/);
  const lines = text
    .trim()
    .split("\n")
    .filter((line) => line.trim());
  const last = lines.at(-1) ?? "";
  if (/\?\W*$/.test(last.trim())) return "question";
  if (ARRIVAL.test(paragraphs.at(-1) ?? "")) return "arrival";
  return SPEAKER.test(last) ? "speech" : "deed";
}

/** The words where a word limit is refused, 50% over it (`withinLimit`); the narration itself is never refused for its length. */
const OVER = Math.ceil(REPLY_WORDS * 1.5);
const THIRDS = ["first", "middle", "last"] as const;
const ENDINGS = ["question", "arrival", "speech", "deed"] as const;

/**
 * A play's counts from its Messages, its Checks and its log: each per 100 replies (repeat4 and failedShare in percent,
 * difficulty a mean rank, checks per 10 replies), over the whole play and over each third of its replies, as
 * `text.<count>` and `text.<count>.first|middle|last`, so a rule fading late in a long story shows. Numbers only, never words,
 * as `bun bench keep` commits them. Only replies after Message `after` are counted, as a play continued from a kept Save is
 * judged on what it played on, but those before still say who has spoken and what a reply repeats. `npcs`, the play's people, keep
 * a line under a name the PC shares with them from counting as the PC's, as in play.
 */
// shortcut: the people at the play's end, so one met late also guards earlier replies; pass each reply's state if pcLine strays from play's refusals.
export function textCounts(messages: Message[], checks: Check[], pcName: string, logged: Logged = () => [], after = 0, npcs: string[] = []) {
  const all = messages.filter(({ role }) => role === "narrator");
  const start = all.some(({ id }) => id > after) ? all.findIndex(({ id }) => id > after) : all.length;
  const replies = all.slice(start);
  const thirdOf = (at: number) => Math.min(2, Math.floor((3 * at) / Math.max(1, replies.length)));
  // A logged Message id to its reply's third: a reply replaced later keeps its place, and one Reverted off the end is last.
  const thirdOfId = (id: number) => {
    const at = replies.findIndex((reply) => reply.id >= id);
    return thirdOf(at === -1 ? replies.length - 1 : at);
  };
  const sums = new Map<string, number[]>();
  const count = (key: string, third: number, by = 1) => {
    const row = sums.get(key) ?? [0, 0, 0];
    row[third]! += by;
    sums.set(key, row);
  };
  const recent: Set<string>[] = [];
  const lines: { speaker: string; said: string[]; id: number; third?: number }[] = [];
  all.forEach((reply, at) => {
    const third = at >= start ? thirdOf(at - start) : undefined;
    const add = (key: string, by = 1) => third !== undefined && count(key, third, by);
    add("replies");
    const text = reply.text;
    const plain = words(withoutTags(text));
    // Repeats: of this reply's four-word runs, those any of the 20 replies before it used. Only once 20 are before it, as
    // fewer to repeat would make the story's start look fresher than it is.
    const grams = runs(plain, 4);
    if (recent.length === 20) {
      add("grams", grams.length);
      add("repeat4", grams.filter((gram) => recent.some((earlier) => earlier.has(gram))).length);
    }
    recent.push(new Set(grams));
    if (recent.length > 20) recent.shift();
    const previous = all[at - 1];
    const opens = plain.slice(0, 2).join(" ");
    if (previous && plain.length >= 2 && opens === words(withoutTags(previous.text)).slice(0, 2).join(" ")) add("sameOpening");
    add(`end.${ending(text)}`);
    // The move it answers, if the Message before it is the player's: a Continue has none.
    const before = messages[messages.indexOf(reply) - 1];
    const move = before?.role === "player" ? before.text : "";
    // The opening is let run longer than a reply, so only replies are held to the word limits.
    if (at > 0) {
      const length = countWords(text);
      if (length > 180) add("over180");
      if (length > REPLY_WORDS) add(`over${REPLY_WORDS}`);
      if (length > OVER) add(`over${OVER}`);
    }
    if (spokenLineFault(text, pcName, move, npcs) === PC_LINE) add("pcLine");
    add("emDash", text.split("—").length - 1);
    add("notBut", [...text.matchAll(NOT_BUT)].length);
    // The player's words said back: the reply's first sentence holding a four-word run of the move, not one of only common words.
    const moveGrams = new Set(runs(words(move), 4).filter(telling));
    const first = words(
      withoutTags(text)
        .trim()
        .split(/(?<=[.!?…])\s/)[0] ?? "",
    );
    if (runs(first, 4).some((gram) => moveGrams.has(gram))) add("echo");
    const spoken = new Map<string, number>();
    for (const line of text.split("\n")) {
      const [, label, said = ""] = line.match(SPEAKER) ?? [];
      if (!label) continue;
      lines.push({ speaker: speakerOf(label), said: words(said), id: reply.id, third });
      spoken.set(speakerOf(label), (spoken.get(speakerOf(label)) ?? 0) + 1);
    }
    // Counted here, as spokenLineFault stops at a PC line before it counts anyone's.
    if ([...spoken.values()].some((times) => times > 3)) add("longSpeech");
  });
  for (const check of checks.filter(({ messageId }) => messageId > after)) {
    const third = thirdOfId(check.messageId);
    count("checks", third);
    // A name the app no longer has is left out of the mean rather than counted as 0.
    const rank = difficultyRank(check.difficulty);
    if (rank > 0) {
      count("ranked", third);
      count("difficulty", third, rank);
      if (check.outcome === "failure") count("checksFailed", third);
      count("expectedFailed", third, failChance(check.difficulty));
      if (rank >= 3) count("hard", third);
    }
  }
  for (const turn of logged("Turn committed")) if (Number(turn.message) > after) count("retries", thirdOfId(Number(turn.message)), Number(turn.attempts) - 1);
  // The two speech faults a reply is kept with or written again for, which seldom reach the page.
  for (const { reason } of logged("Unusable Narrator reply")) if (String(reason).includes(PC_LINE)) count("pcLineRetries", 0);
  for (const _ of logged("Long speech kept")) count("longSpeechKept", 0);
  for (const _ of logged("PC line passed as the move's own words")) count("pcLinePassed", 0);
  // The cast: new speakers, and speakers back after 40 or more Messages without a line.
  const lastSaid = new Map<string, number>();
  for (const { speaker, id, third } of lines) {
    const before = lastSaid.get(speaker);
    if (third !== undefined && before === undefined) count("newSpeakers", third);
    else if (third !== undefined && before !== undefined && id - before >= 40) count("returns", third);
    lastSaid.set(speaker, id);
  }

  const flat: Record<string, number> = {};
  const row = (key: string) => sums.get(key) ?? [0, 0, 0];
  const total = (key: string) => row(key).reduce((a, b) => a + b, 0);
  const put = (name: string, value: (third?: number) => number) => {
    flat[`text.${name}`] = round(value());
    THIRDS.forEach((label, third) => {
      flat[`text.${name}.${label}`] = round(value(third));
    });
  };
  const of = (key: string, third?: number) => (third === undefined ? total(key) : row(key)[third]!);
  const rate =
    (key: string, per: number, over = "replies") =>
    (third?: number) =>
      of(over, third) ? (of(key, third) * per) / of(over, third) : 0;
  put("repeat4", rate("repeat4", 100, "grams"));
  for (const key of ["sameOpening", ...ENDINGS.map((end) => `end.${end}`), "over180", `over${REPLY_WORDS}`, `over${OVER}`]) put(key, rate(key, 100));
  for (const key of ["longSpeech", "pcLine", "emDash", "notBut", "echo", "retries", "newSpeakers", "returns"]) put(key, rate(key, 100));
  put("checks.per10", rate("checks", 10));
  put("checks.failedShare", rate("checksFailed", 100, "ranked"));
  put("checks.difficulty", rate("difficulty", 1, "ranked"));
  // The fail share the difficulties asked would give on fair dice: the Narrator's part, apart from the dice's luck.
  // shortcut: today's targets, so before 2026-12-04 Moderate (then 10, not 8) reads 10 points low, the share low by that times Moderate's part; compare within one side.
  put("checks.expectedFailShare", rate("expectedFailed", 100, "ranked"));
  put("checks.hardShare", rate("hard", 100, "ranked"));
  // From the log alone, so over the play, not by thirds.
  for (const key of ["pcLineRetries", "longSpeechKept", "pcLinePassed"]) flat[`text.${key}`] = round(rate(key, 100)());
  flat["text.voices.shared"] = round(sharedVoice(lines.filter(({ third }) => third !== undefined)));
  return flat;
}

const round = (value: number) => Math.round(value * 10) / 10;

/**
 * Of each speaker with ten lines or more, the share of their ten commonest three-word phrases that someone else says too, in
 * percent, as a mean over those speakers: high means one voice for all.
 */
function sharedVoice(lines: { speaker: string; said: string[] }[]) {
  const phrases = new Map<string, Map<string, number>>();
  const counts = new Map<string, number>();
  for (const { speaker, said } of lines) {
    counts.set(speaker, (counts.get(speaker) ?? 0) + 1);
    const mine = phrases.get(speaker) ?? new Map<string, number>();
    for (const gram of new Set(runs(said, 3).filter(telling))) mine.set(gram, (mine.get(gram) ?? 0) + 1);
    phrases.set(speaker, mine);
  }
  const shares = [...phrases].flatMap(([speaker, mine]) => {
    if ((counts.get(speaker) ?? 0) < 10) return [];
    const top = [...mine]
      .filter(([, times]) => times >= 2)
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 10);
    if (top.length === 0) return [];
    const others = [...phrases].filter(([other]) => other !== speaker);
    return [(top.filter(([gram]) => others.some(([, theirs]) => theirs.has(gram))).length * 100) / top.length];
  });
  return shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0;
}

// Words too common in any English to say anything of a story's habits.
const STOP = new Set(
  `the a an and or but if of to in on at by for with from into onto upon over under about after before then than so as is was were be been being are am
  it its it's he him his she her hers they them their theirs we us our you your i me my mine this that these those there here what which who whom whose
  when where why how not no nor all any some one two each every both few more most other such only own same too very can could will would shall should may
  might must do does did done had has have having just up down out off again once still yet even back now through while said says say like
  i'm i'd i'll you're he's she's they're we're don't didn't can't won't wasn't isn't couldn't wouldn't hadn't haven't hasn't let's that's there's what's`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * The ten content words the replies lean on most, by rate per 100 replies and how many times the play's average content word
 * that is. Words mostly written capitalised are names and places, and are left out. Printed only, never kept, as they are the story's.
 */
export function leanWords(messages: Message[], top = 10) {
  const replies = messages.filter(({ role }) => role === "narrator");
  const times = new Map<string, number>();
  const capital = new Map<string, number>();
  for (const { text } of replies)
    for (const raw of withoutTags(text).match(/\p{L}+(?:['’]\p{L}+)*/gu) ?? []) {
      const word = raw.toLowerCase().replaceAll("’", "'");
      if (word.length < 3 || STOP.has(word)) continue;
      times.set(word, (times.get(word) ?? 0) + 1);
      if (raw[0] !== word[0]) capital.set(word, (capital.get(word) ?? 0) + 1);
    }
  const content = [...times].filter(([word, count]) => (capital.get(word) ?? 0) * 2 < count);
  const average = content.reduce((sum, [, count]) => sum + count, 0) / Math.max(1, content.length);
  return content
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([word, count]) => ({ word, per100: round((count * 100) / Math.max(1, replies.length)), times: round(count / average) }));
}

/** How often a phrase is written, per 100 replies, as ticket 150's "I'll not" was counted. */
export function phraseRate(messages: Message[], phrase: string) {
  const replies = messages.filter(({ role }) => role === "narrator");
  const wanted = ` ${words(phrase).join(" ")} `;
  const found = replies.reduce((sum, { text }) => sum + ` ${words(withoutTags(text)).join(" ")} `.split(wanted).length - 1, 0);
  return round((found * 100) / Math.max(1, replies.length));
}
