import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { saveStore } from "../src/save-store";
import { forThePc, type TextProvider } from "../src/turn-engine";
import { logOf, narration, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp> | undefined;

const CHOICES = ["I wade on.", "I call for help.", "I climb the wall."];
/** The reply of the call that writes the Choices, apart from the Narrator's reply. */
const chosen = (choices: unknown = CHOICES) => JSON.stringify({ choices });

const play = (...replies: (string | Error)[]) => {
  const script = scriptedTextProvider(...replies);
  // With Choices written, as the app writes them every Turn.
  app = startApp(savesDir, script.textProvider, undefined, undefined, undefined, undefined, undefined, undefined, true);
  return { app, ...script };
};

/** A Save with one Turn played. */
async function choosing(...replies: (string | Error)[]) {
  const script = play(narration("The tide rises."), chosen(), ...replies);
  const id = await script.app.createSave();
  const turn = await script.app.post(`/saves/${id}/turns`, { input: "I wade forward." }).then((r) => r.json());
  return { ...script, id, turn };
}

const latestChoices = (id: string) => app!.get(`/saves/${id}/messages`).then(async (r) => ((await r.json()) as { choices?: string[] }).choices);
const schemaKeys = (schema: unknown) => Object.keys((schema as { properties: object }).properties);

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
});

afterEach(async () => {
  await app?.stop();
  folder.remove();
});

test("every Turn writes Choices, whether or not the player shows them, and the Narrator writes none: they are written apart, by a call sent no secret, and kept with the Messages", async () => {
  const secret = "The harbourmaster hides the stolen bell in the lighthouse.";
  const script = play(narration("The tide rises."), chosen());
  const id = saveStore(savesDir).create({ worldBrief: "A drowned city", pc: { name: "Ash" }, opening: { plotThreads: [secret] } });
  await script.app.patch("/settings", { showChoices: false });

  const log = await logOf(async () => {
    const turn = (await script.app.post(`/saves/${id}/turns`, { input: "I wade forward." }).then((r) => r.json())) as { messages: object[] };
    expect(turn.messages.at(-1)).toMatchObject({ role: "narrator", text: "The tide rises.", choices: CHOICES });
  }, "info");

  // The Narrator is asked for none, as its own Choices named secrets in everyday words.
  expect(schemaKeys(script.schemas[0])).not.toContain("choices");
  expect(script.prompts[1]![0]!.content).toContain("You offer the player");
  expect(JSON.stringify(script.prompts[1])).not.toContain("stolen bell");
  expect(script.prompts).toHaveLength(2);
  // Kept with the reply, so turning them on shows them at once.
  expect(await latestChoices(id)).toEqual(CHOICES);
  expect(await script.app.get(`/saves/${id}`).then((r) => r.json())).not.toHaveProperty("playMode");
  expect(log).toContain('Choices written apart from the reply {"route":"/saves/:id/turns","save":"');
  expect(log).toContain('"kept":3}');
});

test("the Choices call is sent who the PC is, what they wear and carry, where they are and who they know is there, and no one else", async () => {
  const script = play(narration("The tide rises."), chosen());
  const id = saveStore(savesDir).create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: ["a grey shawl"], carrying: ["a sealed packet"] },
      scene: { location: "The quay", visibleCast: ["Wren", "Corr"] },
      npcs: [
        { name: "Wren", appearance: "a boatwoman" },
        { name: "Corr", appearance: "a stranger" },
      ],
      pcKnown: { facts: [], npcs: ["Wren"] },
    },
  });
  await script.app.post(`/saves/${id}/turns`, { input: "I wade forward." });

  // Without these, Choices took a letter for the PC's own and offered again a deed already done.
  expect(JSON.parse(script.prompts[1]!.at(-1)!.content).pc).toEqual({
    name: "Ash",
    wearing: ["a grey shawl"],
    carrying: ["a sealed packet"],
    place: "The quay",
    present: ["Wren"],
  });
});

test("a Choice that names the PC, written as someone else, is dropped and the others kept", async () => {
  const script = play(narration("The tide rises."), chosen(["I wade on.", "I crouch beside Ash and tell him to keep still.", "I climb the wall."]));
  const id = await script.app.createSave();

  const log = await logOf(() => script.app.post(`/saves/${id}/turns`, { input: "I wade forward." }), "info");

  expect(await latestChoices(id)).toEqual(["I wade on.", "I climb the wall."]);
  expect(log).toContain("Choices naming the PC dropped");
});

test("a Choice where the PC gives their own name is kept", async () => {
  const own = ["I'll answer that I'm Ash and ask his name.", "I shout, “Call me Ash!”", "I tell her my name is Ash."];
  const script = play(narration("A voice calls."), chosen(own));
  const id = await script.app.createSave();

  await script.app.post(`/saves/${id}/turns`, { input: "I listen." });

  expect(await latestChoices(id)).toEqual(own);
});

test("a Choice where the PC says or sends word of their own name is kept, and one written as someone else dropped", () => {
  const own = [
    "I'll ask Rahma to tell the Lady that Nour Kamari of the eastern gate is here.",
    "I ask the door-ward to carry word that Nour Kamari seeks the Lady's hearing.",
    "Rajko, if it's to be told, tell it right: Nour Kamari, the singer, walked home by Luka.",
    "I ask Branko about his slate, saying the Kamari office has a question.",
    "My own hand wrote it, steward — say Nour Kamari of the copying room.",
    "I ask what it means that Nafiya says the door opened for Nour and never for her.",
    "I tell Aparna plainly that I am a candidate, Nour Kamari, and ask why there is one.",
  ];
  expect(forThePc(own, "Nour Kamari")).toEqual(own);
  const others = [
    "Clerk Nour, I'll set the questions aside and ask what she knows.",
    "I ask Sahar whether she still wants Nour to go alone.",
    "I crouch beside Nour and tell her to keep still.",
    "Nour walks to the door.",
    "I'm going to help Nour up.",
    "I see that Nour is pale and kneel beside her.",
    "I grab the rope — Nour is slipping — and haul.",
    "I say nothing and pull Nour back.",
    "I say nothing and I pull Nour back.",
    "I tell Nour that I'm leaving.",
    "I send word to Nour that the gate is shut.",
    "I say goodbye to Nour and leave.",
    "I nod and say yes while Nour packs.",
    "I grab the rope: Nour is slipping.",
    "I'm a fool, Nour, forgive me.",
  ];
  for (const choice of others) expect([choice, forThePc([choice, "I wait."], "Nour Kamari")]).toEqual([choice, ["I wait."]]);
});

test("a Choice naming someone who shares part of the PC's name is kept", () => {
  const known = ["Clerk", "Yan Ru", "Widow Yan of South Market", "Qiao Shulan", "Qiao Yan's Mother", "The Knot Between Qiao and Marzuq"];
  const own = [
    "I will knock at Yan Ru's door and ask for him.",
    "I'll thank Master Yan Ru and go.",
    "Captain, I'll go to Widow Yan's vats myself.",
    "I ask why the sheet bears the phrase beside Qiao Shulan's name.",
  ];
  expect(forThePc(own, "Qiao Yan", known)).toEqual(own);
  for (const choice of ["I kneel beside Qiao.", "Clerk Qiao, tell me the hour.", "I help Qiao Yan up.", "Tell Qiao to wait."])
    expect([choice, forThePc([choice, "I wait."], "Qiao Yan", known)]).toEqual([choice, ["I wait."]]);
});

test("the latest Choices stay with their reply, and the next Turn replaces them", async () => {
  const { id } = await choosing(narration("The wall holds."), chosen(["I climb.", "I wait.", "I shout."]));

  expect(await latestChoices(id)).toEqual(CHOICES);
  await app!.post(`/saves/${id}/turns`, { input: "I climb." });
  expect(await latestChoices(id)).toEqual(["I climb.", "I wait.", "I shout."]);
});

test("Choices that aren't three different ones are asked for again, and the reply keeps its story", async () => {
  const { id, prompts } = await choosing(narration("Missing."), chosen(["I run."]), chosen());

  const response = await app!.post(`/saves/${id}/turns`, { input: "I look around." });

  expect(response.status).toBe(201);
  expect(prompts).toHaveLength(5);
  // With the player's move as well as the reply, as Choices written from the reply alone were the weakest of a run.
  expect(prompts[3]!.at(-1)!.content).toContain("I look around.");
  expect(((await response.json()) as { messages: object[] }).messages.at(-1)).toMatchObject({ role: "narrator", text: "Missing." });
  expect(await latestChoices(id)).toEqual(CHOICES);
});

test("when fewer than three Choices are left once those built on the unknown are dropped, they are asked for again and merged", async () => {
  const script = scriptedTextProvider(
    narration("The tide rises."),
    chosen(["I ride for Qasr.", "I climb the wall.", "I wade on."]),
    chosen(["I ride to Qasr at dawn.", "I call for help.", "I wade on."]),
  );
  // The reviewer answers State Upkeep with nothing, and writes the Choices from the script.
  const reviewer: TextProvider = async (prompt, request) =>
    request.call === "choices" ? script.textProvider(prompt, request) : JSON.stringify({ state_operations: [] });
  app = startApp(savesDir, script.textProvider, undefined, undefined, undefined, undefined, undefined, reviewer, true);
  const id = await app.createSave();

  const log = await logOf(() => app!.post(`/saves/${id}/turns`, { input: "I wade forward." }), "info");

  expect(script.prompts).toHaveLength(3);
  // The first ask's kept first, then the new ones.
  expect(await latestChoices(id)).toEqual(["I climb the wall.", "I wade on.", "I call for help."]);
  expect(log).toContain("Choices with unknown words dropped");
});

test("a Choice asked for again that takes the same approach as a kept one, in other words, is not added beside it", async () => {
  const kept = "I turn back the sheet and examine the man's neck and scalp closely.";
  const script = scriptedTextProvider(
    narration("The tide rises."),
    chosen(["I ride for Qasr.", kept, "I wade on."]),
    chosen(["I'll pull back the sheet and examine the man's body closely, writing every mark.", "I call for help.", "I wade on."]),
  );
  const reviewer: TextProvider = async (prompt, request) =>
    request.call === "choices" ? script.textProvider(prompt, request) : JSON.stringify({ state_operations: [] });
  app = startApp(savesDir, script.textProvider, undefined, undefined, undefined, undefined, undefined, reviewer, true);
  const id = await app.createSave();
  await app.post(`/saves/${id}/turns`, { input: "I wade forward." });

  expect(await latestChoices(id)).toEqual([kept, "I wade on.", "I call for help."]);
});

test("a Turn whose Choices can't be written is kept without any", async () => {
  const repeated = chosen(["I run.", "I run.", " I run. "]);
  const { id, prompts } = await choosing(narration("Repeated."), repeated, repeated, repeated);

  expect((await app!.post(`/saves/${id}/turns`, { input: "I look around." })).status).toBe(201);

  expect(prompts).toHaveLength(6);
  expect(await latestChoices(id)).toBeUndefined();
});

test("Regenerate, Rewrite and Edit each write new Choices", async () => {
  const fresh = (n: number) => CHOICES.map((choice) => `${choice} ${n}`);
  const { id } = await choosing(narration("Again."), chosen(fresh(1)), narration("Rewritten."), chosen(fresh(2)), narration("ignored"), chosen(fresh(3)));

  await app!.post(`/saves/${id}/messages/2/regenerate`, {});
  expect(await latestChoices(id)).toEqual(fresh(1));
  await app!.post(`/saves/${id}/messages/3/rewrite`, { feedback: "Make it stormy." });
  expect(await latestChoices(id)).toEqual(fresh(2));
  await app!.post(`/saves/${id}/messages/4/edit`, { text: "The storm breaks." });
  expect(await latestChoices(id)).toEqual(fresh(3));
});

test("New Choices replace the response's, each set told every one offered before, and a set repeating one is refused", async () => {
  const others = ["I dive under.", "I signal the boat.", "I swim for the rocks."];
  const more = ["I float and wait.", "I shed my coat.", "I shout for Ana."];
  const { id, prompts } = await choosing(chosen(others), chosen(more), chosen(CHOICES));
  const ask = () => app!.post(`/saves/${id}/messages/2/choices`, {}).then((r) => r.json());

  expect(await ask()).toEqual({ choices: others });
  expect(await latestChoices(id)).toEqual(others);
  expect(await ask()).toEqual({ choices: more });
  const offered = JSON.parse(prompts.at(-1)!.at(-1)!.content).offered_choices;
  expect(offered).toEqual([...CHOICES, ...others]);
  // The first set again: none new, so the ones there stay.
  expect(await ask()).toEqual({ choices: null });
  expect(await latestChoices(id)).toEqual(more);
  // Only for the latest response.
  expect((await app!.post(`/saves/${id}/messages/1/choices`, {})).status).toBe(409);
});

test("New Choices ask for five, so one repeating those offered still leaves three", async () => {
  const five = ["I wade on.", "I dive under.", "I signal the boat.", "I swim for the rocks.", "I float and wait."];
  const { id, schemas } = await choosing(chosen(five));

  const { choices } = await app!.post(`/saves/${id}/messages/2/choices`, {}).then((r) => r.json());
  // The first was offered already, and goes.
  expect(choices).toEqual(["I dive under.", "I signal the boat.", "I swim for the rocks."]);
  expect(JSON.stringify(schemas.at(-1))).toContain("exactly 5 things");
});

test("New Choices that take the same approach as each other keep only the first", async () => {
  const five = [
    "I pull back the sheet and examine the body.",
    "I turn back the sheet and examine the body.",
    "I dive under.",
    "I signal the boat.",
    "I float.",
  ];
  const { id } = await choosing(chosen(five));

  const { choices } = await app!.post(`/saves/${id}/messages/2/choices`, {}).then((r) => r.json());

  expect(choices).toEqual(["I pull back the sheet and examine the body.", "I dive under.", "I signal the boat."]);
});

test("New Choices send only the latest nine offered, and still refuse any of the older", async () => {
  const sets = [
    ["I dive under.", "I signal the boat.", "I swim for the rocks."],
    ["I float and wait.", "I shed my coat.", "I shout for Ana."],
    ["I grab the rope.", "I kick off my boots.", "I count the waves."],
  ];
  const { id, prompts } = await choosing(...sets.map((set) => chosen(set)), chosen(CHOICES));
  for (const _ of sets) await app!.post(`/saves/${id}/messages/2/choices`, {});

  const log = await logOf(async () => expect(await app!.post(`/saves/${id}/messages/2/choices`, {}).then((r) => r.json())).toEqual({ choices: null }));

  expect(JSON.parse(prompts.at(-1)!.at(-1)!.content).offered_choices).toEqual(sets.flat());
  expect(log).toContain('"offered":12');
});

test("New Choices written for a response an Edit has since changed aren't kept, and a failed call says why", async () => {
  const { id } = await choosing(new Error("out of credit"));
  // An Edit keeps the id, so the text is what tells them apart.
  expect(() => saveStore(savesDir).setChoices(id, 2, "The tide falls.", CHOICES)).toThrow();
  const log = await logOf(async () => expect((await app!.post(`/saves/${id}/messages/2/choices`, {})).ok).toBe(false));
  expect(log).toContain("New Choices failed");
  expect(await latestChoices(id)).toEqual(CHOICES);
});

test("Choices go with a Save through export and import", async () => {
  const { id } = await choosing();
  const saves = saveStore(savesDir);

  const copy = saves.import(new Uint8Array(saves.export(id)));

  expect(saves.latestChoices(copy)).toEqual(CHOICES);
});

test("the log names which Choice was picked by number, and only Story in log shows the Choices' words", async () => {
  // Choices that leave out the one just picked, which would be dropped as a repeat of the player's move.
  const OTHERS = ["I wade on.", "I climb the wall.", "I swim for it."];
  const { id } = await choosing(narration("The wall holds."), chosen(OTHERS), narration("The rope frays."), chosen(OTHERS));

  const quiet = await logOf(() => app!.post(`/saves/${id}/turns`, { input: CHOICES[1] }), "info");
  expect(quiet).toContain('Choice picked {"route":"/saves/:id/turns","save":"');
  expect(quiet).toContain('"choice":2}');
  expect(quiet).not.toContain(CHOICES[0]!);

  await app!.patch("/settings", { storyInLog: true });
  const told = await logOf(() => app!.post(`/saves/${id}/turns`, { input: "I shout at the tide." }), "info");
  expect(told).toContain('"choice":"own words"');
  expect(told).toContain(`Choices offered {"route":"/saves/:id/turns","save":"${id}","choices":${JSON.stringify(OTHERS)}}`);
});

test("after eight replies in one place the next Choices are asked for one that moves on, and three are still offered", async () => {
  const inPlace = (location: string) => ({ op: "set_scene", location, visible_cast: [] });
  const moving = JSON.stringify({ choices: CHOICES, moves_on: "I leave for the lighthouse." });
  const stay = Array.from({ length: 8 }, (_, at) => [narration(`The hall is dim ${at}.`, ...(at === 0 ? [inPlace("Harbour hall")] : [])), chosen()]).flat();
  const script = play(...stay, narration("A door shuts."), moving, narration("The sea is loud.", inPlace("Quay")), moving);
  const id = await script.app.createSave();
  const take = async (input: string) => {
    await script.app.post(`/saves/${id}/turns`, { input });
    return script.prompts.findLast(([system]) => system!.content.includes("You offer the player"))![0]!.content.includes("moves_on");
  };

  for (let at = 0; at < 8; at++) expect(await take(`I listen ${at}.`)).toBe(false);
  expect(await take("I wait.")).toBe(true);
  const offered = await latestChoices(id);
  expect(offered).toHaveLength(3);
  expect(offered).toContain("I leave for the lighthouse.");
  // A reply that has moved the PC on asks for none.
  expect(await take("I leave for the lighthouse.")).toBe(false);
});
