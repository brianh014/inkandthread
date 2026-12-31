import { expect, test } from "bun:test";
import { join } from "node:path";
import { MOMENT_LIMIT, momentOf } from "../src/moment";
import { CONTINUE } from "../src/prompt-assembler";
import { saveStore } from "../src/save-store";
import { patience, reviewerSettings, settingsStore } from "../src/settings-store";
import type { TextProvider } from "../src/turn-engine";
import { logOf, narration, scriptedTextProvider, startApp, tempFolder } from "./support";

const folder = tempFolder();
const USUAL = "a reply is usually 80 to 180 words";

test.each([
  ["a small moment asks for a short reply", "I nod.", '{"moment":"small"}', "This reply is 90 to 140 words long in all,"],
  ["a big moment asks for a long reply", "I open the sealed door.", '{"moment":"big"}', "This reply is 220 to 300 words long in all,"],
  [
    "a move nobody could notice is told to go unanswered",
    "I wonder if he knows.",
    '{"moment":"small","unnoticed":true}',
    "This reply is 90 to 140 words long in all,",
  ],
  ["an answer that is none of the three leaves the usual length", "I nod.", '{"moment":"huge"}', USUAL],
  ["an answer that comes too late leaves the usual length", "I nod.", "late", USUAL],
  ["a Continue is not sized", CONTINUE, "never asked", USUAL],
])("%s", async (_, input, answer, told) => {
  const limit = MOMENT_LIMIT.ms;
  MOMENT_LIMIT.ms = answer === "late" ? 20 : 5_000;
  // Nothing is asked with no model chosen.
  settingsStore(join(folder.path, "settings.json")).update({ textModel: "narrator/model" });
  const asked: string[] = [];
  const scribe: TextProvider = async (prompt, { call, signal }) => {
    if (call !== "moment") return "{}";
    asked.push(prompt.at(-1)!.content);
    if (answer !== "late") return answer;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const { textProvider, prompts } = scriptedTextProvider(narration("The ferryman shrugs."));
  const app = startApp(join(folder.path, "Saves"), textProvider, undefined, undefined, undefined, undefined, undefined, scribe);
  const id = saveStore(join(folder.path, "Saves")).create({ worldBrief: "A road", pc: { name: "Wren" } });

  try {
    const log = await logOf(async () => expect((await app.post(`/saves/${id}/turns`, { input })).status).toBe(201), "info");

    const sent = JSON.stringify(prompts[0]);
    expect(sent).toContain(told);
    if (told !== USUAL) expect(sent).not.toContain(USUAL);
    expect(asked).toEqual(input === CONTINUE ? [] : [JSON.stringify({ before: [], move: input })]);
    expect(sent.includes("Nobody but the PC could notice this move")).toBe(answer.includes('"unnoticed":true'));
    if (told !== USUAL) expect(log).toContain("Moment sized");
    // What the player wrote stays out of the log.
    expect(log).not.toContain("sealed door");
  } finally {
    MOMENT_LIMIT.ms = limit;
    await app.stop();
  }
});

test.each([
  ["https://openrouter.ai/api/v1", undefined],
  ["http://127.0.0.1:8888/v1", { words: "90 to 140", unnoticed: false }],
])("a Scribe at %s that answers past the hosted limit is waited for only on a local server", async (textBaseUrl, moment) => {
  const limit = MOMENT_LIMIT.ms;
  MOMENT_LIMIT.ms = 200;
  const settings = settingsStore(join(tempFolder().path, "settings.json"));
  settings.update({ textBaseUrl, textModel: "narrator/model" });
  const provider: TextProvider = (_, { signal }) =>
    new Promise((done, reject) => {
      setTimeout(() => done('{"moment":"small"}'), 350);
      signal.addEventListener("abort", () => reject(signal.reason));
    });

  try {
    expect(await momentOf({ provider, settings }, "a-save", [], "I nod.", new AbortController().signal)).toEqual(moment);
  } finally {
    MOMENT_LIMIT.ms = limit;
  }
});

test("the longer limits go by each AI's own server, and a command keeps the usual ones", () => {
  const settings = settingsStore(join(tempFolder().path, "settings.json"));
  settings.update({ textBaseUrl: "http://192.168.1.5:8888/v1", textModel: "local" });
  expect([patience(settings), patience(reviewerSettings(settings))]).toEqual([3, 3]);
  settings.update({ reviewOtherModel: true, reviewModel: "a/scribe", reviewSameProvider: false, reviewBaseUrl: "https://openrouter.ai/api/v1" });
  expect([patience(settings), patience(reviewerSettings(settings))]).toEqual([3, 1]);
  settings.update({ textCommand: ["claude", "-p"] });
  expect(patience(settings)).toBe(1);
});
