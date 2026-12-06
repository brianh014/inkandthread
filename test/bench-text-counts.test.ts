import { expect, test } from "bun:test";
import { leanWords, phraseRate, textCounts } from "../bench/text-counts";

/** A story of the opening and one reply per move, numbered as a Save numbers them. */
const story = (replies: string[], moves = replies.map(() => "I look around.")) =>
  replies.flatMap((text, at) => [
    { id: at * 2 + 1, role: "player", text: at === 0 ? "Begin the story." : moves[at]! },
    { id: at * 2 + 2, role: "narrator", text },
  ]);

test("each count is per 100 replies, overall and by thirds", () => {
  const long = Array.from({ length: 200 }, () => "word").join(" ");
  const counts = textCounts(story([`The opening runs long. ${long}`, "Short.", "Short too.", long, "A deed.", long]), [], "Nell");
  // The opening is never held to the word limits, so two of six replies are over 180.
  expect(counts["text.over180"]).toBe(33.3);
  expect(counts["text.over180.first"]).toBe(0);
  expect(counts["text.over180.middle"]).toBe(50);
  expect(counts["text.over180.last"]).toBe(50);
});

test("endings, em-dashes, not X but Y, and a speaker past three lines", () => {
  const counts = textCounts(
    story([
      "She waits.\n\n[Kit]: “Are you coming?”",
      "It was not fear but hunger — plain hunger.\n\n[Kit]: “One.”\n[Kit]: “Two.”\n[Kit]: “Three.”\n[Kit]: “Four.”",
      "The door opened and Bram came in.",
      "She set the cup down.",
    ]),
    [],
    "Nell",
  );
  expect(counts["text.end.question"]).toBe(25);
  expect(counts["text.end.speech"]).toBe(25);
  expect(counts["text.end.arrival"]).toBe(25);
  expect(counts["text.end.deed"]).toBe(25);
  expect(counts["text.emDash"]).toBe(25);
  expect(counts["text.notBut"]).toBe(25);
  expect(counts["text.longSpeech"]).toBe(25);
});

test("a line for the PC counts, unless it only says the move's quoted words", () => {
  const replies = ["It begins.", "[Nell]: “I'll go.”\n\nShe goes.", "[Nell]: “Let me in.”\n\nThe door gives."];
  const counts = textCounts(story(replies, ["", "I wait.", 'I knock. "Let me in."']), [], "Nell");
  expect(counts["text.pcLine"]).toBe(33.3);
});

test("the move said back at the start of the reply", () => {
  const counts = textCounts(
    story(["It begins.", "Nell climbs the north tower stairs, slowly.", "Nell waits."], ["", "I climb the north tower stairs.", "I wait at the door."]),
    [],
    "Nell",
  );
  expect(counts["text.echo"]).toBe(33.3);
});

test("Checks by thirds: per 10 replies, the share failed and the mean difficulty", () => {
  const messages = story(["a", "b", "c"]);
  const counts = textCounts(
    messages,
    [
      { messageId: 2, difficulty: "Easy", outcome: "success" },
      { messageId: 6, difficulty: "Hard", outcome: "failure" },
      { messageId: 6, difficulty: "Very Hard", outcome: "failure" },
    ],
    "Nell",
  );
  expect(counts["text.checks.per10"]).toBe(10);
  expect(counts["text.checks.failedShare"]).toBe(66.7);
  expect(counts["text.checks.difficulty.first"]).toBe(1);
  expect(counts["text.checks.difficulty.last"]).toBe(3.5);
});

test("retries and kept speech faults come from the log, by the reply's place", () => {
  const log = {
    "Turn committed": [
      { message: 2, attempts: 1 },
      { message: 6, attempts: 3 },
    ],
    "Unusable Narrator reply": [{ reason: "a spoken line for the PC" }, { reason: "you thought past the time this answer has" }],
  } as Record<string, Record<string, unknown>[]>;
  const counts = textCounts(story(["a", "b", "c"]), [], "Nell", (message) => log[message] ?? []);
  expect(counts["text.retries.last"]).toBe(200);
  expect(counts["text.retries.first"]).toBe(0);
  expect(counts["text.pcLineRetries"]).toBe(33.3);
});

test("repeats count only once 20 replies are before, and the cast's newcomers and returns", () => {
  const replies = Array.from({ length: 22 }, (_, at) => `the old bell rang twice ${"abcdefghijklmnopqrstuvwxyz"[at]}`);
  const counts = textCounts(story(replies), [], "Nell");
  // Each of the last two replies repeats 2 of its 3 four-word runs.
  expect(counts["text.repeat4"]).toBe(66.7);
  const cast = story(["[Kit]: “Hi.”", ...Array.from({ length: 20 }, () => "Rain."), "[Kit]: “Back.”\n[Bram]: “New.”"]);
  const people = textCounts(cast, [], "Nell");
  expect(people["text.returns"]).toBeCloseTo(100 / 22, 1);
  expect(people["text.newSpeakers"]).toBeCloseTo(200 / 22, 1);
});

test("one voice for all: phrases a speaker leans on that others say too", () => {
  const lines = (name: string, said: string) => Array.from({ length: 10 }, () => `[${name}]: “${said}”`).join("\n");
  const alike = textCounts(story([lines("Kit", "the river remembers us"), lines("Bram", "the river remembers us")]), [], "Nell");
  expect(alike["text.voices.shared"]).toBe(100);
  const apart = textCounts(story([lines("Kit", "the river remembers us"), lines("Bram", "bring the salted fish")]), [], "Nell");
  expect(apart["text.voices.shared"]).toBe(0);
});

test("the words leaned on leave out names, and a phrase's rate", () => {
  const messages = story(["Kit's lantern guttered. Kit frowned.", "The lantern guttered again.", "Kit trimmed the lantern."]);
  expect(leanWords(messages, 2).map(({ word }) => word)).toEqual(["lantern", "guttered"]);
  expect(phraseRate(story(["I'll not go.", "I’ll not stay.", "Go."]), "I'll not")).toBe(66.7);
});

test("a play continued from a kept Save counts only what it played on, knowing who spoke before", () => {
  const long = Array.from({ length: 200 }, () => "word").join(" ");
  const messages = story(["It begins.", "[Kit]: “Hi.”", long, "[Kit]: “Again.”\n[Bram]: “New.”"]);
  const counts = textCounts(messages, [{ messageId: 4, difficulty: "Hard", outcome: "failure" }], "Nell", undefined, 4);
  // Message 6 is the first reply played on, and still held to the word limits.
  expect(counts["text.over180"]).toBe(50);
  expect(counts["text.newSpeakers"]).toBe(50);
  expect(counts["text.checks.per10"]).toBe(0);
});

test("Checks by thirds: the fail share fair dice would give the difficulties asked, and the share Hard or harder", () => {
  const replies = Array.from({ length: 6 }, () => "A deed.");
  const check = (messageId: number, difficulty: string, outcome: string) => ({ messageId, difficulty, outcome });
  // Two replies a third: Messages 2 and 4 first, 6 and 8 middle, 10 and 12 last.
  const counts = textCounts(
    story(replies),
    [check(2, "Easy", "success"), check(4, "Moderate", "failure"), check(6, "Hard", "failure"), check(10, "Very Hard", "success")],
    "Nell",
  );
  // On a d20 with the near-miss band of 3: Easy fails on 1, Moderate 1-4, Hard 1-11, Very Hard 1-16.
  expect(counts["text.checks.expectedFailShare.first"]).toBe(12.5);
  expect(counts["text.checks.expectedFailShare.middle"]).toBe(55);
  expect(counts["text.checks.expectedFailShare.last"]).toBe(80);
  expect(counts["text.checks.failedShare.first"]).toBe(50);
  expect(counts["text.checks.hardShare.first"]).toBe(0);
  expect(counts["text.checks.hardShare"]).toBe(50);
});
