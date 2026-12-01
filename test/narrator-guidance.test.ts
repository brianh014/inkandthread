import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { saveStore } from "../src/save-store";
import { narration, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let app: ReturnType<typeof startApp>;
let prompts: ReturnType<typeof scriptedTextProvider>["prompts"];

const play = (...replies: string[]) => {
  const provider = scriptedTextProvider(...replies);
  prompts = provider.prompts;
  app = startApp(join(folder.path, "Saves"), provider.textProvider);
};

beforeEach(() => {
  folder = tempFolder();
});

afterEach(async () => {
  await app.stop();
  folder.remove();
});

const summed = (summary: unknown, ...state_operations: object[]) =>
  JSON.stringify({ check: null, narration: "Rain.", state_operations, summary, scene_changed: false, visual_description: "" });

const summaryOf = async (id: string) => ((await app.get(`/saves/${id}/journal`).then((r) => r.json())) as { summary: string }).summary;
const playTurn = (id: string) => app.post(`/saves/${id}/turns`, { input: "I wait." });
const lastSystem = () => prompts.at(-1)!.findLast(({ role }) => role === "system")!.content as string;

test("each finished Turn's recent_summary becomes the Journal's recent summary, and a blank one keeps the last", async () => {
  const recent = (text: string | null) => JSON.stringify({ check: null, narration: "Rain.", state_operations: [], recent_summary: text });
  play(recent("Ash reached the docks."), recent(null));
  const id = await app.createSave();
  const journal = async () => (await app.get(`/saves/${id}/journal`).then((r) => r.json())) as { summary: string; recentSummary: string };

  await playTurn(id);
  expect(await journal()).toMatchObject({ recentSummary: "Ash reached the docks." });
  await playTurn(id);

  expect((await journal()).recentSummary).toBe("Ash reached the docks.");
  expect(lastSystem()).not.toContain("recentSummary");
});

test("the last word before the player's action keeps the PC's choices theirs and their thoughts private", async () => {
  play(narration("Rain."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toContain("The player alone decides what the PC says, chooses and does");
  expect(lastSystem()).toContain('such as a line ending in "I think", stays unspoken');
});

test("Plot Threads come forward at the Narrator's choice of a pause, by a rule in the cached start, never by the clock, and are sent late", async () => {
  play(...Array(9).fill(narration("Rain.")));
  const id = await app.createSave();
  const saves = saveStore(join(folder.path, "Saves"));
  saves.commitTurn(id, saves.latestMessageId(id), "I look around.", "Rain falls.", undefined, (state) => ({ ...state, plotThreads: ["THREAD-ONE"] }));

  for (let turn = 0; turn < 9; turn++) await playTurn(id);

  expect(prompts.at(-1)![0]!.content).toContain("At a natural pause in the story");
  // By its label, never its truth, after the Messages, as a changed thread above them uncached them all.
  expect(lastSystem()).toContain('Plot Threads: [{"thread":"1"');
  expect(prompts.at(-1)![0]!.content).not.toContain('"thread":"1"');
  expect(JSON.stringify(prompts.at(-1))).not.toContain("THREAD-ONE");
});

test("the Narrator may invent the present but not the PC's past, and that rule leaves the cached start alone", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toContain("Invent new people, places, events and details freely in the present");
  expect(lastSystem()).toContain("anything the PC did, said or was told earlier");
  expect(prompts.at(-1)![0]!.content).not.toContain("Invent freely");
});

test("the Narrator stops when someone waits on the PC, and that rule leaves the cached start alone", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toContain("with nothing after it: no answer for the PC");
  expect(lastSystem()).toContain("Hours pass for the PC only when the player says so");
  expect(prompts.at(-1)![0]!.content).not.toContain("with nothing after it: no answer for the PC");
});

test("the rules every story needs are built in, near the reply, so Model Instructions can stay short", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  for (const rule of [
    "People know only what they have seen, heard or been told themselves",
    "Carry on from the last reply",
    "Their goals and limits are their own and can conflict with the PC's",
    "Avoid melodrama, cliché and overused metaphors",
    "rather than participle phrases",
    "Never use em-dashes",
    "carry a routine step the player gave",
    "in narration and speech alike, never against something nobody in the scene supposed",
  ]) {
    expect(lastSystem()).toContain(rule);
    expect(prompts.at(-1)![0]!.content).not.toContain(rule);
  }
  expect(prompts.at(-1)![0]!.content).toContain("Where the PC is somewhere a Plot Thread's now would show, it shows in passing");
  // As a PC whose form listed no outfit wore nothing in the state, so undressing changed nothing and their portrait never updated.
  expect(prompts.at(-1)![0]!.content).toContain("When the inventory lists nothing the PC wears while they have clothes on, add what they have on");
});

test("the pace of a reply, then what's true right now, are the last things the Narrator reads before the player's words", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toMatch(/from looks_in_view below\.\nRight now, from the current state: \{"inventory":.*"scene":.*"looks_in_view":.*"storyTime":.*\}$/);
  expect(lastSystem()).not.toMatch(/Current state[^\n]*"inventory"/);
  expect(lastSystem()).toContain("never over 350");
  expect(prompts.at(-1)!.at(-1)!.role).toBe("user");
});

// As looks read far back with everyone's went unshown: someone strikingly dressed was never mentioned.
test("the looks of everyone in view come last, beside the line to show how someone first seen looks", async () => {
  play(
    summed(
      "Ash met Hesper.",
      { op: "add_npc", name: "Hesper", appearance: "a woman in her forties wearing a coat of gull feathers" },
      { op: "set_scene", location: "The docks", visible_cast: ["Hesper"] },
    ),
    summed("Ash waited."),
  );
  const id = await app.createSave();
  await playTurn(id);

  await playTurn(id);

  expect(lastSystem()).toContain('"looks_in_view":{"Hesper":"a woman in her forties wearing a coat of gull feathers"}');
  expect(lastSystem()).toContain("When the PC first sees someone, show how they look, from looks_in_view below.");
});

// As everyone's looks went into every prompt, three times over for those in view (ticket 131).
test("the state gives looks only to those named near the scene, and those in view have theirs once, in looks_in_view", async () => {
  play(
    summed(
      "Ash met Hesper.",
      { op: "add_npc", name: "Hesper", appearance: "a coat of gull feathers" },
      { op: "add_npc", name: "Orrin", appearance: "a tin crown" },
      { op: "add_npc", name: "Wynn", appearance: "a red sash" },
      { op: "set_scene", location: "The docks", visible_cast: ["Hesper"] },
    ),
    summed("Ash waited."),
  );
  const id = await app.createSave();
  await playTurn(id);

  await app.post(`/saves/${id}/turns`, { input: "I ask after Wynn." });

  expect(lastSystem()).toContain('{"name":"Hesper"},{"name":"Orrin"},{"name":"Wynn","appearance":"a red sash"}');
  expect(lastSystem().split("a coat of gull feathers")).toHaveLength(2);
});

test("a reply is held to one thing for the PC to answer, in numbers the Narrator can count", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toContain("with a few spoken lines, no one's more than three.");
  expect(lastSystem()).toContain("at most one thing for the PC to answer");
});

test("no one echoes the PC, re-argues a case the PC turned down, or ends most replies on a choice of two", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  expect(lastSystem()).toContain("Never repeat the player's words back, in the narration, as the PC's line or in anyone's answer");
  // Nor a line the replies above already gave, word for word, as a confession was told again to a newcomer as it was.
  expect(lastSystem()).toContain("Don't reuse the images, gestures, questions or lines of the replies above");
  expect(lastSystem()).toContain("let rest what the PC has answered, refused, put off or ended, until something new gives them reason");
  expect(lastSystem()).toContain("most replies end on something other than a question or a choice between two things");
  expect(
    prompts
      .at(-1)!
      .map(({ content }) => content)
      .join("\n"),
  ).toContain("[Voice in the light] for someone not yet named");
  expect(
    prompts
      .at(-1)!
      .map(({ content }) => content)
      .join("\n"),
  ).toContain("with its colours and materials, and name each garment by its period form");
});

test("a reply that still sends the retired set_summary or the old summary field is kept without them", async () => {
  play(JSON.stringify({ check: null, narration: "Rain.", state_operations: [{ op: "set_summary", summary: "An older idea." }], summary: "It rained." }));
  const id = await app.createSave();

  expect((await playTurn(id)).status).toBe(201);

  expect(await summaryOf(id)).toBe("");
  expect(prompts).toHaveLength(1);
});
