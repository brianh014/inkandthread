import { afterEach, beforeEach, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { startServer } from "../src/rest-api";
import { completeOperations, overthinkingUpkeep, reviewTimedOut, slowReviewer, UPKEEP_LIMIT } from "../src/state-upkeep";
import { saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";
import { openingState } from "../src/state-applier";
import { groundedNotes, SettingsFault, type TextProvider, TextProviderFailed, ThinkingBudgetReached } from "../src/turn-engine";
import { logOf, narration, scriptedDice, scriptedImages, scriptedTextProvider, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let server: ReturnType<typeof startServer>;

beforeEach(() => {
  // Shared by every Save, so one test's time-out would lower another's thinking.
  slowReviewer.steps = 0;
  overthinkingUpkeep.clear();
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
});
afterEach(async () => {
  await server.stop(true);
  folder.remove();
});

/** A server whose Narrator and reviewer each follow a script. The reviewer is the Narrator's model, as by default. */
function play(narrator: (string | Error)[], reviewer: (string | Error | Promise<string>)[], stalled: boolean | TextProvider = false) {
  const settings = settingsStore(join(dirname(savesDir), "settings.json"));
  settings.update({ textModel: "narrator/model" });
  const told = scriptedTextProvider(...narrator);
  const upkeep = scriptedTextProvider(...reviewer);
  server = startServer({
    savesDir,
    settings,
    textProvider: told.textProvider,
    // One that answers only when stopped, like a reviewer stuck retrying.
    reviewProvider:
      typeof stalled === "function"
        ? stalled
        : stalled
          ? (_prompt, { signal }) => new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
          : upkeep.textProvider,
    imageAdapter: scriptedImages().imageAdapter,
    dice: scriptedDice(),
    nearMissMargin: 2,
    port: 0,
    writePicture: async (_ask, _style, fallback) => fallback,
    reviewPicture: async (description) => description,
  });
  return { told, upkeep };
}

const store = () => saveStore(savesDir);
const createSave = () =>
  store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: { inventory: { wearing: ["a coat"], carrying: [] }, scene: { location: "The library", visibleCast: [] }, summary: "It began to rain." },
  });
const turn = (id: string, input = "I walk home and hang up my coat.") =>
  fetch(new URL(`/saves/${id}/turns`, server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) });
const upkept = (...state_operations: object[]) => JSON.stringify({ state_operations });

test("State Upkeep's Loose End set for a coming day counts from where the reply ends, after the time it moved", async () => {
  const exam = "Ash sits the exam in six days.";
  play(
    [narration(`Ash sleeps, and wakes to the bell. ${exam}`)],
    [
      JSON.stringify({
        state_operations: [{ op: "add_loose_end", loose_end: exam, in_days: 6 }],
        put_down: [],
        story_time: { days_passed: 1, hours_passed: 10, date: "4th of Thaw", time_of_day: "morning" },
      }),
    ],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id, "I sleep.")).ok).toBe(true), "info");

  const { storyTime, looseEndsDay } = store().latestState(id);
  expect(storyTime?.day).toBe(2);
  expect(looseEndsDay).toEqual({ [exam]: 8 });
  expect(log).toContain('"dated":1');
});

test("State Upkeep records what the reply showed and the Narrator missed, after the Narrator's own operations", async () => {
  const { upkeep } = play(
    [narration("Ash walks home through the rain and hangs the coat by the door.", { op: "add_item", slot: "carrying", item: "a key" })],
    [JSON.stringify({ put_down: ["a coat", "an umbrella"], state_operations: [{ op: "set_scene", location: "Ash's flat", visible_cast: [] }] })],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  const state = store().latestState(id);
  expect(state.scene.location).toBe("Ash's flat");
  expect(state.inventory).toEqual({ wearing: [], carrying: ["a key"], setAside: [{ item: "a coat", slot: "wearing", place: "Ash's flat" }] });
  // It sees the state after the Narrator's operations, with the move and the reply, and of the hidden world only the Plot Threads.
  const sent = JSON.parse(upkeep.prompts[0]!.at(-1)!.content);
  // No reply came before the first, so there is no previous one to agree with.
  expect(sent).toMatchObject({ state: { inventory: { carrying: ["a key"] } }, previous_reply: "", player_move: "I walk home and hang up my coat." });
  expect(sent.reply).toContain("hangs the coat");
  expect(Object.keys(sent.state)).not.toContain("plot_threads");
  // The long lists first and what changes every Turn last, so the provider's cache reaches past the lists.
  expect(Object.keys(sent.state).slice(0, 3)).toEqual(["pc_name", "known_facts", "npc_knows"]);
  expect(Object.keys(sent.state).at(-1)).toBe("recent_summary");
  expect(Object.keys(sent.state)).not.toContain("worldBible");
  expect(log).toContain('"operations":["set_scene","remove_item","remove_item"],"dropped":0,"putDown":1,"putDownNotHeld":1');
  expect(log).toContain('"upkeepRefused":1');
  expect(log).not.toContain("Ash's flat");
  // Sent its thinking budget.
  expect(upkeep.budgets[0]).toBe(1000);
});

const CARRIED = ["palm satchel", "pruning knife", "tally-cord heavy with knots", "good bronze lamp"];
test.each([
  [
    "keeps what nothing shows going",
    "I sleep two nights, a new knot on my cord.",
    "Mara's hand is heavy and steady. She takes the lamp, and Ash sleeps.",
    CARRIED.slice(0, 3),
  ],
  ["lets go what the move gives up", "I leave the knife with Mara and sleep.", "Mara takes the lamp, and Ash sleeps.", [CARRIED[0]!, CARRIED[2]!]],
  ["lets all of it go when the story says so", "I raise my hands.", "The guards take everything Ash has.", []],
  ["lets all of it go with the bag", "I raise my hands.", "The guards take the satchel.", []],
])("State Upkeep putting down all the PC carries %s", async (_, move, reply, left) => {
  play(
    [narration(reply, ...CARRIED.map((item) => ({ op: "add_item", slot: "carrying", item })))],
    [JSON.stringify({ put_down: CARRIED, state_operations: [] })],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id, move)).ok).toBe(true), "info");

  expect(store().latestState(id).inventory.carrying).toEqual(left);
  expect(log.includes(`"putDownNotShown":${left.length}`)).toBe(left.length > 0);
});

test("a failed State Upkeep keeps the Narrator's state, and the Turn is saved", async () => {
  play([narration("Ash walks home.", { op: "add_item", slot: "carrying", item: "a key" })], [new Error("down")]);
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
  expect(store().latestState(id).scene.location).toBe("The library");
  expect(log).toContain("State Upkeep skipped");
});

const scribeFault = async () => (await (await fetch(new URL("/settings/scribe", server.url))).json()).fault;

test("a Scribe refused for a fault in Settings is told to the player until a call succeeds", async () => {
  play(
    [narration("Ash walks home."), narration("Ash hangs up the coat.")],
    [new SettingsFault("The Text Provider returned an error", "No cookie auth credentials found"), upkept()],
  );
  const id = createSave();
  expect(await scribeFault()).toBeNull();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");
  expect(await scribeFault()).toMatchObject({ message: "The Text Provider returned an error", said: "No cookie auth credentials found" });
  expect(log).toContain("Scribe failing");

  const later = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");
  expect(await scribeFault()).toBeNull();
  expect(later).toContain("Scribe working again");
});

test("saving Settings clears the Scribe's fault, as the player may have mended it", async () => {
  play([narration("Ash walks home.")], [new SettingsFault("No text model is set")]);
  await turn(createSave());
  expect(await scribeFault()).not.toBeNull();

  const saved = await fetch(new URL("/settings", server.url), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" });
  expect(saved.ok).toBe(true);
  expect(await scribeFault()).toBeNull();
});

test("a busy Scribe is no fault to tell, as it passes on its own", async () => {
  play([narration("Ash walks home.")], [new TextProviderFailed("The Text Provider is busy")]);
  await turn(createSave());
  expect(await scribeFault()).toBeNull();
});

/** A streamed Turn, read event by event, so a test can act while it's still running. */
async function streamedTurn(id: string, input = "I walk home and hang up my coat.") {
  const response = await fetch(new URL(`/saves/${id}/turns`, server.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ input }),
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return async function next() {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const [, event, data] = block.match(/^event: (.+)\ndata: (.+)$/)!;
        return { event: event!, data: JSON.parse(data!) };
      }
      const { value, done } = await reader.read();
      if (done) return undefined;
      buffer += value;
    }
  };
}

test("the reply's final text reaches the player while State Upkeep runs, and the next move waits for it", async () => {
  let upkeepDone = false;
  let finishUpkeep = (_reply: string) => {};
  const held = new Promise<string>((resolve) => {
    finishUpkeep = resolve;
  }).finally(() => {
    upkeepDone = true;
  });
  play([narration("Ash walks home.")], [held]);
  const id = createSave();
  const next = await streamedTurn(id);

  let event = await next();
  while (event && event.event !== "reply") event = await next();
  expect(event?.data).toEqual({ text: "Ash walks home." });
  expect(upkeepDone).toBe(false);
  expect((await turn(id, "I sleep.")).status).toBe(409);

  finishUpkeep(upkept({ op: "set_scene", location: "Ash's flat", visible_cast: [] }));
  expect((await next())?.event).toBe("done");
  expect(store().latestState(id).scene.location).toBe("Ash's flat");
});

test("a Stop once the reply is shown keeps the reply, skipping only the State Upkeep still running", async () => {
  play([narration("Ash walks home.", { op: "add_item", slot: "carrying", item: "a key" })], [], true);
  const id = createSave();
  const next = await streamedTurn(id);

  let event = await next();
  while (event && event.event !== "reply") event = await next();
  await fetch(new URL(`/saves/${id}/turn`, server.url), { method: "DELETE" });

  expect((await next())?.event).toBe("done");
  expect(
    store()
      .messages(id)
      .map(({ text }) => text),
  ).toEqual(["I walk home and hang up my coat.", "Ash walks home."]);
  expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
});

test("State Upkeep that runs past its time limit keeps the Narrator's state, and the Turn is saved", async () => {
  const limit = { ...UPKEEP_LIMIT };
  Object.assign(UPKEEP_LIMIT, { ms: 200, most: 20 });
  try {
    play([narration("Ash walks home.", { op: "add_item", slot: "carrying", item: "a key" })], [], true);
    // At The model's own, which a time-out can lower; Off's Low can't go lower.
    settingsStore(join(folder.path, "settings.json")).update({ textThinking: "default" });
    const id = createSave();

    const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

    expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
    expect(log).toContain('"type":"time limit"');
    // So the next review thinks a level less, rather than being cut off again.
    expect(log).toContain("Review thinking lowered");
    expect(slowReviewer.steps).toBe(1);
  } finally {
    Object.assign(UPKEEP_LIMIT, limit);
  }
});

test("State Upkeep's thinking is cut early enough that its hurried second try has most of the time limit", async () => {
  const limit = { ...UPKEEP_LIMIT };
  Object.assign(UPKEEP_LIMIT, { ms: 400, most: 300 });
  let calls = 0;
  // Thinks until cut, as the real provider stops it at thinkingMs; the hurried try answers after a third of the limit.
  const reviewer: TextProvider = async (_prompt, { thinkingMs = 0, signal }) => {
    calls++;
    const ms = calls === 1 ? thinkingMs : UPKEEP_LIMIT.most / 3;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
    if (calls === 1) throw new ThinkingBudgetReached("over");
    return upkept({ op: "add_item", slot: "carrying", item: "a key" });
  };
  try {
    play([narration("Ash walks home.")], [], reviewer);
    const id = createSave();

    expect((await turn(id)).ok).toBe(true);

    expect(calls).toBe(2);
    expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
  } finally {
    Object.assign(UPKEEP_LIMIT, limit);
  }
});

test("after three Upkeeps in a row stopped at their thinking budget, the next is sent thinking off from its first try", async () => {
  const sent: boolean[] = [];
  // Thinks past its budget whenever it may think, and answers at once when it may not.
  const reviewer: TextProvider = async (_prompt, { thinkingOff }) => {
    sent.push(!!thinkingOff);
    if (!thinkingOff) throw new ThinkingBudgetReached("over");
    return upkept();
  };
  play(
    Array.from({ length: 4 }, () => narration("Ash walks home.")),
    [],
    reviewer,
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (let at = 0; at < 4; at++) expect((await turn(id)).ok).toBe(true);
  }, "info");

  expect(sent).toEqual([false, true, false, true, false, true, true]);
  expect(log.match(/Upkeep asks for thinking off/g)).toHaveLength(1);
});

test("after five Upkeeps with thinking off, one thinks again: cut, it is off again; finished, it stays on", async () => {
  const sent: boolean[] = [];
  let thought = 0;
  // Thinks past its budget whenever it may think, except the fifth time, and answers at once when it may not.
  const reviewer: TextProvider = async (_prompt, { thinkingOff }) => {
    sent.push(!!thinkingOff);
    if (!thinkingOff && ++thought !== 5) throw new ThinkingBudgetReached("over");
    return upkept();
  };
  play(
    Array.from({ length: 19 }, () => narration("Ash walks home.")),
    [],
    reviewer,
  );
  const id = createSave();

  const log = await logOf(async () => {
    for (let at = 0; at < 19; at++) expect((await turn(id)).ok).toBe(true);
  }, "info");

  const cut = [false, true];
  const off = [true, true, true, true, true];
  expect(sent).toEqual([
    ...[cut, cut, cut].flat(),
    ...off,
    // Tried again and cut: off from the next.
    ...cut,
    ...off,
    // Tried again and finished: on until three cuts in a row.
    false,
    ...[cut, cut, cut].flat(),
    true,
  ]);
  expect(log.match(/Upkeep thinking tried again/g)).toHaveLength(2);
  expect(log.match(/Upkeep asks for thinking off/g)).toHaveLength(3);
});

test("an Upkeep asked for thinking off that still runs out of time has the next think again, as a model that must think does", async () => {
  const limit = { ...UPKEEP_LIMIT };
  Object.assign(UPKEEP_LIMIT, { ms: 200, most: 20 });
  const sent: boolean[] = [];
  // Stopped at its budget when it may think, and silent until the time limit when it may not.
  const reviewer: TextProvider = (_prompt, { thinkingOff, signal }) => {
    sent.push(!!thinkingOff);
    if (!thinkingOff) return Promise.reject(new ThinkingBudgetReached("over"));
    return new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  try {
    play(
      Array.from({ length: 5 }, () => narration("Ash walks home.")),
      [],
      reviewer,
    );
    const id = createSave();

    const log = await logOf(async () => {
      for (let at = 0; at < 5; at++) expect((await turn(id)).ok).toBe(true);
    }, "info");

    expect(sent).toEqual([false, true, false, true, false, true, true, false, true]);
    expect(log).toContain("Upkeep thinking asked again");
  } finally {
    Object.assign(UPKEEP_LIMIT, limit);
  }
});

test("an Upkeep that finishes its thinking starts the count of stopped ones again", async () => {
  const sent: boolean[] = [];
  let calls = 0;
  // Stopped at its budget twice, then finishes thinking, then is stopped twice more.
  const reviewer: TextProvider = async (_prompt, { thinkingOff }) => {
    sent.push(!!thinkingOff);
    if (!thinkingOff && ++calls !== 3) throw new ThinkingBudgetReached("over");
    return upkept();
  };
  play(
    Array.from({ length: 5 }, () => narration("Ash walks home.")),
    [],
    reviewer,
  );
  const id = createSave();

  for (let at = 0; at < 5; at++) expect((await turn(id)).ok).toBe(true);

  expect(sent.filter((off) => !off)).toHaveLength(5);
});

test("an Upkeep that writes the same person's line over and over is stopped, and the operations it finished are kept", async () => {
  const item = '{"op":"add_item","slot":"carrying","item":"a key"}';
  const line = '{"op":"set_known_npc_summary","name":"Sam","summary":"A ferryman."}';
  let stopped = false;
  // Repeats itself until stopped, as a looping model would until the time limit.
  const reviewer: TextProvider = async (_prompt, { onText, signal }) => {
    onText(`{"state_operations":[${item}`);
    while (!signal.aborted) {
      onText(`,${line}`);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    stopped = true;
    throw signal.reason;
  };
  play([narration("Ash walks home.")], [], reviewer);
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(stopped).toBe(true);
  expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
  expect(log).toContain("Upkeep stopped repeating");
  expect(log).not.toContain("State Upkeep skipped");
});

test("an Upkeep that gives two new people a line each, as an opening does, is not stopped", async () => {
  const lines = ["Sam", "Ida"].map((name) => ({ op: "set_known_npc_summary", name, summary: "A ferryman." }));
  const reviewer: TextProvider = async (_prompt, { onText }) => {
    const reply = upkept(...lines, { op: "add_item", slot: "carrying", item: "a key" }, ...lines);
    for (let at = 0; at < reply.length; at += 20) onText(reply.slice(at, at + 20));
    return reply;
  };
  play([narration("Ash walks home.")], [], reviewer);
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).inventory.carrying).toEqual(["a key"]);
  expect(log).not.toContain("Upkeep stopped repeating");
});

/** A reviewer whose first answer comes when the test gives it, unless it's stopped first, and whose later ones record nothing. */
function lateReviewer() {
  const prompts: Parameters<TextProvider>[0][] = [];
  const first = Promise.withResolvers<string>();
  const reviewer: TextProvider = (prompt, { signal }) => {
    prompts.push(prompt);
    if (prompts.length > 1) return Promise.resolve(upkept());
    return Promise.race([first.promise, new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))]);
  };
  return { reviewer, prompts, answer: first.resolve };
}
const journal = async (id: string) => (await fetch(new URL(`/saves/${id}/journal`, server.url))).json();
/** Plays with a Turn that waits only a moment for State Upkeep. */
async function hurriedTurns(run: () => Promise<void>) {
  const { ms } = UPKEEP_LIMIT;
  UPKEEP_LIMIT.ms = 20;
  try {
    return await logOf(run, "info");
  } finally {
    UPKEEP_LIMIT.ms = ms;
  }
}

test("State Upkeep that outlasts its Turn goes on once it is saved, and what it finds lands on that reply", async () => {
  const { reviewer, answer } = lateReviewer();
  play([narration("Ash walks home.", { op: "add_item", slot: "carrying", item: "a key" })], [], reviewer);
  const id = createSave();

  const log = await hurriedTurns(async () => {
    expect((await turn(id)).ok).toBe(true);
    expect(store().latestState(id)).toMatchObject({ scene: { location: "The library" }, inventory: { carrying: ["a key"] }, upkeepMissed: 1 });
    // Not called missed while it may still come.
    expect(await journal(id)).toMatchObject({ behind: false, catchingUp: true });

    answer(upkept({ op: "set_scene", location: "Ash's flat", visible_cast: [] }, { op: "add_known_fact", fact: "The flat is cold." }));
    while ((await journal(id)).catchingUp) await Bun.sleep(5);
  });

  expect(store().latestState(id)).toMatchObject({
    scene: { location: "Ash's flat" },
    inventory: { carrying: ["a key"] },
    pcKnown: { facts: ["The flat is cold."] },
    upkeepMissed: 0,
  });
  expect(await journal(id)).toMatchObject({ behind: false, facts: ["The flat is cold."] });
  expect(log).toContain("Late Upkeep kept");
});

test("the player's next move stops an Upkeep still running, and the next one catches up on its reply", async () => {
  const { reviewer, prompts } = lateReviewer();
  play([narration("Ash walks home."), narration("Ash sleeps.")], [], reviewer);
  const id = createSave();

  const log = await hurriedTurns(async () => {
    await turn(id, "I walk home.");
    await turn(id, "I sleep.");
  });

  expect(log).toContain("Late Upkeep stopped");
  expect(sentTo(prompts, 1).missed_replies).toEqual([{ player_move: "I walk home.", reply: "Ash walks home." }]);
  expect(store().latestState(id).upkeepMissed).toBe(0);
});

test("three Upkeeps in a row stopped by the player's next move have the next one asked for thinking off", async () => {
  const sent: boolean[] = [];
  const reviewer: TextProvider = (_prompt, { thinkingOff, signal }) => {
    sent.push(!!thinkingOff);
    if (thinkingOff) return Promise.resolve(upkept());
    return new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  play(
    Array.from({ length: 4 }, () => narration("Ash walks home.")),
    [],
    reviewer,
  );
  const id = createSave();

  await hurriedTurns(async () => {
    for (let at = 0; at < 4; at++) expect((await turn(id)).ok).toBe(true);
  });

  expect(sent).toEqual([false, false, false, true]);
});

test.each([
  ["the player changes the Journal", (id: string) => store().addEdit(id, { edit: "fact", old: null, new: "Ash is tired." })],
  [
    "the reply is reverted",
    (id: string) =>
      fetch(new URL(`/saves/${id}/messages/1/revert`, server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
  ],
])("an Upkeep still running changes nothing once %s", async (_what, change) => {
  const { reviewer, answer } = lateReviewer();
  play([narration("Ash walks home.")], [], reviewer);
  const id = createSave();

  await hurriedTurns(async () => {
    await turn(id);
    await change(id);
    const before = store().latestState(id);
    answer(upkept({ op: "set_scene", location: "Ash's flat", visible_cast: [] }));
    while ((await journal(id)).catchingUp) await Bun.sleep(5);
    expect(store().latestState(id)).toEqual(before);
  });
});

test("only whole operations are kept from a reply stopped part-way", () => {
  const written = '{"state_operations":[{"op":"add_item","slot":"carrying","item":"a key"},{"op":"set_known_npc_summary","name":"Sa';
  expect(completeOperations(written)?.state_operations).toEqual([{ op: "add_item", slot: "carrying", item: "a key" }]);
  expect(completeOperations('{"state_ope')).toBeUndefined();
  expect(
    completeOperations(`\`\`\`json
${written}`)?.state_operations,
  ).toHaveLength(1);
  // Each person's first line only, as the rest are the loop, and none of the thinking before the reply.
  const looped = `<think>{"state_operations":[{"op":"add_item","slot":"carrying","item":"a hat"}]}</think>{"state_operations":[${["A ferryman.", "A ferryman, tired.", "A ferryman, tired, old."].map((summary) => `{"op":"set_known_npc_summary","name":"Sam","summary":"${summary}"}`).join(",")},{"op":"add_`;
  expect(completeOperations(looped)?.state_operations).toEqual([{ op: "set_known_npc_summary", name: "Sam", summary: "A ferryman." }]);
});

test("a time-out lowers Review thinking only while it is above Low, and logs only a lowering", async () => {
  play([], []);
  const settings = settingsStore(join(folder.path, "settings.json"));
  settings.update({ reviewThinking: "medium" });

  const log = await logOf(async () => {
    reviewTimedOut("fix", settings);
    reviewTimedOut("fix", settings);
  }, "info");

  expect(log.match(/Review thinking lowered/g)).toHaveLength(1);
  expect(slowReviewer.steps).toBe(1);
});

test("reviews lowered after a time-out stay lowered, however quick the next are, as raising them again timed out again", async () => {
  settingsStore(join(folder.path, "settings.json")).update({ textThinking: "default" });
  reviewTimedOut("fix", settingsStore(join(folder.path, "settings.json")));
  play([narration("Ash walks home."), narration("Ash sits."), narration("Ash sleeps.")], [upkept(), upkept(), upkept()]);
  const id = createSave();

  const log = await logOf(async () => {
    for (let at = 0; at < 3; at++) expect((await turn(id)).ok).toBe(true);
  }, "info");

  expect(slowReviewer.steps).toBe(1);
  expect(log).not.toContain("Review thinking raised");
});

test("an operation of State Upkeep's that the state refuses is dropped, and the rest still apply", async () => {
  play(
    [narration("Ash walks home.")],
    [JSON.stringify({ put_down: ["a hat"], state_operations: [{ op: "set_scene", location: "Ash's flat", visible_cast: [] }] })],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).scene.location).toBe("Ash's flat");
  expect(log).toContain('"upkeepRefused":1');
});

test("State Upkeep doesn't move time in a Turn where the Narrator did, as it moved it a second time", async () => {
  const time = (days_passed: number, date: string, time_of_day: string) => ({ op: "set_story_time", days_passed, date, time_of_day });
  const { upkeep } = play(
    [narration("Ash wakes at dawn.", time(0, "1st of Thaw", "dusk")), narration("Ash wakes at dawn.", time(1, "2nd of Thaw", "dawn"))],
    [upkept(), upkept(time(4, "3rd of Thaw", "morning"), { op: "set_scene", location: "Ash's flat", visible_cast: [] })],
  );
  const id = createSave();
  await turn(id);

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).storyTime).toMatchObject({ day: 2, date: "2nd of Thaw", timeOfDay: "dawn" });
  expect(store().latestState(id).scene.location).toBe("Ash's flat");
  // Not even offered, so its wrong time can't creep into the facts it rewrites; one given anyway is dropped.
  expect(upkeep.prompts.map((prompt) => prompt[0]!.content.includes("set_story_time"))).toEqual([false, false]);
  expect(log).toContain('"operations":["set_scene"],"dropped":1');
});

test("talk takes the minutes its length does, whatever hours State Upkeep gives it, and a walk the hours it gives", async () => {
  const time = (hours_passed: number) => ({ days_passed: 0, hours_passed, date: "3rd of Thaw", time_of_day: "evening" });
  const talk = "Ash asks and Kit answers. ".repeat(40);
  const { upkeep } = play(
    [narration(talk), narration(talk), narration(talk)],
    [0, 0, 0.5].map((hours) => JSON.stringify({ ...JSON.parse(upkept()), story_time: time(hours) })),
  );
  const id = createSave();
  const clocks: number[] = [];

  for (let n = 0; n < 3; n++) {
    expect((await turn(id)).ok).toBe(true);
    clocks.push(store().latestState(id).storyTime!.hours!);
  }

  // 200 words, a minute.
  expect(clocks[1]! - clocks[0]!).toBeCloseTo(1 / 60);
  expect(clocks[2]! - clocks[1]!).toBeCloseTo(0.5);
  expect(upkeep.prompts[0]![0]!.content).toContain("0 for talk and small deeds");
});

test("State Upkeep keeps the Journal, never twice, and no more than it may", async () => {
  play(
    [narration("Rain falls."), narration("Kit shows Ash four round bruises on the drowned man's neck and says the sexton locked the crypt.")],
    [
      upkept(),
      upkept(
        { op: "add_known_fact", fact: "The drowned man has four round bruises on his neck." },
        { op: "add_known_fact", fact: "Four round bruises mark the neck of the drowned man." },
        { op: "add_known_fact", fact: "The sexton locked the crypt." },
        { op: "add_known_fact", fact: "Kit shows the bruises." },
        { op: "add_loose_end", loose_end: "Why the sexton locked the crypt." },
        { op: "add_loose_end", loose_end: "Who left the bruises on the drowned man." },
      ),
    ],
  );
  const id = createSave();
  // Never the story's first reply, which may add twice as many.
  expect((await turn(id)).ok).toBe(true);

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).pcKnown.facts).toEqual(["The drowned man has four round bruises on his neck.", "The sexton locked the crypt."]);
  expect(store().latestState(id).looseEnds).toEqual(["Why the sexton locked the crypt."]);
  expect(log).toContain("Upkeep's Journal entries dropped {");
  expect(log).toContain('"secret":0,"repeated":1,"overMost":2');
});

test("an Upkeep note carries nothing only someone's secret knowledge holds, though its other words are in the reply", () => {
  const state = { ...openingState, npcKnows: { Vicar: ["He ordered smuggling through the harbour."] } };
  const secret = { op: "add_known_fact" as const, fact: "The vicar ordered smuggling through the harbour." };
  const told = "The vicar's housekeeper pours tea above the harbour.";
  expect(groundedNotes([secret], state, told)).toEqual([]);
  // Once the player has read of it, it is no secret.
  expect(groundedNotes([secret], state, `${told} They spoke of smuggling he ordered.`)).toEqual([secret]);
});

test("a known fact may be reworded in the words it already has, and one refused takes the place of nothing", () => {
  const fact = "Bram is behind the smuggling.";
  const state = { ...openingState, npcKnows: { Bram: ["Ash knows of his smuggling, and the oilskin."] }, pcKnown: { ...openingState.pcKnown, facts: [fact] } };
  const update = (replacement: string) => ({ op: "update_known_fact" as const, fact, replacement });
  const moved = update("Bram is behind the smuggling and left for the quay.");
  expect(groundedNotes([moved], state, "Bram runs contraband to the quay.")).toEqual([moved]);
  // One the Journal doesn't hold would be added, so its words are no one's yet.
  expect(groundedNotes([moved], { ...state, pcKnown: { ...state.pcKnown, facts: [] } }, "Bram runs contraband to the quay.")).toEqual([]);
  const note = { op: "add_known_fact" as const, fact: "Bram carried something heavy toward the quay." };
  const secret = update("Bram carried the oilskin, something heavy, toward the quay.");
  expect(groundedNotes([secret, note], state, "Bram carries something heavy to the quay.")).toEqual([note]);
});

test("a fact that names someone or somewhere the one held doesn't is no repeat of it, but one adding only the PC's name or a title is", () => {
  const held = "The altered working sheet came down to the day room from the archive already struck.";
  const state = { ...openingState, npcs: [{ name: "Bram Hale", appearance: "" }], pcKnown: { ...openingState.pcKnown, facts: [held] } };
  const kept = (fact: string) => groundedNotes([{ op: "add_known_fact" as const, fact }], state, fact, false, "Ash Vell").length === 1;
  expect(kept("Mr Pell brought the altered working sheet down to the day room already struck.")).toBe(true);
  expect(kept("The altered working sheet came down to the day room from Port Sable already struck.")).toBe(true);
  expect(kept("Mr. Crane brought the altered working sheet down to the day room already struck.")).toBe(true);
  // Someone met, by a name that opens the sentence.
  expect(kept("Bram brought the altered working sheet down to the day room already struck.")).toBe(true);
  expect(kept("The altered working sheet that Ash saw came down to the day room already struck.")).toBe(false);
  expect(kept("Already struck, the altered working sheet came to the day room from the Archive.")).toBe(false);
  expect(kept("The altered working sheet came down to the day room on Tuesday already struck.")).toBe(false);
  expect(kept('The porter said, "Yes, the altered working sheet came down to the day room already struck."')).toBe(false);
  // A fuller name for someone the one held names.
  const byBram = { ...state, pcKnown: { ...state.pcKnown, facts: ["Bram brought the altered working sheet down already struck."] } };
  const fuller = "Bram Hale brought the altered working sheet down already struck.";
  expect(groundedNotes([{ op: "add_known_fact" as const, fact: fuller }], byBram, fuller)).toEqual([]);
  expect(kept("The altered working sheet came to the day room, the Captain says, already struck.")).toBe(false);
});

test("an Upkeep note that takes the place of a fact the same reply removes is no repeat of it", () => {
  const was = "The stolen ledger lies hidden inside the vicar's study desk.";
  const now = "The stolen ledger lies hidden inside the vicar's study chimney.";
  const state = { ...openingState, pcKnown: { ...openingState.pcKnown, facts: [was] } };
  const operations = [
    { op: "remove_known_fact" as const, fact: was },
    { op: "add_known_fact" as const, fact: now },
  ];
  expect(groundedNotes(operations, state, "She finds the stolen ledger hidden in the study chimney.")).toEqual(operations);
  expect(groundedNotes([operations[1]!], state, "She finds the stolen ledger hidden in the study chimney.")).toEqual([]);
});

test("State Upkeep is sent the Loose Ends and resolves one the reply settled, as long stories kept a dozen stale", async () => {
  const { upkeep } = play([narration("Ash finds the key under the mat.")], [upkept({ op: "resolve_loose_end", loose_end: "Find the key to the boathouse" })]);
  const id = store().create({ worldBrief: "A drowned city", pc: { name: "Ash" }, opening: { looseEnds: ["Find the key to the boathouse"] } });

  expect((await turn(id)).ok).toBe(true);

  expect(JSON.parse(upkeep.prompts[0]!.at(-1)!.content).state.loose_ends).toEqual(["Find the key to the boathouse"]);
  expect(upkeep.prompts[0]![0]!.content).toContain("resolve_loose_end");
  expect(store().latestState(id).looseEnds).toEqual([]);
});

test("State Upkeep is sent what only those in view or named in the replies know, as everyone's crowded its prompt", async () => {
  const { upkeep } = play(
    [
      narration(
        "Ash tells Kit the key is under the mat.",
        { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
        { op: "npc_learns", name: "Kit", fact: "Ash came home wet." },
        { op: "add_npc", name: "Orin", appearance: "an old ferryman" },
        { op: "npc_learns", name: "Orin", fact: "Ash owes him a fare." },
      ),
    ],
    [upkept()],
  );
  const id = createSave();

  expect((await turn(id)).ok).toBe(true);

  expect(JSON.parse(upkeep.prompts[0]!.at(-1)!.content).state.npc_knows).toEqual({ Kit: ["Ash came home wet."] });
});

test("State Upkeep records what someone learned that the Narrator missed, held to the checks a Turn's is, as NPCs never learned anything", async () => {
  const { upkeep } = play(
    [
      narration(
        "Ash tells Kit the key is under the mat.",
        { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
        { op: "npc_learns", name: "Kit", fact: "Ash came home wet." },
      ),
    ],
    [upkept({ op: "npc_learns", name: "Kit", fact: "Ash told him the key is under the mat." }, { op: "npc_learns", name: "Orin", fact: "Orin heard it too." })],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  // Sent what they know already, so it isn't given twice.
  expect(JSON.parse(upkeep.prompts[0]!.at(-1)!.content).state.npc_knows).toEqual({ Kit: ["Ash came home wet."] });
  expect(upkeep.prompts[0]![0]!.content).toContain("npc_learns");
  // Someone the state doesn't hold is refused, as a Turn's would be.
  expect(store().latestState(id).npcKnows).toEqual({ Kit: ["Ash came home wet.", "Ash told him the key is under the mat."] });
  expect(log).toContain('"learned":2');
  expect(log).toContain('"upkeepRefused":1');
  expect(log).not.toContain("under the mat");
});

test("State Upkeep doesn't record again in other words what the Narrator's own npc_learns gave, nor what someone doesn't know", async () => {
  play(
    [
      narration(
        "Ash tells Kit the brass key lies under the doormat.",
        { op: "add_npc", name: "Kit", appearance: "a boy in a cap" },
        { op: "npc_learns", name: "Kit", fact: "Ash told Kit the brass key lies hidden under the doormat outside." },
      ),
    ],
    [
      upkept(
        { op: "npc_learns", name: "Kit", fact: "Ash told him that the brass key is hidden under the doormat." },
        { op: "npc_learns", name: "Kit", fact: "Kit does not know who lit the lamp." },
        { op: "npc_learns", name: "Kit", fact: "Kit saw the lamp burning in the boathouse, but does not know who lit it" },
      ),
    ],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).npcKnows).toEqual({
    Kit: ["Ash told Kit the brass key lies hidden under the doormat outside.", "Kit saw the lamp burning in the boathouse."],
  });
  expect(log).toContain("Upkeep's repeats of what someone learned dropped");
  expect(log).toContain('"count":1');
});

test("State Upkeep gives every reply's time in a Turn where the Narrator moved none, and only an operation is lost without it", async () => {
  const time = { days_passed: 0, hours_passed: 3, date: "1st of Thaw", time_of_day: "night" };
  const { upkeep } = play(
    [
      narration("Ash waits until dark."),
      narration("Ash sleeps.", { op: "set_story_time", ...time, hours_passed: 8, time_of_day: "dawn" }),
      narration("Ash eats."),
    ],
    [JSON.stringify({ state_operations: [], story_time: time }), upkept(), upkept({ op: "add_item", slot: "carrying", item: "a key" })],
  );
  const id = createSave();

  expect((await turn(id)).ok).toBe(true);
  // Named as the reply shows it, as on DeepSeek the clock sat at early afternoon through 30 rounds while the light went amber.
  expect(upkeep.prompts[0]![0]!.content).toContain("showing the light, a meal or the hour moved on");
  // As a PC whose form listed no outfit wore nothing in the state, so undressing changed nothing and their portrait never updated.
  expect(upkeep.prompts[0]![0]!.content).toContain("When the inventory lists nothing the PC wears while they have clothes on, add what they have on");
  expect(JSON.stringify(upkeep.schemas[0])).toContain('"required":["state_operations","put_down","story_time","recent_summary"]');
  expect(store().latestState(id).storyTime).toMatchObject({ day: 1, date: "1st of Thaw", timeOfDay: "night" });

  // Not asked of a Turn whose Narrator moved time, which Upkeep would move again.
  expect((await turn(id)).ok).toBe(true);
  expect(JSON.stringify(upkeep.schemas[1])).not.toContain("story_time");
  // Told when the reply began, as it crossed into a new day, so what happened in the night isn't dated by the morning.
  expect(store().latestState(id).storyTime).toMatchObject({ day: 2 });
  expect(JSON.parse(upkeep.prompts[1]![1]!.content).state.story_time_when_reply_began).toMatchObject({ day: 1, timeOfDay: "night" });
  expect(upkeep.prompts[0]![1]!.content).not.toContain("story_time_when_reply_began");

  // A reply without it keeps its operations.
  expect((await turn(id)).ok).toBe(true);
  expect(store().latestState(id).inventory.carrying).toContain("a key");
});

test("State Upkeep's recent summary becomes the Journal's, carrying on the last, and a blank one keeps the last", async () => {
  const summed = (recent_summary: string) => JSON.stringify({ state_operations: [], recent_summary });
  const { upkeep } = play([narration("Ash reaches the docks."), narration("Ash waits.")], [summed("Ash reached the docks."), summed(" ")]);
  const id = createSave();
  const journal = async () => (await fetch(new URL(`/saves/${id}/journal`, server.url)).then((r) => r.json())) as { recentSummary: string };

  expect((await turn(id)).ok).toBe(true);
  expect((await journal()).recentSummary).toBe("Ash reached the docks.");
  expect((await turn(id)).ok).toBe(true);

  expect((await journal()).recentSummary).toBe("Ash reached the docks.");
  // Sent the last, as it sees only two replies, and told to carry it on.
  expect(JSON.parse(upkeep.prompts[1]!.at(-1)!.content).state.recent_summary).toBe("Ash reached the docks.");
  expect(JSON.stringify(upkeep.schemas[1])).toContain("recent_summary carried on");
});

test("an operation State Upkeep may not give, or a broken one, is dropped and the rest kept, with no second call", async () => {
  const { upkeep } = play(
    [narration("Ash walks home.")],
    [
      upkept(
        { op: "add_plot_thread", thread: "The tide rises." },
        { op: "set_scene", location: "x", visible_cast: [] },
        { op: "remove_item", item: "" },
        { op: "add_item", slot: "carrying", item: "x" },
        { op: "add_item", slot: "carrying", item: "a key" },
      ),
    ],
  );
  const id = createSave();

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  const state = store().latestState(id);
  expect(state.plotThreads).toEqual([]);
  // A place name with no word in it would show as the Journal's location.
  expect(state.scene.location).toBe("The library");
  expect(state.inventory.carrying).toEqual(["a key"]);
  expect(upkeep.prompts.length).toBe(1);
  expect(log).toContain('"operations":["add_item"],"dropped":4');
});

test("State Upkeep never changes a Plot Thread, which is World Moves On's", async () => {
  play(
    [narration("Ash finds the thief at the dock and the thief confesses.")],
    [
      upkept(
        { op: "update_plot_thread", thread: "A thief steals from the library.", now: "The exposed thief flees by boat.", truth: null },
        { op: "resolve_plot_thread", thread: "The tide rises." },
      ),
    ],
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The dock", visibleCast: [] },
      summary: "",
      plotThreads: ["A thief steals from the library.", "The tide rises."],
    },
  });

  const log = await logOf(async () => expect((await turn(id)).ok).toBe(true), "info");

  expect(store().latestState(id).plotThreads).toEqual(["A thief steals from the library.", "The tide rises."]);
  expect(store().latestState(id).threadsNow).toEqual({});
  expect(log).toContain('"operations":[],"dropped":2');
  expect(log).not.toContain("thief");
});

test("State Upkeep is sent the reply before, so a description two replies agree is out of date can be brought up to date", async () => {
  const { upkeep } = play([narration("Ash walks home in the rain."), narration("Ash shakes the rain off.")], [upkept(), upkept()]);
  const id = createSave();
  await turn(id);

  await turn(id, "I shake off the rain.");

  expect(JSON.parse(upkeep.prompts[1]!.at(-1)!.content).previous_reply).toBe("Ash walks home in the rain.");
});

test("an Edit that adds to the response gives State Upkeep only the added words, after the response, so it records nothing twice", async () => {
  const GIVEN = "Ash hands the key to Owen.";
  const { upkeep } = play([narration(GIVEN), narration(`${GIVEN}\n\nA gull cries.`)], [upkept(), upkept()]);
  const id = createSave();
  expect((await turn(id)).ok).toBe(true);

  const edited = await fetch(new URL(`/saves/${id}/messages/2/edit`, server.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: `${GIVEN}\n\nA gull cries.` }),
  });

  expect(edited.ok).toBe(true);
  expect(JSON.parse(upkeep.prompts[1]!.at(-1)!.content)).toMatchObject({ previous_reply: GIVEN, reply: "A gull cries." });
});

test("State Upkeep is told who the PC knows, what people know without their parts of the threads, and the looks of those near", async () => {
  const { upkeep } = play([narration("Mara waves from the quay.")], [upkept({ op: "set_known_npc_summary", name: "Mara", summary: "The ferry's pilot." })]);
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash", physicalTraits: "A tall woman with red hair." },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: ["Mara"] },
      summary: "",
      npcs: [
        { name: "Mara", appearance: "a pilot" },
        { name: "Tobin", appearance: "a clerk" },
      ],
      pcKnown: { facts: [], npcs: ["Mara"], summaries: {} },
      npcKnows: { Mara: ["She held the harbourmaster under.", "Ash waved to her."] },
      npcParts: { Mara: ["She held the harbourmaster under."] },
    },
  });

  expect((await turn(id)).ok).toBe(true);

  const { state } = JSON.parse(upkeep.prompts[0]![1]!.content);
  expect(state.npc_knows).toEqual({ Mara: ["Ash waved to her."] });
  expect(state.known_people).toEqual({ Mara: "" });
  expect(state.pc_appearance).toBe("A tall woman with red hair.");
  // Looks only for those the replies could show changing (ticket 131).
  expect(state.npcs).toEqual([{ name: "Mara", appearance: "a pilot" }, { name: "Tobin" }]);
  expect(store().latestState(id).pcKnown.summaries).toEqual({ Mara: "The ferry's pilot." });
});

test("Upkeep's line for someone under a shorter name is kept under their name in the state", async () => {
  play([narration("Mara waves from the quay.")], [upkept({ op: "set_known_npc_summary", name: "Mara", summary: "The ferry's pilot." })]);
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash", physicalTraits: "A tall woman with red hair." },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: ["Mara Vell"] },
      summary: "",
      npcs: [{ name: "Mara Vell", appearance: "a pilot" }],
      pcKnown: { facts: [], npcs: ["Mara Vell"], summaries: {} },
    },
  });

  expect((await turn(id)).ok).toBe(true);

  expect(store().latestState(id).pcKnown.summaries).toEqual({ "Mara Vell": "The ferry's pilot." });
});

test("a person's line never holds what only someone's knowledge does, nor replaces the player's own, and one is asked for those without", async () => {
  const summary = (name: string, text: string) => ({ op: "set_known_npc_summary", name, summary: text });
  const { upkeep } = play(
    // The edit's own settling fails, which the Turn plays on past.
    [narration("Mara waves from the quay."), new Error("down"), narration("Mara smiles."), narration("Mara nods.")],
    [
      upkept(summary("Mara", "The pilot who buried the ledger."), summary("Tobin", "A clerk."), summary("constructor", "Nobody.")),
      upkept(summary("Mara", "A smuggler.")),
      upkept(summary("Mara", "A smuggler.")),
    ],
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: ["Mara"] },
      summary: "It began.",
      npcs: [
        { name: "Mara", appearance: "a pilot" },
        { name: "Tobin", appearance: "a clerk" },
      ],
      pcKnown: { facts: [], npcs: ["Mara", "Tobin"], summaries: {} },
      npcKnows: { Mara: ["Mara buried the ledger under the cistern."] },
    },
  });

  expect((await turn(id)).ok).toBe(true);
  expect(JSON.parse(upkeep.prompts[0]![1]!.content).state.known_people).toEqual({ Mara: "", Tobin: "" });
  expect(store().latestState(id).pcKnown.summaries).toEqual({ Tobin: "A clerk." });

  store().addEdit(id, { edit: "npcSummary", name: "Mara", text: "My sister-in-law, whom I trust." });
  // Nor a Turn later.
  for (let played = 0; played < 2; played++) {
    expect((await turn(id)).ok).toBe(true);
    expect(store().latestState(id).pcKnown.summaries!.Mara).toBe("My sister-in-law, whom I trust.");
  }
});

test("the player's line on a person outlives the reply that gives them their full name", async () => {
  const summary = (name: string) => ({ op: "set_known_npc_summary", name, summary: "A smuggler." });
  play(
    [narration("Mara waves."), new Error("down"), narration("Mara Vell, as she is called, smiles.", { op: "merge_npc", name: "Mara", into: "Mara Vell" })],
    [upkept(), upkept(summary("Mara Vell"))],
  );
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The quay", visibleCast: ["Mara"] },
      summary: "",
      npcs: [{ name: "Mara", appearance: "a pilot" }],
      pcKnown: { facts: [], npcs: ["Mara"], summaries: {} },
    },
  });
  expect((await turn(id)).ok).toBe(true);
  store().addEdit(id, { edit: "npcSummary", name: "Mara", text: "My sister-in-law, whom I trust." });

  expect((await turn(id)).ok).toBe(true);

  expect(store().latestState(id).pcKnown.summaries).toEqual({ "Mara Vell": "My sister-in-law, whom I trust." });
});

test("a thing set aside that the move keeps comes back in its own words and slot, though Upkeep gave no add_item", async () => {
  play([narration("Ash slips the wrapper into her sleeve and goes out.")], [upkept({ op: "set_scene", location: "The library", visible_cast: [] })]);
  const wrapper = { item: "sealed wrapper", slot: "carrying" as const, place: "The library" };
  const id = store().create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: { inventory: { wearing: ["a coat"], carrying: [], setAside: [wrapper] }, scene: { location: "The library", visibleCast: [] } },
  });

  const log = await logOf(async () => expect((await turn(id, "I keep the wrapper in my sleeve and go out.")).ok).toBe(true), "info");

  expect(store().latestState(id).inventory).toEqual({ wearing: ["a coat"], carrying: ["sealed wrapper"], setAside: [] });
  expect(log).toContain('"takenBack":1');
});

const behind = async (id: string) => (await (await fetch(new URL(`/saves/${id}/journal`, server.url))).json()).behind;
const sentTo = (prompts: { content: string }[][], at: number) => JSON.parse(prompts[at]!.at(-1)!.content);

test("replies State Upkeep missed are sent to the next one, with their moves, and the Journal is behind until it catches up", async () => {
  const facts = ["The bell tower is locked.", "Owen keeps bees.", "Rain is due by dusk.", "The ferry leaves at noon."];
  const { upkeep } = play(
    [
      narration("Ash walks home."),
      narration("Owen shows Ash his bees."),
      narration("Ash sits by the fire."),
      narration("Ash hears rain."),
      narration("Ash sleeps."),
    ],
    [upkept(), new Error("down"), new Error("down"), upkept(...facts.map((fact) => ({ op: "add_known_fact", fact }))), upkept()],
  );
  const id = createSave();
  await turn(id, "I walk home.");
  expect(await behind(id)).toBe(false);
  await turn(id, "I visit Owen.");
  expect(await behind(id)).toBe(true);
  await turn(id, "I sit by the fire.");
  expect(store().latestState(id).upkeepMissed).toBe(2);
  await turn(id, "I listen.");

  expect(upkeep.prompts[3]![0]!.content).toContain("missed_replies");
  expect(sentTo(upkeep.prompts, 3)).toMatchObject({
    previous_reply: "Ash walks home.",
    missed_replies: [
      { player_move: "I visit Owen.", reply: "Owen shows Ash his bees." },
      { player_move: "I sit by the fire.", reply: "Ash sits by the fire." },
    ],
    reply: "Ash hears rain.",
  });
  // Twice the most one reply may add.
  expect(store().latestState(id).pcKnown.facts).toEqual(facts);
  expect(await behind(id)).toBe(false);

  await turn(id, "I sleep.");
  expect(upkeep.prompts[4]![0]!.content).not.toContain("missed_replies");
  expect(sentTo(upkeep.prompts, 4)).toMatchObject({ previous_reply: "Ash hears rain." });
});

test("a missed reply regenerated isn't sent as missed, and words an Edit adds to one bring it along", async () => {
  const { upkeep } = play(
    [narration("Ash walks home."), narration("Ash runs home."), narration("Ash runs home. A gull cries.")],
    [new Error("down"), new Error("down"), upkept()],
  );
  const id = createSave();
  await turn(id, "I go home.");
  const post = (path: string, body: object) =>
    fetch(new URL(`/saves/${id}/messages/${path}`, server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  expect((await post("2/regenerate", {})).ok).toBe(true);
  expect(sentTo(upkeep.prompts, 1).missed_replies).toBeUndefined();
  expect(store().latestState(id).upkeepMissed).toBe(1);

  const latest = store().messages(id).at(-1)!;
  expect((await post(`${latest.id}/edit`, { text: `${latest.text}\n\nA gull cries.` })).ok).toBe(true);
  expect(sentTo(upkeep.prompts, 2)).toMatchObject({ missed_replies: [{ player_move: "I go home.", reply: "Ash runs home." }], reply: "A gull cries." });
  expect(await behind(id)).toBe(false);
});
