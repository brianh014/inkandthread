import { isContinueInput, OPENING_INPUT } from "../prompt-assembler";
import type { Chapter, Message, Settings } from "./api";

const NUMERALS: [number, string][] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

export const roman = (n: number) =>
  NUMERALS.reduce((text, [value, numeral]) => {
    for (; n >= value; n -= value) text += numeral;
    return text;
  }, "");

/** Each chapter's heading goes above its first Message shown, and its large first letter on its first narration. */
export function chapterOpenings(chapters: Chapter[], messages: Pick<Message, "id" | "role">[]) {
  const heads = new Map<number, { numeral: string; title: string }>();
  const opens = new Set<number>();
  chapters.forEach(({ title, lastMessage }, index) => {
    const after = index === 0 ? -Infinity : (chapters[index - 1]!.lastMessage ?? Infinity);
    const inside = messages.filter(({ id }) => id > after && id <= (lastMessage ?? Infinity));
    if (!inside[0]) return;
    heads.set(inside[0].id, { numeral: roman(index + 1), title });
    const narration = inside.find(({ role }) => role === "narrator");
    if (narration) opens.add(narration.id);
  });
  // What a reply still being written at the end gets, so its heading and big first letter don't appear only once it's saved.
  const last = chapters.at(-1);
  const since = chapters.at(-2)?.lastMessage ?? -Infinity;
  const inOpen = last && last.lastMessage === null ? messages.filter(({ id }) => id > since) : undefined;
  const next = {
    ...(inOpen?.length === 0 && { head: { numeral: roman(chapters.length), title: last!.title } }),
    opens: !!inOpen && !inOpen.some(({ role }) => role === "narrator"),
  };
  return { heads, opens, next };
}

export type ChatStyle = Settings["chatStyle"];
/** `rule` is a Continue, which shows as a short line between the responses. */
export type Beat = { speaker?: string; player?: boolean; rule?: boolean; text: string };

export const isContinue = ({ role, text }: Pick<Message, "role" | "text">) => role === "player" && isContinueInput(text);
export const ContinueRule = () => <hr className="continued" aria-label="The story continues" />;
/** A `replaces` response is left out of the story while its replacement arrives. */
/** `choices` come once the reply is final, while State Upkeep still runs: the player may pick one, which waits for the Turn to save. */
export type TurnInProgress = { input: string; narration: string; replaces?: Message; edit?: boolean; retry?: string; choices?: string[] };
export type StageBeat = { beat: Beat; message?: Message; number: number; of: number };

const SPOKEN_LINE = /^\[([^[\]]+)\]:\s*(.*)$/;

/** The story as the player reads it, without the stored Message that opened it. */
export const readable = (messages: Message[]) =>
  messages.filter(({ id, role, text }) => !(id === messages[0]?.id && role === "player" && text === OPENING_INPUT));

/**
 * Marks a model sometimes puts in narration that aren't story: a Markdown quote ">" before a paragraph, and a speaker tag
 * written as `[Name: ""]`, `[Name:]`, `[Name]` with no colon, `[ Name ]:` or a bare `Name:` before a quote, which become `[Name]:`, so later replies copy
 * that; a speaker tag with no words after it; speech in brackets for quote marks, which gets quote marks; and a line of prose
 * in brackets, which loses them.
 * Taken out of a reply before it's saved, and when shown, for Messages saved before.
 */
// shortcut: a bare name is any capitalized words before a colon and a quote, so "Sign: “Closed”" gets a speaker and "Jan van Dijk" doesn't, match against the state's names if that shows up.
export const withoutStrayMarks = (text: string) =>
  withBracketsAsQuotes(
    text
      // A model's escaped line break, which GLM wrote into a speech, reaching the reader as "\n\n".
      .replace(/(?:\\r)?\\n/g, "\n")
      .replace(/^[ \t]*>[ \t]*/gm, ""),
  )
    .replace(/^([ \t]*)\[([^[\]:\n]+?)[ \t]*:[ \t]*(?:""|“”)?[ \t]*\][ \t]*:?[ \t]*(?=["“])/gm, "$1[$2]: ")
    // `[Name] "…"`, with no colon, which a model then wrote all through an 80-round story.
    .replace(/^([ \t]*)\[([^[\]:\n]+?)\][ \t]+(?=["“])/gm, "$1[$2]: ")
    .replace(/^([ \t]*)(\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*){0,3}):[ \t]*(?=["“])/gmu, "$1[$2]: ")
    .replace(/^([ \t]*)\[[ \t]*([^[\]\s][^[\]\n]*?)[ \t]*\]:/gm, "$1[$2]:")
    // A tag on its own line takes the speech that follows it; with none, it goes. Only once a line follows, so a tag still
    // streaming its words isn't hidden.
    .replace(/^([ \t]*\[[^[\]\n]+\]:)[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?=["“])/gm, "$1 ")
    .replace(/^[ \t]*\[[^[\]\n]+\]:[ \t]*\r?\n/gm, "")
    // A picture's [Name: looks] mark, which DeepSeek once wrote into the story as its own line, keeps only the name. Words ending on
    // speech's punctuation only before a name in capitals, as words in brackets with a colon in them were cut there.
    .replace(/\[([^[\]:\n]+?):[ \t]*([^[\]\n"“]+)\](?![ \t]*:)/g, (mark, name: string, looks: string) =>
      /[.,!?…—-]$/.test(looks) && !CAPITALISED.test(name.trim()) ? mark : name,
    )
    // Prose has two or more words in lower case; a name such as "Jan van Dijk" has at most one, so it stays.
    .replace(/^([ \t]*)\[([^[\]\n]*?\s\p{Ll}[^[\]\n]*?\s\p{Ll}[^[\]\n]*)\][ \t]*$/gmu, "$1$2");

const CAPITALISED = /^\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,4}$/u;
// Words in brackets ending on speech's punctuation, not a speaker's tag or a link.
const BRACKETED_SPEECH = /\[([^[\]\n]*[.,!?…—-])\](?![ \t]*[:(])/g;
// What prose in brackets has no part in: words ending on a comma or a break, or brought in by a colon, a speaker's tag's too.
const SPEECH_SIGN = /\[[^[\]\n]*[,…—-]\](?![ \t]*[:(])|:\s*\[[^[\]\n]*[.,!?…—-]\](?![ \t]*[:(])/;
/**
 * Speech a model wrote with square brackets for quote marks, as "[Not tonight,] she said.", given quote marks, as later replies
 * copied it. Only in a reply with a sure sign of it, and a line all in brackets only after a colon, as prose in brackets also ends
 * on a full stop.
 */
// shortcut: by punctuation alone, so a bracketed aside beside such speech is quoted too; tell them by a speech verb if that shows up.
const withBracketsAsQuotes = (text: string) => {
  if (!SPEECH_SIGN.test(text)) return text;
  const lines = text.split("\n");
  return lines
    .map((line, at) =>
      line.replace(BRACKETED_SPEECH, (span: string, words: string) => (line.trim() === span && !lines[at - 1]?.trimEnd().endsWith(":") ? span : `“${words}”`)),
    )
    .join("\n");
};

/** The Narrator is told to write `[Name]:`. Anything else, including a tag still streaming, is narration. */
export function messageBeats({ role, text }: Pick<Message, "role" | "text">): Beat[] {
  if (isContinue({ role, text })) return [{ player: true, rule: true, text: "" }];
  if (role === "player") return [{ player: true, text }];
  return withoutStrayMarks(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [, speaker, words] = line.match(SPOKEN_LINE) ?? [];
      return speaker?.trim() ? { speaker: speaker.trim(), text: words! } : { text: line };
    });
}

// The Stage box shows one beat at a time, so a Continue's rule has nothing to set apart there.
const numbered = (beats: Beat[], message?: Message): StageBeat[] =>
  beats.filter(({ rule }) => !rule).map((beat, index) => ({ beat, message, number: index + 1, of: beats.length }));

/** The whole story, so that Back reaches any Message, with a Turn in progress at the end and no `message` on its beats. */
export function stageBeats(told: Message[], turn?: TurnInProgress) {
  const beats = told.flatMap((message) => numbered(messageBeats(message), message));
  if (!turn) return beats;
  // No input means the Narrator is opening the story.
  if (!turn.replaces && turn.input) beats.push(...numbered(messageBeats({ role: "player", text: turn.input })));
  return [...beats, ...numbered(messageBeats({ role: "narrator", text: turn.narration }))];
}

/** Each Message's beats count from 1, so the last 1 is where the newest response starts. */
export const openingBeat = (beats: StageBeat[]) => beats.findLastIndex(({ number }) => number === 1);

// shortcut: who speaks rests on the Narrator following its prompt, so a reworded name gets an initial and the wrong side, match names loosely if real models do that.
export function BeatLine({ beat, style, pc, face }: { beat: Beat; style: ChatStyle; pc: string; face?: string }) {
  if (beat.rule) return <ContinueRule />;
  const name = beat.player ? pc : beat.speaker;
  if (style === "bubbles" && name) {
    const isPc = name === pc;
    return (
      <div className={isPc ? "bubble-line pc" : "bubble-line"}>
        {!isPc && (
          <span className="portrait face" aria-hidden="true">
            {face ? <img src={face} alt="" /> : name[0]}
          </span>
        )}
        <div className="bubble">
          <small className="who">{name}</small>
          <p>{beat.text}</p>
        </div>
      </div>
    );
  }
  const labelled = name && !(style === "prose" && beat.player);
  const label = style === "script" ? (beat.player ? `${name}:` : `[${name}]:`) : name;
  return (
    <p className={name ? undefined : "told"}>
      {labelled && <span className="who">{label} </span>}
      {beat.text}
    </p>
  );
}
