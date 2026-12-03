import { expect, test } from "bun:test";
import { assembleTurn, changesSince, type Shown } from "../src/prompt-assembler";
import type { Message } from "../src/save-store";
import { openingState, type State } from "../src/state-applier";

const view = (lore: Record<string, string> = {}, facts: string[] = []) => ({
  lore,
  npcs: {},
  facts: Object.fromEntries(facts.map((fact) => [fact, ""])),
  known: {},
  summaries: {},
  world_rules: { "": "[]" },
  summary: { "": "" },
});

test("only what was added or rewritten is sent again, and what drops out stays where it was shown", () => {
  const seen = changesSince({}, view({ Harbour: "old", Chapel: "same" }, ["The tide turns at six."]));
  // Rewritten, added, dropped out (Chapel) and unchanged (the fact).
  expect(changesSince(seen, view({ Harbour: "new", Mill: "added" }, ["The tide turns at six."]))).toEqual({ lore: { Harbour: "new", Mill: "added" } });
  expect(changesSince(seen, view({ Harbour: "old" }, ["The tide turns at six."]))).toEqual({});
});

test("a person by name alone adds nothing once their looks were shown", () => {
  const withLooks = { ...view(), npcs: { Thorne: '{"name":"Thorne","appearance":"tall"}' } };
  const seen = changesSince({}, withLooks);
  expect(changesSince(seen, { ...view(), npcs: { Thorne: "" } })).toEqual({});
  expect(changesSince({}, { ...view(), npcs: { Thorne: "" } }).npcs).toEqual({ Thorne: "" });
});

const pairs = (count: number): Message[] =>
  Array.from({ length: count * 2 }, (_, index) => ({ id: index + 1, role: index % 2 ? "narrator" : "player", text: `Message ${index + 1}.` }));

const entry = (title: string, content: string) => ({ title, keywords: [title], content, alwaysOn: false });

/** Plays `turns` Turns, each storing what it added, as the Save does, and returns each Turn's prompt and addition. */
function play(turns: number, stateAt: (turn: number) => State, sceneMemories: (turn: number) => State["sceneMemories"] = () => []) {
  const shownBefore = new Map<number, Shown>();
  const sent = [];
  for (let turn = 0; turn < turns; turn++) {
    const messages = pairs(turn);
    const turnSent = assembleTurn({
      save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
      state: { ...stateAt(turn), sceneMemories: sceneMemories(turn) },
      messages,
      modelInstructions: "",
      input: `Message ${turn * 2 + 1}.`,
      responseSchema: "{}",
      promptStyle: null,
      shownBefore,
    });
    sent.push(turnSent);
    // The move is the next Message stored, so what this Turn added goes with it.
    shownBefore.set(turn * 2 + 1, turnSent.shown);
  }
  return sent;
}

const text = (prompt: { content: string }[]) => prompt.map(({ content }) => content).join("\n");

test("each Turn's prompt starts with the last one's, up to its fresh tail, and adds only what changed", () => {
  const state = (): State => ({ ...structuredClone(openingState), worldBible: [entry("Message", "Everyone's messages.")] });
  const sent = play(5, state);
  expect(sent[0]!.shown.full).toBe(true);
  for (let turn = 1; turn < sent.length; turn++) {
    const before = sent[turn - 1]!.prompt;
    expect(text(sent[turn]!.prompt).startsWith(text(before.slice(0, -2)))).toBe(true);
    expect(sent[turn]!.shown.full).toBeUndefined();
  }
  expect(sent.slice(1).map(({ shown }) => shown.parts)).toEqual([{}, {}, {}, {}]);
});

test("a rewritten Lore Entry is sent again, replacing the one above", () => {
  const state = (turn: number): State => ({
    ...structuredClone(openingState),
    worldBible: [entry("Message", turn >= 2 ? "Flooded now." : "Grey stone.")],
  });
  const sent = play(4, state);
  expect(sent[2]!.shown.parts.lore?.Message).toContain("Flooded now.");
  expect(sent[3]!.shown.parts).toEqual({});
  // Both versions stay in the segment, the newer one after.
  const later = text(sent[3]!.prompt);
  expect(later.indexOf("Grey stone.")).toBeLessThan(later.indexOf("Flooded now."));
});

test("a Scene Memory that moves the window past the segment's start starts a new one", () => {
  const state = () => ({ ...structuredClone(openingState), worldBible: [entry("Message", "Grey stone.")] });
  const memories = (turn: number) => (turn >= 3 ? [{ firstMessage: 1, lastMessage: 2, text: "Ash arrived." }] : []);
  const sent = play(5, state, memories);
  expect(sent.map(({ shown }) => !!shown.full)).toEqual([true, false, false, true, false]);
});
