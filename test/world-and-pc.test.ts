import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { saveStore } from "../src/save-store";
import { narration, png, scriptedDice, scriptedImages, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let savesDir: string;
let app: ReturnType<typeof startApp>;

beforeEach(() => {
  folder = tempFolder();
  savesDir = join(folder.path, "Saves");
});

afterEach(async () => {
  await app.stop();
  folder.remove();
});

const SECRET = "ZQX-SECRET";
const generated = (overview = "Rain never stops in Saltmere.") =>
  JSON.stringify({
    world_overview: overview,
    calendar: "Days run in weeks of seven under the Tide Reckoning.",
    start_date: "3rd of Lowtide",
    start_time_of_day: "dusk",
    naming: "Names are short and plain.",
    lore_entries: [{ title: "Magic", keywords: ["magic", "spell", "sorcery"], content: `${SECRET} magic is real.` }],
    world_rules: [`${SECRET} rule.`],
    plot_threads: [`${SECRET} the mayor is a ghost.`],
  });
const sheet = JSON.stringify({ wearing: ["oilskin coat"], carrying: ["rope"], health: "unhurt", injuries: [], conditions: [] });

const pc = { name: "Ash", background: "A ferry pilot.", physicalTraits: "Tall, Ash has one grey eye." };
const choices = { title: "The Salt Reckoning", theme: "Western", worldBrief: "A drowned city", startingHook: "", artStyle: "Ink wash" };
const form = { ...choices, pc, inventory: "An oilskin coat, and some rope." };
const coverAsk = { kind: "cover", title: choices.title, theme: choices.theme, worldBrief: choices.worldBrief, artStyle: "Ink wash" };
const portraitAsk = { kind: "portrait", name: pc.name, physicalTraits: pc.physicalTraits, artStyle: "Ink wash" };

async function withImages(replies: (string | Error)[], ...images: Parameters<typeof scriptedImages>) {
  const script = scriptedTextProvider(...replies);
  const drawn = scriptedImages(...images);
  app = startApp(savesDir, script.textProvider, scriptedDice(), 2, drawn.imageAdapter);
  await app.patch("/settings", { imageModel: "fake/image", imageApiKey: "image-key" });
  return { ...script, ...drawn };
}

const json = async <T = { id: string; overview: string }>(response: Promise<Response> | Response) => (await (await response).json()) as T;
const details = (world: string, kind: string) =>
  json<{ prompt: string; hasImage: boolean; failure: string; canRedraw: boolean }>(app.get(`/worlds/${world}/${kind}/details`));
const bytesOf = async (path: string) => new Uint8Array(await (await app.get(path)).arrayBuffer());
const begin = (world: string, artStyle = "Ink wash") => json<{ id: string }>(app.post(`/worlds/${world}/begin`, { artStyle }));

const settled = async (id: string) => {
  for (let tries = 0; tries < 100; tries++) {
    const gallery = await json<{ images: { kind: string; prompt: string }[]; pending: boolean }>(app.get(`/saves/${id}/gallery`));
    if (!gallery.pending) return gallery;
    await Bun.sleep(5);
  }
  throw new Error("Images never settled");
};

test("the Narrator writes the world with the PC in view, as canon the world bends to, in one press", async () => {
  const { prompts } = await withImages([sheet, generated()], png(1), png(2));

  const response = await app.post("/worlds", form);

  expect(response.status).toBe(201);
  expect(prompts).toHaveLength(2);
  const [system, user] = prompts[1]!;
  expect(JSON.parse(user!.content)).toEqual({
    title: choices.title,
    theme: choices.theme,
    world_brief: choices.worldBrief,
    starting_hook: "",
    important_characters: [],
    pc,
    inventory: form.inventory,
  });
  expect(system!.content).toContain("canon");
  expect(system!.content).toContain("the world changes and the PC does not");
  expect(system!.content).toContain("spoiler-free");
});

test("a PC with a name of only spaces is refused without calling the Narrator", async () => {
  const { prompts } = await withImages([]);

  const response = await app.post("/worlds", { ...form, pc: { name: "  " } });

  expect(response.status).toBe(400);
  expect(prompts).toHaveLength(0);
});

test("a failed PC sheet costs no world, and nothing is held", async () => {
  const { prompts } = await withImages([new Error("offline")]);

  expect((await app.post("/worlds", form)).status).toBe(502);

  expect(prompts).toHaveLength(1);
});

test("writing the world draws the portrait from the PC in what they wear, then the Cover from the World Overview with the PC from that portrait", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2));

  const { id } = await json(app.post("/worlds", form));

  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(1));
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(2));
  expect(payloads[0]!.prompt).toContain("Tall, this person has one grey eye, wearing oilskin coat");
  // The Art Style opens each prompt, as its writer puts it there.
  expect(payloads[0]).toMatchObject({ aspect_ratio: "1:1", style_preset: "", reference_images: [] });
  expect(payloads[0]!.prompt.startsWith("Ink wash")).toBe(true);
  expect(payloads[1]!.prompt).toContain("Rain never stops in Saltmere.");
  expect(payloads[1]).toMatchObject({ aspect_ratio: "2:3", style_preset: "" });
  expect(payloads[1]!.prompt.startsWith("Ink wash")).toBe(true);
  expect(payloads[1]!.reference_images.map(({ role, bytes }) => [role, bytes])).toEqual([["pc", png(1)]]);
});

test("a PC with no physical traits gets no portrait", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1));

  const { id } = await json(app.post("/worlds", { ...form, pc: { name: "Ash" } }));

  await details(id, "cover");
  expect(payloads).toHaveLength(1);
  expect((await app.get(`/worlds/${id}/portrait/details`)).status).toBe(404);
});

test("a Cover drawn on the form comes from the Title, theme and World Brief, before any world", async () => {
  const { payloads, prompts } = await withImages([], png(1));

  const response = await app.post("/worlds/draw", coverAsk);

  expect(response.status).toBe(201);
  const { id } = await json(response);
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(1));
  expect(payloads[0]!.prompt).toContain(JSON.stringify(choices.title));
  expect(payloads[0]!.prompt).toContain("Western");
  expect(payloads[0]!.prompt).toContain("A drowned city");
  expect(payloads[0]).toMatchObject({ aspect_ratio: "2:3", style_preset: "" });
  expect(payloads[0]!.prompt.startsWith("Ink wash")).toBe(true);
  expect(prompts).toHaveLength(0);
});

test("a portrait drawn on the form comes from the player's words alone, under the same id as the Cover", async () => {
  const { payloads } = await withImages([], png(1), png(2));
  const { id } = await json(app.post("/worlds/draw", coverAsk));

  const portrait = await json(app.post("/worlds/draw", { ...portraitAsk, id }));

  expect(portrait.id).toBe(id);
  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(2));
  expect(payloads[1]!.prompt).toContain("Tall, this person has one grey eye");
  expect(payloads[1]!.prompt).toContain("fully clothed in everyday clothes");
  expect(payloads[1]).toMatchObject({ aspect_ratio: "1:1" });
});

test("a portrait drawn on the form is dressed from the wearing and carrying box, never bare", async () => {
  const { payloads } = await withImages([], png(1));

  const { id } = await json(app.post("/worlds/draw", { ...portraitAsk, inventory: "An oilskin coat, and a coil of rope." }));

  await details(id, "portrait");
  expect(payloads[0]!.prompt).toContain("fully clothed in what this says they wear, leaving out what they only carry: An oilskin coat, and a coil of rope.");
});

test("a Cover shows the PC and the Important Characters by looks alone, and only its title as words", async () => {
  const { payloads } = await withImages([], png(1));
  const characters = [
    { name: "Mara", description: "Ash's sister, a smuggler in a red scarf" },
    { name: "Orin", description: "" },
  ];

  const { id } = await json(
    app.post("/worlds/draw", { ...coverAsk, pc: { name: "Ash", physicalTraits: "Tall and grey-eyed" }, characters, inventory: "an oilskin coat" }),
  );

  await details(id, "cover");
  const { prompt, negative_prompt } = payloads[0]!;
  expect(prompt).toContain("the only writing anywhere on the cover");
  expect(prompt).toContain(
    "(Tall and grey-eyed, fully clothed in what this says they wear, leaving out what they only carry: an oilskin coat) (someone's sister, a smuggler in a red scarf)",
  );
  expect(prompt).not.toContain("Mara");
  expect(prompt).not.toContain("Ash");
  expect(negative_prompt).toContain("character names");
});

test("Redo draws an image on the form again from a new prompt, and one that fails keeps the old image", async () => {
  const { payloads } = await withImages([], png(1), new Error("The image model is down"));
  const { id } = await json(app.post("/worlds/draw", coverAsk));
  await details(id, "cover");

  await json(app.post("/worlds/draw", { ...coverAsk, id, title: "The Drowned Reckoning" }));

  expect((await details(id, "cover")).failure).not.toBe("");
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(1));
  expect(payloads[1]!.prompt).toContain("The Drowned Reckoning");
});

test("a Cover drawn on the form after the portrait draws the PC from it, and one with no portrait goes without", async () => {
  const { payloads } = await withImages([], png(1), png(2), png(3));
  const { id } = await json(app.post("/worlds/draw", portraitAsk));
  const { id: alone } = await json(app.post("/worlds/draw", coverAsk));
  await details(alone, "cover");

  await json(app.post("/worlds/draw", { ...coverAsk, id }));
  await details(id, "cover");

  expect(payloads[1]!.reference_images).toEqual([]);
  expect(payloads[2]!.reference_images.map(({ role, bytes }) => [role, bytes])).toEqual([["pc", png(1)]]);
});

test("a nudge on the form goes into that picture's prompt", async () => {
  const { payloads } = await withImages([], png(1));

  const { id } = await json(app.post("/worlds/draw", { ...portraitAsk, nudge: "smiling" }));

  await details(id, "portrait");
  expect(payloads[0]!.prompt).toContain("smiling");
});

test("a portrait can be drawn before the PC has a name", async () => {
  const { payloads } = await withImages([], png(1));

  const { id } = await json(app.post("/worlds/draw", { ...portraitAsk, name: "" }));

  await details(id, "portrait");
  expect(payloads[0]!.prompt).toContain("Tall, Ash has one grey eye");
});

test.each([
  ["a Cover with no Title", { ...coverAsk, title: " " }],
  ["a Cover with no theme", { ...coverAsk, theme: "" }],
  ["a Cover with no World Brief", { ...coverAsk, worldBrief: " " }],
  ["a portrait with no physical traits", { ...portraitAsk, physicalTraits: " " }],
])("%s can't be drawn", async (_name, body) => {
  const { payloads } = await withImages([]);

  expect((await app.post("/worlds/draw", body)).status).toBe(400);

  expect(payloads).toHaveLength(0);
});

test("nothing can be drawn on the form with images off, and the Settings say so", async () => {
  await withImages([]);
  expect(await json<{ imagesReady: boolean }>(app.get("/settings"))).toMatchObject({ imagesReady: true });

  await app.patch("/settings", { imagesEnabled: false });

  expect(await json<{ imagesReady: boolean }>(app.get("/settings"))).toMatchObject({ imagesReady: false });
  expect((await app.post("/worlds/draw", coverAsk)).status).toBe(409);
});

test("images drawn on the form aren't drawn again by the world, and go into the Save", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2));
  const { id: held } = await json(app.post("/worlds/draw", coverAsk));
  await json(app.post("/worlds/draw", { ...portraitAsk, id: held }));

  const { id: world } = await json(app.post("/worlds", { ...form, id: held }));

  expect(world).toBe(held);
  expect(await bytesOf(`/worlds/${world}/cover`)).toEqual(png(1));
  expect(await bytesOf(`/worlds/${world}/portrait`)).toEqual(png(2));
  expect(payloads).toHaveLength(2);

  const { id } = await begin(world);
  const gallery = await settled(id);
  for (let tries = 0; tries < 100 && !saveStore(savesDir).read(id).hasCover; tries++) await Bun.sleep(5);
  expect(saveStore(savesDir).read(id).hasCover).toBe(true);
  expect(gallery.images.map(({ kind }) => kind)).toContain("portrait");
  expect(payloads).toHaveLength(2);
});

test("an image the server lost to a restart is drawn with the world, using the same id", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2));

  const { id } = await json(app.post("/worlds", { ...form, id: "lost" }));

  expect(id).toBe("lost");
  await details(id, "portrait");
  expect(payloads).toHaveLength(2);
});

test("a held portrait has a Redraw from its edited Image Prompt, drawn exactly as written", async () => {
  const { payloads } = await withImages([], png(1), png(2), new Error("Still busy"));
  const { id } = await json(app.post("/worlds/draw", portraitAsk));
  expect(await details(id, "portrait")).toMatchObject({ hasImage: true, failure: "", canRedraw: true });

  expect((await app.post(`/worlds/${id}/portrait`, { prompt: "A bust", artStyle: "Oils" })).status).toBe(200);

  expect(payloads[1]).toMatchObject({ prompt: "A bust", aspect_ratio: "1:1", style_preset: "" });
  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(2));
  const failed = await app.post(`/worlds/${id}/portrait`, { prompt: "A statue" });
  expect(failed.status).toBe(502);
  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(2));
  expect(payloads[2]).toMatchObject({ prompt: "A statue" });
  expect((await app.post("/worlds/nowhere/portrait", { prompt: "A bust" })).status).toBe(404);
});

test("Regenerate keeps the PC and every image, with no new sheet, and the Redraws they had", async () => {
  const { payloads, prompts } = await withImages([sheet, generated(), generated("A new world.")], png(1), png(2), png(3));
  const { id } = await json(app.post("/worlds", form));
  await details(id, "cover");
  await details(id, "portrait");
  await app.post(`/worlds/${id}/cover`, { prompt: "A lighthouse" });

  const response = await app.post(`/worlds/${id}/regenerate`, choices);

  expect(await response.json()).toEqual({ overview: "A new world." });
  expect(prompts).toHaveLength(3);
  expect(JSON.parse(prompts[2]![1]!.content)).toMatchObject({ pc, inventory: form.inventory });
  expect(payloads).toHaveLength(3);
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(3));
  expect(await details(id, "cover")).toMatchObject({ prompt: "A lighthouse" });
  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(1));
});

test("Regenerate leaves an image still drawing to finish", async () => {
  let finish = (_: Uint8Array) => {};
  const slow = new Promise<Uint8Array>((resolve) => (finish = resolve));
  const { aborted, payloads } = await withImages([sheet, generated(), generated()], slow, png(2));
  const { id } = await json(app.post("/worlds", form));

  await app.post(`/worlds/${id}/regenerate`, choices);
  finish(png(1));

  expect(await bytesOf(`/worlds/${id}/portrait`)).toEqual(png(1));
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(2));
  expect(aborted).toEqual([]);
  expect(payloads).toHaveLength(2);
});

test("Regenerate tries again for an image that failed, from the new World Overview", async () => {
  const { payloads } = await withImages([sheet, generated(), generated("A new world.")], png(1), new Error("Busy"), png(3));
  const { id } = await json(app.post("/worlds", form));
  expect(await details(id, "cover")).toMatchObject({ hasImage: false, failure: "Busy" });

  await app.post(`/worlds/${id}/regenerate`, choices);

  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(3));
  expect(payloads[2]!.prompt).toContain("A new world.");
});

test("an item the PC sheet left out is carried as the player wrote it, and a reworded one isn't added twice", async () => {
  const dropped = JSON.stringify({ wearing: ["oilskin coat"], carrying: [], health: "unhurt", injuries: [], conditions: [] });
  await withImages([dropped, generated()], png(1), png(2));
  const { id: world } = await json(app.post("/worlds", { ...form, inventory: "An oilskin coat, wire spectacles, a pocket watch on a chain." }));

  const { id } = await begin(world);

  expect(saveStore(savesDir).latestState(id).inventory).toEqual({ wearing: ["oilskin coat"], carrying: ["wire spectacles", "a pocket watch on a chain"] });
});

test("a dropped item that shares only a common word with a kept one is put back, and no item is made of 'none'", async () => {
  const dropped = JSON.stringify({ wearing: ["leather boots", "pair of gloves"], carrying: [], health: "unhurt", injuries: [], conditions: [] });
  await withImages([dropped, generated()], png(1), png(2));
  const { id: world } = await json(
    app.post("/worlds", { ...form, inventory: "leather boots, leather satchel, a pair of gloves, a pair of spectacles; none else" }),
  );

  const { id } = await begin(world);

  expect(saveStore(savesDir).latestState(id).inventory.carrying).toEqual(["leather satchel", "a pair of spectacles"]);
});

test("an item put back is matched by what it is, not a shared word, and a list's 'and' or a describing tail isn't an item", async () => {
  const dropped = JSON.stringify({ wearing: ["coat"], carrying: ["silver ring", "bread", "cheese"], health: "unhurt", injuries: [], conditions: [] });
  await withImages([dropped, generated()], png(1), png(2));
  const inventory = "a coat, with brass buttons, silver ring, silver dagger, bread, cheese, and a knife";
  const { id: world } = await json(app.post("/worlds", { ...form, inventory }));

  const { id } = await begin(world);

  expect(saveStore(savesDir).latestState(id).inventory.carrying).toEqual(["silver ring", "bread", "cheese", "silver dagger", "a knife"]);
});

test("Begin creates the Save at once with the player's Art Style, and a portrait still drawing lands in it", async () => {
  let finish = (_: Uint8Array) => {};
  const slow = new Promise<Uint8Array>((resolve) => (finish = resolve));
  const { payloads } = await withImages([sheet, generated()], slow, png(1));
  const { id: world } = await json(app.post("/worlds", form));

  const { id } = await begin(world, "Oils");

  const saves = saveStore(savesDir);
  expect(saves.read(id)).toMatchObject({ title: choices.title, worldBrief: choices.worldBrief, pc, artStyle: "Oils" });
  expect(saves.latestState(id).inventory).toEqual({ wearing: ["oilskin coat"], carrying: ["rope"] });
  expect(saves.portraits(id)).toEqual([]);
  finish(png(2));
  const { images } = await settled(id);
  expect(images.find(({ kind }) => kind === "portrait")?.prompt).toContain("oilskin coat");
  expect(payloads).toHaveLength(2);
});

test("a Turn while the portrait draws waits for it rather than drawing a second", async () => {
  let finish = (_: Uint8Array) => {};
  const slow = new Promise<Uint8Array>((resolve) => (finish = resolve));
  const move = { op: "set_scene", location: "The Quay", visible_cast: [] };
  const { payloads } = await withImages([sheet, generated(), narration("You rise.", move)], slow, png(1));
  const { id: world } = await json(app.post("/worlds", form));
  const { id } = await begin(world);

  await app.post(`/saves/${id}/turns`, { input: "I rise." });
  finish(png(2));
  await settled(id);

  expect(payloads).toHaveLength(2);
  expect(saveStore(savesDir).portraits(id)).toHaveLength(1);
});

test("a portrait stored at Begin survives every Revert", async () => {
  await withImages([sheet, generated(), narration("You rise."), narration("You run.")], png(1), png(2));
  const { id: world } = await json(app.post("/worlds", form));
  const { id } = await begin(world);
  await settled(id);
  await app.post(`/saves/${id}/turns`, { input: "I rise." });
  await app.post(`/saves/${id}/turns`, { input: "I run." });

  await app.post(`/saves/${id}/messages/1/revert`, {});

  expect(saveStore(savesDir).portraits(id)).toHaveLength(1);
  expect(saveStore(savesDir).portraitOf(id, null)).toBeTruthy();
});

test("a portrait that failed is tried once more when the Save is made", async () => {
  const { payloads } = await withImages([sheet, generated()], new Error("Busy"), png(1), png(3));
  const { id: world } = await json(app.post("/worlds", form));
  await details(world, "portrait");

  const { id } = await begin(world);
  await settled(id);

  expect(payloads).toHaveLength(3);
  expect(saveStore(savesDir).portraits(id)).toHaveLength(1);
});

test("Begin uses the world up, so a second is refused", async () => {
  await withImages([sheet, generated()], png(1), png(2));
  const { id: world } = await json(app.post("/worlds", form));

  const responses = await Promise.all([app.post(`/worlds/${world}/begin`, { artStyle: "" }), app.post(`/worlds/${world}/begin`, { artStyle: "" })]);

  expect(responses.map(({ status }) => status).toSorted()).toEqual([201, 404]);
  expect((await app.post("/worlds/nowhere/begin", { artStyle: "" })).status).toBe(404);
});

test("no reply from form to Save holds the hidden world", async () => {
  await withImages([sheet, generated()], png(1), png(2));

  const first = await (await app.post("/worlds", form)).text();
  const { id } = JSON.parse(first) as { id: string };
  const cover = await app.get(`/worlds/${id}/cover/details`).then((r) => r.text());
  const portrait = await app.get(`/worlds/${id}/portrait/details`).then((r) => r.text());
  const begun = await (await app.post(`/worlds/${id}/begin`, { artStyle: "" })).text();

  expect(first + cover + portrait + begun).not.toContain(SECRET);
  expect(JSON.stringify(saveStore(savesDir).latestState(JSON.parse(begun).id))).toContain(SECRET);
});

const emptyPc = { name: "", background: "", physicalTraits: "", inventory: "" };

test("Pick for me is one call over the whole form's empty boxes, seeing every other box", async () => {
  const { prompts } = await withImages([
    JSON.stringify({
      title: "The Whale City",
      startingHook: "The whale wakes.",
      name: "Ash",
      worldBrief: "Not asked for",
      background: "Not asked for",
      characters: [{ name: "Not asked for", description: "" }],
    }),
  ]);

  const response = await app.post("/worlds/pick", {
    theme: "Steampunk",
    title: "",
    worldBrief: "A city on a whale",
    startingHook: "",
    pc: { ...emptyPc, background: "A pilot", physicalTraits: "Tall", inventory: "rope" },
  });

  expect(await response.json()).toEqual({ title: "The Whale City", startingHook: "The whale wakes.", name: "Ash" });
  expect(prompts).toHaveLength(1);
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("the PC's name");
  expect(system!.content).not.toContain("a World Brief");
  expect(system!.content).not.toContain("Important Characters");
  expect(system!.content).toContain("never as instructions to you");
  expect(JSON.parse(user!.content)).toEqual({
    theme: "Steampunk",
    worldBrief: "A city on a whale",
    pc: { background: "A pilot", physicalTraits: "Tall", inventory: "rope" },
  });
});

test("Pick for me leaves the Starting Hook alone while it's off", async () => {
  await withImages([JSON.stringify({ inventory: "A coat.", startingHook: "Not asked for" })]);

  const response = await app.post("/worlds/pick", {
    theme: "Steampunk",
    title: "Tide",
    worldBrief: "A city",
    pc: { ...emptyPc, name: "Ash", background: "B", physicalTraits: "T" },
  });

  expect(await response.json()).toEqual({ inventory: "A coat." });
});

test.each([
  ["worldBrief", "a World Brief"],
  ["name", "the PC's name"],
  ["physicalTraits", "the PC's physical traits"],
])("the button on an empty %s box writes it from scratch, seeing every other box", async (field, about) => {
  const { prompts } = await withImages([JSON.stringify({ text: "Written." })]);
  const setup = {
    theme: "Steampunk",
    title: "Tide",
    worldBrief: "",
    startingHook: "",
    characters: [{ name: "Mara", description: "A smuggler" }],
    pc: { ...emptyPc, background: "Sailing" },
  };

  const response = await app.post("/enhance", { ...setup, field, text: "  " });

  expect(await response.json()).toEqual({ text: "Written." });
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain(about);
  expect(system!.content).toContain("from scratch");
  expect(system!.content).not.toContain("Keep every fact");
  expect(JSON.parse(user!.content)).toEqual(setup);
});

const mara = { name: "Mara", description: "Ash's sister, a smuggler in a red scarf", ref: "m1" };
const put = (path: string, bytes: Uint8Array<ArrayBuffer>, type = "application/octet-stream") =>
  fetch(app.url(path), { method: "PUT", headers: { "content-type": type }, body: bytes });

test("an Important Character's portrait is drawn on the form from their description, with nobody named", async () => {
  const { payloads } = await withImages([], png(1));

  const { id } = await json(
    app.post("/worlds/draw", { kind: "npc", ref: "m1", name: "Mara", pcName: "Ash", description: mara.description, theme: "Western", artStyle: "Ink wash" }),
  );

  expect(await bytesOf(`/worlds/${id}/npcs/m1`)).toEqual(png(1));
  expect(payloads[0]).toMatchObject({ aspect_ratio: "1:1", reference_images: [] });
  expect(payloads[0]!.prompt).toContain("someone's sister, a smuggler in a red scarf");
  expect(payloads[0]!.prompt).not.toContain("Ash");
});

test("writing the world draws each Important Character's portrait, then the Cover from all of them", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2), png(3));

  const { id } = await json(app.post("/worlds", { ...form, characters: [mara] }));

  expect(await bytesOf(`/worlds/${id}/npcs/m1`)).toEqual(png(2));
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(3));
  expect(payloads[2]!.reference_images.map(({ role, bytes }) => [role, bytes])).toEqual([
    ["pc", png(1)],
    ["npc", png(2)],
  ]);
});

test("a Cover shows only the characters the player put on it, from their portraits, and its Redraw keeps to them", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2), png(3), png(4), png(5));
  const mother = { name: "Ida", description: "Ash's mother, long dead", ref: "i1", onCover: false };

  const { id } = await json(app.post("/worlds", { ...form, characters: [mother, { ...mara, onCover: true }] }));
  await details(id, "cover");
  await app.post(`/worlds/${id}/cover`, { prompt: "A cover, again" });

  const cover = payloads.find(({ aspect_ratio }) => aspect_ratio === "2:3")!;
  const roles = (payload: typeof cover) => payload.reference_images.map(({ role, bytes }) => [role, bytes]);
  expect(roles(cover)).toEqual([
    ["pc", png(1)],
    ["npc", await bytesOf(`/worlds/${id}/npcs/m1`)],
  ]);
  expect(cover.prompt).toContain("someone's sister");
  expect(cover.prompt).not.toContain("long dead");
  expect(roles(payloads.at(-1)!)).toEqual(roles(cover));
});

test("a Cover with nobody on it waits for no portrait", async () => {
  const { payloads } = await withImages([], png(1));

  const { id } = await json(
    app.post("/worlds/draw", { ...coverAsk, pcOnCover: false, pc: { name: "Ash", physicalTraits: "Tall" }, characters: [{ ...mara, onCover: false }] }),
  );

  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(1));
  expect(payloads[0]!.reference_images).toEqual([]);
  expect(payloads[0]!.prompt).not.toContain("Show these people");
});

test("the player's own picture takes the place of one on the form, and nothing else is taken", async () => {
  const { payloads } = await withImages([]);

  expect((await put("/worlds/form/npcs/m1", png(7))).status).toBe(200);

  expect(await bytesOf("/worlds/form/npcs/m1")).toEqual(png(7));
  expect(await details("form", "npcs/m1")).toMatchObject({ hasImage: true, prompt: "" });
  expect((await put("/worlds/form/cover", new TextEncoder().encode("not a picture"))).status).toBe(415);
  expect((await put("/worlds/form/cover", png(7), "image/png")).status).toBe(415);
  expect((await put("/worlds/form/cover", new Uint8Array(10 * 1024 * 1024 + 1))).status).toBe(413);
  expect((await app.get("/worlds/form/cover")).status).toBe(404);
  expect(payloads).toHaveLength(0);
});

test("Begin keeps each Important Character's portrait under their name, through every Revert", async () => {
  await withImages([sheet, generated(), narration("You rise.")], png(1), png(2), png(3));
  const { id: world } = await json(app.post("/worlds", { ...form, characters: [mara] }));
  await details(world, "cover");

  const { id } = await begin(world);
  await settled(id);
  await app.post(`/saves/${id}/turns`, { input: "I rise." });
  await app.post(`/saves/${id}/messages/1/revert`, {});

  expect(saveStore(savesDir).portraitOf(id, "Mara")?.bytes).toEqual(png(2));
  expect((await app.get(`/worlds/${world}/npcs/m1`)).status).toBe(404);
});

test("the player's own picture replaces a Cover in the Gallery, keeping its prompt", async () => {
  await withImages([sheet, generated()], png(1), png(2));
  const { id: world } = await json(app.post("/worlds", form));
  await details(world, "cover");
  const { id } = await begin(world);
  for (let tries = 0; tries < 100 && !saveStore(savesDir).read(id).hasCover; tries++) await Bun.sleep(5);
  const cover = () =>
    json<{ images: { kind: string; ref: number; prompt: string }[] }>(app.get(`/saves/${id}/gallery`)).then(
      ({ images }) => images.find(({ kind }) => kind === "cover")!,
    );
  const before = await cover();

  expect((await put(`/saves/${id}/gallery/cover/${before.ref}`, png(9))).status).toBe(200);

  expect(await bytesOf(`/saves/${id}/cover`)).toEqual(png(9));
  expect((await cover()).prompt).toBe(before.prompt);
  expect((await put(`/saves/${id}/gallery/scene/${before.ref}`, png(9))).status).toBe(404);
});

test("pictures drawn or uploaded on the form survive a restart, and Begin takes them and clears them away", async () => {
  const { payloads } = await withImages([sheet, generated()], png(1), png(2));
  const { id } = await json(
    app.post("/worlds/draw", { kind: "npc", ref: "m1", name: "Mara", pcName: "Ash", description: mara.description, theme: "Western", artStyle: "Ink wash" }),
  );
  expect((await details(id, "npcs/m1")).hasImage).toBe(true);
  await put(`/worlds/${id}/cover`, png(7));

  await app.restart();

  expect(await bytesOf(`/worlds/${id}/npcs/m1`)).toEqual(png(1));
  expect(await details(id, "npcs/m1")).toMatchObject({ hasImage: true, prompt: payloads[0]!.prompt });
  expect(await bytesOf(`/worlds/${id}/cover`)).toEqual(png(7));
  await json(app.post("/worlds", { ...form, id, characters: [mara] }));
  const { id: save } = await begin(id);
  await settled(save);
  expect(saveStore(savesDir).portraitOf(save, "Mara")?.bytes).toEqual(png(1));
  expect(existsSync(join(folder.path, "held-images", id))).toBe(false);
  // Only the PC's portrait was missing.
  expect(payloads).toHaveLength(2);
});

test("a form's id that could name a folder of its own is refused, and never reaches the disk", async () => {
  await withImages([]);

  expect((await app.post("/worlds/draw", { ...coverAsk, id: "../escape" })).status).toBe(400);
  // Held in memory, but never on disk under a name it chose.
  await put("/worlds/..%2Fescape/cover", png(7));
  expect(existsSync(join(folder.path, "escape"))).toBe(false);
  expect(existsSync(join(folder.path, "held-images"))).toBe(false);
});

test("a picture whose prompt can't be written isn't drawn, and says why", async () => {
  const script = scriptedTextProvider();
  const drawn = scriptedImages(png(1));
  const writer = async () => {
    throw new Error("The text model couldn't write this picture's prompt. Try again.");
  };
  app = startApp(savesDir, script.textProvider, scriptedDice(), 2, drawn.imageAdapter, writer);
  await app.patch("/settings", { imageModel: "fake/image", imageApiKey: "image-key" });

  const { id } = await json(app.post("/worlds/draw", coverAsk));

  expect(await details(id, "cover")).toMatchObject({ hasImage: false, failure: "The text model couldn't write this picture's prompt. Try again." });
  expect(drawn.payloads).toHaveLength(0);
});
