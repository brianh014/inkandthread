import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { assembleTurn, changesSince, type Shown, TURN_LORE_TOKENS } from "../src/prompt-assembler";
import { type Message, saveStore } from "../src/save-store";
import { openingState, type State, type WorldEdit } from "../src/state-applier";
import { logOf, tempFolder } from "./support";

const view = (lore: Record<string, string> = {}, facts: string[] = []) => ({
  lore,
  npcs: {},
  knows: {},
  facts: Object.fromEntries(facts.map((fact) => [fact, ""])),
  known: {},
  summaries: {},
  world_rules: { "": "[]" },
  summary: { "": "" },
});

const ALL = { lore: { Harbour: "old", Chapel: "same", Mill: "added" } };

test("only what was added or rewritten is sent again, and Lore no longer chosen stays where it was shown", () => {
  const { parts: seen } = changesSince({}, view({ Harbour: "old", Chapel: "same" }, ["The tide turns at six."]), ALL);
  // Rewritten, added, not chosen (Chapel) and unchanged (the fact).
  expect(changesSince(seen, view({ Harbour: "new", Mill: "added" }, ["The tide turns at six."]), ALL)).toEqual({
    parts: { lore: { Harbour: "new", Mill: "added" } },
  });
  expect(changesSince(seen, view({ Harbour: "old" }, ["The tide turns at six."]), ALL)).toEqual({ parts: {} });
});

test("what is no longer so is named, such as a replaced fact or a deleted Lore Entry", () => {
  const { parts: seen } = changesSince({}, view({ Harbour: "old", Chapel: "same" }, ["The bridge stands."]), ALL);
  expect(changesSince(seen, view({ Harbour: "old" }, ["The bridge has fallen."]), { lore: { Harbour: "old" } })).toEqual({
    parts: { facts: { "The bridge has fallen.": "" } },
    gone: { lore: ["Chapel"], facts: ["The bridge stands."] },
  });
});

test("a Lore Entry rewritten while not chosen is sent again, and a person's looks changed out of view too", () => {
  const { parts: seen } = changesSince({}, { ...view({ Harbour: "busy docks" }), npcs: { Thorne: '{"appearance":"tall"}' } });
  const now = changesSince(seen, { ...view(), npcs: { Thorne: "" } }, { lore: { Harbour: "burned" }, npcs: { Thorne: '{"appearance":"tall, scarred"}' } });
  expect(now.parts).toEqual({ lore: { Harbour: "burned" }, npcs: { Thorne: '{"appearance":"tall, scarred"}' } });
});

test("a person by name alone adds nothing once their looks were shown, but a cleared summary is a change", () => {
  const withLooks = { ...view(), npcs: { Thorne: '{"name":"Thorne","appearance":"tall"}' }, summaries: { Thorne: "A clerk." } };
  const { parts: seen } = changesSince({}, withLooks);
  expect(changesSince(seen, { ...view(), npcs: { Thorne: "" }, summaries: { Thorne: "A clerk." } })).toEqual({ parts: {} });
  expect(changesSince(seen, { ...view(), npcs: { Thorne: "" }, summaries: { Thorne: "" } }).parts).toEqual({ summaries: { Thorne: "" } });
  expect(changesSince({}, { ...view(), npcs: { Thorne: "" } }).parts.npcs).toEqual({ Thorne: "" });
});

const pairs = (count: number): Message[] =>
  Array.from({ length: count * 2 }, (_, index) => ({ id: index + 1, role: index % 2 ? "narrator" : "player", text: `Message ${index + 1}.` }));

const entry = (title: string, content: string) => ({ title, keywords: [title], content, alwaysOn: false });

/** Plays `turns` Turns, each storing what it added, as the Save does, and returns each Turn's prompt and addition. */
function play(
  turns: number,
  stateAt: (turn: number) => State,
  sceneMemories: (turn: number) => State["sceneMemories"] = () => [],
  journalEdits: (turn: number) => WorldEdit[] = () => [],
) {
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
      journalEdits: journalEdits(turn),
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
    const before = sent[turn - 1]!.prompt.slice(0, -2);
    expect(sent[turn]!.prompt.slice(0, before.length)).toEqual(before);
    expect(sent[turn]!.shown.full).toBeUndefined();
  }
  expect(sent.slice(1).map(({ shown }) => shown.parts)).toEqual([{}, {}, {}, {}]);
});

test("a reply keeps the form it was sent in until a segment starts, which shortens all but the newest two", () => {
  // By a new Scene Memory at Turn 6, and by notes past their cap, which leaves the older start in the window.
  const memories = (turn: number) => (turn >= 6 ? [{ firstMessage: 1, lastMessage: 2, text: "Ash arrived." }] : []);
  const growing = (turn: number): State => ({ ...structuredClone(openingState), worldBible: [entry("Message", `${"x".repeat(4000)} ${turn}`)] });
  for (const sent of [play(9, () => structuredClone(openingState), memories), play(12, growing)]) {
    const starts = sent.flatMap(({ shown }, turn) => (shown.full && turn > 0 ? [turn] : []));
    expect(starts.length).toBeGreaterThan(0);
    const whole = (turn: number) => sent[turn]!.prompt.filter(({ role }) => role === "assistant").map(({ content }) => content.startsWith("{"));
    for (const turn of starts) {
      expect(whole(turn).slice(-2)).toEqual([true, true]);
      expect(whole(turn).slice(0, -2)).not.toContain(true);
      // The next Turn keeps them all and adds one.
      if (turn + 1 < sent.length) expect(whole(turn + 1)).toEqual([...whole(turn), true]);
    }
    for (let turn = 1; turn < sent.length; turn++) {
      if (sent[turn]!.shown.full) continue;
      const before = sent[turn - 1]!.prompt.slice(0, -2);
      expect(sent[turn]!.prompt.slice(0, before.length)).toEqual(before);
    }
  }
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

test("a removed fact is named in the next note, and stays named only once", () => {
  const state = (turn: number): State => ({ ...structuredClone(openingState), pcKnown: { facts: turn < 2 ? ["The bridge stands."] : [], npcs: [] } });
  const sent = play(4, state);
  expect(sent[2]!.shown.gone).toEqual({ facts: ["The bridge stands."] });
  expect(text(sent[2]!.prompt)).toContain('No longer so, so set these aside: {"known facts":["The bridge stands."]}');
  expect(sent[3]!.shown.gone).toBeUndefined();
});

test("a new Scene Memory starts a new segment, as it changes the front anyway", () => {
  const state = () => ({ ...structuredClone(openingState), worldBible: [entry("Message", "Grey stone.")] });
  const memories = (turn: number) => (turn >= 3 ? [{ firstMessage: 1, lastMessage: 2, text: "Ash arrived." }] : []);
  const sent = play(5, state, memories);
  expect(sent.map(({ shown }) => !!shown.full)).toEqual([true, false, false, true, false]);
});

test("a rewritten Story Summary waits for the next segment, so no second copy goes beside the first", () => {
  const state = (turn: number): State => ({ ...structuredClone(openingState), summary: turn >= 2 ? "Ash crossed the bridge." : "Ash arrived." });
  const memories = (turn: number) => (turn >= 3 ? [{ firstMessage: 1, lastMessage: 2, text: "Ash arrived." }] : []);
  const sent = play(4, state, memories);
  expect(sent[2]!.shown.parts.summary).toBeUndefined();
  expect(text(sent[2]!.prompt)).not.toContain("Ash crossed the bridge.");
  expect(sent[3]!.shown.full).toBe(true);
  expect(text(sent[3]!.prompt)).toContain("Ash crossed the bridge.");
});

test("a Story Summary the player edited, or the segment's first, is sent at once", () => {
  const edited = "Ash never crossed the bridge.";
  const state = (turn: number): State => ({ ...structuredClone(openingState), summary: turn >= 2 ? edited : turn >= 1 ? "Ash arrived." : "" });
  const sent = play(3, state, undefined, (turn) => (turn === 2 ? [{ edit: "summary", text: edited }] : []));
  expect(sent[1]!.shown.parts.summary).toEqual({ "": "Ash arrived." });
  expect(sent[2]!.shown.parts.summary).toEqual({ "": edited });
});

test("what people in view know goes in the segment, not the fresh tail, and is sent again when it grows", () => {
  const state = (turn: number): State => ({
    ...structuredClone(openingState),
    npcs: [{ name: "Thorne", appearance: "tall" }],
    scene: { location: "Quay", visibleCast: ["Thorne"] },
    npcKnows: { Thorne: turn >= 2 ? ["Saw Ash at the quay.", "Ash took the key."] : ["Saw Ash at the quay."] },
  });
  const sent = play(3, state);
  expect(text(sent[0]!.prompt.slice(0, -2))).toContain("Saw Ash at the quay.");
  expect(sent[0]!.prompt.at(-2)!.content).not.toContain("Saw Ash at the quay.");
  expect(sent[1]!.shown.parts.knows).toBeUndefined();
  expect(sent[2]!.shown.parts.knows).toEqual({ Thorne: JSON.stringify(["Saw Ash at the quay.", "Ash took the key."]) });
});

test("a segment starts again once what later Turns added passes its cap", () => {
  // One entry of about 1,000 tokens, rewritten every Turn, so the notes pass the cap within a few Turns.
  const state = (turn: number): State => ({ ...structuredClone(openingState), worldBible: [entry("Message", `${"x".repeat(4000)} ${turn}`)] });
  const sent = play(10, state);
  const starts = sent.map(({ shown }) => !!shown.full);
  expect(starts[0]).toBe(true);
  expect(starts.slice(1).some(Boolean)).toBe(true);
  // Never two in a row: each start is followed by Turns that add to it.
  expect(starts.some((full, at) => full && starts[at + 1])).toBe(false);
});

test("world_rules emptied are sent as an empty list, so a removed rule no longer binds", () => {
  const state = (turn: number): State => ({ ...structuredClone(openingState), worldRules: turn < 2 ? ["No one crosses the river."] : [] });
  const sent = play(4, state);
  expect(text(sent[2]!.prompt)).toContain("world_rules: []");
  expect(text(sent[3]!.prompt).match(/world_rules: \[\]/g)).toHaveLength(1);
});

test("a secret Lore Entry no longer chosen stays shown, never called untrue, while a deleted one is", () => {
  const secret = (alwaysOn: boolean) => ({ title: "Crypt", keywords: ["crypt"], content: "Old graves.", hidden: "The abbot hid the gold.", alwaysOn });
  const state = (turn: number): State => ({ ...structuredClone(openingState), worldBible: turn < 3 ? [secret(turn < 2)] : [] });
  const sent = play(4, state);
  expect(sent[2]!.shown.gone).toBeUndefined();
  expect(text(sent[2]!.prompt)).not.toContain("No longer so");
  expect(sent[3]!.shown.gone).toEqual({ lore: ["Crypt"] });
});

test("a Turn's addition that won't read means no segment up to it is used", async () => {
  const folder = tempFolder();
  try {
    const saves = saveStore(join(folder.path, "Saves"));
    const id = saves.create({ worldBrief: "A road", pc: { name: "Wren" } });
    const added: Shown = { parts: {} };
    for (const input of ["One.", "Two.", "Three."])
      saves.commitTurn(id, saves.latestMessageId(id), input, "Rain.", undefined, (state) => state, undefined, added);
    const players = saves
      .messages(id)
      .filter(({ role }) => role === "player")
      .map(({ id: message }) => message);
    {
      using db = new Database(join(folder.path, "Saves", `${id}.sqlite`));
      db.run("UPDATE messages SET shown = 'not json' WHERE id = ?", [players[1]!]);
    }
    const log = await logOf(async () => expect([...saves.shown(id).keys()]).toEqual([players[2]!]));
    expect(log).toContain("no segment up to it is used");
  } finally {
    folder.remove();
  }
});

test("a segment that showed Lore as JSON, from before it went as lines, starts again rather than send it all a second time", () => {
  const state = (): State => ({ ...structuredClone(openingState), worldBible: [entry("Message", "Everyone's messages.")] });
  const ask = (shownBefore: Map<number, Shown>) =>
    assembleTurn({
      save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
      state: state(),
      messages: pairs(2),
      modelInstructions: "",
      input: "Message 5.",
      responseSchema: "{}",
      promptStyle: null,
      shownBefore,
      journalEdits: [],
    }).shown.full;
  const shown = (line: string): Shown => ({ full: true, memories: 0, parts: { lore: { Message: line } } });
  expect(ask(new Map([[1, shown('{"title":"Message","content":"Everyone\'s messages."}')]]))).toBe(true);
  expect(ask(new Map([[1, shown('- "Message": Everyone\'s messages.')]]))).toBeUndefined();
});

test("the person a due plan brings on comes with their Lore Entry ahead of older mentions, though behind the scene's last reply", () => {
  const plan = "Corin will carry the sheet to the gatehouse by 04:30.";
  // An entry costing `tokens` of the budget, as activation reckons them.
  const sized = (title: string, tokens: number, about = "") => entry(title, about.padEnd(tokens * 4 - title.length - 1, "x"));
  // The four an older reply names take the whole budget.
  const fillers = Array.from({ length: 4 }, (_, at) => sized(`Filler${at}`, TURN_LORE_TOKENS / 4));
  const state: State = {
    ...structuredClone(openingState),
    worldBible: [sized("Corin", 20, "Thirty-six, narrow-faced."), sized("Ledger", TURN_LORE_TOKENS - 10, "The gate ledger."), ...fillers],
    plotThreads: ["Corin forges the copies."],
    threadsNow: { "Corin forges the copies.": "Corin burns the bundle." },
    threadsPlan: { "Corin forges the copies.": plan },
  };
  const sent = (duePlan?: string, lastReply = "Ash waits.") =>
    text(
      assembleTurn({
        save: { worldBrief: "A walled town", pc: { name: "Ash" }, startingHook: "" },
        state,
        messages: [
          { id: 1, role: "player", text: "I wait." },
          { id: 2, role: "narrator", text: fillers.map(({ title }) => title).join(", ") },
          { id: 3, role: "player", text: "I wait on." },
          { id: 4, role: "narrator", text: lastReply },
        ],
        modelInstructions: "",
        input: "I ask the gatekeeper to write my name.",
        responseSchema: "{}",
        promptStyle: null,
        duePlan,
      }).prompt,
    );
  expect(sent()).not.toContain("narrow-faced");
  expect(sent(plan)).toContain("narrow-faced");
  const inScene = sent(plan, "The gatekeeper opens the Ledger.");
  expect(inScene).toContain("The gate ledger.");
  expect(inScene).not.toContain("narrow-faced");
});
