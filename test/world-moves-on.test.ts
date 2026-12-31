import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { MOMENT_LIMIT } from "../src/moment";
import { startServer } from "../src/rest-api";
import { saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";
import { applyEdit, applyOperations, MAX_NPC_KNOWS, openingState, type State, type WorldEdit } from "../src/state-applier";
import { journalChange } from "../src/prompt-assembler";
import {
  hoursPerReply,
  laterDeed,
  MOVE_EVERY,
  MOVE_LIMIT,
  moveDue,
  NOWS_REASK,
  planWithinHours,
  sameDeed,
  samePlan,
  turnThreadChanges,
} from "../src/world-moves-on";
import { threadPeople } from "../src/thread-people";
import { type TextProvider, ThinkingBudgetReached, ThoughtTooLong } from "../src/turn-engine";
import { logOf, narration, scriptedDice, scriptedImages, scriptedTextProvider, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let server: ReturnType<typeof startServer>;

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
  // Counted for a window of 80, the old default, so long stories call no Scene Memory the scripts don't hold.
  settingsStore(join(folder.path, "settings.json")).update({ textRecentMessages: 80 });
});
afterEach(async () => {
  await server.stop(true);
  folder.remove();
});

function play(...replies: (string | Error | Promise<string>)[]) {
  return playWith(undefined, ...replies);
}

function playWith(reviewProvider: TextProvider | undefined, ...replies: (string | Error | Promise<string>)[]) {
  const settings = settingsStore(join(dirname(savesDir), "settings.json"));
  settings.update({ textModel: "narrator/model" });
  const told = scriptedTextProvider(...replies);
  server = startServer({
    savesDir,
    settings,
    textProvider: told.textProvider,
    reviewProvider,
    imageAdapter: scriptedImages().imageAdapter,
    dice: scriptedDice(),
    nearMissMargin: 2,
    port: 0,
    moveWorld: true,
    writePicture: async (_ask, _style, fallback) => fallback,
    reviewPicture: async (description) => description,
  });
  return told;
}

const THIEF = "A thief plans to rob the library at the next high tide.";
const store = () => saveStore(savesDir);
// A Turn writes a thread's now only once it has one, as it can't see the truth to start one.
const createSave = (facts: string[] = [], now?: string, threads = [THIEF]) =>
  store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: ["The city has one boat."],
      plotThreads: threads,
      ...(now && { threadsNow: { [THIEF]: now } }),
      pcKnown: { facts, npcs: [] },
      worldBible: [
        { title: "The thief", keywords: ["thief"], content: "The thief is the librarian's own son.", alwaysOn: false },
        { title: "Gulls", keywords: ["gull"], content: "Gulls nest on the dome.", alwaysOn: false },
      ],
    },
  });
const turn = (id: string, input: string) =>
  fetch(new URL(`/saves/${id}/turns`, server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) });
const moved = (...plot_threads: object[]) => JSON.stringify({ plot_threads });
/** A move's change: a thread's new now, or null to remove it, and a truth only to add one. */
const change = (thread: string | null, now: string | null, truth: string | null = null) => ({ thread, truth, now });
// A new day, which makes a move due.
const nextDay = (date = "2nd of Thaw") => ({ op: "set_story_time", days_passed: 1, date, time_of_day: "dawn" });
// A Turn's own rewrite of a thread's now, which makes that now the newest reply's.
const FRESH_NOW = "The vicar waits in the vestry for night.";
const setNow = (thread: string) => ({ op: "update_plot_thread", thread, truth: null, now: FRESH_NOW, plan: null });

test("on a new day the world moves on out of sight, rewriting a thread's now and keeping its truth, and the next Turn reads both", async () => {
  const told = play(
    narration(
      "Ash walks to the dock.",
      { op: "add_npc", name: "Ferryman", appearance: "a stooped man in oilskins" },
      { op: "set_scene", location: "The dock", visible_cast: ["Ferryman"] },
      nextDay(),
    ),
    moved(change(THIEF, "The thief has robbed the library and hides the books on a barge.")),
    narration("Ash watches the barges."),
  );
  // As an older Save or a bench world holds a thread too: one text, its truth, and no now.
  const id = createSave();
  expect(store().latestState(id).threadsNow).toEqual({});

  const log = await logOf(async () => {
    expect((await turn(id, "I walk to the dock.")).ok).toBe(true);
    expect((await turn(id, "I watch the barges.")).ok).toBe(true);
  }, "info");

  // The move was asked between the Turns, with the threads and the story so far.
  expect(told.prompts.length).toBe(3);
  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads).toEqual([{ label: "T1", truth: THIEF, now: "" }]);
  // With the Lore Entries its threads name, so a move keeps who is behind each one true to the world.
  expect(told.prompts[1]!.at(-1)!.content).toContain("the librarian's own son");
  expect(told.prompts[1]!.at(-1)!.content).not.toContain("Gulls nest");
  // And the world rules, so a move keeps to the setting's own facts.
  expect(told.prompts[1]!.at(-1)!.content).toContain("The city has one boat.");
  // And who is with the PC, so a move doesn't retell the scene in play as what they did out of sight.
  expect(told.prompts[1]!.at(-1)!.content).toContain('"visible_cast":["Ferryman"]');
  const next = told.prompts[2]!.map(({ content }) => content).join("\n");
  expect(next).toContain(JSON.stringify({ thread: "1", now: "The thief has robbed the library and hides the books on a barge." }));
  expect(store().latestState(id).plotThreads).toEqual([THIEF]);
  expect(store().latestState(id).threadsNow).toEqual({ [THIEF]: "The thief has robbed the library and hides the books on a barge." });
  expect(log).toContain('"threads":1,"rewritten":1,"added":0,"removed":0');
  expect(log).not.toContain("barge");
});

test("a move logs how many story hours ago the oldest now it gave back unchanged was written, from the move that wrote it", async () => {
  const BARGE = "The thief hides the books on a barge.";
  play(
    narration("Ash sleeps.", nextDay()),
    moved(change(THIEF, BARGE)),
    narration("Ash sleeps again.", nextDay("3rd of Thaw")),
    moved(change(THIEF, BARGE)),
    narration("Ash wakes."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      threadsNow: { [THIEF]: "The thief waits for the tide." },
      storyTime: { day: 1, date: "1st of Thaw", timeOfDay: "evening", hours: 19 },
      pcKnown: { facts: [], npcs: [] },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I sleep.", "I sleep again.", "I wake."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  // The first move's now, written at the first dawn and kept to the next, never the opening's from the evening before.
  expect(log).toContain('"nowsUnchanged":1,"oldestUnchangedHours":24');
});

test("a move can't change what a thread hides: a truth it gives for a rewrite is left out, and its now is kept", async () => {
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change(THIEF, "The thief waits at the dock for the tide.", "Someone waits at the dock.")),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (const input of ["I walk to the dock.", "I watch the barges."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([THIEF]);
  expect(store().latestState(id).threadsNow).toEqual({ [THIEF]: "The thief waits at the dock for the tide." });
  expect(log).toContain('"truthsIgnored":1');
});

test("an old World Change's rewrite of a thread's one text still applies, as its truth", () => {
  const edit: WorldEdit = {
    edit: "world",
    update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [{ old: THIEF, new: "The thief has fled." }] },
  };
  const state = { ...structuredClone(openingState), plotThreads: [THIEF], threadsNow: { [THIEF]: "He waits." } };
  const next = applyEdit(state, edit);

  expect(next.plotThreads).toEqual(["The thief has fled."]);
  // A truth rewritten by a World Change starts with no now, as the old one may no longer fit it.
  expect(next.threadsNow).toEqual({});
});

test("a World Change sent while the world is moving on waits for the move, so it reads the thread as moved", async () => {
  let finish: (reply: string) => void = () => {};
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    new Promise<string>((resolve) => (finish = resolve)),
    JSON.stringify({
      lore_entries: [],
      removed_lore: [],
      world_rules: [{ old: null, new: "The mayor rules the city." }],
      plot_threads: [],
      world_brief: null,
      summary: null,
      facts: [],
      npc_summaries: [],
    }),
  );
  const id = createSave();
  await (await turn(id, "I walk to the dock.")).text();
  const worldChange = fetch(new URL(`/saves/${id}/world-change`, server.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ change: "the thief is the mayor" }),
  });
  await Bun.sleep(50);
  // Still waiting for the move, so the World Change hasn't asked yet.
  expect(told.prompts.length).toBe(2);
  finish(moved(change(THIEF, "The thief has robbed the library and hides the books on a barge.")));

  expect((await worldChange).ok).toBe(true);
  expect(told.prompts[2]!.map(({ content }) => content).join("\n")).toContain("hides the books on a barge");
});

test.each([
  ["a hosted Scribe sizes the reply while the world moves on", "https://openrouter.ai/api/v1", 1],
  ["a local Scribe sizes it after, as the two would share one graphics card", "http://127.0.0.1:8888/v1", 0],
])("%s", async (_, textBaseUrl, beside) => {
  const limit = MOMENT_LIMIT.ms;
  let sized = 0;
  let finish: (reply: string) => void = () => {};
  const scribe: TextProvider = async (_prompt, { call }) => {
    if (call !== "moment") return "{}";
    sized++;
    return '{"moment":"small"}';
  };
  settingsStore(join(folder.path, "settings.json")).update({ textBaseUrl });
  const told = playWith(
    scribe,
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    new Promise<string>((resolve) => (finish = resolve)),
    narration("Ash nods."),
  );
  const id = createSave();
  await (await turn(id, "I walk to the dock.")).text();
  while (told.prompts.length < 2) await Bun.sleep(1);

  MOMENT_LIMIT.ms = 5_000;
  try {
    const next = turn(id, "I nod.");
    await Bun.sleep(100);
    expect(sized).toBe(beside);
    finish(moved());
    await (await next).text();
  } finally {
    MOMENT_LIMIT.ms = limit;
  }

  expect(sized).toBe(1);
  expect(JSON.stringify(told.prompts[2])).toContain("This reply is 90 to 140 words long");
});

test("a Revert past the reply the world is moving on from stops the move, so the next Turn doesn't wait for it", async () => {
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    new Promise<string>(() => {}),
    narration("Ash stays in."),
  );
  const id = createSave();
  await (await turn(id, "I walk to the dock.")).text();
  while (told.prompts.length < 2) await Bun.sleep(1);

  const log = await logOf(async () => {
    const reverted = await fetch(new URL(`/saves/${id}/messages/1/revert`, server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(reverted.ok).toBe(true);
    expect((await turn(id, "I stay in.")).ok).toBe(true);
  }, "info");

  expect(log).toContain("World Moves On stopped");
  expect(store().latestState(id).threadsNow).toEqual({});
});

test("a move reads the Lore Entries the story names too, not only its threads', so a thread it adds keeps to the world", async () => {
  const told = play(
    narration("Ash catches the thief where a gull nests on the dome.", { op: "set_scene", location: "The dome", visible_cast: [] }, nextDay()),
    moved(),
    narration("Ash looks out over the city."),
  );
  const id = createSave();

  expect((await turn(id, "I climb to the dome.")).ok).toBe(true);
  // The next Turn waits for the move.
  expect((await turn(id, "I look out.")).ok).toBe(true);

  expect(told.prompts[1]!.at(-1)!.content).toContain("Gulls nest");
});

test("a move is offered secret Sparks for any thread it adds, as world creation is, and logs them only when one was added", async () => {
  const told = play(narration("Ash climbs the dome.", nextDay()), moved(), narration("Ash looks out."));
  const id = createSave([], undefined, [THIEF, "A smuggler pays the harbour watch.", "The mayor's seal is forged."]);
  const log = await logOf(async () => {
    expect((await turn(id, "I climb to the dome.")).ok).toBe(true);
    expect((await turn(id, "I look out.")).ok).toBe(true);
  }, "info");
  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).new_thread_sparks).toEqual(Array(5).fill(expect.any(String)));
  expect(told.prompts[1]![0]!.content).toContain("the one of new_thread_sparks that fits them best, or on none where none does");
  expect(log).toContain("World moved on");
  expect(log).not.toContain('"sparks":');
});

test("a move names threads by label, a pasted truth still finds its thread, and a now of none of its thread's people is counted", async () => {
  const seal = "Hale forged the mayor's seal.";
  const watch = "Pike pays the harbour watch.";
  const told = play(
    narration(
      "Ash climbs the dome.",
      { op: "add_npc", name: "Hale", appearance: "a thin vicar" },
      { op: "add_npc", name: "Pike", appearance: "a fishwife" },
      nextDay(),
    ),
    JSON.stringify({
      left: [{ thread: "T1", answer: null }],
      plot_threads: [
        // A rewrite sent as an add, as GLM sends them.
        { ...change("T1", "The thief has left the library."), thread: null, truth: "T1" },
        { ...change("Thread 2", "Pike has burned the seal."), knows: [{ name: "Hale", knows: "He forged it." }] },
        { ...change(watch, "Pike has paid the watch."), knows: [{ name: "Pike", knows: "She pays them." }] },
        change("T9", "Pike has fled."),
      ],
    }),
    narration("Ash looks out."),
  );
  const id = createSave([], undefined, [THIEF, seal, watch]);
  const log = await logOf(async () => {
    for (const input of ["I climb to the dome.", "I look out."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");
  const [system, asked] = told.prompts[1]!.map(({ content }) => content);
  expect(JSON.parse(asked!).plot_threads.map(({ label }: { label: string }) => label)).toEqual(["T1", "T2", "T3"]);
  expect(system).not.toContain(THIEF);
  expect(store().latestState(id).threadsNow).toMatchObject({
    [THIEF]: "The thief has left the library.",
    [seal]: "Pike has burned the seal.",
    [watch]: "Pike has paid the watch.",
  });
  expect(log).toContain('"nowsOfStrangers":1');
  expect(log).toContain('"a change misquotes a thread":1');
});

test("a move is offered no Spark with more than three threads open, as a thread added then is refused", async () => {
  const told = play(narration("Ash climbs the dome.", nextDay()), moved(), narration("Ash looks out."));
  const id = createSave([], undefined, [THIEF, "A smuggler pays the harbour watch.", "The mayor's seal is forged.", "A tide gauge was moved."]);
  for (const input of ["I climb to the dome.", "I look out."]) expect((await turn(id, input)).ok).toBe(true);
  expect(JSON.parse(told.prompts[1]!.at(-1)!.content)).not.toHaveProperty("new_thread_sparks");
});

test("a move is told which of each thread's people are with the PC, so it never puts them elsewhere", async () => {
  const told = play(
    narration(
      "Ash meets Kit in the library.",
      { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
      { op: "set_scene", location: "The library", visible_cast: ["Kit"] },
      { op: "update_plot_thread", thread: "1", truth: null, now: "Kit watches the library stacks.", plan: null },
      nextDay(),
    ),
    moved({ ...change(THIEF, "Kit watches the library stacks."), knows: [{ name: "Kit", knows: "A thief is coming." }] }),
    narration("Ash reads."),
  );
  const id = createSave([], "The thief waits for the tide.");
  expect((await turn(id, "I go in.")).ok).toBe(true);
  expect((await turn(id, "I read.")).ok).toBe(true);

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0].with_pc).toEqual(["Kit"]);
});

test("a move is told which of each thread's people the latest replies showed after they left, so it starts them from there", async () => {
  const told = play(
    narration(
      "Kit runs off down the quay.",
      { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
      { op: "set_scene", location: "The library", visible_cast: [] },
      { op: "update_plot_thread", thread: "1", truth: null, now: "Kit watches the library stacks.", plan: null },
      nextDay(),
    ),
    moved({ ...change(THIEF, "Kit hides on the quay."), knows: [{ name: "Kit", knows: "A thief is coming." }] }),
    narration("Ash reads."),
  );
  const id = createSave([], "The thief waits for the tide.");
  expect((await turn(id, "I go in.")).ok).toBe(true);
  expect((await turn(id, "I read.")).ok).toBe(true);

  const thread = JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0];
  expect(thread.seen_lately).toEqual(["Kit"]);
  expect(thread.with_pc).toBeUndefined();
});

test("a move is told what the PC knows of each thread's people, so no plan calls them from a place they have left", async () => {
  const told = play(
    narration(
      "Ash learns Kit now sleeps above the bakery.",
      { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
      { op: "update_plot_thread", thread: "1", truth: null, now: "Kit watches the library stacks.", plan: null },
      nextDay(),
    ),
    moved(),
  );
  const id = createSave(["Kit sleeps above the bakery now.", "The tide turns at noon."], "The thief waits for the tide.");
  expect((await turn(id, "I listen.")).ok).toBe(true);

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0].pc_knows).toEqual(["Kit sleeps above the bakery now."]);
});

test("a move reads every reply since the last in full, as with only the last two it never saw someone shown and sent off between moves", async () => {
  const told = play(
    narration("Ash enters the archive."),
    narration("Ash finds the ledger, and Kit takes the cart out of town."),
    narration("Ash reads the ledger."),
    narration("Ash hides the ledger.", nextDay()),
    moved(),
    narration("Ash sleeps."),
  );
  const id = createSave();
  for (const move of ["I go in.", "I search.", "I read.", "I hide it."]) expect((await turn(id, move)).ok).toBe(true);
  expect((await turn(id, "I sleep.")).ok).toBe(true);

  const sent = JSON.parse(told.prompts[4]!.at(-1)!.content);
  expect(sent.earlier_replies).toEqual([]);
  expect(sent.latest_replies).toHaveLength(4);
  expect(sent.latest_replies[1]).toContain("Kit takes the cart");
});

test("a move the clock brings a reply after the last reads only the replies since, never those the last move read", async () => {
  const told = play(
    narration("Ash enters the archive."),
    narration("Ash finds the ledger."),
    narration("Ash reads the ledger.", nextDay()),
    moved(),
    narration("Ash hides the ledger.", { op: "set_story_time", days_passed: 1, date: "4th of Thaw", time_of_day: "dawn" }),
    moved(),
  );
  const id = createSave();
  for (const move of ["I go in.", "I search.", "I read.", "I hide it."]) expect((await turn(id, move)).ok).toBe(true);

  const sent = JSON.parse(told.prompts[5]!.at(-1)!.content);
  expect(sent.latest_replies).toEqual([expect.stringContaining("hides the ledger")]);
});

test("a Turn amends a thread's truth only when the reply names someone the thread names, and otherwise keeps only its now", () => {
  const state = { ...openingState, npcs: [{ name: "Grout", appearance: "" }], plotThreads: ["Grout hides the ledger.", "The tide is wrong."] };
  const operations = [
    { op: "update_plot_thread", thread: "Grout hides the ledger.", now: "Grout waits.", truth: "Grout hid the ledger, and Ash found it." },
    { op: "update_plot_thread", thread: "The tide is wrong.", now: "It turns.", truth: "The tide was always wrong." },
    { op: "update_plot_thread", thread: "Grout hides the ledger.", now: "Grout runs." },
  ] as Parameters<typeof turnThreadChanges>[0];

  expect(turnThreadChanges(operations, state, "Grout lifts the ledger from the chimney.")).toEqual({ kept: operations, dropped: {} });
  const { kept, dropped } = turnThreadChanges(operations, state, "Kit counts his coins.");
  expect(kept).toEqual([{ ...operations[0]!, truth: null } as never, operations[1]!, operations[2]!]);
  expect(dropped).toEqual({ "a truth amended by a reply that never names its people": 1 });
});

test("a move that misquotes a thread, or fails, leaves the world as it was and the next Turn plays", async () => {
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    ...Array.from({ length: 3 }, () => moved(change("No such thread.", "Something else."))),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    expect((await turn(id, "I walk to the dock.")).ok).toBe(true);
    expect((await turn(id, "I watch the barges.")).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([THIEF]);
  expect(store().latestState(id).threadsNow).toEqual({});
  expect(log).toContain("World didn't move on");
  expect(log).toContain("a change misquotes a thread");
});

test("a move is due after hours of story time, on a new day or every few replies, even with no threads, as only a move adds them", () => {
  const at = (timeOfDay: string, date = "1st of Thaw") => ({ date, timeOfDay, day: 1 });
  const before = { ...openingState, plotThreads: ["A thread."], scene: { location: "Here", visibleCast: [] }, storyTime: at("early afternoon") };
  expect(moveDue("a", before, before, 1)).toBe(false);
  // Walking from room to room isn't a pause, as moves that often rewrote the threads out of what they hid.
  expect(moveDue("a", before, { ...before, scene: { location: "There", visibleCast: [] } }, 1)).toBe(false);
  expect(moveDue("a", before, { ...before, storyTime: at("mid afternoon") }, 1)).toBe(false);
  expect(moveDue("b", before, { ...before, storyTime: at("evening") }, 1)).toBe(true);
  expect(moveDue("a", { ...before, storyTime: at("about 9 a.m.") }, { ...before, storyTime: at("10:30 am") }, 1)).toBe(false);
  expect(moveDue("c", { ...before, storyTime: at("about 9 a.m.") }, { ...before, storyTime: at("half past 2 pm") }, 1)).toBe(true);
  expect(moveDue("a", before, { ...before, storyTime: at("a while later") }, 1)).toBe(false);
  expect(moveDue("d", before, { ...before, storyTime: at("dawn", "2nd of Thaw") }, 1)).toBe(true);
  expect(moveDue("a", before, before, MOVE_EVERY)).toBe(true);
  expect(moveDue("e", before, { ...before, plotThreads: [] }, MOVE_EVERY)).toBe(true);
  // A plan falling due within the hour moves the world, so the plan comes about on time rather than at the next pause.
  const clocked = { ...before, threadsDue: { "A thread.": 14 }, storyTime: { ...at("early afternoon"), hours: 13.5 } };
  expect(moveDue("f", clocked, { ...clocked, storyTime: { ...clocked.storyTime, hours: 14.25 } }, 3)).toBe(true);
  // Never within a few replies of the last move, and then for any plan still due, as one passed over waits rather than is lost.
  const past = { ...clocked, storyTime: { ...clocked.storyTime, hours: 14.25 } };
  expect(moveDue("g", clocked, past, 2)).toBe(false);
  expect(moveDue("g", past, { ...past, storyTime: { ...past.storyTime, hours: 15 } }, 3)).toBe(true);
  expect(moveDue("g", past, { ...past, storyTime: { ...past.storyTime, hours: 15 } }, 4)).toBe(false);
  // Nor again for one the move left due, however long it stays; but after a Revert to before that move, as soon as one falls.
  const on = { ...past, storyTime: { ...past.storyTime, hours: 15 } };
  expect(moveDue("g", on, { ...on, storyTime: { ...on.storyTime, hours: 15.5 } }, 6)).toBe(false);
  expect(moveDue("g", clocked, past, 1)).toBe(true);
  // Not for an hour this Turn wrote, but for one set exactly at the clock once time moves.
  const later = { ...clocked, storyTime: { ...clocked.storyTime, hours: 14.25 } };
  expect(moveDue("h", { ...clocked, threadsDue: {} }, later, 3)).toBe(false);
  expect(moveDue("i", { ...clocked, threadsDue: { "A thread.": 13.5 } }, { ...later, threadsDue: { "A thread.": 13.5 } }, 3)).toBe(true);
});

test("a story with no clock yet counts from its opening's hour, so a plan timed before the first set_story_time falls due", () => {
  const opening = {
    ...openingState,
    plotThreads: [THIEF],
    threadsNow: { [THIEF]: "He waits." },
    storyTime: { day: 2, date: "2nd of Thaw", timeOfDay: "small hours, dark" },
  };
  // Timed by a move at the opening's hour, 26.
  const timed = { ...opening, threadsPlan: { [THIEF]: "He will hide." }, threadsDue: { [THIEF]: 27 } };
  const passing = { op: "set_story_time", days_passed: 0, hours_passed: 1.5, time_of_day: "small hours", date: null } as const;
  const later = applyOperations(timed, [passing]).next;
  expect(later.storyTime?.hours).toBe(27.5);
  expect(moveDue("clockless", timed, later, 3)).toBe(true);
});

test("the fallback move counts replies since the last move, so a move due on time is never followed by one a reply later", () => {
  const before = { ...openingState, storyTime: { date: "1st of Thaw", timeOfDay: "dawn", day: 1 } };
  const nextDay = { ...before, storyTime: { date: "2nd of Thaw", timeOfDay: "dawn", day: 2 } };

  expect(moveDue("spaced", before, nextDay, MOVE_EVERY * 3 + 2)).toBe(true);
  expect(moveDue("spaced", before, before, MOVE_EVERY * 4)).toBe(false);
  expect(moveDue("spaced", before, before, MOVE_EVERY * 4 + 1)).toBe(false);
  expect(moveDue("spaced", before, before, MOVE_EVERY * 4 + 2)).toBe(true);
});

test("the player's Journal edits are still settled after a move, which settles none of them", () => {
  const fact: WorldEdit = { edit: "fact", old: null, new: "Bees sing." };
  const world = { edit: "world" as const, update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] }, made: 0 };

  expect(journalChange([fact, { ...world, moved: true }])).toContain("Bees sing.");
  expect(journalChange([fact, world])).toBe("");
});

test("a Regenerate and a Rewrite drop the move made from the reply they replace, and the next Turn moves the world again", async () => {
  const robbed = "The thief has robbed the library.";
  const fled = "The thief has fled to the hills.";
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change(THIEF, robbed)),
    narration("Ash stays in the library."),
    narration("Ash waits."),
    moved(change(THIEF, robbed)),
    narration("Ash sits in the library."),
    narration("Ash reads."),
    moved(change(THIEF, fled)),
  );
  const id = createSave();
  expect((await turn(id, "I walk to the dock.")).ok).toBe(true);

  for (const [action, body] of [
    ["regenerate", {}],
    ["rewrite", { feedback: "Slower." }],
  ] as const) {
    const replaced = store().latestMessageId(id);
    const line = await logOf(async () => {
      const response = await fetch(new URL(`/saves/${id}/messages/${replaced}/${action}`, server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      await response.text();
    }, "info");
    expect(store().latestState(id).threadsNow[THIEF]).toBeUndefined();
    expect(line).toContain("World move dropped with the replaced response");
    // Moves the world again at once, for the Rewrite to drop.
    if (action === "regenerate") expect((await turn(id, "I wait.")).ok).toBe(true);
  }
  expect((await turn(id, "I read.")).ok).toBe(true);
  for (let tries = 0; tries < 100 && !store().latestState(id).threadsNow[THIEF]; tries++) await Bun.sleep(10);
  expect(store().latestState(id).threadsNow).toEqual({ [THIEF]: fled });
});

test("a move adds threads only while fewer than three are open, as an 80-round story's grew to seven that nothing ended", async () => {
  const add = (truth: string) => change(null, "Soon.", truth);
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(add("The ferryman owes the thief."), add("The gulls are omens."), add("The tide is wrong.")),
    narration("Ash watches the barges.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay("3rd of Thaw")),
    // Three open now, so a move of adds alone is no move, and isn't asked again.
    moved(add("A fourth.")),
    narration("Ash goes home."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (const input of ["I walk to the dock.", "I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([THIEF, "The ferryman owes the thief.", "The gulls are omens."]);
  expect(log).toContain('"overflow":1');
  expect(log).not.toContain("World didn't move on");
});

test("a move removes a thread only when the replies show its people or a Turn asked, and never the last without an add", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    // Mr Pell is nowhere in the replies, so his thread stays.
    moved(change(PELL, null), change(null, "Soon.", "The tide is wrong.")),
    narration("Ash sees Mr Pell hanged at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay("3rd of Thaw")),
    // Shown now, but removing both would leave no thread, so it's asked again.
    moved(change(PELL, null), change("The tide is wrong.", null)),
    moved(change(PELL, null), change("The tide is wrong.", null), change(null, "Soon.", "The gulls are omens.")),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL],
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the dock.", "I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual(["The gulls are omens."]);
  expect(log).toContain('"dropped":{"a remove of a thread whose people the replies never name":1}');
  expect(told.prompts.some((prompt) => prompt.at(-1)!.content.includes("a remove leaves no thread and adds none"))).toBe(true);
});

test("a closed thread needs no new one in its place while another is open", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const told = play(
    narration("Ash sees Mr Pell hanged at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    moved(change(PELL, null)),
    narration("Ash goes home."),
  );
  const id = createSave([], undefined, [THIEF, PELL]);

  for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  expect(store().latestState(id).plotThreads).toEqual([THIEF]);
  expect(told.prompts[1]![0]!.content).toContain("never to make up a number");
});

test("a thread whose question play has answered is removed, and one missing from left stays", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const [TIDE, GULLS] = ["The tide is wrong.", "The gulls are omens."];
  play(
    narration("Ash sees Mr Pell hanged at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    JSON.stringify({
      left: [
        { thread: PELL, answer: "He was hanged at the quay." },
        { thread: TIDE, answer: null, question: "Why the tide turns early." },
      ],
      plot_threads: [change(null, "Soon.", "The mill burns anyway.")],
    }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, TIDE, GULLS],
      threadsQuestion: { [PELL]: "Whether Pell is caught." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([TIDE, GULLS, "The mill burns anyway."]);
  expect(log).toContain('"rewritten":0,"added":1,"removed":1');
});

test.each([
  ["names someone of the secrets the player never read of", "He told Lord Varga of the clerk, so he serves him still.", "", true],
  ["names them once the player has", "He told Lord Varga of the clerk, so he serves him still.", " Lord Varga nods to him.", false],
  ["names the player's own word for a thing the secrets open on", "Both saw it: Pell is hanged.", " They both saw Pell hanged.", false],
  ["only asks the question again", "Whether Pell will go on serving his master.", "", true],
  ["ends by saying it is unanswered", "Pell named the buyer; whether he will go further is unanswered.", "", true],
  ["tells of something else unanswered", "Pell was hanged after his letters went unanswered.", "", false],
  ["says part of it is still to come", "Pell has shown his hand, but has not yet chosen.", "", true],
  ["tells what someone else does not yet know", "Pell was hanged, though his wife does not yet know.", "", false],
])("an answer that %s: the thread stays open is %p", async (_, answer, shown, stays) => {
  const PELL = "Mr Pell burns mills for Lord Varga. Both fear the law.";
  // Four, so a close would leave three and nothing else holds it.
  const others = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  play(
    narration(`Ash sees Mr Pell and Lord Dunmore at the quay.${shown}`, { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    JSON.stringify({ left: [{ thread: PELL, answer }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, ...others],
      threadsQuestion: { [PELL]: "Whether Pell goes on serving his master." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  expect(store().latestState(id).plotThreads).toEqual(stays ? [PELL, ...others] : others);
});

test("a null now for a thread the same move's left calls unanswered keeps the thread", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const [TIDE, GULLS] = ["The tide is wrong.", "The gulls are omens."];
  play(
    narration("Ash sees Mr Pell at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    JSON.stringify({ left: [{ thread: PELL, answer: null }], plot_threads: [change(PELL, null), change(TIDE, "The tide turns early.")] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, TIDE, GULLS],
      threadsQuestion: { [PELL]: "Whether Pell is caught." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([PELL, TIDE, GULLS]);
  expect(log).toContain("Removes of unanswered threads kept open");
});

test("an answer for a thread with no question yet closes nothing, as a greeting once closed one", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const [TIDE, GULLS, BELLS] = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  play(
    narration("Ash greets Mr Pell.", nextDay()),
    JSON.stringify({ questions: [{ truth: PELL, question: "Whether the mill burns." }] }),
    JSON.stringify({ left: [{ thread: PELL, answer: "He greeted Ash." }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [PELL, TIDE, GULLS, BELLS] },
  });

  for (const input of ["I greet him.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  expect(store().latestState(id).plotThreads).toContain(PELL);
  expect(store().latestState(id).threadsQuestion[PELL]).toBe("Whether the mill burns.");
});

test("a thread a move adds is asked its question after the move, from its truth alone", async () => {
  const MILL = "The mill burns anyway.";
  const told = play(
    narration("Ash walks to the dock.", nextDay()),
    moved(change(THIEF, "The thief waits."), change(null, "Smoke rises.", MILL)),
    JSON.stringify({ questions: [{ truth: MILL, question: "Whether the miller is ruined." }] }),
    narration("Ash goes home."),
  );
  const id = createSave();

  for (const input of ["I walk.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  const state = store().latestState(id);
  expect(state.threadsNow[THIEF]).toBe("The thief waits.");
  expect(state.threadsQuestion).toEqual({ [MILL]: "Whether the miller is ruined." });
  const asked = told.prompts.filter((prompt) => prompt[0]!.content.includes("write its question"));
  expect(asked.map((prompt) => JSON.parse(prompt.at(-1)!.content).truths)).toEqual([[MILL]]);
});

test("a move after a failed one reads the replies the failed one never read, as they had overtaken a plan", async () => {
  const told = play(
    narration("Ash walks to the dock.", nextDay()),
    new Error("The provider is down."),
    narration("Ash watches the barges.", nextDay("3rd of Thaw")),
    moved(change(THIEF, "The thief waits.")),
    narration("Ash goes home."),
  );
  const id = createSave();

  for (const input of ["I walk.", "I watch.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  expect(JSON.parse(told.prompts[3]!.at(-1)!.content).latest_replies).toEqual(["Ash walks to the dock.", "Ash watches the barges."]);
});

test("a move is told how fast story time passes, by the middle reply, as plans were set hours out in a story of minutes a reply", () => {
  expect(hoursPerReply([10, 10.1, 10.2, 18.2, 18.3])).toBe(0.1);
  // Too few to tell by, a clock that stands still, and replies from before it.
  expect(hoursPerReply([10, 10.5])).toBeUndefined();
  expect(hoursPerReply([10, 10, 10, 10])).toBeUndefined();
  expect(hoursPerReply([10, 10.004, 10.008, 10.012])).toBeUndefined();
  expect(hoursPerReply([undefined, undefined, 9, 9.25, 9.5, 10])).toBe(0.25);
});

test("a now with only a fault that mostly misfires is not asked again, and keeps the old now and only the parts owed", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const elsewhere = "Grout is at the cottage, pulling at the stones.";
  const told = play(
    narration(
      "Ash meets the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Ferryman", appearance: "a stooped man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({ ...change(drowned, elsewhere), knows: [part, { name: "Ferryman", knows: "The sexton drowned the harbourmaster." }] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      plotThreads: [drowned],
      threadsNow: { [drowned]: "The vicar keeps to the vicarage." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(3);
  expect(log).toContain('"misfires":true');
  expect(log).toMatch(/Faulted nows reverted .*"threads":\[0\],"a now puts someone with the PC somewhere else":1/);
  expect(store().latestState(id).threadsNow[drowned]).toBe("The vicar keeps to the vicarage.");
  // Grout is owed a part but is with the PC; the ferryman, whom the thread never named, gets none from a reverted now.
  expect(store().latestState(id).npcKnows.Ferryman).toBeUndefined();
});

test("a reverted now keeps only the parts owed that tell nothing the reverted now alone held", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on Hale's orders, and Pike saw it.";
  const told = play(
    narration(
      "Ash meets the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Hale", appearance: "a thin vicar" },
      { op: "add_npc", name: "Pike", appearance: "a fishwife" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({
      ...change(drowned, "Grout is at the cottage, burying a lantern."),
      knows: [
        { name: "Silas Grout", knows: "He held the harbourmaster under." },
        { name: "Hale", knows: "He gave the order to drown the harbourmaster." },
        { name: "Pike", knows: "She saw Grout bury a lantern at the cottage." },
      ],
    }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      plotThreads: [drowned],
      threadsNow: { [drowned]: "Hale keeps to the vicarage." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(3);
  expect(log).toMatch(/Faulted nows reverted .*"partsDropped":1/);
  const { npcKnows, threadsNow } = store().latestState(id);
  expect(threadsNow[drowned]).toBe("Hale keeps to the vicarage.");
  expect(npcKnows.Hale).toEqual(["He gave the order to drown the harbourmaster."]);
  expect(npcKnows.Pike).toBeUndefined();
});

test("a now with only a fault that mostly misfires is not asked again though its old now has a fault too, which is logged", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const told = play(
    narration(
      "Ash meets the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({ ...change(drowned, "Grout is at the cottage, pulling at the stones."), knows: [part] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      plotThreads: [drowned],
      threadsNow: { [drowned]: "Grout is at the mill, grinding." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(3);
  expect(log).toMatch(/Faulted nows not asked again .*"misfires":true,"oldFaulted":1/);
  expect(store().latestState(id).threadsNow[drowned]).toBe("Grout is at the mill, grinding.");
});

test("a re-ask for a missing part that fails leaves the move as it first came", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  play(
    narration("Ash meets the sexton.", { op: "add_npc", name: "Silas Grout", appearance: "a huge man" }, nextDay()),
    moved(change(drowned, "Grout digs a grave.")),
    new Error("The re-ask timed out."),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [drowned], worldBible: [] },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).threadsNow[drowned]).toBe("Grout digs a grave.");
  expect(log).toContain("Parts not asked again");
  expect(log).not.toContain("World didn't move on");
});

test("a re-ask for a missing part keeps the part it gives, though another now has a fault that mostly misfires", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const tide = "The tide is wrong.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const elsewhere = change(tide, "Ferryman is at the cottage, pulling at the stones.");
  const told = play(
    narration(
      "Ash meets the ferryman in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Ferryman", appearance: "a stooped man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Ferryman"] },
      nextDay(),
    ),
    moved(change(drowned, "Grout digs a grave."), elsewhere),
    // Never the PC, who is no one with a hidden part.
    moved({ ...change(drowned, "Grout digs a grave."), knows: [part, { name: "Ash", knows: "Ash met the ferryman." }] }, elsewhere),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [drowned, tide], worldBible: [] },
  });

  for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts).toHaveLength(4);
  // Thought through, as a re-ask for a part takes the whole move, its answers too.
  expect(told.thinkingOff).toEqual([false, false, false, false]);
  expect(store().latestState(id).npcKnows).toEqual({ "Silas Grout": [part.knows] });
});

test("a missing part is not asked again past half the move's time, as two such re-asks were cut off at its end", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const told = play(
    narration("Ash meets the sexton.", { op: "add_npc", name: "Silas Grout", appearance: "a huge man" }, nextDay()),
    moved(change(drowned, "Grout digs a grave.")),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [drowned], worldBible: [] },
  });
  const limit = MOVE_LIMIT.ms;
  const now = Date.now;
  // Each look at the clock is a second on, so the reply comes past half the limit without a wait.
  let ticks = 0;
  Date.now = () => now() + ticks++ * 1000;
  MOVE_LIMIT.ms = 1500;
  try {
    const log = await logOf(async () => {
      for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
    }, "info");
    expect(log).toContain("Parts not asked again, too late");
  } finally {
    Date.now = now;
    MOVE_LIMIT.ms = limit;
  }
  expect(told.prompts).toHaveLength(3);
  expect(store().latestState(id).threadsNow[drowned]).toBe("Grout digs a grave.");
});

test("an answer that says play hasn't answered it yet leaves the thread open", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  // Four, so a close would leave three and nothing else holds it.
  const [TIDE, GULLS, BELLS] = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  play(
    narration("Ash sees Mr Pell at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    JSON.stringify({ left: [{ thread: PELL, answer: "Not yet: whether the mill burns." }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, TIDE, GULLS, BELLS],
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  expect(store().latestState(id).plotThreads).toEqual([PELL, TIDE, GULLS, BELLS]);
});

test("a thread answered and rewritten in one reply stays open with its rewrite once, and closes when the next move answers it again", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  // Four, so a close would leave three and nothing else holds it.
  const others = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  const move = (now: string) => JSON.stringify({ left: [{ thread: PELL, answer: "It still turns on what Mr Pell does." }], plot_threads: [change(PELL, now)] });
  play(
    narration("Ash sees Mr Pell at the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    move("Mr Pell buys lamp oil."),
    narration("Ash watches Mr Pell go.", nextDay("3rd of Thaw")),
    move("Mr Pell hides the oil."),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, ...others],
      threadsQuestion: { [PELL]: "Whether the mill burns." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the quay.", "I watch.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(log).toContain('"rewritten":1,"added":0,"removed":0');
  expect(log).toContain('"answersRewritten":1');
  expect(log).toContain('"heldOnce":1');
  expect(store().latestState(id).plotThreads).toEqual(others);
});

test("a plan on the PC whose hour a reply skipped past is held for the page, not told as done, and the next Turn brings it on", async () => {
  const TIDE = "The harbourmaster floods the lower town.";
  const PLAN = "The harbourmaster will stop Ash at the sluice and demand the key.";
  const told = play(
    narration("Ash watches the harbourmaster at the sluice.", { ...nextDay(), hours_passed: 20 }),
    JSON.stringify({
      left: [{ thread: TIDE, answer: null, question: "Whether the lower town floods." }],
      plot_threads: [{ thread: TIDE, truth: null, now: "He oils the sluice gate.", plan: PLAN, plan_in_hours: 2 }],
    }),
    // One reply passes the plan's hour.
    narration("Ash walks the long way round the harbour.", { ...nextDay("3rd of Thaw"), hours_passed: 5 }),
    JSON.stringify({ left: [{ thread: TIDE, answer: null }], plot_threads: [] }),
    narration("The harbourmaster blocks the path."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [TIDE],
      worldBible: [],
      storyTime: { day: 1, date: "1st of Thaw", timeOfDay: "morning" },
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I watch the sluice.", "I walk round the harbour.", "I go on."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  const moves = told.prompts.filter((prompt) => prompt[0]!.content.startsWith("You plot the hidden side"));
  const second = JSON.parse(moves[1]!.at(-1)!.content).plot_threads[0];
  expect(second).toMatchObject({ plan: PLAN });
  expect(second).not.toHaveProperty("due_deed");
  expect(log).toContain("Passed plans near the PC held for the page");
  const turns = told.prompts.filter((prompt) => prompt[0]!.content.startsWith("You are the Narrator"));
  expect(JSON.stringify(turns.at(-1))).toContain(`Happening now, unseen by the PC so far: ${JSON.stringify(PLAN)}`.replaceAll('"', '\\"'));
});

test("a thread's question is asked from its truth alone and kept, and a plan whose hour the clock has reached is marked due at the next move", async () => {
  const TIDE = "The harbourmaster floods the lower town.";
  const told = play(
    narration("Ash watches the harbourmaster at the sluice.", { ...nextDay(), hours_passed: 20 }),
    // Asked beside the move.
    JSON.stringify({ questions: [{ truth: TIDE, question: "Whether the lower town floods." }] }),
    JSON.stringify({
      left: [{ thread: TIDE, answer: null }],
      plot_threads: [{ thread: TIDE, truth: null, now: "He oils the sluice gate.", plan: "He opens the sluice at dusk.", plan_in_hours: 2 }],
    }),
    narration("Night falls on the quay.", { ...nextDay("3rd of Thaw"), hours_passed: 24 }),
    JSON.stringify({ left: [{ thread: TIDE, answer: null, question: "Whether he is caught." }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [TIDE],
      worldBible: [],
      storyTime: { day: 1, date: "1st of Thaw", timeOfDay: "morning" },
    },
  });

  for (const input of ["I watch the sluice.", "I wait for night.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);

  // The first question stands, never the one a later move gave.
  expect(store().latestState(id).threadsQuestion[TIDE]).toBe("Whether the lower town floods.");
  // Asked once, of the truth alone, never beside the plan the move was writing, whose next deed it restated.
  const asked = told.prompts.filter((prompt) => prompt[0]!.content.includes("write its question"));
  expect(asked).toHaveLength(1);
  expect(JSON.parse(asked[0]!.at(-1)!.content)).toEqual({ truths: [TIDE] });
  const moves = told.prompts.filter((prompt) => prompt[0]!.content.startsWith("You plot the hidden side"));
  expect(JSON.parse(moves[0]!.at(-1)!.content).plot_threads[0]).not.toHaveProperty("due_deed");
  // A deed whose time has come, not a plan to edit.
  const due = JSON.parse(moves[1]!.at(-1)!.content).plot_threads[0];
  expect(due).toMatchObject({ question: "Whether the lower town floods.", due_deed: "He opens the sluice at dusk." });
  expect(due).not.toHaveProperty("plan");
});

/** A Save whose thread has a plan due at `due` on a clock at 8, and Kit in the story, off the page. */
const planned = (due: number, plan = "The thief will rob the library stacks for the ledger.", more: Partial<State> = {}) =>
  store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The dock", visibleCast: [] },
      summary: "",
      worldRules: [],
      worldBible: [],
      npcs: [
        { name: "Kit", appearance: "a boy in a cap" },
        { name: "Thorne", appearance: "a tall man in black" },
      ],
      plotThreads: [THIEF],
      threadsNow: { [THIEF]: "The thief waits by the dock." },
      threadsPlan: { [THIEF]: plan },
      threadsDue: { [THIEF]: due },
      storyTime: { day: 1, date: "1st of Thaw", timeOfDay: "morning", hours: 8 },
      ...more,
    },
  });
const hoursOn = (hours: number, time: string) => ({ op: "set_story_time", days_passed: 0, hours_passed: hours, time_of_day: time, date: null });

test("a move after days away is told last how long ago each now was written, and one after hours isn't", async () => {
  const told = play(
    narration("Ash is away a week.", { op: "set_story_time", days_passed: 7, hours_passed: null, time_of_day: "morning", date: "8th of Thaw" }),
    moved(change(THIEF, "The thief has sold half the ledger, a page a day.")),
    narration("Ash waits.", hoursOn(4, "noon")),
    moved(change(THIEF, "The thief counts the coin.")),
    narration("Ash waits on."),
  );
  const id = planned(11);

  const log = await logOf(async () => {
    expect((await turn(id, "I stay away a week.")).ok).toBe(true);
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  const last = (at: number) => told.prompts[at]!.at(-1)!;
  expect(last(1).role).toBe("system");
  expect(last(1).content).toContain("Days have passed since these nows were written: T1 7 days ago.");
  expect(last(3).role).toBe("user");
  expect(log).toContain('"daysOld":1');
});

test("a now the reply that skipped the days wrote itself isn't called old", async () => {
  const told = play(
    narration(
      "Ash is away a week.",
      { op: "set_story_time", days_passed: 7, hours_passed: null, time_of_day: "morning", date: "8th of Thaw" },
      { op: "update_plot_thread", thread: "1", now: "The thief sold half the ledger while Ash was gone.", truth: null },
    ),
    moved(change(THIEF, "The thief counts the coin.")),
    narration("Ash waits."),
  );
  const id = planned(11);
  expect((await turn(id, "I stay away a week.")).ok).toBe(true);
  expect((await turn(id, "I wait.")).ok).toBe(true);
  expect(store().latestState(id).threadsNow[THIEF]).toBe("The thief counts the coin.");
  expect(told.prompts[1]!.at(-1)!.role).toBe("user");
});

test("a move is told the hours its plans should fall due within, and one set later stands but is counted", async () => {
  expect([undefined, 0.05, 0.25, 6].map((pace) => planWithinHours(pace))).toEqual([0.15, 0.25, 1.25, 12]);
  const told = play(
    narration("Ash waits.", hoursOn(4, "noon")),
    moved({ ...change(THIEF, "The thief robbed the stacks."), plan: "The thief will sell the ledger at the fish market.", plan_in_hours: 7 }),
    narration("Ash waits on."),
  );
  const id = planned(11);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plan_within_hours).toBe(0.15);
  expect(store().latestState(id).threadsDue[THIEF]).toBe(12 + 7);
  expect(log).toMatch(/"planWithin":0.15,"plansFar":1/);
  // The Narrator is told the hour, as the plan's words may name none.
  expect(JSON.stringify(told.prompts[2])).toContain('plan_by\\":\\"day 1, 19:00');
});

test("a deed whose time has come reaches the move as a due deed, and one given again as its plan loses that plan", async () => {
  const told = play(
    narration("Ash waits.", hoursOn(4, "noon")),
    moved({ ...change(THIEF, "The thief rests at the dock."), plan: "The thief will rob the library stacks for the ledger at dusk.", plan_in_hours: 3 }),
    narration("Ash waits on."),
  );
  const id = planned(11);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  const thread = JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0];
  expect(thread).toMatchObject({ due_deed: "The thief will rob the library stacks for the ledger." });
  expect(thread).not.toHaveProperty("plan");
  const state = store().latestState(id);
  expect(state.threadsNow[THIEF]).toBe("The thief rests at the dock.");
  expect(state.threadsPlan[THIEF]).toBeUndefined();
  expect(state.threadsDue[THIEF]).toBeUndefined();
  expect(log).toContain('"putOff":1');
});

test.each([
  ["comes to the PC", "The thief has the ledger.", "Kit will meet Ash at the dock, running from the library stacks.", false],
  // A now telling why the deed didn't happen has its words too.
  ["is the deed put off", "Guards kept the thief from the library stacks.", "The thief will rob the library stacks for the ledger at dusk.", true],
])("a plan for a due deed that %s is dropped as put off only then, though both tell the deed in its words", async (_, now, word, putOff) => {
  play(narration("Ash waits.", hoursOn(4, "noon")), moved({ ...change(THIEF, now), plan: word, plan_in_hours: 3 }), narration("Ash waits on."));
  const id = planned(11);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  const state = store().latestState(id);
  expect(state.threadsPlan[THIEF]).toBe(putOff ? undefined : word);
  expect(state.threadsDue[THIEF]).toBe(putOff ? undefined : 15);
  expect(log).toContain(putOff ? '"putOff":1' : '"followUps":1');
});

test("a visit to the PC that was offered and never shown keeps its place when planned again, and is offered again at its new hour", async () => {
  const visit = "The thief will offer Ash the stolen ledger on the library steps.";
  const told = play(
    narration("Ash waits at the dock.", hoursOn(4, "noon")),
    moved({ ...change(THIEF, "The thief waited in vain by the dock."), plan: visit, plan_in_hours: 0.03 }),
    narration("Ash waits on."),
  );
  const id = planned(8.03, visit);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0]).toMatchObject({ due_deed: visit });
  expect(log).toContain('"missedVisits":1');
  expect(log).not.toContain('"putOff"');
  for (const at of [0, 2]) expect(JSON.stringify(told.prompts[at])).toContain("Happening now, unseen by the PC so far");
});

test("a due deed done at the PC's own place without them is dropped when put off, as no visit", async () => {
  const theft = "The thief will steal the ledger from Ash's room.";
  play(
    narration("Ash waits at the dock.", hoursOn(4, "noon")),
    moved({ ...change(THIEF, "The thief waited by the dock."), plan: theft, plan_in_hours: 2 }),
    narration("Ash waits on."),
  );
  const id = planned(8.03, theft);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  expect(log).toContain('"putOff":1');
  expect(store().latestState(id).threadsPlan[THIEF]).toBeUndefined();
});

test.each([
  ["sound is kept with its hour", "The sexton will bury the lantern behind the chapel.", true],
  ["that waits on the PC goes with it", "If Ash asks, the sexton will bury the lantern.", false],
  ["done by no one named goes with it", "Then he will bury the lantern behind the chapel.", false],
])("a plan beside a reverted now of a thread with none that is %s", async (_, plan, keeps) => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  play(
    narration(
      "Ash meets the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    ...Array.from({ length: 2 }, () => moved({ ...change(drowned, "Grout is at the cottage, pulling at the stones."), plan, plan_in_hours: 2 })),
    narration("Ash waits."),
  );
  const id = planned(0, "", { plotThreads: [drowned], threadsNow: { [drowned]: "The vicar keeps to the vicarage." }, threadsPlan: {}, threadsDue: {} });

  const log = await logOf(async () => {
    expect((await turn(id, "I meet him.")).ok).toBe(true);
    expect((await turn(id, "I wait.")).ok).toBe(true);
  }, "info");

  const { threadsNow, threadsPlan, threadsDue } = store().latestState(id);
  expect(threadsNow[drowned]).toBe("The vicar keeps to the vicarage.");
  expect(threadsPlan[drowned]).toBe(keeps ? plan : undefined);
  expect(threadsDue[drowned] === undefined).toBe(!keeps);
  expect(log.includes('"plansKept":1')).toBe(keeps);
});

test("a thread whose own plan falls due in the move isn't closed by it, so word of the deed can reach the page first", async () => {
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    JSON.stringify({
      left: [{ thread: THIEF, answer: "The thief robbed the library stacks for the ledger." }],
      plot_threads: [
        { ...change(THIEF, "The thief robbed the stacks and hides the ledger."), plan: "The thief will boast of it at the dock.", plan_in_hours: 2 },
      ],
    }),
    narration("Ash waits on."),
  );
  const id = planned(11, undefined, { threadsQuestion: { [THIEF]: "Whether the thief gets the ledger." } });

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toContain(THIEF);
  expect(log).toContain('"answersHeld":1');
});

test("a thread whose own plan falls due isn't removed by a null now in the same move either", async () => {
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    JSON.stringify({ left: [{ thread: THIEF, answer: "The thief robbed the library stacks for the ledger." }], plot_threads: [change(THIEF, null)] }),
    narration("Ash waits on."),
  );
  const id = planned(11, undefined, { threadsQuestion: { [THIEF]: "Whether the thief gets the ledger." } });

  await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toContain(THIEF);
});

test("a thread held open once for a rewrite is still held when its own deed falls due", async () => {
  const left = [{ thread: THIEF, answer: "The thief robbed the library stacks for the ledger." }];
  const rewrite = { ...change(THIEF, "The thief oils his lantern."), plan: null, plan_in_hours: null };
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    JSON.stringify({ left, plot_threads: [rewrite] }),
    narration("Ash waits on.", hoursOn(6, "dusk")),
    JSON.stringify({ left, plot_threads: [change(THIEF, null)] }),
    narration("Ash waits still."),
  );
  const id = planned(14, undefined, { threadsQuestion: { [THIEF]: "Whether the thief gets the ledger." } });

  const log = await logOf(async () => {
    for (const input of ["I wait.", "I wait on.", "I wait still."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(log).toContain('"answersRewritten":1');
  expect(log).toContain('"answersHeld":1');
  expect(store().latestState(id).plotThreads).toContain(THIEF);
});

test("a thread held open once for its deed closes when the next move answers it again", async () => {
  const left = [{ thread: THIEF, answer: "The thief robbed the library stacks for the ledger." }];
  const remove = change(THIEF, null);
  // The second with an add, as a remove that leaves fewer than three threads needs one.
  const added = change(null, "A storm gathers over the harbour.", "A storm will close the harbour for a week.");
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    JSON.stringify({ left, plot_threads: [remove] }),
    narration("Ash waits on.", hoursOn(4, "dusk")),
    JSON.stringify({ left, plot_threads: [remove, added] }),
    narration("Ash waits still."),
  );
  const id = planned(11, undefined, { threadsQuestion: { [THIEF]: "Whether the thief gets the ledger." } });

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect(store().latestState(id).plotThreads).toContain(THIEF);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
    expect((await turn(id, "I wait still.")).ok).toBe(true);
  }, "info");

  expect(log).toContain('"answersHeld":1');
  expect(log).toContain('"heldOnce":1');
  expect(store().latestState(id).plotThreads).not.toContain(THIEF);
});

test("only the thread open longest, past thirty replies, is marked run_long, and only when it gets a fresh plan", async () => {
  const LATER = "A storm will close the harbour for a week.";
  const told = play(narration("Ash waits.", hoursOn(4, "noon")), moved());
  const id = planned(11, undefined, {
    plotThreads: [THIEF, LATER],
    threadsQuestion: { [THIEF]: "Whether the thief gets the ledger." },
    threadsPlan: { [THIEF]: "The thief will rob the library stacks for the ledger.", [LATER]: "The harbour master will chain the boats." },
    threadsDue: { [THIEF]: 11, [LATER]: 11 },
  });
  const saves = store();
  // Thirty-one replies, the storm's question asked from the tenth.
  for (let reply = 0; reply < 31; reply++)
    saves.commitTurn(id, saves.latestMessageId(id), `Wait ${reply}.`, `Reply ${reply}.`, undefined, (state) =>
      reply === 10 ? { ...state, threadsQuestion: { ...state.threadsQuestion, [LATER]: "Whether the storm closes the harbour." } } : state,
    );

  const log = await logOf(async () => expect((await turn(id, "I wait.")).ok).toBe(true), "info");

  const [thief, storm] = JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads;
  expect(thief).toMatchObject({ run_long: true });
  expect(storm).not.toHaveProperty("run_long");
  expect(log).toContain('"oldestOpen":32');
  expect(log).toContain('"runLong":1');
});

test("a long-open thread whose plan is still ahead isn't pressed, and the next oldest getting a plan is instead", async () => {
  const LATER = "A storm will close the harbour for a week.";
  const told = play(narration("Ash waits.", hoursOn(4, "noon")), moved());
  const id = planned(40, undefined, {
    plotThreads: [THIEF, LATER],
    threadsQuestion: { [THIEF]: "Whether the thief gets the ledger.", [LATER]: "Whether the storm closes the harbour." },
    threadsPlan: { [THIEF]: "The thief will rob the library stacks for the ledger.", [LATER]: "The harbour master will chain the boats." },
    threadsDue: { [THIEF]: 40, [LATER]: 11 },
  });
  const saves = store();
  for (let reply = 0; reply < 31; reply++) saves.commitTurn(id, saves.latestMessageId(id), `Wait ${reply}.`, `Reply ${reply}.`, undefined, (state) => state);

  await logOf(async () => expect((await turn(id, "I wait.")).ok).toBe(true), "info");

  const [thief, storm] = JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads;
  expect(thief).not.toHaveProperty("run_long");
  expect(storm).toMatchObject({ run_long: true });
});

test("a plan whose hour is still ahead stands through a move, which changes only what its people have done", async () => {
  const plan = "The thief will rob the library stacks for the ledger.";
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    moved({ ...change(THIEF, "The thief rests at the dock."), plan: "The thief will rob the library at midnight instead.", plan_in_hours: 12 }),
    narration("Ash waits on."),
  );
  const id = planned(20, plan);

  const log = await logOf(async () => {
    expect((await turn(id, "I wait.")).ok).toBe(true);
    expect((await turn(id, "I wait on.")).ok).toBe(true);
  }, "info");

  const state = store().latestState(id);
  expect(state.threadsNow[THIEF]).toBe("The thief rests at the dock.");
  expect(state.threadsPlan[THIEF]).toBe(plan);
  expect(state.threadsDue[THIEF]).toBe(20);
  expect(log).toContain('"planKept":1');
});

test("a plan whose hour is ahead gives way when the move shows its deed done early", async () => {
  play(
    narration("Ash waits.", hoursOn(4, "noon")),
    moved({
      ...change(THIEF, "The thief burned the ledger in the chapel early and fled the dock."),
      plan: "The thief will hide in the hills.",
      plan_in_hours: 3,
    }),
    narration("Ash waits on."),
  );
  const id = planned(20, "The thief will burn the ledger in the chapel.");

  for (const input of ["I wait.", "I wait on."]) expect((await turn(id, input)).ok).toBe(true);

  const state = store().latestState(id);
  expect(state.threadsPlan[THIEF]).toBe("The thief will hide in the hills.");
  expect(state.threadsDue[THIEF]).toBe(15);
});

test("a plan whose hour is ahead gives way when the move's now tells part of its deed and its plan the rest, but not when re-timed", async () => {
  const plan = "The thief will row the skiff to the chapel, burn the ledger and flee.";
  const split = { ...change(THIEF, "The thief has rowed the skiff out past the harbour wall."), plan: "The thief will burn the ledger in the chapel." };
  // The now's word in the plan too, as the deed put off with the skiff readied.
  const retimed = { ...change(THIEF, "The thief has bailed the skiff."), plan: "The thief will row the skiff to the chapel at midnight." };
  // A later part of the deed in the now and an earlier one in the plan, as the deed reworded and put off.
  const reworded = { ...change(THIEF, "The thief hides the ledger under his coat."), plan: "The thief will row to the chapel at midnight." };
  const logs: string[] = [];
  for (const each of [split, retimed, reworded]) {
    play(narration("Ash waits.", hoursOn(4, "noon")), moved({ ...each, plan_in_hours: 3 }), narration("Ash waits on."));
    const id = planned(20, plan);
    logs.push(await logOf(async () => expect((await turn(id, "I wait.")).ok).toBe(true), "info"));
    expect((await turn(id, "I wait on.")).ok).toBe(true);
    const kept = each !== split;
    expect(store().latestState(id)).toMatchObject({ threadsPlan: { [THIEF]: kept ? plan : each.plan }, threadsDue: { [THIEF]: kept ? 20 : 15 } });
  }
  expect(logs[0]).toContain('"planSplit":1');
  expect(logs[1]).toContain('"planKept":1');
});

test("a plan is its doer's, the person it names first, so one aimed at someone with the PC keeps its hour", async () => {
  play(narration("Kit comes down the dock to Ash.", { op: "set_scene", location: "The dock", visible_cast: ["Kit"] }));
  const plan = "At dusk Thorne will take Kit from the dock.";
  const id = planned(30, plan);
  expect(threadPeople(store().latestState(id)).doer(plan)).toContain("Thorne");

  expect((await turn(id, "I wave.")).ok).toBe(true);
  expect(store().latestState(id).threadsDue).toEqual({ [THIEF]: 30 });
});

test("a plan whose hour comes while its doer is with the PC was overtaken by play once a Turn was offered it, and goes", async () => {
  const plan = "Kit will rob the library stacks for the ledger.";
  const told = play(
    narration("Kit comes down the dock to Ash.", { op: "set_scene", location: "The dock", visible_cast: ["Kit"] }, hoursOn(0.25, "past eight")),
    narration("Kit talks on.", hoursOn(1, "past nine")),
    narration("Kit talks on still."),
  );
  const id = planned(8.5, plan);

  expect((await turn(id, "I wave.")).ok).toBe(true);
  // Its hour passed in a reply no Turn had offered it to, so it waits for the next.
  const held = await logOf(async () => expect((await turn(id, "I listen.")).ok).toBe(true), "info");
  expect(held).toContain('"plansHeld":1');
  expect(store().latestState(id)).toMatchObject({ threadsPlan: { [THIEF]: plan }, threadsDue: { [THIEF]: 8.5 } });
  const log = await logOf(async () => expect((await turn(id, "I listen on.")).ok).toBe(true), "info");

  expect(JSON.stringify(told.prompts[2])).toContain(plan);
  expect(log).toContain('"planOffered":1');
  expect(log).toContain('"plansOvertaken":1');
  expect(store().latestState(id)).toMatchObject({ threadsPlan: {}, threadsDue: {} });
});

test("a plan no Turn was offered goes all the same when the reply that passed its hour told it", async () => {
  const plan = "Kit will rob the library stacks for the ledger.";
  play(
    narration("Kit comes down the dock to Ash.", { op: "set_scene", location: "The dock", visible_cast: ["Kit"] }, hoursOn(0.25, "past eight")),
    narration("Kit slips off to rob the library stacks and comes back with the ledger.", hoursOn(1, "past nine")),
  );
  const id = planned(8.5, plan);

  expect((await turn(id, "I wave.")).ok).toBe(true);
  expect((await turn(id, "I wait.")).ok).toBe(true);

  expect(store().latestState(id)).toMatchObject({ threadsPlan: {}, threadsDue: {} });
});

test("a plan whose hour comes in the very reply its doer comes into view waits a little, but one past, skipped over or played out goes", async () => {
  const plan = "Kit will rob the library stacks for the ledger.";
  const arrives = narration("Kit comes down the dock to Ash.", { op: "set_scene", location: "The dock", visible_cast: ["Kit"] }, hoursOn(1, "nine"));
  const robbed = narration(
    "Kit slips out of the library stacks with the ledger under an arm.",
    { op: "set_scene", location: "The dock", visible_cast: ["Kit"] },
    hoursOn(1, "nine"),
  );
  play(arrives, arrives, arrives, robbed);
  const id = planned(8.5, plan);

  const log = await logOf(async () => expect((await turn(id, "I wave.")).ok).toBe(true), "info");

  expect(log).toContain('"plansPutOff":1');
  expect(store().latestState(id)).toMatchObject({ threadsPlan: { [THIEF]: plan }, threadsDue: { [THIEF]: 9.15 } });

  // Its hour came before this reply, a skip passed it long ago, or the reply played it out.
  const gone = async (due: number) => {
    const past = planned(due, plan);
    expect((await turn(past, "I wave.")).ok).toBe(true);
    expect(store().latestState(past).threadsPlan).toEqual({});
  };
  await gone(7);
  await gone(8.25);
  await gone(8.5);
});

test("a move that thinks too long is written again with no thinking, and stands, but closes no thread, as its answers told how things stood", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const others = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  play(
    narration("Ash sees Mr Pell at the quay.", nextDay()),
    new ThoughtTooLong("thought too long"),
    JSON.stringify({
      left: [{ thread: PELL, answer: "He has been seen at the quay, and the mill stands." }],
      plot_threads: [change(PELL, "Mr Pell buys oil.")],
    }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, ...others],
      threadsQuestion: { [PELL]: "Whether Pell is caught." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([PELL, ...others]);
  expect(store().latestState(id).threadsNow[PELL]).toBe("Mr Pell buys oil.");
  expect(log).toContain('"overthought":true');
  expect(log).toContain('"answersUntaken":1');
});

test("a move still thinking near the limit is written again with no thinking, so the world still moves on", async () => {
  const PELL = "Mr Pell means to burn the mill.";
  const others = ["The tide is wrong.", "The gulls are omens.", "The bells ring wrong."];
  const told = play(
    narration("Ash sees Mr Pell at the quay.", nextDay()),
    new ThinkingBudgetReached("thought too long"),
    JSON.stringify({ left: [], plot_threads: [change(PELL, "Mr Pell buys oil."), change(others[0]!, "The tide turns at dusk.")] }),
    narration("Ash goes home."),
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [PELL, ...others],
      threadsNow: { [others[0]!]: "The tide turns at dusk." },
      worldBible: [{ title: "The miller", keywords: ["Mr Pell"], content: "", alwaysOn: false }],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk to the quay.", "I go home."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.thinkingOff.slice(1, 3)).toEqual([false, true]);
  expect(store().latestState(id).threadsNow[PELL]).toBe("Mr Pell buys oil.");
  expect(log).toContain('"overthought":true');
  // The now given back as it was isn't counted as rewritten.
  expect(log).toContain('"rewritten":1,');
  expect(log).toContain('"nowsUnchanged":1');
});

test("a deed counts as put off by its own words, never by the names and places another deed shares", () => {
  const old = "At seven Thorne will search Crane's chimney for the ledger.";
  expect(sameDeed(old, "At half past nine Thorne will search the chimney for the ledger.")).toBe(true);
  expect(sameDeed(old, "Thorne will burn Crane's letters at the vicarage.")).toBe(false);
  expect(sameDeed("Kit will steal the ledger.", "Kit will steal the ledger at dawn.")).toBe(true);
  // One shared word is no deed again.
  expect(sameDeed("Thorne will leave at dawn.", "Thorne will leave the city for the coast.")).toBe(false);
});

test("a new plan of the same doer is put off only by its deed's words, never by the doer's role", () => {
  const old = "The thief will rob the library stacks for the ledger.";
  expect(samePlan(old, "The thief will sell the ledger at the market.")).toBe(false);
  expect(samePlan(old, "At dawn the thief will rob the library stacks for the ledger.")).toBe(true);
  expect(
    samePlan("Once the guards leave the gate, the thief will take the ledger.", "Once the guards leave the gate, the thief will take the ledger at dawn."),
  ).toBe(true);
  expect(samePlan("The thief means to rob the stacks for the ledger.", "The thief means to sell the ledger.")).toBe(false);
  expect(samePlan("The thief, desperate now, will rob the stacks for the ledger.", "The thief, desperate now, will sell the ledger.")).toBe(false);
  // The deed's own words count wherever the new plan puts them, its doer's place included.
  expect(samePlan("The courier will carry the letter to the magistrate.", "The letter will reach the magistrate at noon.")).toBe(true);
  // A deed of one word besides its doer keeps the doer's role, so a short deed put off is still caught, but never by the verb of intent.
  expect(samePlan("The widow will visit Crane.", "The widow will visit Crane at noon.")).toBe(true);
  expect(samePlan("The widow means to visit Crane.", "The widow means to warn Crane.")).toBe(false);
  // A reply telling the deed still counts its doer's role.
  expect(sameDeed("The thief will steal the ledger.", "At last the thief stole the ledger.")).toBe(true);
});

test("a move keeps its usable changes and drops only those that change a thread twice, misquote one or add one without its truth", async () => {
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change(THIEF, "The thief waits by the library."), change(THIEF, "The thief strikes."), change("A thread that isn't there.", "x"), change(null, "x")),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    expect((await turn(id, "I walk to the dock.")).ok).toBe(true);
    expect((await turn(id, "I watch the barges.")).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).threadsNow).toEqual({ [THIEF]: "The thief waits by the library." });
  expect(log).toContain('"dropped":{"a change changes a thread twice":1,"a change misquotes a thread":1,"an add without its truth and now":1}');
});

test("a move sent as an add carrying an open thread's truth rewrites that thread, as GLM sent its rewrites so", async () => {
  play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change(null, "The thief waits by the library.", THIEF), change(null, "Soon.", "The tide is wrong."), change(null, "Soon.", "The gulls are omens.")),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (const input of ["I walk to the dock.", "I watch the barges."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).plotThreads).toEqual([THIEF, "The tide is wrong.", "The gulls are omens."]);
  expect(store().latestState(id).threadsNow[THIEF]).toBe("The thief waits by the library.");
  expect(log).toContain('"rewritten":1,"added":2');
  expect(log).not.toContain("overflow");
});

test("the schemas a move and a Turn are sent name a thread only by an open truth or its label, as models misquoted the truths they copied", async () => {
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change(THIEF, "The thief waits by the library.")),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  for (const input of ["I walk to the dock.", "I watch the barges."]) expect((await turn(id, input)).ok).toBe(true);

  // Every thread field in each schema held: a move's to the open truth, both Turns' to its label.
  const threadFields = (schema: unknown) => JSON.stringify(schema).match(/"thread":\{[^}]*\}/g) ?? [];
  told.schemas.forEach((schema, call) => {
    expect(threadFields(schema).length).toBeGreaterThan(0);
    for (const field of threadFields(schema)) expect(field).toContain(call === 1 ? `"enum":["T1"]` : `"enum":["1"]`);
  });
});

test("a move gives each person a thread names their own part of it, kept as what they know, even for someone not yet met", async () => {
  const ferryman = "He rowed a hooded man across at the last tide.";
  const oren = "He is the thief, and fears the tide will turn early.";
  const told = play(
    narration(
      "Ash walks to the dock.",
      { op: "add_npc", name: "Ferryman", appearance: "a stooped man in oilskins" },
      { op: "set_scene", location: "The dock", visible_cast: [] },
      { op: "npc_learns", name: "Ferryman", fact: "Ash asked him about boats." },
      nextDay(),
    ),
    moved({
      ...change(THIEF, "The Ferryman, at the dock, will row the thief out at the next tide."),
      knows: [
        { name: "Ferryman", knows: ferryman },
        { name: "Oren", knows: oren },
      ],
    }),
    narration("A thin man steps from a barge.", { op: "add_npc", name: "Oren Vell", appearance: "a thin man" }, nextDay("3rd of Thaw")),
    moved(change(THIEF, "The thief rows out.")),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (const input of ["I walk to the dock.", "I watch the barge.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  // Kept as what each knows, someone met later under the name they were met by.
  expect(store().latestState(id).npcKnows).toEqual({ Ferryman: ["Ash asked him about boats.", ferryman], "Oren Vell": [oren] });
  // The next move reads what the people its threads name already know.
  expect(JSON.parse(told.prompts[3]!.at(-1)!.content).npc_knows).toEqual({ Ferryman: ["Ash asked him about boats.", ferryman] });
  expect(log).toContain('"knows":2');
  expect(log).not.toContain("hooded");
});

test("a move asks a part of each person a thread names who has none for it, though they learned other things in play, and asks again once when one is missing", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const part = "He held the harbourmaster under, and the vicar paid him.";
  const told = play(
    narration(
      "Ash meets the sexton.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "npc_learns", name: "Silas Grout", fact: "Ash asked who dug the grave." },
      nextDay(),
    ),
    moved(change(drowned, "Grout digs a grave.")),
    moved({ ...change(drowned, "Grout digs a grave."), knows: [{ name: "Grout", knows: part }] }),
    narration("Ash waits.", nextDay("3rd of Thaw")),
    moved(change(drowned, "Grout fills the grave.")),
    narration("Ash waits again."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait.", "I wait again."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  // Asked of Grout, though what he learned in play already sat in npc_knows.
  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads).toEqual([{ label: "T1", truth: drowned, now: "", without_part: ["Silas Grout"] }]);
  // The move that gave none was asked again, and the next move asks him no more.
  expect(told.prompts[2]!.at(-1)!.content).toContain("without_part");
  expect(JSON.parse(told.prompts[4]!.at(-1)!.content).plot_threads).toEqual([{ label: "T1", truth: drowned, now: "Grout digs a grave." }]);
  expect(store().latestState(id).npcKnows["Silas Grout"]).toEqual(["Ash asked who dug the grave.", part]);
  expect(log).not.toContain('"withoutPart"');
});

test("a move gives no part of a thread to someone with the PC, as they learn only on the page", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders, his sister Mara Grout hid the boat, and Kit saw it.";
  const part = "He held the harbourmaster under, and the vicar paid him.";
  play(
    narration(
      "Ash meets the sexton.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Kit", appearance: "a boy" },
      { op: "add_npc", name: "Mara Grout", appearance: "a tall woman" },
      { op: "set_scene", location: "The graveyard", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({
      ...change(drowned, "Grout digs a grave."),
      knows: [
        { name: "Silas Grout", knows: part },
        { name: "Kit", knows: "He saw a big man hold someone under." },
        { name: "Mara Grout", knows: "She sank the boat off the point." },
      ],
    }),
    narration("Ash watches him dig.", nextDay("3rd of Thaw")),
    moved({
      ...change(drowned, "Kit has gone to the vicar."),
      knows: [
        { name: "Silas", knows: "Kit has told the vicar what he saw." },
        { name: "Kit", knows: "The vicar told him to keep quiet." },
        { name: "Mara Grout", knows: "Kit has told the vicar." },
      ],
    }),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I watch."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  // Nothing for him while he is with the PC, not even a first part (ticket 113). Kit and his sister, away, learn more, though
  // she shares his surname.
  const { npcKnows } = store().latestState(id);
  expect(npcKnows["Silas Grout"]).toBeUndefined();
  expect(npcKnows.Kit).toEqual(["He saw a big man hold someone under.", "The vicar told him to keep quiet."]);
  expect(npcKnows["Mara Grout"]).toEqual(["She sank the boat off the point.", "Kit has told the vicar."]);
  expect(log).toContain('"withPcParts":1');
  // Nor is he recorded as given it, so he is asked once he leaves.
  expect(store().latestState(id).threadParts[drowned]).not.toContain("Silas Grout");
});

test("someone with the PC gets no part, isn't counted as given one, and is asked for it once they leave", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const told = play(
    narration(
      "Ash meets the ferryman.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Ferryman", appearance: "an old man" },
      { op: "set_scene", location: "The quay", visible_cast: ["Ferryman"] },
      nextDay(),
    ),
    moved({
      ...change(drowned, "Grout paid the Ferryman to forget the boat."),
      knows: [
        { name: "Silas Grout", knows: "He held the harbourmaster under." },
        { name: "Ferryman", knows: "Grout paid him to forget the boat." },
      ],
    }),
    narration("Ash watches the ferry.", nextDay("3rd of Thaw")),
    moved(change(drowned, "Grout paid the Ferryman to forget the boat, and digs a grave.")),
    narration("Ash walks to the church.", { op: "set_scene", location: "The church", visible_cast: [] }, nextDay("4th of Thaw")),
    moved({
      ...change(drowned, "Grout paid the Ferryman to forget the boat, and digs a grave."),
      knows: [{ name: "Ferryman", knows: "Grout paid him to forget the boat." }],
    }),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  for (const input of ["I meet him.", "I watch.", "I walk."]) expect((await turn(id, input)).ok).toBe(true);

  const moves = told.prompts.filter((prompt) => prompt[0]!.content.startsWith("You plot the hidden side")).map((prompt) => JSON.parse(prompt.at(-1)!.content));
  // While he is with the PC he isn't owed one, so no move asks him for it; once he has left, the next does.
  expect(moves[1].plot_threads[0].without_part).toBeUndefined();
  expect(moves[2].plot_threads[0].without_part).toEqual(["Ferryman"]);
  expect(store().latestState(id).npcKnows.Ferryman).toEqual(["Grout paid him to forget the boat."]);
});

test("someone listed as given a part that never reached them is owed it again once they are away from the PC", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const part = "He held the harbourmaster under for the vicar.";
  const told = play(
    narration("Ash walks to the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    moved({ ...change(drowned, "Grout digs a grave."), knows: [{ name: "Silas Grout", knows: part }] }),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The graveyard", visibleCast: ["Silas Grout"] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
      npcs: [{ name: "Silas Grout", appearance: "a huge man" }],
      threadParts: { [drowned]: ["Silas Grout"] },
    },
  });

  const log = await logOf(async () => expect((await turn(id, "I meet him.")).ok).toBe(true), "info");

  expect(JSON.parse(told.prompts.at(-1)!.at(-1)!.content).plot_threads[0].without_part).toEqual(["Silas Grout"]);
  expect(store().latestState(id).npcKnows["Silas Grout"]).toEqual([part]);
  expect(log).toContain('"partsOwedAgain":1');
});

test("someone given only what they don't know of a thread holds that as their part, and isn't asked for it again", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const told = play(
    narration(
      "Ash walks the quay.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Ferryman", appearance: "an old man" },
      { op: "set_scene", location: "The church", visible_cast: [] },
      nextDay(),
    ),
    moved({
      ...change(drowned, "Grout digs a grave by the Ferryman's hut."),
      knows: [
        { name: "Silas Grout", knows: "He held the harbourmaster under." },
        { name: "Ferryman", knows: "He does not know who drowned the harbourmaster." },
      ],
    }),
    narration("Ash prays.", nextDay("3rd of Thaw")),
    moved(change(drowned, "Grout digs a grave by the Ferryman's hut.")),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I pray."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  const moves = told.prompts.filter((prompt) => prompt[0]!.content.startsWith("You plot the hidden side")).map((prompt) => JSON.parse(prompt.at(-1)!.content));
  expect(moves[1].plot_threads[0].without_part).toBeUndefined();
  const state = store().latestState(id);
  expect(state.threadUnknowing[drowned]).toEqual(["Ferryman"]);
  expect(state.npcKnows.Ferryman).toBeUndefined();
  expect(log).toContain('"unknowingParts":1');
  // Only World Moves On's bookkeeping, never sent to the Narrator.
  expect(told.prompts.some((prompt) => prompt.some(({ content }) => content.includes("threadUnknowing")))).toBe(false);
});

test("someone sharing a surname with one given only what they don't know is still asked for their part", async () => {
  const drowned = "Silas Grout drowned the harbourmaster while Martha Grout slept.";
  const part = "He held the harbourmaster under.";
  const told = play(
    narration("Ash walks to the quay.", { op: "set_scene", location: "The quay", visible_cast: [] }, nextDay()),
    moved({ ...change(drowned, "Grout digs a grave."), knows: [{ name: "Silas Grout", knows: part }] }),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The church", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
      npcs: [
        { name: "Silas Grout", appearance: "a huge man" },
        { name: "Martha Grout", appearance: "a thin woman" },
      ],
      threadUnknowing: { [drowned]: ["Martha Grout"] },
    },
  });

  expect((await turn(id, "I walk.")).ok).toBe(true);

  expect(JSON.parse(told.prompts.at(-1)!.at(-1)!.content).plot_threads[0].without_part).toEqual(["Silas Grout"]);
});

test("a move asks no part of the dead, as a dead man was asked what he knew", async () => {
  const drowned = "Silas Grout drowned Tobias Crane on the vicar's orders.";
  const told = play(
    narration(
      "Ash meets the sexton beside the body.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "add_npc", name: "Tobias Crane", appearance: "an old man, drowned" },
      nextDay(),
    ),
    moved({ ...change(drowned, "Grout digs a grave."), knows: [{ name: "Grout", knows: "He held Crane under." }] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [{ title: "Tobias Crane", keywords: ["Crane", "body", "drowned"], content: "The harbourmaster, drowned.", alwaysOn: false }],
    },
  });

  for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads).toEqual([{ label: "T1", truth: drowned, now: "", without_part: ["Silas Grout"] }]);
});

test("what a move gives someone to know is capped, so it never grows without bound", () => {
  const known = Array.from({ length: MAX_NPC_KNOWS }, (_, at) => `Fact ${at}.`);
  const state = { ...openingState, npcs: [{ name: "Ferryman", appearance: "" }], npcKnows: { Ferryman: known } };
  const edit: WorldEdit = {
    edit: "world",
    update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] },
    knows: { Ferryman: ["Fact 3.", "New."] },
    moved: true,
  };

  expect(applyEdit(state, edit).npcKnows.Ferryman).toEqual([...known.slice(1), "New."]);
});

test("the cap keeps someone's part of a thread however much they learn after, and drops the oldest of the rest", () => {
  const secret = "He held the harbourmaster under for the vicar.";
  const state = { ...openingState, npcs: [{ name: "Ferryman", appearance: "" }], plotThreads: ["The drowning."] };
  const given = applyEdit(state, {
    edit: "world",
    update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] },
    knows: { Ferryman: [secret] },
    parts: { "The drowning.": ["Ferryman"] },
    moved: true,
  });
  const learned = Array.from({ length: MAX_NPC_KNOWS + 3 }, (_, at) => ({ op: "npc_learns" as const, name: "Ferryman", fact: `Fact ${at}.` }));

  const { npcKnows } = applyOperations(given, learned).next;

  expect(npcKnows.Ferryman).toHaveLength(MAX_NPC_KNOWS);
  expect(npcKnows.Ferryman![0]).toBe(secret);
  expect(npcKnows.Ferryman!.at(-1)).toBe(`Fact ${MAX_NPC_KNOWS + 2}.`);
  expect(npcKnows.Ferryman).not.toContain("Fact 3.");
});

test("a now that waits on the PC, puts someone with the PC elsewhere or gives them what only a secret holds is asked again once", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const committed = "Grout, in the crypt with Ash, will dig a fresh grave in the churchyard by dawn.";
  const told = play(
    narration(
      "Ash meets the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({ ...change(drowned, "Grout is at the cottage, pulling at the chimney, and will deal with Ash if she presses."), knows: [part] }),
    moved({ ...change(drowned, committed), knows: [part] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  const again = told.prompts[2]!.at(-1)!.content;
  for (const why of ["a now waits on what the PC might do", "a now puts someone with the PC somewhere else", "a now gives someone what only a secret holds"])
    expect(again).toContain(why);
  expect(log).toContain("Nows asked again");
  expect(store().latestState(id).threadsNow[drowned]).toBe(committed);
});

// The secret check (#338, #339): a ledger only Grout's truth holds, and a theft whose thief shares a surname with someone met.
const HIDDEN = "Silas Grout hid the vicar's ledger in the cottage chimney.";
const STOLEN = "Jon Vell stole the chapel candlesticks to pay his gambling debts.";
const SECRET_FAULT = '"a now gives someone what only a secret holds":1';
const PARTS: Record<string, { name: string; knows: string }[]> = {
  [HIDDEN]: [
    { name: "Silas Grout", knows: "He hid the vicar's ledger in the cottage chimney." },
    { name: "Widow Penn", knows: "She saw Grout on a roof at night." },
  ],
  [STOLEN]: [{ name: "Mara Vell", knows: "Her cousin Jon owes money at the card tables." }],
};
/** A move rewriting both threads (the first to `hidden`), on a Save whose people are met and away from the PC, and its log and nows. */
const secretMove = async (hidden: string, stolen = "Jon Vell sits in the tavern.", threadsNow: Record<string, string> = {}) => {
  const moves = [change(HIDDEN, hidden), change(STOLEN, stolen)].map((move) => ({ ...move, knows: PARTS[move.thread as string] }));
  play(narration("Ash walks to the quay.", nextDay()), moved(...moves), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [HIDDEN, STOLEN],
      threadsNow,
      npcs: ["Silas Grout", "Widow Penn", "Mara Vell"].map((name) => ({ name, appearance: "" })),
      worldBible: [],
    },
  });
  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");
  return { log, now: store().latestState(id).threadsNow };
};

test("the secret check passes a thread's own person acting on its truth, someone not told, and one sharing only a surname with a thief", async () => {
  const own = "Silas Grout climbs to the cottage roof at dusk and checks the chimney; he has told neither Widow Penn nor the vicar.";
  const thief = "Jon Vell has buried the candlesticks under the boathouse.";
  const { log, now } = await secretMove(own, thief);
  expect(log).not.toContain("only a secret holds");
  expect(now).toMatchObject({ [HIDDEN]: own, [STOLEN]: thief });
});

test("the secret check faults a sentence handing a secret to someone beside one who knows it, one after a pronoun, and one whose own lantern finds it", async () => {
  expect((await secretMove("Silas Grout takes Widow Penn up to the cottage and shows her the chimney.")).log).toContain(SECRET_FAULT);
  expect((await secretMove("At dusk Widow Penn walks out. Later she climbs the cottage roof to the chimney.")).log).toContain(SECRET_FAULT);
  expect((await secretMove("Widow Penn's lantern finds the ledger wedged in the cottage chimney.")).log).toContain(SECRET_FAULT);
});

test("a rewrite repeating its old now's secret stands, as reverting would keep the same leak and stop the thread", async () => {
  const leaked = "Widow Penn has seen the ledger in the cottage chimney.";
  const { log, now } = await secretMove(`${leaked} She keeps to her room.`, undefined, { [HIDDEN]: leaked });
  expect(log).not.toContain("only a secret holds");
  expect(now[HIDDEN]).toBe(`${leaked} She keeps to her room.`);
});

test("a now that denies waiting stands, while one that waits on the PC is asked again", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const denied = "Grout digs a fresh grave by the yew, waiting on no one; he is not waiting for the vicar and won't wait for the tide.";
  const told = play(narration("Ash walks to the quay.", nextDay()), moved(change(drowned, denied)), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(3);
  expect(log).not.toContain("Nows asked again");
  expect(store().latestState(id).threadsNow[drowned]).toBe(denied);
});

test("a now waiting for nothing but the PC still waits on the PC", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const told = play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, "Grout sits by the yew, waiting for nothing but Ash's answer.")),
    moved(change(drowned, "Grout digs a fresh grave by the yew.")),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(log).toContain("Nows asked again");
  expect(store().latestState(id).threadsNow[drowned]).toBe("Grout digs a fresh grave by the yew.");
});

test("a part someone already knew word for word is held as their part", () => {
  const secret = "He held the harbourmaster under for the vicar.";
  const state = { ...openingState, npcs: [{ name: "Ferryman", appearance: "" }], plotThreads: ["The drowning."], npcKnows: { Ferryman: [secret] } };
  const given = applyEdit(state, {
    edit: "world",
    update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] },
    knows: { Ferryman: [secret] },
    parts: { "The drowning.": ["Ferryman"] },
    moved: true,
  });

  expect(given.npcParts.Ferryman).toEqual([secret]);
  expect(given.npcKnows.Ferryman).toEqual([secret]);
});

test("a now still faulted when asked again keeps that thread's old now and plan, while the move's other changes stand", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const waiting = "Grout will deal with Ash if she presses.";
  const vicar = "The vicar has torn up the cottage floor and found nothing.";
  const told = play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, waiting), change(hidden, vicar)),
    moved(change(drowned, waiting), change(hidden, vicar)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [drowned]: "Grout digs a grave.", [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(4);
  expect(store().latestState(id).threadsNow).toEqual({ [drowned]: "Grout digs a grave.", [hidden]: vicar });
  expect(log).toMatch(/World moved on .*"nowsReverted":1/);
});

test("a move keeps what a thread's people have done apart from what they plan, and the next Turn and move read the plan as not yet done", async () => {
  const done = "The thief has hidden the books on a barge.";
  const plan = "He will sell them at the dock by noon tomorrow.";
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved({ ...change(THIEF, done), plan, plan_in_hours: 1 }),
    narration("Ash watches the barges.", nextDay("3rd of Thaw")),
    moved(change(THIEF, "The thief sold the books at noon.")),
    narration("Ash waits."),
  );
  const id = createSave();

  for (const input of ["I walk to the dock.", "I watch the barges.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  const next = told.prompts[2]!.map(({ content }) => content).join("\n");
  expect(next).toContain(JSON.stringify({ thread: "1", now: done, plan, plan_by: "day 2, 07:00" }));
  expect(next).toContain("unless play has prevented it");
  // Its hour passed by the next move, which reads it as a deed whose time has come.
  expect(JSON.parse(told.prompts[3]!.at(-1)!.content).plot_threads).toEqual([{ label: "T1", truth: THIEF, now: done, due_deed: plan }]);
  // A move that gives no plan leaves none, and an old now with none reads as done.
  expect(store().latestState(id).threadsNow).toEqual({ [THIEF]: "The thief sold the books at noon." });
  expect(store().latestState(id).threadsPlan).toEqual({});
});

test("a Save from before plans opens with none, so its now reads as done", () => {
  const id = store().create({ worldBrief: "A drowned city", pc: { name: "Ash" }, opening: { plotThreads: [THIEF], threadsNow: { [THIEF]: "He waits." } } });
  {
    using db = new Database(join(savesDir, `${id}.sqlite`));
    db.run("DELETE FROM snapshot_sections WHERE name = 'threadsPlan'; PRAGMA user_version = 27");
  }

  expect(store().latestState(id)).toMatchObject({ threadsNow: { [THIEF]: "He waits." }, threadsPlan: {} });
});

test("a Turn's update of a thread keeps its plan and hour, renamed with its truth, as only a move writes plans", () => {
  const state = {
    ...structuredClone(openingState),
    plotThreads: [THIEF],
    threadsNow: { [THIEF]: "He waits." },
    threadsPlan: { [THIEF]: "He will run." },
    threadsDue: { [THIEF]: 16 },
  };
  const kept = applyOperations(state, [{ op: "update_plot_thread", thread: THIEF, now: "He ran.", truth: null }]).next;
  expect(kept).toMatchObject({ threadsNow: { [THIEF]: "He ran." }, threadsPlan: { [THIEF]: "He will run." }, threadsDue: { [THIEF]: 16 } });
  const revealed = "A thief, the librarian's son, plans to rob the library.";
  const renamed = applyOperations(state, [{ op: "update_plot_thread", thread: THIEF, now: "He ran.", truth: revealed }]).next;
  expect(renamed).toMatchObject({ threadsPlan: { [revealed]: "He will run." }, threadsDue: { [revealed]: 16 } });
});

test("a move that tells as done a plan whose people were with the PC is asked again once", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const plan = "Grout will go up to the apothecary at four and leave the dead man's letter.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const stayed = "Grout sat in the crypt with Ash through the afternoon.";
  const told = play(
    narration(
      "Ash sits with the sexton in the crypt.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "set_scene", location: "The crypt", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({ ...change(drowned, "Grout, back from the crypt, went to the apothecary at four and left the letter."), knows: [part] }),
    moved({ ...change(drowned, stayed), knows: [part] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      threadsNow: { [drowned]: "Grout dug a grave." },
      threadsPlan: { [drowned]: plan },
      // Far ahead, so it stands rather than going as overtaken with Grout on the page.
      threadsDue: { [drowned]: 100 },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I sit with him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts[2]!.at(-1)!.content).toContain("a now tells as done a plan whose people were with the PC");
  expect(log).toContain('"a now tells as done a plan whose people were with the PC":1');
  expect(store().latestState(id).threadsNow[drowned]).toBe(stayed);
});

test("a now that tells as done a plan the page played out with the PC stands, as a true now was faulted and the stale one kept", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const plan = "Grout will go up to the apothecary at four and leave the dead man's letter.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const done = "Grout went up to the apothecary with Ash and left the dead man's letter there.";
  const told = play(
    narration(
      "Ash walks with the sexton up to the apothecary, where he leaves the dead man's letter on the counter.",
      { op: "add_npc", name: "Silas Grout", appearance: "a huge man" },
      { op: "set_scene", location: "The apothecary", visible_cast: ["Silas Grout"] },
      nextDay(),
    ),
    moved({ ...change(drowned, done), knows: [part] }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned],
      threadsNow: { [drowned]: "Grout dug a grave." },
      threadsPlan: { [drowned]: plan },
      worldBible: [],
    },
  });

  for (const input of ["I go with him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts).toHaveLength(3);
  expect(store().latestState(id).threadsNow[drowned]).toBe(done);
});

test("a re-ask that fails settles from the first reply: its sound changes stand and the faulted thread stays as it was", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const vicar = "The vicar has torn up the cottage floor and found nothing.";
  play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, "Grout will deal with Ash if she presses."), change(hidden, vicar)),
    new Error("The re-ask timed out."),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [drowned]: "Grout digs a grave.", [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).threadsNow).toEqual({ [drowned]: "Grout digs a grave.", [hidden]: vicar });
  expect(log).toContain("Nows not asked again");
  expect(log).toMatch(/Faulted nows settled .*"reverted":1,"reAskFailed":true/);
});

test("a move asked again for a faulted now keeps the first reply's sound changes and takes only that thread from the re-ask", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const waiting = "Grout will deal with Ash if she presses.";
  const vicar = "The vicar has torn up the cottage floor and found nothing.";
  const dug = "Grout has dug a fresh grave behind the chapel.";
  const told = play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, waiting), change(hidden, vicar)),
    // The re-ask rewrites the sound thread too, which is not taken, as the first reply's stands.
    moved(change(drowned, dug), change(hidden, "The vicar sleeps.")),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [drowned]: "Grout digs a grave.", [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts[2]!.at(-1)!.content).toContain("only the changes named here are taken from your next reply");
  expect(store().latestState(id).threadsNow).toEqual({ [drowned]: dug, [hidden]: vicar });
  expect(log).toMatch(/Faulted nows settled .*"kept":1,"reAsked":1,"replaced":1,"reverted":0/);
});

test("a move asked again for a faulted now never closes that thread instead", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const barred = "Grout has barred the chapel and burned his spade.";
  const added = "The lamplighter saw a boat come in without a light and has told no one.";
  play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, "Grout will deal with Ash if she presses."), change(hidden, "The vicar has torn up the cottage floor.")),
    moved(change(drowned, null), change(null, barred, added)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [drowned]: "Grout digs a grave.", [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(store().latestState(id).plotThreads).toContain(drowned);
});

test("a plan for someone to tell the PC a secret is asked again, as another told it instead", async () => {
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const told = play(
    narration("Ash walks to the quay.", nextDay()),
    moved({
      ...change(hidden, "The ferryman rows in"),
      plan: "The ferryman will come to the quay and tell Ash the ledger lies hidden up the cottage chimney.",
      plan_in_hours: 2,
    }),
    moved({ ...change(hidden, "The ferryman rows in."), plan: "The ferryman will moor at the quay.", plan_in_hours: 2 }),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [hidden],
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts).toHaveLength(4);
  expect(store().latestState(id).threadsPlan[hidden]).toBe("The ferryman will moor at the quay.");
});

test("a now that has the PC told a secret off the page is asked again, naming that thread, and kept out if still so while the old now is the newest reply's", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const leak = "On Monday the ferryman told Ash the ledger lies hidden up the cottage chimney.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, leak)),
    moved(change(hidden, leak)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts[2]!.at(-1)!.content).toContain("the now of T2: a now has the PC told, or telling, what only a secret holds");
  expect(log).toContain('"a now has the PC told, or telling, what only a secret holds, which the PC learns only on the page":1');
  expect(store().latestState(id).threadsNow[hidden]).toBe(FRESH_NOW);
});

test("a now that has someone shown or told 'her' a secret, naming no one else, counts as the PC told it", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const leak = "The ferryman waits at the inn, having shown her the ledger hidden up the cottage chimney.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, leak)),
    moved(change(hidden, leak)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts[2]!.at(-1)!.content).toContain("the now of T2: a now has the PC told, or telling, what only a secret holds");
  expect(store().latestState(id).threadsNow[hidden]).toBe(FRESH_NOW);
});

test("a now that tells 'her' something beside the teller and someone the PC has yet to meet isn't the PC told it", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "Rosalind Vane and Tobias love each other, though the vicar forbids it.";
  const meeting = "Tobias has taken Rosalind aside by the boathouse and told her the vicar forbids them.";
  const told = play(narration("Ash walks to the quay.", nextDay(), setNow(hidden)), moved(change(hidden, meeting)), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "Tobias rows the night crossing." },
      worldBible: [
        { title: "Rosalind Vane", keywords: ["Rosalind"], content: "The vicar's ward.", alwaysOn: false },
        { title: "Tobias", keywords: ["Tobias"], content: "A ferryman.", alwaysOn: false },
      ],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(told.prompts).toHaveLength(3);
  expect(log).not.toContain("which the PC learns only on the page");
  expect(store().latestState(id).threadsNow[hidden]).toBe(meeting);
});

test("a met teller with a Lore Entry of their own who tells 'her' a secret, beside the dead, still counts as the PC told it", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger Marrow hid is in the cottage chimney, and the vicar is searching for it.";
  const leak = "Tobias waits at the inn, having shown her the ledger hidden up the cottage chimney of the late Marrow.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, leak)),
    moved(change(hidden, leak)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      npcs: [{ name: "Tobias", appearance: "a ferryman" }],
      dead: ["Marrow"],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [
        { title: "Tobias", keywords: ["Tobias"], content: "A ferryman.", alwaysOn: false },
        { title: "Marrow", keywords: ["Marrow"], content: "The old harbourmaster.", alwaysOn: false },
      ],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts[2]!.at(-1)!.content).toContain("the now of T2: a now has the PC told, or telling, what only a secret holds");
});

test("a now that tells 'her' a secret naming someone the PC has yet to meet only after the telling still counts as the PC told it", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "Rosalind Vane hid the vicar's ledger in the cottage chimney, and the vicar is searching for it.";
  const leak = "Tobias waits at the inn, having told her where Rosalind hid the ledger: up the cottage chimney.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, leak)),
    moved(change(hidden, leak)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      npcs: [{ name: "Tobias", appearance: "a ferryman" }],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [
        { title: "Rosalind Vane", keywords: ["Rosalind"], content: "The vicar's ward.", alwaysOn: false },
        { title: "Tobias", keywords: ["Tobias"], content: "A ferryman.", alwaysOn: false },
      ],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts[2]!.at(-1)!.content).toContain("the now of T2: a now has the PC told, or telling, what only a secret holds");
});

test.each([
  "After telling her the vicar forbids them, Tobias leaves Rosalind at the boathouse.",
  "Tobias tells her the vicar forbids them and leaves Rosalind at the boathouse.",
])("a now that tells 'her' something and names the listener only after it isn't the PC told it: %s", async (parting) => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "Rosalind Vane and Tobias love each other, though the vicar forbids it.";
  const told = play(narration("Ash walks to the quay.", nextDay(), setNow(hidden)), moved(change(hidden, parting)), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "Tobias rows the night crossing." },
      worldBible: [
        { title: "Rosalind Vane", keywords: ["Rosalind"], content: "The vicar's ward.", alwaysOn: false },
        { title: "Tobias", keywords: ["Tobias"], content: "A ferryman.", alwaysOn: false },
      ],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts).toHaveLength(3);
  expect(store().latestState(id).threadsNow[hidden]).toBe(parting);
});

test("a now that tells 'her' a secret naming someone met only in what is told still counts as the PC told it", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "Mara hid the vicar's ledger in the cottage chimney, and the vicar is searching for it.";
  const leak = "Tobias waits at the inn, having told her where Mara hid the ledger: up the cottage chimney.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, leak)),
    moved(change(hidden, leak)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      npcs: [
        { name: "Tobias", appearance: "a ferryman" },
        { name: "Mara", appearance: "a fishwife" },
      ],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts[2]!.at(-1)!.content).toContain("the now of T2: a now has the PC told, or telling, what only a secret holds");
});

/** A harbour town whose ledger is a secret, with a met ferryman, a ward known only by her Lore Entry, and the PC `pc`. */
async function tellingOf(now: string, pc: { name: string; physicalTraits?: string } = { name: "Ash" }) {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "Rosalind Vane hid the vicar's ledger in the cottage chimney, and the vicar is searching for it.";
  const told = play(
    narration("Ash walks to the quay.", nextDay(), setNow(hidden)),
    moved(change(hidden, now)),
    moved(change(hidden, now)),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc,
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      npcs: [{ name: "Tobias", appearance: "a stout man with a ferryman's oilskin" }],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [{ title: "Rosalind Vane", keywords: ["Rosalind"], content: "The vicar's ward. She keeps the vicarage.", alwaysOn: false }],
    },
  });
  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  return told.prompts[2]!.at(-1)!.content.includes("a now has the PC told, or telling, what only a secret holds");
}

test.each([
  ["a listener named before the telling", "She will send for Tobias at dusk and tell him the ledger lies up the cottage chimney.", undefined],
  ["the asker, after 'asks someone to'", "Rosalind asks the ferryman, at the inn, to show her the ledger up the cottage chimney.", undefined],
  ["a man, when the PC is a woman", "The ferryman will tell him the ledger lies up the cottage chimney.", "Female, seventeen, in a man's coat."],
])("a now telling 'her' or 'him' a secret, who is %s, isn't the PC told it", async (_, now, physicalTraits) => {
  expect(await tellingOf(now, { name: "Ash", ...(physicalTraits && { physicalTraits }) })).toBe(false);
});

test.each([
  ["by the one going to tell", "Tobias will go to tell her the ledger lies up the cottage chimney.", undefined],
  ["beside a man", "She leaves Tobias at the inn and tells her the ledger lies up the cottage chimney.", undefined],
  ["by name before it", "Tobias finds Ash at the quay and tells her the ledger lies up the cottage chimney.", undefined],
  ["beside an owner", "She finds Tobias's sister and tells her the ledger lies up the cottage chimney.", undefined],
  ["in a second telling", "Tobias tells him nothing and shows her the ledger up the cottage chimney.", "Female, seventeen."],
  ["by someone met in a clause on the PC", "Ash meets Rosalind, who tells her the ledger lies up the cottage chimney.", undefined],
  [
    "a man, when the PC is one, though his coat is a woman's",
    "The ferryman will tell him the ledger lies up the cottage chimney.",
    "Male, forty, in a woman's coat.",
  ],
])("a now telling the PC a secret %s still counts as the PC told it", async (_, now, physicalTraits) => {
  expect(await tellingOf(now, { name: "Ash", ...(physicalTraits && { physicalTraits }) })).toBe(true);
});

test("someone met who shares only a surname with a thread's person isn't owed a part of it", async () => {
  const drowned = "Jon Vell drowned the harbourmaster on the vicar's orders.";
  const told = play(narration("Ash walks to the quay.", nextDay()), moved(change(drowned, "Jon Vell digs a grave.")), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      npcs: [{ name: "Mara Vell", appearance: "a fishwife" }],
      plotThreads: [drowned],
      threadsNow: { [drowned]: "Jon Vell mends nets." },
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(JSON.parse(told.prompts[1]!.at(-1)!.content).plot_threads[0].without_part).toBeUndefined();
});
test("a re-ask still faulted by any check keeps the old now, as faulted ones kept retold unseen scenes at the PC's place", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  const leak = "On Monday the ferryman told Ash the ledger lies hidden up the cottage chimney.";
  play(narration("Ash walks to the quay.", nextDay()), moved(change(hidden, leak)), moved(change(hidden, leak)), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      threadsNow: { [hidden]: "The vicar waits for night." },
      worldBible: [],
    },
  });

  const log = await logOf(async () => {
    for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(store().latestState(id).threadsNow[hidden]).toBe("The vicar waits for night.");
  expect(log).toMatch(/Faulted nows settled .*"reverted":1/);
});

test("a now naming someone with the PC only as another's object, or told what the Journal holds, is not asked again", async () => {
  const drowned = "The sexton drowned the harbourmaster on the vicar's orders.";
  const hidden = "The ledger is hidden in the cottage chimney, and the vicar is searching for it.";
  // Grout is with Ash at the quay, and only named here; the ledger's hiding place is a Loose End the page left.
  const sound =
    "The vicar sent word to Grout from the vicarage and waits there. On Monday the ferryman told Ash the ledger lies hidden up the cottage chimney.";
  const told = play(narration("Ash walks to the quay with Grout.", nextDay()), moved(change(hidden, sound)), narration("Ash waits."));
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: ["Silas Grout"] },
      summary: "",
      worldRules: [],
      plotThreads: [drowned, hidden],
      npcs: [{ name: "Silas Grout", appearance: "a huge man" }],
      looseEnds: ["Whether the ledger lies hidden up the cottage chimney."],
      worldBible: [],
    },
  });

  for (const input of ["I walk.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);

  expect(told.prompts).toHaveLength(3);
  expect(store().latestState(id).threadsNow[hidden]).toBe(sound);
});

test("a move with no usable change is written again, saying why", async () => {
  const told = play(
    narration("Ash walks to the dock.", { op: "set_scene", location: "The dock", visible_cast: [] }, nextDay()),
    moved(change("A thread that isn't there.", "x")),
    moved(),
    narration("Ash watches the barges."),
  );
  const id = createSave();

  expect((await turn(id, "I walk to the dock.")).ok).toBe(true);
  expect((await turn(id, "I watch the barges.")).ok).toBe(true);

  expect(told.prompts.some((prompt) => prompt.at(-1)!.content.includes("a change misquotes a thread"))).toBe(true);
});

/** A Save whose library has a Lore Entry of its own, as a mark goes on a place. */
const LIBRARY = "A great domed reading room with a back window over the canal.";
const withLibrary = () =>
  store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The dock", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      worldBible: [{ title: "The library", keywords: ["library", "reading room", "stacks"], content: LIBRARY, alwaysOn: false }],
    },
  });
const marking = (text: string, now = "The thief has robbed the library and hides the books on a barge.") =>
  moved({ ...change(THIEF, now), mark: { lore: "The library", text } });
const library = (id: string) =>
  store()
    .latestState(id)
    .worldBible.find(({ title }) => title === "The library")!.content;

test("what a deed left at a place goes into that place's Lore Entry, with when, as seen only by whoever has come there since", async () => {
  play(
    narration("Ash walks to the dock.", nextDay()),
    // In the entry's own words, which still marks it, as only an earlier mark's deed counts as held.
    marking("The back window over the canal hangs broken"),
    narration("Ash watches the barges."),
  );
  const id = withLibrary();

  const log = await logOf(async () => {
    expect((await turn(id, "I walk to the dock.")).ok).toBe(true);
    expect((await turn(id, "I watch the barges.")).ok).toBe(true);
  }, "info");

  expect(library(id)).toBe(`${LIBRARY} By 2nd of Thaw, dawn: The back window over the canal hangs broken. Only whoever has come there since has seen it.`);
  expect(log).toContain('"marks":1');
});

test("a mark naming someone, one an earlier mark holds, or one on no place given is dropped, and a mark that won't parse costs the move nothing", async () => {
  play(
    narration("Ash walks to the dock.", { op: "add_npc", name: "Ferryman", appearance: "a stooped man in oilskins" }, nextDay()),
    marking("The Ferryman's knife lies by the broken window."),
    narration("Ash watches the barges.", nextDay("3rd of Thaw")),
    marking("The back window hangs broken"),
    narration("Ash waits.", nextDay("4th of Thaw")),
    marking("The canal window hangs broken still, glass on the floor"),
    narration("Ash waits on.", nextDay("5th of Thaw")),
    moved({ ...change(THIEF, "The thief sleeps on the barge."), mark: "the window is broken" }),
    narration("Ash leaves."),
  );
  const id = withLibrary();

  const log = await logOf(async () => {
    for (const move of ["I walk to the dock.", "I watch the barges.", "I wait.", "I wait on.", "I leave."]) expect((await turn(id, move)).ok).toBe(true);
  }, "info");

  expect(library(id)).toBe(`${LIBRARY} By 3rd of Thaw, dawn: The back window hangs broken. Only whoever has come there since has seen it.`);
  expect(log.match(/"marksDropped":1/g)?.length).toBe(2);
  expect(store().latestState(id).threadsNow[THIEF]).toBe("The thief sleeps on the barge.");
});

// A faulted now that comes after half the move's time, with `reask` of the limit for its re-ask, or none.
async function lateFault(reask: number) {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const committed = "Grout will dig a fresh grave in the churchyard by dawn.";
  const told = play(
    narration("Ash walks to the quay.", nextDay()),
    moved(change(drowned, "Grout waits at the cottage and will deal with Ash if she presses.")),
    ...(reask < 0 ? [moved(change(drowned, committed))] : []),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [drowned], worldBible: [] },
  });
  const [limit, room, now] = [MOVE_LIMIT.ms, NOWS_REASK.ms, Date.now];
  // Each look at the clock is 20 s on, so the reply comes past half the limit without a wait, and the real limit, a minute, never
  // cuts the move off on a slow machine.
  let ticks = 0;
  Date.now = () => now() + ticks++ * 20_000;
  MOVE_LIMIT.ms = 60_000;
  NOWS_REASK.ms = reask;
  try {
    const log = await logOf(async () => {
      for (const input of ["I walk to the quay.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
    }, "info");
    return { told, log, now: store().latestState(id).threadsNow[drowned], committed };
  } finally {
    Date.now = now;
    MOVE_LIMIT.ms = limit;
    NOWS_REASK.ms = room;
  }
}

test("a faulted now past half the move's time is asked again without thinking while its re-ask still fits", async () => {
  // Room enough whatever the clock reads.
  const { told, log, now, committed } = await lateFault(-1e9);
  expect(log).toContain("Nows asked again");
  expect(told.thinkingOff).toEqual([false, false, true, false]);
  expect(now).toBe(committed);
});

test("a faulted now is not asked again once too little of the move's time is left for its re-ask", async () => {
  const { told, log } = await lateFault(60_000);
  expect(log).toContain("Faulted nows not asked again");
  expect(log).toContain('"late":true');
  expect(told.prompts).toHaveLength(3);
});

test("a re-ask for a missing part that also carries faulted nows still thinks, as it takes the whole move", async () => {
  const drowned = "Silas Grout drowned the harbourmaster on the vicar's orders.";
  const tide = "The tide is wrong.";
  const part = { name: "Silas Grout", knows: "He held the harbourmaster under for the vicar." };
  const waiting = change(tide, "The ferryman waits at the quay and will row Ash out if she asks.");
  const told = play(
    narration("Ash meets the sexton.", { op: "add_npc", name: "Silas Grout", appearance: "a huge man" }, nextDay()),
    moved(change(drowned, "Grout digs a grave."), waiting),
    moved({ ...change(drowned, "Grout digs a grave."), knows: [part] }, change(tide, "The ferryman rows out to the wreck by dawn.")),
    narration("Ash waits."),
  );
  const id = store().create({
    worldBrief: "A harbour town",
    pc: { name: "Ash" },
    opening: { scene: { location: "The quay", visibleCast: [] }, summary: "", plotThreads: [drowned, tide], worldBible: [] },
  });

  const log = await logOf(async () => {
    for (const input of ["I meet him.", "I wait."]) expect((await turn(id, input)).ok).toBe(true);
  }, "info");

  expect(log).toContain("Nows asked again");
  expect(told.thinkingOff).toEqual([false, false, false, false]);
});

test("a played plan of two deeds keeps its second for the next Turn, which brings it on", async () => {
  const plan = "Kit will rob the library stacks for the ledger, and then burn the pages in the chapel stove.";
  const told = play(
    narration(
      "Kit slips out of the library stacks with the ledger under an arm.",
      { op: "set_scene", location: "The dock", visible_cast: ["Kit"] },
      hoursOn(0.1, "eight"),
    ),
    narration("Kit feeds the ledger to the chapel stove.", hoursOn(0.1, "eight")),
  );
  const id = planned(8.03, plan, { scene: { location: "The dock", visibleCast: ["Kit"] } });

  const log = await logOf(async () => expect((await turn(id, "I watch.")).ok).toBe(true), "info");
  expect(log).toContain('"planRestKept":1');
  expect(store().latestState(id)).toMatchObject({
    threadsPlan: { [THIEF]: "Kit will then burn the pages in the chapel stove." },
    threadsDue: { [THIEF]: 8.1 },
  });

  expect((await turn(id, "I follow.")).ok).toBe(true);
  expect(JSON.stringify(told.prompts[1])).toContain("Kit will then burn the pages in the chapel stove.");
  expect(store().latestState(id).threadsPlan).toEqual({});
});

test("a plan's second deed is only what follows its own then, never a list's last, nor one the reply told too", () => {
  const plan = "At ten Kit will tell the whole cellar of the raid, and then, when the singing starts, confess his love to Ash.";
  const first = "Kit tells the whole cellar of the raid.";
  expect(laterDeed(plan, "Kit Vell", first)).toBe("Kit Vell will then, when the singing starts, confess his love to Ash.");
  expect(laterDeed(plan, "Kit Vell", `${first} When the singing starts he is made to confess.`)).toBeUndefined();
  // Not one counted played with its first deed untold, nor one with no doer.
  expect(laterDeed(plan, "Kit Vell", "Kit comes down the steps.")).toBeUndefined();
  expect(laterDeed(plan, undefined, first)).toBeUndefined();
  expect(laterDeed("Klein will lay out hunger, exposure, then the intimate stages.", "Klein", "Klein lays out hunger and exposure.")).toBeUndefined();
  expect(laterDeed("Vik will cut the guide rope, then steal a tin of food.", "Vik", "Vik cuts the guide rope.")).toBe("Vik will then steal a tin of food.");
  // Nor one with a doer of its own, a "then" before the plan's verb, a list's last after "and then", or one with no words of its own.
  expect(laterDeed("Kit will warn the cellar of the raid, and then he will confess to Ash.", "Kit", "Kit warns the cellar of the raid.")).toBeUndefined();
  expect(laterDeed("Kit will distract the guard at the gate, then Ash will steal the key.", "Kit", "Kit distracts the guard at the gate.")).toBeUndefined();
  expect(laterDeed("If the guards leave, then Kit will take the brass key.", "Kit", "The guards leave.")).toBeUndefined();
  expect(laterDeed("Klein will lay out hunger, exposure, and then the intimate stages.", "Klein", "Klein lays out hunger and exposure.")).toBeUndefined();
  expect(laterDeed("Vik will cut the guide rope, then flee.", "Vik", "Vik cuts the guide rope and flees.")).toBeUndefined();
});

test("a two-deed plan held for the page, its hour passed before any Turn was offered it, keeps its second deed once played", async () => {
  const plan = "Kit will rob the library stacks for the ledger, and then burn the pages in the chapel stove.";
  const told = play(
    narration("Kit comes down the dock to Ash.", { op: "set_scene", location: "The dock", visible_cast: ["Kit"] }, hoursOn(0.25, "past eight")),
    narration("Kit talks on.", hoursOn(1, "past nine")),
    narration("Kit slips out of the library stacks with the ledger under an arm."),
    narration("Kit feeds the ledger to the chapel stove."),
  );
  const id = planned(8.5, plan);

  expect((await turn(id, "I wave.")).ok).toBe(true);
  expect(await logOf(async () => expect((await turn(id, "I listen.")).ok).toBe(true), "info")).toContain('"plansHeld":1');
  expect(await logOf(async () => expect((await turn(id, "I watch.")).ok).toBe(true), "info")).toContain('"planRestKept":1');
  expect(store().latestState(id).threadsPlan).toEqual({ [THIEF]: "Kit will then burn the pages in the chapel stove." });

  expect((await turn(id, "I follow.")).ok).toBe(true);
  expect(JSON.stringify(told.prompts[3])).toContain("Kit will then burn the pages in the chapel stove.");
  expect(store().latestState(id).threadsPlan).toEqual({});
});

test("a move is sent what the PC waits on of the threads' people, and who has dropped out of the story with what they knew", async () => {
  const told = play(narration("Ash meets Lena at the quay.", nextDay()), moved());
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      threadsNow: { [THIEF]: "Kit watches the library stacks." },
      npcs: ["young picker", "Kit", "Mara Vell", "Bea Ash", "Captain Tom Reed", "Lena"].map((name) => ({ name, appearance: "a stranger" })),
      dead: ["Tom Reed"],
      pcKnown: {
        facts: [],
        npcs: ["young picker", "Kit", "Mara Vell", "Bea Ash", "Captain Tom Reed", "Lena"],
        summaries: { "Mara Vell": "Ash owes Mara a debt." },
      },
      npcKnows: { "Mara Vell": ["Ash came to the city by boat.", "Ash lied to her about the debt."] },
      looseEnds: [
        "Whether Kit will return the stolen map.",
        "Whether the tide comes early.",
        "Whether Lena keeps her word.",
        "Whether Ash can pay the toll.",
        "Kit faces the harbour court in a month.",
      ],
      looseEndsDay: { "Kit faces the harbour court in a month.": 30 },
      worldBible: [],
    },
  });
  expect(await logOf(async () => expect((await turn(id, "I walk.")).ok).toBe(true), "info")).toContain('"waitsOnNotYet":1');

  const sent = JSON.parse(told.prompts[1]!.at(-1)!.content);
  // Only the end naming a thread's person; never one naming only the PC, whose surname Bea shares, nor Lena, on the page, nor
  // one whose day hasn't come, which a plan would bring before it.
  expect(sent.pc_waits_on).toEqual(["Whether Kit will return the stolen map."]);
  // Bea shares the PC's surname alone, so she still counts as gone; never Tom, dead under another form. Named people before the
  // young picker, known only by an epithet, though he was gone as long.
  expect(sent.out_of_story).toEqual([{ name: "Mara Vell", journal: "Ash owes Mara a debt.", knows: "Ash lied to her about the debt." }, { name: "Bea Ash" }]);
  expect(told.prompts[1]![0]!.content).toContain("those in out_of_story first");
});

test("a family name written first names none of the PC's kin who share it, but a word of a name no one else holds does", async () => {
  const told = play(narration("Yuzhen meets Lena at the quay.", nextDay()), moved());
  const people = ["Kit", "Nie An", "Nie Suxin", "Nie Bo", "Lena"];
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Nie Yuzhen" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      threadsNow: { [THIEF]: "Kit watches the Nie house, where Suxin keeps the ledger and Bo stands guard." },
      npcs: people.map((name) => ({ name, appearance: "a stranger" })),
      pcKnown: { facts: [], npcs: people },
      worldBible: [],
    },
  });
  expect((await turn(id, "I walk.")).ok).toBe(true);

  const sent = JSON.parse(told.prompts[1]!.at(-1)!.content);
  expect(sent.out_of_story).toEqual([{ name: "Nie An" }]);
});
