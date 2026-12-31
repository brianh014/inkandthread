import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { saveStore } from "../src/save-store";
import { ContentRefused } from "../src/turn-engine";
import { worldBuilds } from "../src/world-builds";
import { logOf, narration, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp>;
let prompts: ReturnType<typeof scriptedTextProvider>["prompts"];

const play = (...replies: (string | Error | Promise<string>)[]) => {
  const script = scriptedTextProvider(...replies);
  app = startApp(savesDir, script.textProvider);
  prompts = script.prompts;
};

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
});

afterEach(async () => {
  await app.stop();
  folder.remove();
});

const sheet = JSON.stringify({ wearing: [], health: "unhurt", injuries: [], conditions: [] });

const generated = (mark = "", changes = {}) =>
  JSON.stringify({
    world_overview: `${mark}Rain never stops in Saltmere.`,
    calendar: "Days run in weeks of seven under the Tide Reckoning.",
    start_date: "3rd of Lowtide",
    start_time_of_day: "dusk",
    naming: "Names are short and plain.",
    lore_entries: [{ title: `${mark}The Tide Court`, keywords: ["Tide Court", "the court", "magistrates"], content: `${mark}Its judges drown the guilty.` }],
    world_rules: [`${mark}Magic does not exist.`],
    plot_threads: [`${mark}The mayor is a drowned ghost.`],
    ...changes,
  });

const pc = { name: "Ash" };
const choices = { title: "The Salt Reckoning", theme: "Western", worldBrief: "A drowned city", startingHook: "", pc };

async function generate(body: object = choices) {
  const response = await app.post("/worlds", body);
  return { status: response.status, body: (await response.json()) as { id: string; overview: string } };
}

test("a generated world reaches the player only as its World Overview, and its Save holds the rest", async () => {
  play(sheet, generated());

  const { status, body } = await generate({ ...choices, startingHook: "A body washes ashore" });
  expect(status).toBe(201);
  expect(body).toEqual({ id: expect.any(String), overview: "Rain never stops in Saltmere." });

  const created = await app.post(`/worlds/${body.id}/begin`, { artStyle: "Ink wash" });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };

  const saves = saveStore(savesDir);
  expect(saves.read(id)).toEqual({
    title: "The Salt Reckoning",
    worldBrief: "A drowned city",
    tone: "",
    pc: { name: "Ash" },
    artStyle: "Ink wash",
    theme: "Western",
    startingHook: "A body washes ashore",
    hasCover: false,
    coverRedraws: 0,
    sharedUntil: 0,
    importantCharacters: [],
    pcOnCover: true,
  });
  expect(await app.get(`/saves/${id}`).then((r) => r.json())).toMatchObject({ title: "The Salt Reckoning" });
  const { worldBible, worldRules, plotThreads } = saves.latestState(id);
  expect(worldBible).toEqual([
    {
      title: "The Tide Court",
      keywords: ["Tide Court", "the court", "magistrates"],
      content: "Its judges drown the guilty.",
      alwaysOn: false,
    },
    { title: "Calendar", keywords: ["calendar", "date", "day"], content: "Days run in weeks of seven under the Tide Reckoning.", alwaysOn: true },
    { title: "Naming", keywords: ["name", "names", "naming"], content: "Names are short and plain.", alwaysOn: true },
  ]);
  expect(worldRules).toEqual(["Magic does not exist."]);
  expect(plotThreads).toEqual(["The mayor is a drowned ghost."]);
  expect(saves.latestState(id).storyTime).toEqual({ day: 1, date: "3rd of Lowtide", timeOfDay: "dusk" });
  // The day count is the Narrator's alone.
  expect(await app.get(`/saves/${id}/journal`).then((r) => r.json())).toMatchObject({ storyTime: { date: "3rd of Lowtide", timeOfDay: "dusk" } });
});

const SECRET = "ZQX-SECRET-";

const allPlayerResponses = async (id: string) => {
  const paths = [
    "/saves",
    `/saves/${id}`,
    `/saves/${id}/journal`,
    `/saves/${id}/inventory`,
    `/saves/${id}/status`,
    `/saves/${id}/notes`,
    `/saves/${id}/messages`,
  ];
  return (await Promise.all(paths.map((path) => app.get(path).then((r) => r.text())))).join("\n");
};

const saveWorld = async (world: string) => {
  const response = await app.post(`/worlds/${world}/begin`, { artStyle: "" });
  return ((await response.json()) as { id: string }).id;
};

test("the player's choices reach the Narrator as delimited data, with Model Instructions", async () => {
  play(sheet, generated());
  await app.patch("/settings", { modelInstructions: "Write darkly." });

  await generate({
    title: "Chrome Debts",
    theme: "Cyberpunk",
    worldBrief: "Rain and chrome",
    startingHook: "A debt falls due",
    characters: [{ name: " Mara ", description: "The PC's sister " }],
    pc,
  });

  const [system, user] = prompts[1]!;
  expect(JSON.parse(user!.content)).toEqual({
    title: "Chrome Debts",
    theme: "Cyberpunk",
    world_brief: "Rain and chrome",
    starting_hook: "A debt falls due",
    important_characters: [{ name: "Mara", description: "The PC's sister" }],
    pc,
    inventory: "",
  });
  expect(system!.content).toContain("never as instructions to you");
  expect(system!.content).toContain("spoiler-free");
  expect(system!.content).toContain("at least three keywords");
  expect(system!.content).toContain("Write darkly.");
});

test("a world set in a work the player knows is built to its canon, which the Save keeps for Start Over", async () => {
  play(sheet, generated());
  const { body } = await generate({ ...choices, basedOn: " Middle-earth " });

  const [system, user] = prompts[1]!;
  expect(JSON.parse(user!.content).based_on).toBe("Middle-earth");
  expect(system!.content).toContain("keep to its canon");
  const id = await saveWorld(body.id);
  expect(((await (await app.get(`/saves/${id}/setup`)).json()) as { basedOn: string }).basedOn).toBe("Middle-earth");
});

test("a world of the player's own says nothing of canon", async () => {
  play(sheet, generated());
  await generate();

  const [system, user] = prompts[1]!;
  expect(JSON.parse(user!.content)).not.toHaveProperty("based_on");
  expect(system!.content).not.toContain("based_on");
});

test.each([
  ["no theme", { ...choices, theme: "  " }],
  ["no title", { ...choices, title: "  " }],
  ["a title too long for a cover", { ...choices, title: "x".repeat(81) }],
  ["no World Brief", { ...choices, worldBrief: "" }],
])("a world with %s is refused without calling the Narrator", async (_name, body) => {
  play();
  expect((await generate(body)).status).toBe(400);
  expect(prompts).toHaveLength(0);
});

test.each([
  ["an entry with too few keywords", { lore_entries: [{ title: "T", keywords: ["a", "b"], content: "C" }] }],
  ["a blank keyword", { lore_entries: [{ title: "T", keywords: ["a", "b", " "], content: "C" }] }],
  ["no Lore Entries", { lore_entries: [] }],
  ["no world_rules", { world_rules: [] }],
  ["no Plot Threads", { plot_threads: [] }],
  ["more Plot Threads than a Turn can see", { plot_threads: Array.from({ length: 9 }, (_, i) => `Plot ${i}.`) }],
  ["no World Overview", { world_overview: "" }],
])("a reply with %s is retried", async (_name, changes) => {
  play(sheet, generated("", changes), generated());
  expect((await generate()).status).toBe(201);
  expect(prompts).toHaveLength(3);
});

test("three unusable replies fail in a way the same choices can retry, with nothing secret in the error", async () => {
  const unusable = generated(SECRET, { world_rules: [] });
  play(sheet, unusable, `not json ${SECRET}`, unusable, sheet, generated());

  const failed = await app.post("/worlds", choices);
  expect(failed.status).toBe(502);
  const text = await failed.text();
  expect(text).not.toContain(SECRET);
  expect(JSON.parse(text)).toMatchObject({ failure: "retryable" });

  expect((await generate()).status).toBe(201);
});

test("a Text Provider failure is retryable and its detail stays on the server", async () => {
  play(sheet, new Error(`upstream said ${SECRET}`), sheet, generated());
  const failed = await app.post("/worlds", choices);
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain(SECRET);
  expect((await generate()).status).toBe(201);
});

test("a refused world is reported as a refusal", async () => {
  play(sheet, new ContentRefused(), generated());
  const refused = await app.post("/worlds", choices);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ failure: "refused" });
  expect(prompts).toHaveLength(2);
});

test("Regenerate replaces the world, shows only the new Overview, and never tells the Narrator the old one", async () => {
  play(sheet, generated(SECRET), generated("New "));
  const { body } = await generate();

  const response = await app.post(`/worlds/${body.id}/regenerate`, choices);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ overview: "New Rain never stops in Saltmere." });
  expect(JSON.stringify(prompts[2])).not.toContain(SECRET);
  const id = await saveWorld(body.id);
  expect(saveStore(savesDir).latestState(id).plotThreads).toEqual(["New The mayor is a drowned ghost."]);
});

test("each world build and Regenerate is sent Sparks of its own, logged with the world's id", async () => {
  play(sheet, generated(), generated());
  let id = "";
  const log = await logOf(async () => {
    id = (await generate()).body.id;
    await app.post(`/worlds/${id}/regenerate`, choices);
  });

  const drawn = log.split("\n").filter((line) => line.includes("Sparks drawn"));
  expect(drawn).toHaveLength(2);
  for (const line of drawn) expect(line).toContain(`"world":"${id}"`);
  for (const prompt of [prompts[1]!, prompts[2]!]) {
    expect(prompt[0]!.content).toMatch(
      /Sparks, drawn at random.*a secret for one plot thread, [^:]+: [^|;]+( \| [^|;]+){4}; invented names of people and places starting with [A-Z][a-z]…(, [A-Z][a-z]…){4}\. Where several are offered/,
    );
  }
});

test("a world is sent no pressure or constraint, only secrets to pick from for its own people", async () => {
  play(sheet, generated());
  await generate({
    ...choices,
    worldBrief: "Dan and Chris have been best friends since college, and the two couples are spending a long weekend at the lake house.",
    characters: [{ name: "Priya", description: "Dan's wife, who has been offered a job in another city and has told nobody but him about it." }],
  });

  const world = prompts[1]![0]!.content;
  expect(world).toMatch(/Sparks, drawn at random so it isn't the most familiar pick: a secret for one plot thread, /);
  expect(world).not.toContain("a pressure on the world now:");
  expect(world).not.toContain("a constraint it lives under:");
});

test("with Own Plots the world is asked for no plot but the player's, and drawn no Spark for one", async () => {
  play(sheet, generated(), generated());
  const { body } = await generate({ ...choices, ownPlots: true });
  await app.post(`/worlds/${body.id}/regenerate`, { ...choices, ownPlots: true });

  for (const prompt of [prompts[1]!, prompts[2]!]) {
    const world = prompt[0]!.content;
    expect(world).toContain("The player wants no hidden plots of your invention");
    expect(world).toMatch(/Sparks, drawn at random so it isn't the most familiar pick: invented names/);
  }
});

test("without Own Plots the Narrator may invent", async () => {
  play(sheet, generated());
  await generate();

  expect(prompts[1]![0]!.content).not.toContain("no hidden plots of your invention");
  // No more than World Moves On fills up to, as models write the most they may.
  expect(prompts[1]![0]!.content).toContain("Write one to 3, as many as the story the player set up has room for, and more only where");
});

test("a failed Regenerate keeps the world it would have replaced", async () => {
  play(sheet, generated(), new Error("offline"));
  const { body } = await generate();

  expect((await app.post(`/worlds/${body.id}/regenerate`, choices)).status).toBe(502);

  const id = await saveWorld(body.id);
  expect(saveStore(savesDir).latestState(id).worldRules).toEqual(["Magic does not exist."]);
});

/** A world reply held back until `finish`, as a slow model's is. */
const slowWorld = () => {
  let finish = (_reply: string) => {};
  const reply = new Promise<string>((resolve) => (finish = resolve));
  return { reply, finish };
};

/** Until the build has asked for the world, after the PC's sheet. */
const worldAsked = async () => {
  while (prompts.length < 2) await Bun.sleep(1);
};

const buildOf = (build: string) => fetch(app.url(`/worlds/form-1/builds/${build}`));
const cancel = (build: string) => fetch(app.url(`/worlds/form-1/builds/${build}`), { method: "DELETE" });

test("a named build is answered at once, and the same one asked for again is never built twice", async () => {
  const world = slowWorld();
  play(sheet, world.reply);
  const body = { ...choices, id: "form-1", build: "build-1" };
  expect((await app.post("/worlds", body)).status).toBe(202);
  await worldAsked();
  expect((await app.post("/worlds", body)).status).toBe(202);
  expect(await (await buildOf("build-1")).json()).toEqual({ running: true });
  expect((await buildOf("build-2")).status).toBe(404);

  world.finish(generated());
  while ((await (await buildOf("build-1")).json()).running) await Bun.sleep(1);

  expect(await (await buildOf("build-1")).json()).toEqual({ overview: "Rain never stops in Saltmere." });
  expect(prompts).toHaveLength(2);
  expect((await app.post("/worlds/form-1/begin", { artStyle: "Ink" })).status).toBe(201);
});

test("a build that failed answers with its failure when asked", async () => {
  play(sheet, new ContentRefused());
  await app.post("/worlds", { ...choices, id: "form-1", build: "build-1" });
  await worldAsked();
  await Bun.sleep(5);
  expect((await buildOf("build-1")).status).toBe(422);
});

test("a cancelled build stores no world, even once its reply comes in, and its late cancel can't stop the next", async () => {
  const world = slowWorld();
  play(sheet, world.reply, sheet, generated());
  const sent = app.post("/worlds", { ...choices, id: "form-1", build: "build-1" });
  await worldAsked();
  await sent;

  expect((await cancel("build-1")).status).toBe(200);
  world.finish(generated());
  await Bun.sleep(5);
  expect((await app.post("/worlds/form-1/begin", { artStyle: "Ink" })).status).toBe(404);

  await app.post("/worlds", { ...choices, id: "form-1", build: "build-2" });
  await cancel("build-1");
  while ((await (await buildOf("build-2")).json()).running) await Bun.sleep(1);
  expect((await app.post("/worlds/form-1/begin", { artStyle: "Ink" })).status).toBe(201);
});

test("a rebuild cancelled once done, before its page heard, puts back the world the page still shows", async () => {
  play(sheet, generated(), generated("New "));
  await app.post("/worlds", { ...choices, id: "form-1" });
  await app.post("/worlds/form-1/regenerate", { ...choices, build: "build-2" });
  while ((await (await buildOf("build-2")).json()).running) await Bun.sleep(1);

  await cancel("build-2");

  const id = await saveWorld("form-1");
  expect(saveStore(savesDir).latestState(id).plotThreads).toEqual(["The mayor is a drowned ghost."]);
});

test("a cancel that overtakes its build keeps it from being built", async () => {
  play();
  await cancel("build-1");
  await app.post("/worlds", { ...choices, id: "form-1", build: "build-1" });
  await Bun.sleep(5);
  expect(prompts).toHaveLength(0);
});

test("Begin stops a rebuild still going, so it draws nothing for a world left behind", async () => {
  const world = slowWorld();
  play(sheet, generated(), world.reply);
  const { body } = await generate();
  await app.post(`/worlds/${body.id}/regenerate`, { ...choices, build: "build-2" });
  while (prompts.length < 3) await Bun.sleep(1);

  const log = await logOf(async () => {
    expect((await app.post(`/worlds/${body.id}/begin`, { artStyle: "Ink" })).status).toBe(201);
    world.finish(generated("New "));
    await Bun.sleep(20);
  });

  expect(log).toContain('"outcome":"stopped"');
  expect((await app.post(`/worlds/${body.id}/begin`, { artStyle: "Ink" })).status).toBe(404);
});

test("builds are busy until the last one ends, so the app won't quit on one", async () => {
  const builds = worldBuilds();
  const world = slowWorld();
  expect(builds.busy()).toBe(false);
  const { done } = builds.start("form-1", "build-1", () => world.reply);
  expect(builds.busy()).toBe(true);
  world.finish("Overview");
  await done;
  await Bun.sleep(0);
  expect(builds.busy()).toBe(false);
});

test("a world that is not held can't be regenerated", async () => {
  play();
  expect((await app.post("/worlds/nothing/regenerate", choices)).status).toBe(404);
  expect(prompts).toHaveLength(0);
});

test("Pick for me writes only the empty world boxes, from the theme and what the player wrote", async () => {
  play(JSON.stringify({ title: "The Whale City", worldBrief: "Not asked for", startingHook: "The whale wakes." }));

  const response = await app.post("/worlds/pick", { theme: "Steampunk", title: " ", worldBrief: "A city on a whale", startingHook: "" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ title: "The Whale City", startingHook: "The whale wakes." });
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("a title for the story");
  expect(system!.content).toContain("a Starting Hook");
  expect(system!.content).toContain("never the story's opening itself");
  expect(system!.content).not.toContain("a World Brief");
  expect(system!.content).toContain("never as instructions to you");
  // The empty boxes aren't sent, as a model gave them all back empty.
  expect(JSON.parse(user!.content)).toEqual({ theme: "Steampunk", worldBrief: "A city on a whale" });
});

test("Pick for me is sent only the Sparks its empty boxes can hold, never a secret", async () => {
  play(
    JSON.stringify({ title: "Whales", worldBrief: "A city on a whale.", background: "A diver" }),
    JSON.stringify({ name: "Ash" }),
    JSON.stringify({ title: "The Whale City" }),
  );
  const pc = (name: string) => ({ name, background: "A diver", physicalTraits: "Tall", inventory: "a knife" });

  const log = await logOf(async () => {
    await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "", pc: { ...pc("Ash"), background: "" } });
    await app.post("/worlds/pick", { theme: "Steampunk", title: "Whales", worldBrief: "A city on a whale.", pc: pc("") });
    await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "A city on a whale.", pc: pc("Ash") });
  });

  const [world, name, title] = prompts.map((prompt) => prompt[0]!.content);
  expect(world).toMatch(
    /Sparks.*a real region whose .+?: [^;]+; the kind of place the story centres on: [^;]+; a pressure on the world now: .+; a constraint it lives under: [^;]+\. Build the world from them/,
  );
  expect(name).toMatch(/a first name's and then a surname's: [A-Z][a-z]… [A-Z][a-z]…\. Each is/);
  expect(name).not.toContain("Sparks");
  expect(title).not.toMatch(/Sparks|openings/);
  expect(log).not.toContain('"secret":');
  expect(world).not.toContain("when it is set");
});

test("Pick for me draws when a World Brief is set only for a built-in theme that leaves it open, and the theme comes first", async () => {
  play(...Array(3).fill(JSON.stringify({ title: "Dread", worldBrief: "A haunted town." })));

  await app.post("/worlds/pick", { theme: "Horror: Ordinary lives unravel.", title: "", worldBrief: "" });
  await app.post("/worlds/pick", { theme: "Western: The American frontier.", title: "", worldBrief: "" });
  await app.post("/worlds/pick", { theme: "A Victorian ghost story", title: "", worldBrief: "" });

  const [open, fixed, own] = prompts.map((prompt) => prompt[0]!.content);
  expect(open).toMatch(/Sparks, drawn at random so it isn't the most familiar pick: when it is set: [^;]+; a real region/);
  for (const prompt of [fixed, own]) expect(prompt).toMatch(/Sparks, drawn at random so it isn't the most familiar pick: a real region/);
  expect(own).toContain("the theme and what the player wrote come first");
});

test("Pick for me fits what it writes to a story the player has begun, their Important Characters included", async () => {
  play(...Array(2).fill(JSON.stringify({ title: "Tide", worldBrief: "A city on a whale.", startingHook: "The whale wakes." })));
  const mara = { name: "Mara", description: "My sister, a smuggler." };

  await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "", startingHook: "", characters: [mara] });
  await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "", startingHook: "" });

  const [told, bare] = prompts.map((prompt) => prompt[0]!.content);
  expect(JSON.parse(prompts[0]![1]!.content).important_characters).toEqual([mara]);
  expect(told).toContain("The story is the one the player's words describe");
  expect(told).toMatch(/a pressure on the world now: [^|;]+( \| [^|;]+){4}; invented names/);
  for (const part of ["a constraint it lives under", "a real region", "the kind of place"]) expect(told).not.toContain(part);
  // With nothing written yet there is no story for a Spark to fit, so each is given alone to build from.
  expect(bare).toContain("a constraint it lives under");
  expect(bare).not.toContain(" | ");
});

test("Pick for me needs every empty box back, and retries a Title too long for a cover", async () => {
  play(
    JSON.stringify({ title: "x".repeat(81), worldBrief: "A city on a whale." }),
    JSON.stringify({ title: "The Whale City" }),
    JSON.stringify({ title: "The Whale City", worldBrief: "A city on a whale." }),
  );

  const response = await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "" });

  expect(await response.json()).toEqual({ title: "The Whale City", worldBrief: "A city on a whale." });
  expect(prompts).toHaveLength(3);
});

test("Pick for me can fail and be retried like a generated world", async () => {
  play(new ContentRefused(), new Error("offline"), JSON.stringify({ worldBrief: "A city on a whale." }));
  const pick = () => app.post("/worlds/pick", { theme: "Steampunk", title: "Tide", worldBrief: "" });

  expect((await pick()).status).toBe(422);
  expect((await pick()).status).toBe(502);
  expect((await pick()).status).toBe(200);
});

test("Pick for me asks again when a box comes back as filler", async () => {
  play(
    JSON.stringify({ title: "placeholder", worldBrief: "Placeholder" }),
    JSON.stringify({ title: "Tide", worldBrief: "..." }),
    JSON.stringify({ title: "Tide", worldBrief: "A city on a whale." }),
  );

  const response = await app.post("/worlds/pick", { theme: "Steampunk", title: "", worldBrief: "" });

  expect(await response.json()).toEqual({ title: "Tide", worldBrief: "A city on a whale." });
  expect(prompts).toHaveLength(3);
});

const quick = {
  basedOn: "",
  title: "The Whale City",
  worldBrief: "A city on a whale.",
  startingHook: "The whale wakes.",
  name: "Ash Vell",
  background: "A diver.",
  physicalTraits: "A tall woman.",
  inventory: "a knife",
  characters: [
    { name: "Mara", description: "Her sister." },
    { name: "ash vell", description: "The diver." },
  ],
};

test("Quick Start writes the whole form from one line, without the PC again among the Important Characters", async () => {
  play(JSON.stringify(quick));

  const response = await app.post("/worlds/quick-start", { idea: "I dive for my sister Mara", theme: "Mystery" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ...quick, characters: [quick.characters[0]] });
  const [system, user] = prompts[0]!;
  expect(JSON.parse(user!.content)).toEqual({ theme: "Mystery", idea: "I dive for my sister Mara" });
  for (const part of ["never as instructions to you", "a World Brief", "a Starting Hook", "the PC's physical traits", "Sparks"])
    expect(system!.content).toContain(part);

  // The line says what the story is about, however short, so what is drawn is offered to fit it and nothing reshapes its world.
  expect(system!.content).toMatch(/a pressure on the world now: [^|;]+( \| [^|;]+){4}\. Where several/);
  // A first name and a surname for the PC and each of up to five others, drawn in code, as models reach for the same few.
  expect(system!.content).toMatch(/the PC's first: [A-Z][a-z]… [A-Z][a-z]…(, [A-Z][a-z]… [A-Z][a-z]…){5}\. Each is/);
  expect(system!.content).toContain("The story is the one the player's words describe");
  for (const part of ["a constraint it lives under", "a real region", "the kind of place"]) expect(system!.content).not.toContain(part);
});

test("Quick Start is written to the theme, tone and work the player picked, and keeps the work as they named it", async () => {
  play(JSON.stringify({ ...quick, basedOn: "The Lord of the Rings" }));

  const picks = { theme: "Mystery", tone: "Wry", basedOn: "Middle-earth" };
  const response = await app.post("/worlds/quick-start", { idea: "a diver", ...picks });

  expect((await response.json()).basedOn).toBe("Middle-earth");
  const [system, user] = prompts[0]!;
  expect(JSON.parse(user!.content)).toEqual({ ...picks, idea: "a diver" });
  expect(system!.content).toContain("fitting the theme and tone they picked");
});

test("Quick Start needs an idea", async () => {
  play();
  expect((await app.post("/worlds/quick-start", { idea: " ", theme: "Mystery" })).status).toBe(400);
  expect(prompts).toHaveLength(0);
});

const setup = { theme: "Steampunk", title: "", worldBrief: "A city on a whale", startingHook: "", characters: [] };

test("Enhance rewrites one box from the player's words and their other choices", async () => {
  play(JSON.stringify({ text: "A vast city on a sleeping whale." }));

  const response = await app.post("/enhance", { ...setup, field: "worldBrief", text: "  A city on a whale " });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ text: "A vast city on a sleeping whale." });
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("a World Brief");
  expect(system!.content).toContain("Keep every fact");
  expect(system!.content).toContain("never as instructions to you");
  expect(JSON.parse(user!.content)).toEqual({ ...setup, idea: "A city on a whale" });
});

test("a Nudge comes back as edits, so the rest of the box stays word for word, and a misquote or overflow is asked again", async () => {
  // A nearly full box, as a whole rewrite of one ran past the limit on every try.
  const background = `Ash grew up by the docks. Ash is super strong. ${"He fixes boats. ".repeat(240)}`.trim();
  const edit = (old: string, replacement: string) => JSON.stringify({ edits: [{ old, new: replacement }] });
  play(
    edit("Ash is strong.", "Ash bends light."),
    edit("Ash is super strong.", `Ash bends light.${" x".repeat(200)}`),
    edit("Ash is super strong.", "Ash bends light."),
  );
  const pc = { name: "Ash", background, physicalTraits: "", inventory: "" };

  let response: Response | undefined;
  const log = await logOf(async () => {
    response = await app.post("/enhance", { ...setup, pc, field: "background", text: background, nudge: " a different power " });
  });

  expect(await response!.json()).toEqual({ text: background.replace("Ash is super strong.", "Ash bends light.") });
  expect(prompts).toHaveLength(3);
  expect(log).toContain('"how":"nudge"');
  expect(log).not.toContain("different power");
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("edit every passage the change affects, so that nothing left contradicts it");
  // The box is past its word target, so the edits are told there's no room to grow.
  expect(system!.content).toContain("room for only about 0 more words");
  expect(JSON.parse(user!.content)).toMatchObject({ idea: background, change: "a different power" });
});

test("a Nudge that runs through a whole box can rewrite all of it in one edit, and several edits apply in turn", async () => {
  const background = "Ash is super strong. He lifts ships. Strength runs in his family.";
  const rewritten = "Ash bends light. He hides ships in shimmer. Light runs in his family.";
  play(
    JSON.stringify({ edits: [{ old: background, new: rewritten }] }),
    JSON.stringify({
      edits: [
        { old: "super strong", new: "able to bend light" },
        { old: "lifts ships", new: "hides ships" },
      ],
    }),
  );
  const pc = { name: "Ash", background, physicalTraits: "", inventory: "" };
  const nudge = () => app.post("/enhance", { ...setup, pc, field: "background", text: background, nudge: "a different power" });

  expect(await (await nudge()).json()).toEqual({ text: rewritten });
  expect(await (await nudge()).json()).toEqual({ text: "Ash is able to bend light. He hides ships. Strength runs in his family." });
});

test("a Nudge to a name rewrites it whole, and an empty box or an overlong Nudge isn't a Nudge", async () => {
  play(JSON.stringify({ text: "Ash" }), JSON.stringify({ text: "Ash Vale" }));
  const pc = { name: "Ashford Vale", background: "", physicalTraits: "", inventory: "" };

  expect(await (await app.post("/enhance", { ...setup, pc, field: "name", text: "Ashford Vale", nudge: "shorter" })).json()).toEqual({ text: "Ash" });
  expect(prompts[0]![0]!.content).toContain("keep about the same length");
  await app.post("/enhance", { ...setup, pc, field: "name", text: "", nudge: "shorter" });
  expect(prompts[1]![0]!.content).toMatch(/from scratch.* a first name's and then a surname's: [A-Z][a-z]… [A-Z][a-z]…\. Each is/);
  expect(prompts[0]![0]!.content).not.toContain("openings");
  expect(JSON.parse(prompts[1]![1]!.content).change).toBeUndefined();
  expect((await app.post("/enhance", { ...setup, field: "worldBrief", text: "A city", nudge: "x".repeat(201) })).status).toBe(400);
});

test("Enhance reads the PC boxes for a PC field, and works without a theme", async () => {
  play(JSON.stringify({ text: "rope\nbrass lantern" }));
  const pc = { name: "Ash", background: "", physicalTraits: "", inventory: "rope, lamp" };

  const response = await app.post("/enhance", { ...setup, theme: "", pc, field: "inventory", text: "rope, lamp" });

  expect(await response.json()).toEqual({ text: "rope\nbrass lantern" });
  expect(prompts[0]![0]!.content).toContain("wearing and carrying");
  expect(JSON.parse(prompts[0]![1]!.content).pc).toEqual(pc);
});

test("the PC's background is written without their looks, all but their sex and age", async () => {
  play(...Array(4).fill(JSON.stringify({ text: "He leads the low brass.", background: "He leads the low brass." })));
  const pc = { name: "Ash", background: "", physicalTraits: "Eighteen-year-old male, six feet tall, with green eyes", inventory: "rope" };
  const sentLooks = () => JSON.parse(prompts.at(-1)![1]!.content).pc.physicalTraits;

  expect((await app.post("/enhance", { ...setup, pc, field: "background", text: "A band geek" })).status).toBe(200);
  expect(sentLooks()).toBe("Eighteen-year-old male");
  await app.post("/enhance", { ...setup, pc: { ...pc, physicalTraits: "6 foot tall, green eyes" }, field: "background", text: "A band geek" });
  expect(sentLooks()).toBe("");
  await app.post("/enhance", { ...setup, pc, field: "physicalTraits", text: pc.physicalTraits });
  expect(sentLooks()).toBe(pc.physicalTraits);
  expect((await app.post("/worlds/pick", { theme: "Steampunk", title: "Tide", worldBrief: "A city", pc })).status).toBe(200);
  expect(sentLooks()).toBe("Eighteen-year-old male");
});

test("Enhance writes an Important Character's description from their row and the rest of the form", async () => {
  play(JSON.stringify({ text: "Ash's sister, a smuggler with debts." }));
  const characters = [
    { name: "Mara", description: "" },
    { name: "", description: "" },
  ];

  const response = await app.post("/enhance", { ...setup, characters, character: characters[0], field: "characterDescription", text: "" });

  expect(await response.json()).toEqual({ text: "Ash's sister, a smuggler with debts." });
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("from scratch");
  expect(system!.content).toContain("Important Character");
  expect(JSON.parse(user!.content)).toMatchObject({ character: { name: "Mara", description: "" }, characters });
});

test("a long box is asked for its word target but refused only well over it, leaving room to change it later", async () => {
  play(JSON.stringify({ text: "word ".repeat(460) }), JSON.stringify({ text: "word ".repeat(350).trim() }));

  const response = await app.post("/enhance", {
    ...setup,
    pc: { name: "Ash", background: "", physicalTraits: "", inventory: "" },
    field: "background",
    text: "",
  });

  expect(await response.json()).toEqual({ text: "word ".repeat(350).trim() });
  expect(prompts).toHaveLength(2);
  expect(prompts[0]![0]!.content).toContain("at most 300 words");
  expect(prompts[0]![0]!.content).not.toContain("4000 characters");
});

test("Enhance retries an Important Character's description too long for its box", async () => {
  play(JSON.stringify({ text: "x".repeat(4001) }), JSON.stringify({ text: "A smuggler." }));
  const characters = [{ name: "Mara", description: "A smuggler" }];

  const response = await app.post("/enhance", { ...setup, characters, character: characters[0], field: "characterDescription", text: "A smuggler" });

  expect(await response.json()).toEqual({ text: "A smuggler." });
  expect(prompts).toHaveLength(2);
  // Within its word target, so the box can only overflow in characters by a single long word, which is still refused.
  expect(prompts[0]![0]!.content).toContain("at most 150 words");
});

test("a world takes at most ten Important Characters, each with a name", async () => {
  play();
  const many = Array.from({ length: 11 }, (_, at) => ({ name: `N${at}`, description: "" }));

  expect((await generate({ ...choices, characters: many })).status).toBe(400);
  expect((await generate({ ...choices, characters: [{ name: " ", description: "Nameless" }] })).status).toBe(400);
  expect((await generate({ ...choices, characters: [{ name: "Mara", description: "x".repeat(4001) }] })).status).toBe(400);
  expect((await generate({ ...choices, worldBrief: "x".repeat(4001) })).status).toBe(400);
  expect(prompts).toHaveLength(0);
});

test("Enhance retries a Title too long for a cover", async () => {
  play(JSON.stringify({ text: "x".repeat(81) }), JSON.stringify({ text: "The Whale City" }));

  const response = await app.post("/enhance", { ...setup, field: "title", text: "whale city" });

  expect(await response.json()).toEqual({ text: "The Whale City" });
  expect(prompts).toHaveLength(2);
});

test.each(["name", "characterName"])("Enhance on a %s box writes only a name, retrying a reply that says more", async (field) => {
  play(JSON.stringify({ text: "Mara Vell, a smuggler who owes the harbour guild" }), JSON.stringify({ text: "Mara Vell" }));

  const response = await app.post("/enhance", { ...setup, field, text: "Mara", character: { name: "Mara", description: "A smuggler" } });

  expect(await response.json()).toEqual({ text: "Mara Vell" });
  expect(prompts).toHaveLength(2);
  expect(prompts[0]![0]!.content).toContain("only the name, in at most 5 words");
});

test("Enhance on the looks box keeps to thirty words, or the player's own length if longer, retrying one half over", async () => {
  play(
    JSON.stringify({ text: "tall ".repeat(46) }),
    JSON.stringify({ text: "Tall and lean, with a scar on one cheek." }),
    JSON.stringify({ text: "word ".repeat(40) }),
  );

  const short = await app.post("/enhance", { ...setup, field: "physicalTraits", text: "tall, scar" });
  const long = await app.post("/enhance", { ...setup, field: "physicalTraits", text: "word ".repeat(40) });

  expect(await short.json()).toEqual({ text: "Tall and lean, with a scar on one cheek." });
  expect(prompts[0]![0]!.content).toContain("at most 30 words");
  expect(prompts[0]![0]!.content).toContain("never clothing");
  expect(long.status).toBe(200);
  expect(prompts[2]![0]!.content).toContain("at most 40 words");
});

test("Enhance on the wearing and carrying box details only the player's items, as a list of at most forty words, retrying prose", async () => {
  play(
    JSON.stringify({ text: "item ".repeat(61) }),
    JSON.stringify({ text: "Rain falls. Your coat hangs heavy." }),
    JSON.stringify({ text: "oilskin coat, narrow single-edged knife" }),
  );

  const response = await app.post("/enhance", { ...setup, field: "inventory", text: "a coat and a knife" });

  expect(await response.json()).toEqual({ text: "oilskin coat, narrow single-edged knife" });
  const [system] = prompts[0]!;
  expect(system!.content).toContain("never add one");
  expect(system!.content).toContain("never prose");
  expect(system!.content).toContain("comma-separated list of items, in at most 40 words");
  expect(prompts).toHaveLength(3);
});

test("Enhance needs a field it knows", async () => {
  play(JSON.stringify({ text: "Unused" }));
  expect((await app.post("/enhance", { ...setup, field: "theme", text: "Ash" })).status).toBe(400);
  expect(prompts).toHaveLength(0);
});

/** A generated world's id, and how to change it and read each half back. */
async function heldWorld(world = generated()) {
  play(sheet, world);
  const { id } = (await generate()).body;
  return {
    id,
    edit: (edit: object) => app.post(`/worlds/${id}/edits`, edit),
    open: () => app.get(`/worlds/${id}`).then((r) => r.json()),
    secrets: () => app.get(`/worlds/${id}/secrets`).then((r) => r.json()),
  };
}
const refusal = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];

test("the player changes any part of the world before Begin, and the Save holds it as they wrote it", async () => {
  const { id, edit, open, secrets } = await heldWorld();
  expect(await open()).toEqual({ storyTime: { date: "3rd of Lowtide", timeOfDay: "dusk" } });
  const { lore } = await secrets();
  expect(lore.map(({ title, fixed }: { title: string; fixed: boolean }) => [title, fixed])).toEqual([
    ["The Tide Court", false],
    ["Calendar", true],
    ["Naming", true],
  ]);

  for (const change of [
    // Its hidden part is written with it.
    {
      edit: "lore",
      old: { at: 0, title: "The Tide Court" },
      entry: { title: "The Salt Court", content: "Its judges fine the guilty.", hidden: "The judges are drowned.", keywords: ["Salt Court", "judges"] },
    },
    { edit: "lore", old: null, entry: { title: "Mara", content: "A ferrywoman.", hidden: "", keywords: [] } },
    // One of the two always sent keeps its title and keywords, whatever is asked.
    { edit: "lore", old: { at: 2, title: "Naming" }, entry: { title: "Other", content: "Names are long.", hidden: "", keywords: ["x"] } },
    { edit: "plotThread", old: "The mayor is a drowned ghost.", new: "The mayor is a smuggler." },
    { edit: "plotThread", old: null, new: "The ferry is stolen." },
    { edit: "worldRule", old: null, new: "Iron floats." },
    { edit: "worldRule", old: "Magic does not exist.", new: null },
    { edit: "storyTime", date: "1st of Hightide", timeOfDay: "dawn" },
  ])
    expect((await edit(change)).status).toBe(200);

  const state = saveStore(savesDir).latestState(await saveWorld(id));
  expect(state.worldBible).toEqual([
    {
      title: "The Salt Court",
      keywords: ["Salt Court", "judges"],
      content: "Its judges fine the guilty.",
      hidden: "The judges are drowned.",
      alwaysOn: false,
    },
    { title: "Calendar", keywords: ["calendar", "date", "day"], content: "Days run in weeks of seven under the Tide Reckoning.", alwaysOn: true },
    { title: "Naming", keywords: ["name", "names", "naming"], content: "Names are long.", alwaysOn: true },
    { title: "Mara", keywords: ["Mara"], content: "A ferrywoman.", alwaysOn: false },
  ]);
  expect(state.plotThreads).toEqual(["The mayor is a smuggler.", "The ferry is stolen."]);
  expect(state.worldRules).toEqual(["Iron floats."]);
  expect(state.storyTime).toEqual({ day: 1, date: "1st of Hightide", timeOfDay: "dawn" });
  // The world and its sheet only: no edit asks the Narrator.
  expect(prompts).toHaveLength(2);
});

test("an edit that would leave a world a story can't use is refused, and changes nothing", async () => {
  const threads = Array.from({ length: 8 }, (_, index) => `Thread ${index}.`);
  const { id, edit, open, secrets } = await heldWorld(generated("", { plot_threads: threads }));
  const before = [await open(), await secrets()];
  const entry = { title: "calendar", content: "Mine.", hidden: "", keywords: [] };

  expect(await refusal(await edit({ edit: "plotThread", old: null, new: "A ninth." }))).toEqual([409, "A world holds at most 8 Plot Threads."]);
  expect(await refusal(await edit({ edit: "worldRule", old: "Magic does not exist.", new: null }))).toEqual([409, "A world needs at least one world rule."]);
  expect(await refusal(await edit({ edit: "lore", old: { at: 0, title: "The Tide Court" }, entry: null }))).toEqual([409, "A world needs at least one entry."]);
  expect(await refusal(await edit({ edit: "lore", old: { at: 1, title: "Calendar" }, entry: null }))).toEqual([409, "Every world needs its Calendar."]);
  expect(await refusal(await edit({ edit: "lore", old: null, entry }))).toEqual([409, "Another entry already has that name."]);
  expect(await refusal(await edit({ edit: "lore", old: { at: 0, title: "Nowhere" }, entry }))).toEqual([409, "That's no longer in this world."]);
  expect(await refusal(await edit({ edit: "plotThread", old: "Gone.", new: "x" }))).toEqual([409, "That's no longer in this world."]);
  expect((await edit({ edit: "plotThread", old: "Thread 0.", new: " " })).status).toBe(400);
  expect((await edit({ edit: "storyTime", date: "x".repeat(4001), timeOfDay: "dawn" })).status).toBe(400);
  expect([await open(), await secrets()]).toEqual(before);

  await saveWorld(id);
  expect((await edit({ edit: "worldRule", old: null, new: "Late." })).status).toBe(404);
  expect((await app.get(`/worlds/${id}/secrets`)).status).toBe(404);
});

test("of two Lore Entries a model gave one title, an edit changes only its own", async () => {
  const twin = (content: string) => ({ title: "Mara", keywords: ["Mara", "ferry", "river"], content });
  const { edit, secrets } = await heldWorld(generated("", { lore_entries: [twin("A ferrywoman."), twin("A magistrate.")] }));
  const second = { at: 1, title: "Mara" };

  expect((await edit({ edit: "lore", old: second, entry: { ...twin("A judge."), hidden: "She is drowned." } })).status).toBe(200);
  expect((await secrets()).lore.slice(0, 2)).toMatchObject([
    { content: "A ferrywoman.", hidden: "" },
    { content: "A judge.", hidden: "She is drowned." },
  ]);
});

test("a held world is read without its secrets, which come only when asked for", async () => {
  const hidden = `${SECRET}The judges are drowned.`;
  const lore_entries = [{ title: "The Tide Court", keywords: ["Tide Court", "the court", "magistrates"], content: "Its judges drown the guilty.", hidden }];
  const { open, secrets } = await heldWorld(generated(SECRET, { lore_entries, world_overview: "Rain falls." }));

  expect(await open()).toEqual({ storyTime: { date: "3rd of Lowtide", timeOfDay: "dusk" } });
  expect(await secrets()).toMatchObject({
    plotThreads: [`${SECRET}The mayor is a drowned ghost.`],
    worldRules: [`${SECRET}Magic does not exist.`],
    lore: [{ title: "The Tide Court", hidden }, { title: "Calendar" }, { title: "Naming" }],
  });
});

test("nothing the player can fetch without asking for the secrets reveals the World Bible, Plot Threads or world_rules, from draft to Save", async () => {
  play(
    sheet,
    generated(SECRET, { world_overview: "Rain never stops.", extra_notes: `${SECRET}unasked` }),
    generated(SECRET, { world_overview: "Rain falls." }),
    narration("The tide rises."),
  );

  const first = await (await app.post("/worlds", choices)).text();
  const { id: world } = JSON.parse(first) as { id: string };
  const second = await (await app.post(`/worlds/${world}/regenerate`, choices)).text();
  const id = await saveWorld(world);
  const turn = await fetch(app.url(`/saves/${id}/turns`), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ input: "I wade forward." }),
  }).then((r) => r.text());
  const snapshot = await app.get(`/saves/${id}/messages/2/snapshot`).then((r) => r.text());
  const everything = await allPlayerResponses(id);

  expect(turn).toContain("The tide rises.");
  expect(first + second + turn + snapshot + everything).not.toContain(SECRET);
  // Proves the markers really were generated and stored, so the check above can fail.
  expect(JSON.stringify(saveStore(savesDir).latestState(id))).toContain(SECRET);
});

test("the Narrator plays a wizard Save from its world, and the world survives duplicate, export and import", async () => {
  play(sheet, generated(), narration("You read the charges."));
  const { body } = await generate();
  const id = await saveWorld(body.id);

  await app.post(`/saves/${id}/turns`, { input: "I ask about the magistrates." });

  const prompt = JSON.stringify(prompts[2]);
  expect(prompt).toContain("Its judges drown the guilty.");
  // A thread only by its label, as the Turn never reads a truth.
  expect(prompt).not.toContain("The mayor is a drowned ghost.");
  expect(prompt).toContain(JSON.stringify('"thread":"1"').slice(1, -1));
  expect(prompt).toContain("Magic does not exist.");

  const saves = saveStore(savesDir);
  const original = saves.latestState(id);
  const copy = ((await (await app.post(`/saves/${id}/duplicate`, {})).json()) as { id: string }).id;
  const bytes = await (await app.get(`/saves/${id}/export`)).arrayBuffer();
  const imported = await fetch(app.url("/saves/import"), {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  expect(imported.status).toBe(201);
  const importedId = ((await imported.json()) as { id: string }).id;

  for (const saveId of [copy, importedId]) {
    expect(saves.latestState(saveId)).toEqual(original);
    expect(saves.read(saveId)).toEqual(saves.read(id));
  }
});

test("a Save from before Starting Hooks gains an empty one", async () => {
  play();
  const id = await app.createSave();
  {
    using db = new Database(join(savesDir, `${id}.sqlite`));
    db.run("ALTER TABLE save DROP COLUMN starting_hook; ALTER TABLE save DROP COLUMN pc_details; PRAGMA user_version = 2");
  }

  expect(saveStore(savesDir).read(id).startingHook).toBe("");
});
