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

test("the rules every story needs are built in, the fixed ones in the cached start, so Model Instructions can stay short", async () => {
  play(summed("Ash reached the docks."));
  const id = await app.createSave();

  await playTurn(id);

  const start = prompts.at(-1)![0]!.content;
  // Fixed rules go in the cached start, as last they were paid uncached every Turn (ticket 148).
  for (const rule of [
    "The player alone decides what the PC says, chooses and does",
    "What the player says the PC thinks stays unspoken",
    "Invent new people, places, events and details freely, never against the Lore Entries and the state",
    "Anything the PC did, said or was told earlier",
    "People know only what they have seen, heard or been told themselves",
    "Anything left unfinished",
    "Their goals and limits are their own",
    "Write natural, grounded prose",
    "told in order with strong verbs",
    "Never use em-dashes",
    "never against something nobody supposed",
    "Give each person their own voice",
    "breaks world_rules is None",
  ]) {
    expect(start).toContain(rule);
    expect(lastSystem()).not.toContain(rule);
  }
  expect(start).not.toContain("Invent freely");

  // The pace stays last, as mid-prompt it was ignored, and the reminder that older replies are shortened comes after them.
  for (const rule of [
    "with nothing after it",
    "Hours pass for the PC only when the player says so",
    "Carry a routine step the player gave",
    "The older replies above are shortened",
  ]) {
    expect(lastSystem()).toContain(rule);
    expect(start).not.toContain(rule);
  }
  expect(start).toContain("Where a now would show, it shows in passing");

  // The pace of a reply, then what's true right now, are the last things the Narrator reads before the player's words.
  expect(lastSystem()).toMatch(/from looks_in_view below\.\nRight now, from the current state: \{"inventory":.*"scene":.*"looks_in_view":.*"storyTime":.*\}$/);
  expect(lastSystem()).not.toMatch(/Current state[^\n]*"inventory"/);
  expect(lastSystem()).toContain("never over 350");
  expect(prompts.at(-1)!.at(-1)!.role).toBe("user");

  // A reply is held to one thing for the PC to answer, in numbers the Narrator can count.
  expect(lastSystem()).toContain("with a few spoken lines where people are talking, no one's more than three, and none where the moment is a quiet one.");
  expect(lastSystem()).toContain("holding at most one thing for them to answer");

  // No one echoes the PC, re-argues a case the PC turned down, or ends most replies on a choice of two.
  expect(start).toContain("Never repeat the player's words back, in the narration or in anyone's answer");
  // Nor a line the replies above already gave, word for word, as a confession was told again to a newcomer as it was.
  expect(start).toContain("don't reuse the images, gestures or lines of earlier replies");
  expect(start).toContain("let rest what the PC has answered, refused, put off or ended, until something new gives them reason");
  expect(start).toContain("seldom a question");
  const whole = prompts
    .at(-1)!
    .map(({ content }) => content)
    .join("\n");
  expect(whole).toContain("[Voice in the light] for someone not yet named");
  expect(whole).toContain("with its colours and materials, and name each garment by its period form");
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

  // The npcs go in the segment, added by the Turn that first had them.
  const prompt = prompts
    .at(-1)!
    .map(({ content }) => content)
    .join(" ");
  expect(prompt).toContain('npcs: [{"name":"Hesper"},{"name":"Orrin"},{"name":"Wynn","appearance":"a red sash"}]');
  expect(prompt.split("a coat of gull feathers")).toHaveLength(2);
});

test("a reply that still sends the retired set_summary or the old summary field is kept without them", async () => {
  play(JSON.stringify({ check: null, narration: "Rain.", state_operations: [{ op: "set_summary", summary: "An older idea." }], summary: "It rained." }));
  const id = await app.createSave();

  expect((await playTurn(id)).status).toBe(201);

  expect(await summaryOf(id)).toBe("");
  expect(prompts).toHaveLength(1);
});
