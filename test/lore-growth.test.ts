import { afterEach, expect, test } from "bun:test";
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

test("at the world's moving on the Scribe adds Lore for what the replies established, never over an entry already there nor one that tells nothing, nor keyed to an older title", async () => {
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
    JSON.stringify({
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
    }),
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

  const bible = saveStore(savesDir).latestState(id).worldBible;
  expect(bible.find(({ title }) => title === "Mother Gray")).toMatchObject({ keywords: ["Mother Gray", "ferrywoman", "the ferry"], alwaysOn: false });
  expect(bible.find(({ title }) => title === "Gulls")?.content).toBe("Gulls nest on the dome.");
  expect(bible.find(({ title }) => title === "The gull roost")?.keywords).toEqual(["gull roost", "the roost", "dome roost"]);
  expect(log).toContain('"named":3,"added":2,"rewritten":0,"removed":0,"dropped":3,"unkeyed":1');
  // Thinking off, as a few entries need little.
  expect(scribe.thinkingOff[scribe.prompts.findIndex((prompt) => JSON.stringify(prompt).includes("latest_replies"))]).toBe(true);
  // The Scribe never reads a thread's secret.
  expect(scribe.prompts.some((prompt) => JSON.stringify(prompt).includes("rob the library"))).toBe(false);
  folder.remove();
});

test("the Scribe sees the content of entries the replies name, never a hidden part nor an always-on one, and rewrites or removes those they contradict", async () => {
  const own = tempFolder();
  const savesDir = join(own.path, "Saves");
  const settings = settingsStore(join(own.path, "settings.json"));
  settings.update({ textModel: "narrator/model" });
  const THIEF = "A thief plans to rob the library at the next high tide.";
  const narrator = scriptedTextProvider(
    narration(
      "Ash draws water from the old well, pays no toll at the ferry, and sees the lighthouse dark over the drowned city, past the harbour and the bridge.",
      {
        op: "set_story_time",
        days_passed: 1,
        date: "2nd of Thaw",
        time_of_day: "dawn",
      },
    ),
    JSON.stringify({ left: [{ thread: THIEF, answer: null, question: "Whether the theft happens." }], plot_threads: [] }),
    narration("Ash goes home."),
  );
  const scribe = scriptedTextProvider(
    JSON.stringify({ state_operations: [] }),
    JSON.stringify({
      named: ["the well", "the ferry", "the lighthouse"],
      entries: [],
      changed: [
        { title: "the well", content: "The well has filled again since the rains returned to the city." },
        { title: "Ferry toll", content: null },
        // Its open content may be a cover for its hidden part, so it is never shown.
        { title: "The lighthouse", content: null },
        // What World Moves On marked changed out of sight, so it is never shown.
        { title: "The harbour", content: null },
        // A blank is nothing, not a removal.
        { title: "The bridge", content: "" },
        // Not named in the replies, nor always-on, so never shown and never changed.
        { title: "The tower", content: null },
        { title: "The drowned city", content: null },
      ],
    }),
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
  const entry = (title: string, keywords: string[], content: string, more = {}) => ({ title, keywords, content, alwaysOn: false, ...more });
  const id = saveStore(savesDir).create({
    worldBrief: "A drowned city",
    pc: { name: "Ash" },
    opening: {
      inventory: { wearing: [], carrying: [] },
      scene: { location: "The library", visibleCast: [] },
      summary: "",
      worldRules: [],
      plotThreads: [THIEF],
      worldBible: [
        entry("The well", ["well", "old well"], "The old well has been dry since the drought."),
        entry("Ferry toll", ["toll", "ferry toll"], "Every crossing on the ferry costs a silver coin."),
        entry("The lighthouse", ["lighthouse"], "The lighthouse burns every night.", { hidden: "Its keeper signals smugglers." }),
        entry(
          "The harbour",
          ["harbour"],
          "The harbour is full of boats. Since the second of Thaw, it stands empty. Only whoever has come there since has seen it.",
        ),
        entry("The bridge", ["bridge"], "The stone bridge spans the canal by the library."),
        entry("The tower", ["tower"], "The tower leans over the harbour wall."),
        entry("The drowned city", ["city"], "The city drowned a century ago.", { alwaysOn: true }),
      ],
    },
  });
  const turn = (input: string) =>
    fetch(new URL(`/saves/${id}/turns`, server.url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) });

  const log = await logOf(async () => {
    for (const input of ["I fetch water.", "I go home."]) expect((await turn(input)).ok).toBe(true);
  }, "info");

  const bible = saveStore(savesDir).latestState(id).worldBible;
  expect(bible.find(({ title }) => title === "The well")).toMatchObject({
    keywords: ["well", "old well"],
    content: "The well has filled again since the rains returned to the city.",
  });
  expect(bible.some(({ title }) => title === "Ferry toll")).toBe(false);
  expect(bible.find(({ title }) => title === "The lighthouse")).toMatchObject({ hidden: "Its keeper signals smugglers." });
  for (const title of ["The tower", "The harbour", "The bridge"]) expect(bible.map((entry) => entry.title)).toContain(title);
  expect(bible.map(({ title }) => title)).toContain("The drowned city");
  expect(log).toContain('"added":0,"rewritten":1,"removed":1');
  const sent = JSON.stringify(scribe.prompts.find((prompt) => JSON.stringify(prompt).includes("latest_replies")));
  expect(sent).toContain("dry since the drought");
  expect(sent).not.toContain("leans over the harbour");
  expect(sent).not.toContain("stands empty");
  expect(sent).not.toContain("drowned a century ago");
  expect(scribe.prompts.some((prompt) => JSON.stringify(prompt).includes("smugglers"))).toBe(false);
  own.remove();
});
