import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { assemblePrompt, daysToGo, journalNote } from "../src/prompt-assembler";
import { saveStore } from "../src/save-store";
import { applyEdit, applyOperations, openingState, type State, StateOperation } from "../src/state-applier";
import { groundedNotes } from "../src/turn-engine";
import { logOf, narration, scriptedDice, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp>;
let prompts: ReturnType<typeof scriptedTextProvider>["prompts"];

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
});

afterEach(async () => {
  await app?.stop();
  folder.remove();
});

const play = (...replies: (string | Error)[]) => {
  const script = scriptedTextProvider(...replies);
  prompts = script.prompts;
  app = startApp(savesDir, script.textProvider, scriptedDice(20));
};

const SECRET = "ZQX-SECRET";
const THREAD = `${SECRET} a plot.`;
const MISSING = "Where is the missing guide?";
const SOCIAL = "The summer social is on the last day.";
const add = (loose_end: string, in_days: number | null = null): StateOperation => ({ op: "add_loose_end", loose_end, in_days });
const resolve = (loose_end: string): StateOperation => ({ op: "resolve_loose_end", loose_end });
const withEnds = (...looseEnds: string[]) => ({ ...structuredClone(openingState), looseEnds });
const store = () => saveStore(savesDir);
const createSave = (...looseEnds: string[]) =>
  store().create({ worldBrief: "A drowned city", pc: { name: "Ash" }, opening: { looseEnds, plotThreads: [THREAD] } });
const turn = (id: string, input = "I wait.") => app.post(`/saves/${id}/turns`, { input });
const edit = (id: string, change: object) => app.post(`/saves/${id}/edits`, change);
const ends = (id: string) => store().latestState(id).looseEnds;
const journal = async (id: string) => ((await (await app.get(`/saves/${id}/journal`)).json()) as { looseEnds: string[] }).looseEnds;
const textOf = (prompt: { content: string }[]) => prompt.map(({ content }) => content).join("\n");
/** A World Change reply, which settles Journal edits before a Turn. */
const settled = (plot_threads: { old: string | null; new: string | null }[] = []) =>
  JSON.stringify({ lore_entries: [], removed_lore: [], world_rules: [], plot_threads, world_brief: null, summary: null, facts: [], npc_summaries: [] });

const promptWith = (state: Partial<State>, ...text: string[]) =>
  textOf(
    assemblePrompt({
      save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
      state: { ...structuredClone(openingState), ...state },
      messages: text.map((line, index) => ({ id: index + 1, role: index % 2 ? "narrator" : "player", text: line })),
      modelInstructions: "",
      input: "I wait.",
      responseSchema: "{}",
      promptStyle: null,
    }),
  );

test("add_loose_end adds an item, and an exact repeat is counted, not refused", () => {
  const { next, refused, repeats } = applyOperations(openingState, [add(MISSING), add(MISSING)]);

  expect(next.looseEnds).toEqual([MISSING]);
  expect(refused).toEqual([]);
  expect(repeats).toBe(1);
});

test("resolve_loose_end takes out the exact item", () => {
  expect(applyOperations(withEnds(MISSING, SOCIAL), [resolve(MISSING)]).next.looseEnds).toEqual([SOCIAL]);
});

test("resolve_loose_end on an item not in the list is ignored with a reason, and changes nothing", () => {
  const { next, refused, ignored } = applyOperations(withEnds(SOCIAL), [resolve("Where is the guide")]);

  expect(next.looseEnds).toEqual([SOCIAL]);
  expect(refused).toEqual([]);
  expect(ignored).toEqual([{ op: "resolve_loose_end", reason: "not there" }]);
});

const EXAM = "Ash sits the exam in a week.";
const onDay = (day: number, state: State = openingState): State => ({
  ...structuredClone(state),
  storyTime: { day, date: "3rd of Thaw", timeOfDay: "morning" },
});

test("a Loose End set for a coming day keeps its story day, which a resolve or a new add without one takes away", () => {
  const dated = applyOperations(onDay(3), [add(EXAM, 7), add(MISSING)]).next;
  expect(dated.looseEndsDay).toEqual({ [EXAM]: 10 });

  // Given again, copied exactly, it moves; given again with no day, it keeps the one it has.
  expect(applyOperations(dated, [add(EXAM, 2)]).next.looseEndsDay).toEqual({ [EXAM]: 5 });
  expect(applyOperations(dated, [add(EXAM)]).next.looseEndsDay).toEqual({ [EXAM]: 10 });

  expect(applyOperations(dated, [resolve(EXAM)]).next.looseEndsDay).toEqual({});
  // Taken off by the player, or reworded, it loses its day, which never comes back with the same words.
  expect(applyEdit(dated, { edit: "looseEnd", old: EXAM, new: null }).looseEndsDay).toEqual({});
  expect(applyEdit(dated, { edit: "looseEnd", old: EXAM, new: "Ash sits the exam on the ninth." }).looseEndsDay).toEqual({});
  // A day that isn't a whole count of days to come, today's included, is dropped, not the Loose End.
  for (const in_days of [0.5, 0, -1]) expect(StateOperation.parse({ op: "add_loose_end", loose_end: EXAM, in_days })).toEqual(add(EXAM));
});

test("the days to go are only for open Loose Ends still to come, the nearest three, and sent beside storyTime", () => {
  const FAIR = "The fair opens.";
  const state = {
    ...onDay(5),
    looseEnds: [EXAM, MISSING, SOCIAL, FAIR, "Gone."],
    looseEndsDay: { [EXAM]: 12, [SOCIAL]: 5, [FAIR]: 6, [MISSING]: 4, "Taken off.": 7 },
  };

  expect(daysToGo(state)).toEqual({ days_to_go: { [SOCIAL]: 0, [FAIR]: 1, [EXAM]: 7 } });
  expect(daysToGo(onDay(1))).toEqual({});
  // State Upkeep sees every one it dated, so it dates none again.
  expect(daysToGo(state, true)).toEqual({ days_to_go: { [MISSING]: -1, [SOCIAL]: 0, [FAIR]: 1, [EXAM]: 7 } });

  const prompt = promptWith({ ...onDay(5), looseEnds: [EXAM], looseEndsDay: { [EXAM]: 12 } });
  expect(prompt).toContain(`"days_to_go":{"${EXAM}":7}`);
  expect(prompt).not.toContain("looseEndsDay");
  expect(promptWith({ looseEnds: [EXAM] })).not.toContain('"days_to_go"');
});

test("State Upkeep may give a day to a Loose End already open only in its exact words, and one new dated Loose End over the cap", () => {
  const SCHOLARSHIP = "Ash sits the scholarship examination at the academy in a week.";
  const reworded = "Ash sits the scholarship examination at the academy in six days.";
  const read = `${SCHOLARSHIP} ${reworded} Bells ring at dusk. The ferry leaves at noon. The guard meets Ash at dawn.`;
  const state = { ...onDay(2), looseEnds: [SCHOLARSHIP] };

  expect(groundedNotes([add(SCHOLARSHIP, 6), add(reworded, 6)], state, read)).toEqual([add(SCHOLARSHIP, 6)]);
  expect(groundedNotes([add("Bells ring at dusk."), add("The ferry leaves at noon.", 2), add("The guard meets Ash at dawn.", 1)], state, read)).toEqual([
    add("Bells ring at dusk."),
    add("The ferry leaves at noon.", 2),
  ]);
});
test("an Edit that keeps the response whole starts from the state it left, so what it changed stays though the Narrator misses it", async () => {
  const LORE = { op: "add_lore_entry", title: "The Bell", keywords: ["bell"], content: "It rings at the flood." } as StateOperation;
  play(
    narration("Owen waits.", { op: "add_npc", name: "Owen", appearance: "a tall man in a grey coat" }),
    narration("Owen shaves his beard. Kit runs off. The bell rings.", LORE, {
      op: "update_npc",
      name: "Owen",
      appearance: "a tall man, clean-shaven, in a grey coat",
    }),
    narration("Owen shaves his beard. Kit runs off. The bell rings.\n\nA gull cries."),
  );
  const id = createSave(MISSING, SOCIAL);
  expect((await turn(id)).status).toBe(201);
  expect((await turn(id)).status).toBe(201);

  const line = await logOf(
    () => app.post(`/saves/${id}/messages/4/edit`, { text: "Owen shaves his beard. Kit runs off. The bell rings.\n\nA gull cries." }),
    "info",
  );

  const state = store().latestState(id);
  expect(state.looseEnds).toEqual([MISSING, SOCIAL]);
  expect(state.npcs.find(({ name }) => name === "Owen")?.appearance).toBe("a tall man, clean-shaven, in a grey coat");
  expect(state.worldBible.map(({ title }) => title)).toContain("The Bell");
  expect(textOf(prompts.at(-1)!)).toContain('"added_words":"A gull cries."');
  expect(line).toContain("Edit adds to the response");
});

test("an Edit that changes the response's words rebuilds from the state before it", async () => {
  play(narration("You find the guide.", { op: "add_item", slot: "carrying", item: "a key" }), narration("You lose the guide."));
  const id = createSave(MISSING, SOCIAL);
  expect((await turn(id)).status).toBe(201);

  expect((await app.post(`/saves/${id}/messages/2/edit`, { text: "You lose the guide." })).status).toBe(201);

  expect(store().latestState(id).inventory.carrying).toEqual([]);
  expect(textOf(prompts.at(-1)!)).not.toContain("added_words");
});

test("a Check request can't change the list, even with operations beside it", async () => {
  play(JSON.stringify({ check: { action: "Leap", difficulty: "Easy" }, state_operations: [add(SECRET)] }), narration("You land."));
  const id = createSave(MISSING);

  expect((await turn(id, "I leap.")).status).toBe(201);

  expect(prompts).toHaveLength(2);
  expect(ends(id)).toEqual([MISSING]);
});

test("the prompt carries the list, and asks for no Journal entry", () => {
  const prompt = promptWith({ looseEnds: [MISSING] });

  expect(prompt).toContain(`"looseEnds":${JSON.stringify([MISSING])}`);
  // State Upkeep's alone to write, as the Narrator sees the secrets.
  for (const op of ["add_loose_end", "resolve_loose_end", "add_known_fact", "update_known_fact", "remove_known_fact"]) expect(prompt).not.toContain(op);
});

test("the Journal shows the list, the player can add to, edit and remove from it, and an edit naming an item it doesn't show is refused, as is an empty one", async () => {
  play();
  const id = createSave();
  expect(await journal(id)).toEqual([]);

  expect((await edit(id, { edit: "looseEnd", old: null, new: MISSING })).status).toBe(200);
  await edit(id, { edit: "looseEnd", old: null, new: SOCIAL });
  await edit(id, { edit: "looseEnd", old: MISSING, new: "Renata never came home." });
  expect(await journal(id)).toEqual(["Renata never came home.", SOCIAL]);

  await edit(id, { edit: "looseEnd", old: SOCIAL, new: null });
  expect(await journal(id)).toEqual(["Renata never came home."]);

  expect((await edit(id, { edit: "looseEnd", old: "Never there.", new: "x" })).status).toBe(404);
  expect((await edit(id, { edit: "looseEnd", old: null, new: null })).status).toBe(400);
  expect(ends(id)).toEqual(["Renata never came home."]);
});

test("the next Turn hears a Journal edit, and a Revert undoes it", async () => {
  play(narration("One."), settled(), narration("Two."));
  const id = createSave(SOCIAL);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: null, new: MISSING });
  await turn(id);

  expect(prompts[2]!.at(-2)!.content).toContain(MISSING);
  expect(ends(id)).toEqual([SOCIAL, MISSING]);

  await app.post(`/saves/${id}/messages/2/revert`, {});
  expect(ends(id)).toEqual([SOCIAL]);
});

const DROPPED = "took these off looseEnds";

test("Journal edits are settled by a World Change of their own before the Turn, which sees the result, and a removed Loose End is told to that Turn alone as dropped, not unsaid", async () => {
  play(narration("One."), settled([{ old: THREAD, new: `${SECRET} a quieter plot.` }]), narration("Two."), narration("Three."));
  const id = createSave(MISSING);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: MISSING, new: null });
  await turn(id);
  await turn(id);

  const told = textOf(prompts[2]!);
  expect(told).toContain(DROPPED);
  expect(told).toContain(JSON.stringify([MISSING]));
  expect(told).toContain("still happened");
  expect(textOf(prompts[3]!)).not.toContain(DROPPED);

  const asked = textOf(prompts[1]!);
  expect(asked).toContain("changing its world between Turns");
  expect(asked).toContain(DROPPED);
  expect(asked).toContain(MISSING);
  expect(asked).toContain("never change the summary");
  // Settled before the Turn, which reads its threads only by label.
  expect(store().latestState(id).plotThreads).toContain(`${SECRET} a quieter plot.`);
  expect(textOf(prompts[2]!)).not.toContain(THREAD);
  // Settled once: the third Turn is the next reply in the script.
  expect(prompts).toHaveLength(4);
});

test("a World Change that finds nothing to change still settles the edits, and a failed one lets the Turn go ahead", async () => {
  play(narration("One."), settled(), narration("Two."), "not json", "not json", "not json", narration("Three."));
  const id = createSave(MISSING, SOCIAL);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: MISSING, new: null });
  expect((await turn(id)).status).toBe(201);
  await edit(id, { edit: "looseEnd", old: SOCIAL, new: null });

  const line = await logOf(() => turn(id).then((r) => r.text()), "warning");

  expect(line).toContain("Journal edits weren't settled before the Turn");
  expect(line).not.toContain(SOCIAL);
  expect(store().messages(id).at(-1)!.text).toBe("Three.");
});

test("Tell the Narrator's own Journal changes aren't settled again", async () => {
  play(settled([{ old: THREAD, new: `${SECRET} a quieter plot.` }]), narration("One."));
  const id = createSave(MISSING);
  expect((await app.post(`/saves/${id}/world-change`, { change: "calmer" })).status).toBe(200);
  expect((await turn(id)).status).toBe(201);

  expect(prompts).toHaveLength(2);
});

test("a Regenerate is told again of the Journal changes made before the reply it replaces", async () => {
  play(narration("One."), settled(), narration("Two."), narration("Two again."));
  const id = createSave(MISSING);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: MISSING, new: null });
  await turn(id);

  expect((await app.post(`/saves/${id}/messages/4/regenerate`, {})).status).toBe(201);

  expect(textOf(prompts.at(-1)!)).toContain(DROPPED);
});

test("a Journal note says what each change means, and names a reworded item's old wording", () => {
  const note = journalNote([
    { edit: "fact", old: "The bell rang twice.", new: "The bell rang three times." },
    { edit: "npcSummary", name: "Renata", text: "A ferry pilot." },
    { edit: "chapterTitle", index: 0, title: "Low Water" },
  ]);

  expect(note).toContain(`true as worded: ${JSON.stringify(["The bell rang three times."])}`);
  expect(note).toContain(`don't put them back: ${JSON.stringify(["The bell rang twice."])}`);
  expect(note).toContain('"Renata":"A ferry pilot."');
  expect(note).not.toContain("Low Water");
  expect(journalNote([{ edit: "chapterTitle", index: 0, title: "Low Water" }])).toBe("");
});

test("the Turn after a World Change is told to bring on its first sign, and not its nows", () => {
  const update = { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] };
  const now = { "The pump thread.": "The pump has begun to fail." };
  const note = journalNote([
    { edit: "world", update, now, made: 0, sign: "The pump coughs and the lights dim." },
    { edit: "world", update, now, made: 0, sign: "A runner shouts that the lower dock is flooding." },
  ]);

  expect(note).toContain("this happens in this response: The pump coughs and the lights dim. A runner shouts that the lower dock is flooding.");
  expect(note).not.toContain("begun to fail");
  expect(journalNote([{ edit: "world", update, now, made: 0 }])).toBe("");
});

test("a Journal note follows each item through its edits, from the wording the Narrator last saw", () => {
  // Added and taken off again, which the Narrator never saw.
  expect(
    journalNote([
      { edit: "looseEnd", old: null, new: SOCIAL },
      { edit: "looseEnd", old: SOCIAL, new: null },
    ]),
  ).toBe("");
  // Reworded and then taken off: the Narrator hears of the wording it knew.
  const reworded = journalNote([
    { edit: "looseEnd", old: MISSING, new: "Renata never came home." },
    { edit: "looseEnd", old: "Renata never came home.", new: null },
  ]);
  expect(reworded).toContain(`${DROPPED}: ${JSON.stringify([MISSING])}`);
  expect(reworded).not.toContain("never came home");
  // Reworded twice, and back again, comes to nothing.
  expect(
    journalNote([
      { edit: "looseEnd", old: MISSING, new: "A." },
      { edit: "looseEnd", old: "A.", new: MISSING },
    ]),
  ).toBe("");
});

test("a Journal note leaves out what a World Change wrote, as that isn't the player's", () => {
  const update = { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] };
  const note = journalNote([
    { edit: "looseEnd", old: MISSING, new: null },
    { edit: "fact", old: null, new: "Bells ring." },
    { edit: "world", update, made: 1 },
  ]);

  expect(note).toContain(DROPPED);
  expect(note).not.toContain("Bells ring.");
});

test("an Edit is told of the player's Journal edits", async () => {
  play(narration("One."), settled(), narration("One, edited."));
  const id = createSave(MISSING);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: MISSING, new: null });

  expect((await app.post(`/saves/${id}/messages/2/edit`, { text: "One, edited." })).status).toBe(201);

  const told = textOf(prompts.at(-1)!);
  expect(told).toContain(DROPPED);
});

test("a stale Regenerate makes no World Change, and a fresh one settles against the state before the response", async () => {
  const ADDED = `${SECRET} a fact from the response.`;
  play(narration("One."), narration("Two.", { recent_summary: ADDED }), settled(), narration("Two again."));
  const id = createSave(MISSING);
  await turn(id);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: MISSING, new: null });

  expect((await app.post(`/saves/${id}/messages/2/regenerate`, {})).status).toBe(409);
  expect(prompts).toHaveLength(2);

  expect((await app.post(`/saves/${id}/messages/4/regenerate`, {})).status).toBe(201);
  expect(textOf(prompts[2]!)).toContain("changing its world between Turns");
  expect(textOf(prompts[2]!)).not.toContain(ADDED);
});

test.each([
  ["Rewrite", "rewrite", { feedback: "Softer." }],
  ["Regenerate", "regenerate", {}],
])("%s starts again from the list before the Turn, and keeps a later edit", async (_, action, body) => {
  play(narration("One."), settled(), narration("Two."));
  const id = createSave(MISSING, SOCIAL);
  await turn(id);
  await edit(id, { edit: "looseEnd", old: null, new: "Added by hand." });

  expect((await app.post(`/saves/${id}/messages/2/${action}`, body)).status).toBe(201);

  expect(ends(id)).toEqual([MISSING, SOCIAL, "Added by hand."]);
});

test("export and import keep the list", async () => {
  play();
  const id = createSave(MISSING);

  const bytes = await (await app.get(`/saves/${id}/export`)).bytes();
  const imported = await fetch(app.url("/saves/import"), { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });

  expect(ends(((await imported.json()) as { id: string }).id)).toEqual([MISSING]);
});

test("a Save from before Loose Ends upgrades with an empty list", async () => {
  play(narration("One."));
  const id = createSave();
  await turn(id);
  await app.stop();
  {
    using db = new Database(join(savesDir, `${id}.sqlite`));
    db.run("DELETE FROM snapshot_sections WHERE name = 'looseEnds'; PRAGMA user_version = 13");
  }
  app = startApp(savesDir, scriptedTextProvider(narration("Two.")).textProvider);

  expect(await journal(id)).toEqual([]);
  expect(store().snapshot(id, 1).looseEnds).toEqual([]);
  expect((await turn(id)).status).toBe(201);
});

test("a World Change can't reach the list, whatever its reply says", async () => {
  play(
    JSON.stringify({
      lore_entries: [],
      removed_lore: [],
      world_rules: [{ old: null, new: "Bees rule." }],
      plot_threads: [],
      world_brief: null,
      summary: null,
      facts: [],
      npc_summaries: [],
      loose_ends: [{ old: null, new: SECRET }],
      looseEnds: [SECRET],
    }),
  );
  const id = createSave(MISSING);

  expect((await app.post(`/saves/${id}/world-change`, { change: "bees rule" })).status).toBe(200);

  expect(ends(id)).toEqual([MISSING]);
});

test("a new story can't be given Loose Ends from outside", async () => {
  play();
  const created = await app.post("/saves", { worldBrief: "A drowned city", pc: { name: "Ash" }, looseEnds: [SECRET], opening: { looseEnds: [SECRET] } });

  expect(await journal(((await created.json()) as { id: string }).id)).toEqual([]);
});

test("an add_loose_end built in code with no in_days keeps the day it has and is never read as dated", () => {
  const dated = applyOperations(onDay(3), [add(EXAM, 7)]).next;
  const bare = { op: "add_loose_end", loose_end: EXAM } as StateOperation;
  expect(applyOperations(dated, [bare]).next.looseEndsDay).toEqual({ [EXAM]: 10 });
  expect(applyOperations(onDay(3), [{ ...bare, loose_end: MISSING } as StateOperation]).next.looseEndsDay).toEqual({});
  // Not a re-dating of one already open, so it is dropped as a repeat like any undated add.
  expect(groundedNotes([bare], dated, "")).toEqual([]);
  // One new dated end sent twice in a reply is a repeat, not a re-dating of one open.
  expect(groundedNotes([add(MISSING, 2), add(MISSING, 2)], dated, "")).toEqual([add(MISSING, 2)]);
});
