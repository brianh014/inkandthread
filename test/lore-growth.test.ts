import { afterAll, afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { startServer } from "../src/rest-api";
import { saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";
import { logOf, narration, scriptedDice, scriptedImages, scriptedTextProvider, tempFolder } from "./support";

const folder = tempFolder();
let server: ReturnType<typeof startServer>;
afterEach(async () => {
  await server.stop(true);
});
afterAll(() => folder.remove());

// Plays to the world's moving on, where the Scribe answers the Lore call with lore, and gives back the World Bible after.
async function grow(lore: unknown) {
  const savesDir = join(folder.path, "Saves");
  const settings = settingsStore(join(folder.path, "settings.json"));
  settings.update({ textModel: "narrator/model" });
  const THIEF = "A thief plans to rob the library at the next high tide.";
  const narrator = scriptedTextProvider(
    narration("Ash meets Mother Gray, who has kept the ferry since the flood.", {
      op: "set_story_time",
      days_passed: 1,
      date: "2nd of Thaw",
      time_of_day: "dawn",
    }),
    JSON.stringify({ left: [{ thread: THIEF, answer: null, question: "Whether the theft happens." }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const scribe = scriptedTextProvider(
    // Upkeep's, then the Lore call's, then Upkeep's again.
    JSON.stringify({ state_operations: [] }),
    JSON.stringify(lore),
    JSON.stringify({ state_operations: [] }),
  );
  server = startServer({
    savesDir,
    settings,
    textProvider: narrator.textProvider,
    reviewProvider: scribe.textProvider,
    imageAdapter: scriptedImages().imageAdapter,
    dice: scriptedDice(),
    nearMissMargin: 2,
    port: 0,
    moveWorld: true,
    writePicture: async (_ask, _style, fallback) => fallback,
    reviewPicture: async (description) => description,
  });
  const id = saveStore(savesDir).create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      worldBible: [{ title: "Gulls", keywords: ["gull"], content: "Gulls nest on the dome.", alwaysOn: false }],
    },
  });
  const turn = (input: string) =>
    fetch(new URL(`/saves/${id}/turns`, server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) });

  const log = await logOf(async () => {
    for (const input of ["I take the ferry.", "I go home."]) expect((await turn(input)).ok).toBe(true);
  }, "info");
  return { bible: saveStore(savesDir).latestState(id).worldBible, log, scribe };
}

test("at the world's moving on the Scribe adds Lore for what the replies established, never over an entry already there nor one that tells nothing, nor keyed to an older title", async () => {
  const { bible, log, scribe } = await grow({
    named: ["Mother Gray", "the flood", "Ash"],
    entries: [
      { title: "Mother Gray", keywords: ["Mother Gray", "ferrywoman", "the ferry"], content: "She has kept the ferry since the flood." },
      { title: "Gulls", keywords: ["gull", "gulls", "birds"], content: "Gulls are spies." },
      // Keyed to an older entry's title, which would recall it whenever that is named.
      {
        title: "The gull roost",
        keywords: ["the gulls", "gull roost", "the roost", "dome roost"],
        content: "The roost sits on the dome's broken north rib.",
      },
      // Left with one keyword once those that are another entry's title, this reply's own included, go.
      { title: "The dome", keywords: ["Gulls", "Mother Gray", "dome"], content: "The dome cracked in the flood and leans to the north." },
      // Tells no more than its name.
      { title: "The ferry rope", keywords: ["rope", "ferry rope", "line"], content: "The ferry has a rope." },
    ],
  });

  expect(bible.find(({ title }) => title === "Mother Gray")).toMatchObject({ keywords: ["Mother Gray", "ferrywoman", "the ferry"], alwaysOn: false });
  expect(bible.find(({ title }) => title === "Gulls")?.content).toBe("Gulls nest on the dome.");
  expect(bible.find(({ title }) => title === "The gull roost")?.keywords).toEqual(["gull roost", "the roost", "dome roost"]);
  expect(log).toContain('"named":3,"added":2,"dropped":3,"unkeyed":1');
  // Thinking off, as a few entries need little.
  expect(scribe.thinkingOff[scribe.prompts.findIndex((prompt) => JSON.stringify(prompt).includes("latest_replies"))]).toBe(true);
  // The Scribe never reads a thread's secret.
  expect(scribe.prompts.some((prompt) => JSON.stringify(prompt).includes("rob the library"))).toBe(false);
});

test("an entry keeps a keyword that only a sibling dropped for telling nothing, or for too few keywords, has as its title, but not one that names an entry already there", async () => {
  const { bible, log } = await grow({
    named: ["Wren Hale", "the mill"],
    entries: [
      { title: "Wren Hale", keywords: ["Wren Hale", "the healer", "Wren"], content: "Wren Hale is the town's healer, trained by the river monks." },
      { title: "The Healer", keywords: ["healer", "the healer", "medic"], content: "The healer heals people." },
      { title: "The Mill", keywords: ["mill", "the old mill", "millstone"], content: "The mill stands empty since the miller drowned last spring." },
      // It and the mill strip each other, and it is left the shorter, so it alone is dropped and strips nothing from the mill.
      { title: "The Old Mill", keywords: ["old mill", "the mill"], content: "The old mill's wheel turns at night with no one inside." },
      // Dropped as the older Gulls entry's keyword, so its title still strips the harbour's.
      { title: "Gull", keywords: ["gull", "gulls", "seabird"], content: "Gulls wheel over the harbour and steal from the nets." },
      { title: "The Harbour", keywords: ["harbour", "the docks", "gull", "the quay"], content: "The harbour silted up after the flood and only skiffs dock." },
    ],
  });

  expect(bible.find(({ title }) => title === "Wren Hale")?.keywords).toEqual(["Wren Hale", "the healer", "Wren"]);
  expect(bible.find(({ title }) => title === "The Mill")?.keywords).toEqual(["mill", "the old mill", "millstone"]);
  expect(bible.find(({ title }) => title === "The Harbour")?.keywords).toEqual(["harbour", "the docks", "the quay"]);
  expect(bible.some(({ title }) => ["The Healer", "The Old Mill", "Gull"].includes(title))).toBe(false);
  expect(log).toContain('"named":2,"added":3,"dropped":3,"unkeyed":1');
});
