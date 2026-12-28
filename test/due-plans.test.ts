import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { comingDoer, duePlan, ON_PAGE_LIMIT, planOffered, plansRest, replyBefore } from "../src/due-plans";
import { planShown } from "../src/world-moves-on";
import { saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";
import { openingState, type State } from "../src/state-applier";
import type { TextProvider } from "../src/turn-engine";
import { logOf, narration, scriptedTextProvider, startApp, tempFolder } from "./support";

const DREM = "The wells mean to buy Tamsin.";
const OSSERY = "Ossery cut the skins.";
const PLAN = "At seven Drem will thrust the sealed packet into Tamsin's hand.";
const at = (hours: number) => ({ day: 1, date: "1st of Thaw", timeOfDay: "evening", hours });
const state: State = {
  ...openingState,
  npcs: [
    { name: "Drem", appearance: "a pedlar" },
    { name: "Tamsin", appearance: "a drover" },
    { name: "Ossery", appearance: "a keeper" },
  ],
  plotThreads: [OSSERY, DREM],
  threadsPlan: {
    [OSSERY]: "At seven Ossery will bury the coin under his floor stone.",
    [DREM]: PLAN,
  },
  threadsDue: { [OSSERY]: 19, [DREM]: 19 },
  scene: { location: "the mouth of the gap", visibleCast: ["Tamsin"] },
  storyTime: at(18.95),
};

test("the plan brought on is one near the PC whose hour this reply reaches, never a far one", () => {
  expect(duePlan("near", state, "Wren", 1)).toBe(PLAN);
  // Not before its hour is in reach, but after it while no move has told it.
  expect(duePlan("early", { ...state, storyTime: at(18.6) }, "Wren", 1)).toBeUndefined();
  expect(duePlan("pace", { ...state, storyTime: at(18.6) }, "Wren", 1, 0.5)).toBe(PLAN);
  expect(duePlan("late", { ...state, storyTime: at(29) }, "Wren", 1)).toBe(PLAN);
  expect(duePlan("days", { ...state, storyTime: at(60) }, "Wren", 1)).toBeUndefined();
  // The one whose hour is now before one left from earlier.
  const also = {
    ...state,
    storyTime: at(22),
    threadsPlan: { [OSSERY]: "At ten Ossery will hail Tamsin.", [DREM]: PLAN },
    threadsDue: { [OSSERY]: 22, [DREM]: 19 },
  };
  expect(duePlan("now", also, "Wren", 1)).toContain("Ossery");
  // Nor missed by a rounding, or by a pace shorter than a reply may take.
  expect(duePlan("rounding", { ...state, storyTime: at(18.949999999999974) }, "Wren", 1, 0.05)).toBe(PLAN);
  // Someone with the PC, the PC by name, or the PC's place makes it near, and otherwise none is sent.
  const alone = { ...state, scene: { location: "the north pillar", visibleCast: [] } };
  const plan = (text: string, hours = 18.95, pace = 0.1) =>
    duePlan("alone", { ...alone, storyTime: at(hours), threadsPlan: { [DREM]: text } }, "Mara Vell", 1, pace);
  expect(plan(PLAN)).toBeUndefined();
  expect(plan("At seven Drem will tell Mara.")).toContain("Mara");
  expect(plan("At seven Drem will tell Mrs Vell.")).toContain("Vell");
  expect(plan("At seven Drem will climb the pillar.")).toContain("pillar");
  // By what someone in view with no name is called.
  const called = (person: string, text: string) =>
    duePlan("called", { ...alone, scene: { ...alone.scene, visibleCast: [person] }, storyTime: at(19), threadsPlan: { [DREM]: text } }, "Wren", 1);
  expect(called("Rider on the crest", "At seven the rider will demand the satchel.")).toContain("rider");
  expect(called("Two riders", "At seven the grey rider will demand the satchel.")).toContain("rider");
  // Never by what they hold or stand by, nor by a name's last part.
  expect(called("Man holding a lantern", "At seven Ossery will smash the lantern in the far mill.")).toBeUndefined();
  expect(called("Stranger beneath the gatehouse", "At seven Ossery will climb the gatehouse in Harrow.")).toBeUndefined();
  expect(called("Mara Vell of Harrow", "At seven Jon Vell will burn the papers.")).toBeUndefined();
  expect(called("Hob Miller", "At seven the miller will open the sluice.")).toBeUndefined();
  // Never by whom a far deed is meant for, though the deed itself counts wherever that comes.
  expect(plan("At seven Ossery will bury his knife, meaning to meet Mara.")).toBeUndefined();
  expect(plan("At seven, meaning to buy the wells, Drem will walk up to Mara.")).toContain("Mara");
  expect(plan("At seven Drem will put the accounts in order and hand them to Mara.")).toContain("Mara");
  // Never by a surname shared, a direction or any room, nor hours ahead at a pace of travel.
  expect(plan("At seven Jon Vell will burn the papers in Harrow.")).toBeUndefined();
  expect(plan("At seven Drem will carry the lie north.")).toBeUndefined();
  expect(plan("At seven Drem will tell Mara.", 13, 6)).toBeUndefined();
});

test("a plan brings its doer to the PC only when they are elsewhere and its deed is on the PC", () => {
  const fetches = "Drem will send a boy to fetch Wren.";
  expect(comingDoer(state, "Wren", fetches)).toBe("Drem");
  expect(comingDoer({ ...state, scene: { ...state.scene, visibleCast: ["Tamsin", "Drem"] } }, "Wren", fetches)).toBeUndefined();
  // Not one on someone else, on the PC's thing, at their place alone, or by someone it doesn't name.
  expect(comingDoer(state, "Wren", PLAN)).toBeUndefined();
  expect(comingDoer(state, "Wren", "Drem will write Wren's name in his book.")).toBeUndefined();
  expect(comingDoer(state, "Wren", "Drem will climb down into the gap.")).toBeUndefined();
  expect(comingDoer(state, "Wren", "At seven she will hail Wren.")).toBeUndefined();
  expect(comingDoer(state, "Wren", "Go to Drem and ask Wren if she will come.")).toBeUndefined();
  // Someone only the plan names may come, as a visitor no one has met.
  expect(comingDoer(state, "Wren", "Amos Rook will ask Wren about the drowning.")).toBe("Amos Rook");
  expect(comingDoer(state, "Wren", "When the van comes over, Amos Rook will ask Wren about it.")).toBe("Amos Rook");
  expect(comingDoer(state, "Wren", "Drem goes to Wren with the coin.")).toBe("Drem");
  expect(comingDoer(state, "Wren", "Amos Rook drives over to ask Wren about the drowning.")).toBe("Amos Rook");
  expect(comingDoer(state, "Wren", "The clerk from the Bureau asks Wren for her papers.")).toBeUndefined();
  expect(comingDoer(state, "Wren", "After Ossery leaves, Drem asks Wren for the packet.")).toBe("Drem");
  expect(comingDoer(state, "Wren", "Drem goes to Wren and tells her that Ossery will leave at dawn.")).toBe("Drem");
  // But never in view by half of it, nor a half-read name, a testament, or who the deed is about.
  const rook = { ...state, scene: { ...state.scene, visibleCast: ["Dr Rook"] } };
  expect(comingDoer(rook, "Wren", "Amos Rook will ask Wren about the drowning.")).toBeUndefined();
  for (const plan of [
    "Tonight Amos Rook will ask Wren about it.",
    "The clerk from the Bureau will ask Wren for her papers.",
    "The solicitor means to read Old Hale's will to Wren.",
    "At seven a messenger will tell Wren that Drem will sell the wells.",
    "Once Drem has gone, Miss Wren will find the letter Wren hid.",
  ])
    expect(comingDoer(state, "Wren", plan)).toBeUndefined();
  expect(comingDoer(state, "Wren", "At Salt Gate Drem will ask Wren for the packet.")).toBe("Drem");
  // Nor the PC, or a place before someone with no name.
  const lore = (title: string) => ({ title, keywords: [title], content: "", alwaysOn: false });
  const known = { ...state, worldBible: [lore("Wren"), lore("Salt Gate")] };
  expect(comingDoer(known, "Wren", "Once Drem has gone, Wren will hail the guard, and Wren will leave.")).toBeUndefined();
  expect(comingDoer(known, "Wren", "At Salt Gate a messenger will hail Wren.")).toBeUndefined();
});

test("a plan is offered to one committed Turn, which a reply written again or a Revert takes back and no other", () => {
  planOffered("once", PLAN, 5);
  expect(duePlan("once", state, "Wren", 7)).toBeUndefined();
  // The Turn it was offered to, written again or reverted and played anew.
  expect(duePlan("once", state, "Wren", 5)).toBe(PLAN);
  // And where one before it was reverted.
  expect(duePlan("once", state, "Wren", 3)).toBe(PLAN);
  expect(
    replyBefore([
      { id: 5, role: "narrator" },
      { id: 6, role: "player" },
    ]),
  ).toBe(5);
});

test("no plan comes on for four replies after the last, unless the story moves by hours", () => {
  planOffered("rest", "Ossery will ring the bell.", 2);

  for (const after of [4, 6, 8, 10]) expect(duePlan("rest", state, "Wren", after)).toBeUndefined();
  expect(duePlan("rest", state, "Wren", 12)).toBe(PLAN);
  expect(duePlan("rest", state, "Wren", 4, 1)).toBe(PLAN);
  // The offer's own Turn written again, and another story, are unaffected.
  expect(plansRest("rest", 2)).toBe(false);
  expect(plansRest("other", 4)).toBe(false);
});

test("a plan is shown by its doer coming into view or speaking, or by the deed told, and never by a mention of them", () => {
  const there = { ...state, scene: { ...state.scene, visibleCast: ["Tamsin", "Drem"] } };
  const seen = (narration: string, after = state, before = state) => planShown(PLAN, before, after, narration);
  // Told as it looks, in none of the plan's words.
  expect(seen("Drem bent close, and something pale passed from his hand to hers.", there)).toBe(true);
  expect(seen("[Drem]: “To Kesh, whole.”")).toBe(true);
  expect(seen("[Tamsin]: “Has Drem been by?”")).toBe(false);
  // Someone the PC doesn't know may do it unnamed.
  expect(seen("A hooded man thrust a sealed packet at her.")).toBe(true);
  expect(seen("Drem sat by his donkey.", there, there)).toBe(false);
  expect(seen("Drem wrenched free and thrust a sealed packet at her.", there, there)).toBe(true);
});

let folder: ReturnType<typeof tempFolder>;
beforeEach(() => {
  folder = tempFolder();
});
afterEach(() => folder.remove());

test("a Turn whose due plan sends for the PC is asked to end with its doer, or whoever they send, reaching them", async () => {
  const script = scriptedTextProvider(narration("The boy ran up."));
  const app = startApp(join(folder.path, "Saves"), script.textProvider);
  const { npcs, scene, storyTime } = state;
  const opening = { npcs, scene, storyTime, plotThreads: [DREM], threadsPlan: { [DREM]: "Drem will send a boy to fetch Wren." }, threadsDue: { [DREM]: 19 } };
  const id = saveStore(join(folder.path, "Saves")).create({ worldBrief: "A road", pc: { name: "Wren" }, opening });
  expect((await app.post(`/saves/${id}/turns`, { input: "I walk to the gap." })).status).toBe(201);
  const sent = script.prompts[0]!.map(({ content }) => content).join(" ");
  expect(sent).toContain("Its hour has come, so answer the PC's move, then end this response with Drem, or whoever they send");
  // The pace rules for that Turn don't forbid what it asks.
  expect(sent).not.toContain("never end it with someone arriving");
  expect(sent).not.toContain("never in place of it");
  expect(sent).toContain("The PC doesn't know Drem, so they go by how they look");
  await app.stop();
});

test("the Turn whose hour a near plan comes in is asked to bring it on, and a plan it played goes", async () => {
  const script = scriptedTextProvider(
    narration("Drem wrenched free of the guards and thrust a sealed packet at Tamsin."),
    narration("The rider walks off.", { op: "set_story_time", days_passed: 0, hours_passed: 0.1, time_of_day: "evening", date: null }),
  );
  const app = startApp(join(folder.path, "Saves"), script.textProvider);
  const saves = saveStore(join(folder.path, "Saves"));
  const opening = {
    npcs: state.npcs,
    plotThreads: state.plotThreads,
    threadsPlan: state.threadsPlan,
    threadsDue: state.threadsDue,
    scene: state.scene,
    storyTime: state.storyTime,
  };
  const id = saves.create({ worldBrief: "A road", pc: { name: "Wren" }, opening });

  const log = await logOf(async () => {
    expect((await app.post(`/saves/${id}/turns`, { input: "I walk to the gap." })).status).toBe(201);
    expect((await app.post(`/saves/${id}/turns`, { input: "I wait." })).status).toBe(201);
  }, "info");

  const sent = (at: number) => script.prompts[at]!.map(({ content }) => content).join(" ");
  expect(sent(0)).toContain(`Happening now, unseen by the PC so far: ${JSON.stringify(state.threadsPlan[DREM])}`);
  expect(sent(0)).toContain("never in place of it");
  expect(sent(0)).toContain("never end it with someone arriving");
  expect(sent(1)).not.toContain("Happening now, unseen by the PC");
  expect(saves.latestState(id).threadsPlan).toEqual({ [OSSERY]: state.threadsPlan[OSSERY]! });
  expect(log).toContain("Due plan offered {");
  expect(log).toContain('"planOffered":1,"plansShown":1');
  await app.stop();
});

test("a plan whose hour passes while plans rest is kept for later, though its doer is there, and none is brought on", async () => {
  const LETTER = "At seven Tamsin will open the letter.";
  const time = { op: "set_story_time", days_passed: 0, hours_passed: 0.1, time_of_day: "evening", date: null };
  const turns: string[] = [];
  const provider: TextProvider = async (prompt, { call }) => {
    if (call !== "turn") throw new Error("offline");
    turns.push(prompt.map(({ content }) => content).join(" "));
    return narration(turns.length === 1 ? "Drem wrenched free of the guards and thrust a sealed packet at Tamsin." : "The wind drops.", time);
  };
  const app = startApp(join(folder.path, "Saves"), provider);
  const saves = saveStore(join(folder.path, "Saves"));
  const { npcs, plotThreads, scene, storyTime } = state;
  const threadsPlan = { [DREM]: PLAN, [OSSERY]: LETTER };
  const id = saves.create({
    worldBrief: "A road",
    pc: { name: "Wren" },
    opening: { npcs, plotThreads, threadsPlan, threadsDue: { [DREM]: 19, [OSSERY]: 19.1 }, scene, storyTime },
  });

  for (const input of ["I walk to the gap.", "I sit.", "I look out."]) expect((await app.post(`/saves/${id}/turns`, { input })).status).toBe(201);

  expect(turns.map((sent) => sent.includes("Happening now, unseen by the PC"))).toEqual([true, false, false]);
  expect(saves.latestState(id).threadsPlan).toEqual({ [OSSERY]: LETTER });
  await app.stop();
});

const TOLD = "Drem wrenched free of the guards and thrust a sealed packet at Tamsin.";
const UNTOLD = "A stranger leaves something pale in her palm and is gone.";
test.each([
  ["says a page telling the plan in its own words doesn't show it, so it stays", TOLD, '{"shown":false}', false, '"planJudge":"scribe","wordsDiffer":1'],
  ["says a page with none of the plan's words shows it, so it goes", UNTOLD, '{"shown":true}', true, '"planJudge":"scribe","wordsDiffer":1'],
  ["fails, so the plan's words decide", TOLD, "no idea", true, '"planJudge":"words"'],
  ["is late, so the plan's words decide", UNTOLD, "late", false, '"planJudge":"words"'],
])("the Scribe %s", async (_, page, answer, gone, logged) => {
  const limit = ON_PAGE_LIMIT.ms;
  if (answer === "late") ON_PAGE_LIMIT.ms = 20;
  // The check is skipped with no model to ask.
  settingsStore(join(folder.path, "settings.json")).update({ textModel: "narrator/model" });
  const asked: string[] = [];
  const scribe: TextProvider = async (prompt, { call, signal, thinkingOff }) => {
    if (call !== "planShown") return "{}";
    asked.push(prompt.at(-1)!.content);
    expect(thinkingOff).toBe(true);
    if (answer !== "late") return answer;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const app = startApp(
    join(folder.path, "Saves"),
    scriptedTextProvider(narration(page)).textProvider,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    scribe,
  );
  const saves = saveStore(join(folder.path, "Saves"));
  const { npcs, plotThreads, threadsPlan, threadsDue, scene, storyTime } = state;
  const id = saves.create({ worldBrief: "A road", pc: { name: "Wren" }, opening: { npcs, plotThreads, threadsPlan, threadsDue, scene, storyTime } });

  try {
    const log = await logOf(async () => expect((await app.post(`/saves/${id}/turns`, { input: "I walk to the gap." })).status).toBe(201), "info");

    expect(asked).toEqual([JSON.stringify({ deed: PLAN, page })]);
    expect(Object.hasOwn(saves.latestState(id).threadsPlan, DREM)).toBe(!gone);
    expect(log).toContain(logged);
    if (logged.endsWith('"words"')) expect(log).not.toContain("wordsDiffer");
  } finally {
    ON_PAGE_LIMIT.ms = limit;
    await app.stop();
  }
});

test("a plan the Scribe says wasn't shown waits when its doer has only just come, though the page holds its words", async () => {
  settingsStore(join(folder.path, "settings.json")).update({ textModel: "narrator/model" });
  const script = scriptedTextProvider(
    narration(
      "Drem comes up the path, and Tamsin eyes the sealed packet at his belt.",
      { op: "set_scene", location: state.scene.location, visible_cast: ["Tamsin", "Drem"] },
      { op: "set_story_time", days_passed: 0, hours_passed: 0.1, time_of_day: "evening", date: null },
    ),
  );
  const scribe: TextProvider = async (_, { call }) => (call === "planShown" ? '{"shown":false}' : "{}");
  const app = startApp(join(folder.path, "Saves"), script.textProvider, undefined, undefined, undefined, undefined, undefined, scribe);
  const saves = saveStore(join(folder.path, "Saves"));
  const { npcs, plotThreads, threadsPlan, threadsDue, scene, storyTime } = state;
  const id = saves.create({ worldBrief: "A road", pc: { name: "Wren" }, opening: { npcs, plotThreads, threadsPlan, threadsDue, scene, storyTime } });

  expect((await app.post(`/saves/${id}/turns`, { input: "I wait." })).status).toBe(201);

  const after = saves.latestState(id);
  expect(after.scene.visibleCast).toContain("Drem");
  expect(after.threadsPlan[DREM]).toBe(PLAN);
  expect(after.threadsDue[DREM]).toBeGreaterThan(19.05);
  await app.stop();
});
