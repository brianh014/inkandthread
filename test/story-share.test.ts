import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { zip } from "../scripts/zip";
import { OPENING_INPUT } from "../src/prompt-assembler";
import { InvalidSave, MAX_IMPORT_BYTES, SharedHistory, saveStore } from "../src/save-store";
import { readShare, STORY_FILE, unzipFiles, writeShare, zipFiles } from "../src/story-share";
import { png, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let saves: ReturnType<typeof saveStore>;

beforeEach(() => {
  folder = tempFolder();
  saves = saveStore(join(folder.path, "Saves"));
});

afterEach(() => folder.remove());

const CHOICES = ["Run.", "Hide.", "Call out."];

/** A Save as the New Story form and its opening leave one, with a Turn after it that no share may carry. */
function begunStory() {
  const id = saves.create({
    title: "The Drowned Bell",
    worldBrief: "A drowned city",
    pc: { name: "Ash", background: "A diver" },
    importantCharacters: [{ name: "Mara", description: "A bell-ringer", onCover: true }],
    opening: { plotThreads: ["Mara rings the bell to wake something."], worldRules: ["The tide never lies."] },
  });
  saves.setCover(id, png(1), "a cover");
  saves.addPortrait(id, 0, null, png(2), "the PC");
  // From the New Story form, so at the opening, as world-routes stores it.
  saves.addPortrait(id, 0, "Mara", png(3), "Mara");
  saves.commitTurn(id, 0, OPENING_INPUT, "The bell tolls under the water.", undefined, (state) => ({ ...state, looseEnds: ["Who rang it?"] }), CHOICES);
  saves.addSceneImage(id, 2, "The bell", png(4), "a bell", ["Mara"]);
  saves.commitTurn(id, 2, "I dive.", "Cold water closes over you.", undefined, (state) => ({ ...state, plotThreads: ["A LATER SECRET"] }));
  saves.addPortrait(id, 4, "Later Person", png(5));
  return id;
}

const shareOf = (id: string, pictures: "all" | "cover" | "none" = "all", from: "start" | "now" = "start") => writeShare(saves.shareOf(id, { from, pictures }));
const importOf = async (bytes: Uint8Array) => saves.importShared(await readShare(bytes, MAX_IMPORT_BYTES));

test("a shared story imports as a new Save at its opening, ready for the first move, with nothing after it", async () => {
  const id = begunStory();

  const copy = await importOf(shareOf(id));

  expect(saves.messages(copy)).toEqual([
    { id: 1, role: "player", text: OPENING_INPUT },
    { id: 2, role: "narrator", text: "The bell tolls under the water." },
  ]);
  expect(saves.latestChoices(copy)).toEqual(CHOICES);
  const state = saves.latestState(copy);
  expect(state.plotThreads).toEqual(["Mara rings the bell to wake something."]);
  expect(state.looseEnds).toEqual(["Who rang it?"]);
  expect(saves.setup(copy)).toMatchObject({ title: "The Drowned Bell", worldBrief: "A drowned city", pc: { name: "Ash", background: "A diver" } });
  expect(saves.cover(copy)).toEqual(png(1));
  expect(saves.portraits(copy).map(({ npc }) => npc)).toEqual([null, "Mara"]);
  expect(saves.sceneImage(copy, 2)).toEqual(png(4));
  // It plays on like any Save.
  saves.commitTurn(copy, 2, "I swim up.", "Air.", undefined, (s) => s);
  expect(saves.messages(copy)).toHaveLength(4);
});

test("a shared story keeps Own Plots, and one from before it has none", async () => {
  const id = saves.create({ worldBrief: "A drowned city", pc: { name: "Ash" }, ownPlots: true });
  saves.commitTurn(id, 0, OPENING_INPUT, "The bell tolls.", undefined, (state) => state, CHOICES);

  expect(saves.read(await importOf(shareOf(id))).ownPlots).toBe(true);
  expect(saves.read(await importOf(shareOf(begunStory()))).ownPlots).toBe(false);
});

test("a share holds the pictures asked for", async () => {
  const id = begunStory();

  const covered = await importOf(shareOf(id, "cover"));
  const bare = await importOf(shareOf(id, "none"));

  expect(saves.cover(covered)).toEqual(png(1));
  expect(saves.portraits(covered)).toHaveLength(2);
  expect(saves.sceneImages(covered)).toEqual([]);
  expect(saves.cover(bare)).toBeUndefined();
  expect(saves.portraits(bare)).toEqual([]);
});

test("a share is a zip of story.json, which reads and edits as JSON, and the pictures it names", async () => {
  const files = await unzipFiles(shareOf(begunStory()), MAX_IMPORT_BYTES);

  expect([...files.keys()].sort()).toEqual(["pictures/cover.png", "pictures/pc.png", "pictures/portrait-2.png", "pictures/scene-2.png", STORY_FILE]);
  const story = JSON.parse(new TextDecoder().decode(files.get(STORY_FILE)));
  expect(story).toMatchObject({ format: "inkandthread-story", version: 1, title: "The Drowned Bell" });
  expect(story.messages).toEqual([
    { role: "player", text: OPENING_INPUT },
    { role: "narrator", text: "The bell tolls under the water.", choices: CHOICES },
  ]);
  expect(story.pictures.portraits).toEqual([
    { name: null, message: 0, file: "pictures/pc.png", prompt: "the PC" },
    { name: "Mara", message: 0, file: "pictures/portrait-2.png", prompt: "Mara" },
  ]);
  expect(story.state.chapters).toEqual([]);
  expect(story.state.worldBrief).toBeUndefined();
});

test("a story.json changed by hand and zipped again by another tool, deflated in a folder, imports with the change", async () => {
  const files = await unzipFiles(shareOf(begunStory(), "none"), MAX_IMPORT_BYTES);
  const story = JSON.parse(new TextDecoder().decode(files.get(STORY_FILE)));
  story.pc.name = "Wren";
  story.state.plotThreads = ["A thread of my own."];
  delete story.state.looseEnds;

  const copy = await importOf(zip(`My story/${STORY_FILE}`, new TextEncoder().encode(JSON.stringify(story))));

  expect(saves.read(copy).pc.name).toBe("Wren");
  expect(saves.latestState(copy).plotThreads).toEqual(["A thread of my own."]);
  // A section left out takes its opening value, as an older share's would.
  expect(saves.latestState(copy).looseEnds).toEqual([]);
});

const refusal = (story: object, pictures: { name: string; data: Uint8Array }[] = []) =>
  importOf(zipFiles([{ name: STORY_FILE, data: new TextEncoder().encode(JSON.stringify(story)) }, ...pictures])).then(
    () => "imported",
    (error: Error) => (error instanceof InvalidSave ? error.message : `not refused: ${error}`),
  );

const minimal = {
  format: "inkandthread-story",
  version: 1,
  worldBrief: "A moon",
  pc: { name: "Ash" },
  messages: [
    { role: "player", text: OPENING_INPUT },
    { role: "narrator", text: "It begins." },
  ],
};

test("a share is refused, saying why, when it is from a newer version, names a missing picture, or holds what isn't a picture", async () => {
  expect(await refusal(minimal)).toBe("imported");
  expect(await refusal({ ...minimal, version: 2 })).toContain("newer version");
  expect(await refusal({ ...minimal, pc: {} })).toContain("pc.name");
  const cover = { cover: { file: "pictures/cover.png" } };
  expect(await refusal({ ...minimal, pictures: cover })).toContain("pictures/cover.png");
  expect(await refusal({ ...minimal, pictures: cover }, [{ name: "pictures/cover.png", data: new TextEncoder().encode("<svg/>") }])).toContain("isn't a PNG");
  expect(await refusal({ ...minimal, pictures: { portraits: [{ name: "../x", file: "../story.json" }] } })).toContain("pictures.portraits");
  expect(await refusal({ ...minimal, state: { plotThreads: "not a list" } })).toContain("state.plotThreads");
  expect(await refusal({ ...minimal, messages: [] })).toContain("messages");
  // A response with no player Message before it, as no Save can hold.
  expect(await refusal({ ...minimal, messages: [{ role: "narrator", text: "Hello." }] })).toContain("isn't a valid Save");
  // A picture on a player Message, which the schema allows but no Save holds.
  const scene = { scenes: [{ message: 1, file: "pictures/a.png" }] };
  expect(await refusal({ ...minimal, pictures: scene }, [{ name: "pictures/a.png", data: png(7) }])).toContain("isn't a valid Save");
  expect(saves.list()).toHaveLength(1);
});

test("a share is refused when a Chapter or Scene Memory names a Message past the story's end", async () => {
  const chapter = (lastMessage: number) => ({ ...minimal, state: { chapters: [{ lastMessage, title: "One" }] } });
  const memory = (firstMessage: number, lastMessage: number) => ({ ...minimal, state: { sceneMemories: [{ firstMessage, lastMessage, text: "Then." }] } });
  expect(await refusal(chapter(2))).toBe("imported");
  expect(await refusal(chapter(999))).toContain("Chapter");
  expect(await refusal(memory(1, 2))).toBe("imported");
  expect(await refusal(memory(1, 999))).toContain("Scene Memory");
  expect(await refusal(memory(0, 1))).toContain("Scene Memory");
});

test("a scene picture whose cast was never kept stays drawn from the cast, through a share and back", async () => {
  const story = { ...minimal, pictures: { scenes: [{ message: 2, file: "pictures/a.png" }] } };
  const id = await importOf(
    zipFiles([
      { name: STORY_FILE, data: new TextEncoder().encode(JSON.stringify(story)) },
      { name: "pictures/a.png", data: png(7) },
    ]),
  );
  const ref = saves.sceneImages(id)[0]!.messageId;
  expect(ref).toBe(2);
  expect(saves.pictured(id, { kind: "scene", ref })).toBeNull();

  const again = await importOf(shareOf(id));

  expect(saves.pictured(again, { kind: "scene", ref: saves.sceneImages(again)[0]!.messageId })).toBeNull();
});

test("a zip that is damaged, or unpacks larger than it claims, is refused", async () => {
  const good = zip(STORY_FILE, new TextEncoder().encode(JSON.stringify(minimal)));
  const damaged = Uint8Array.from(good);
  damaged[40] = (damaged[40]! + 1) % 256;
  // The sizes in both headers claim one byte fewer than the file unpacks to.
  const bomb = Uint8Array.from(good);
  const view = new DataView(bomb.buffer);
  const central = view.getUint32(bomb.length - 6, true);
  view.setUint32(22, view.getUint32(22, true) - 1, true);
  view.setUint32(central + 24, view.getUint32(central + 24, true) - 1, true);

  await expect(importOf(damaged)).rejects.toBeInstanceOf(InvalidSave);
  await expect(importOf(bomb)).rejects.toBeInstanceOf(InvalidSave);
  await expect(importOf(new TextEncoder().encode("PK\u0003\u0004 not really"))).rejects.toBeInstanceOf(InvalidSave);
});

test("a Save with an Important Character's portrait from the New Story form exports and imports", () => {
  const copy = saves.import(Uint8Array.from(saves.export(begunStory())));

  expect(saves.portraits(copy).map(({ npc }) => npc)).toEqual([null, "Mara", "Later Person"]);
});

test("the routes share a begun story as a zip named for it, refuse one not begun, and Import takes a share", async () => {
  const app = startApp(join(folder.path, "Saves"), scriptedTextProvider().textProvider);
  try {
    const id = begunStory();
    const empty = await app.createSave();

    const shared = await app.get(`/saves/${id}/share?pictures=cover`);
    const notBegun = await app.get(`/saves/${empty}/share`);
    const wrong = await app.get(`/saves/${id}/share?pictures=some`);
    const imported = await fetch(app.url("/saves/import"), {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: await shared.bytes(),
    });

    expect(shared.headers.get("content-type")).toBe("application/zip");
    expect(shared.headers.get("content-disposition")).toBe('attachment; filename="The-Drowned-Bell.zip"');
    expect(notBegun.status).toBe(409);
    expect(wrong.status).toBe(400);
    expect(imported.status).toBe(201);
    const { id: copy } = (await imported.json()) as { id: string };
    expect(saves.messages(copy)).toHaveLength(2);
  } finally {
    await app.stop();
  }
});

/** The story played on past its opening, with a Revert leaving a gap in its Message ids, a Chapter, a Scene Memory and a picture asked for. */
function playedOn() {
  const id = begunStory();
  saves.revert(id, 2);
  saves.commitTurn(id, 2, "I wait.", "Time passes.", undefined, (state) => ({
    ...state,
    chapters: [{ title: "The Bell", lastMessage: 6 }],
    sceneMemories: [{ firstMessage: 1, lastMessage: 6, text: "Ash heard the bell." }],
  }));
  saves.addRequestedImage(id, 6, "The tide", png(6), "the tide", []);
  return id;
}

test("a share from now carries the whole story, numbered from 1, with its Chapters, Scene Memories and pictures by those numbers", async () => {
  const copy = await importOf(shareOf(playedOn(), "all", "now"));

  expect(saves.messages(copy).map(({ id, text }) => [id, text])).toEqual([
    [1, OPENING_INPUT],
    [2, "The bell tolls under the water."],
    [3, "I wait."],
    [4, "Time passes."],
  ]);
  const state = saves.latestState(copy);
  expect(state.chapters).toEqual([{ title: "The Bell", lastMessage: 4 }]);
  expect(state.sceneMemories).toEqual([{ firstMessage: 1, lastMessage: 4, text: "Ash heard the bell." }]);
  expect(saves.sceneImage(copy, 2)).toEqual(png(4));
  expect(saves.requestedImages(copy).map(({ messageId }) => messageId)).toEqual([4]);
  expect(saves.read(copy).sharedUntil).toBe(4);
});

test("nothing reverts, replaces or duplicates from before a shared story's last Message, play after it is as any Save's, and shared again from the beginning it begins where its own share ended", async () => {
  const copy = await importOf(shareOf(playedOn(), "none", "now"));

  expect(() => saves.revert(copy, 2)).toThrow(SharedHistory);
  expect(() => saves.duplicate(copy, 3)).toThrow(SharedHistory);
  expect(() => saves.turnToReplace(copy, 4)).toThrow(SharedHistory);

  saves.commitTurn(copy, 4, "I swim up.", "Air.", undefined, (state) => ({ ...state, looseEnds: ["NEWER"] }));
  expect(saves.turnToReplace(copy, 6).input).toBe("I swim up.");

  // From the earliest state it holds.
  const again = await importOf(shareOf(copy, "none", "start"));
  expect(saves.messages(again)).toHaveLength(4);
  expect(saves.latestState(again).looseEnds).not.toContain("NEWER");

  saves.revert(copy, 4);
  expect(saves.messages(copy)).toHaveLength(4);
});

test("a share from now ends at the latest response, leaving out a move a Revert left unanswered", async () => {
  const id = begunStory();
  saves.revert(id, 3);

  const copy = await importOf(shareOf(id, "none", "now"));

  expect(saves.messages(copy).at(-1)).toMatchObject({ id: 2, role: "narrator" });
});
