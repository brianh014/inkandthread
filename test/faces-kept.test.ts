import { expect, test } from "bun:test";
import { markByLooks } from "../src/image-pipeline";

// A picture's prompt that pictures someone in view with no mark sends no portrait, so their face is invented (ticket 106).
const INGRID = { name: "Ingrid", looks: "A tall woman of forty with cropped grey hair and a navy parka." };
const OKAFOR = { name: "Brandt Okafor", looks: "A heavy-set man of fifty with a grey-shot beard." };

test("someone in view whom the prompt pictures with no mark is marked, where only they fit", () => {
  const prompt = "A narrow galley lit by one lamp. A woman inside leans over the stove while a heavy-set man watches from the door.";

  expect(markByLooks(prompt, [INGRID, OKAFOR])).toBe(
    "A narrow galley lit by one lamp. [Ingrid: A woman] inside leans over the stove while [Brandt Okafor: a heavy-set man] watches from the door.",
  );
});

test("a figure is marked only when one person is left and the prompt pictures no one else", () => {
  expect(markByLooks("A second figure in a heavy sweater crouches by the drums.", [INGRID])).toBe(
    "[Ingrid: A second figure] in a heavy sweater crouches by the drums.",
  );
  expect(markByLooks("A figure crouches by the drums.", [INGRID, OKAFOR])).toBe("A figure crouches by the drums.");
  expect(markByLooks("A figure on the far pier, and a man by the rail.", [INGRID])).toBe("A figure on the far pier, and a man by the rail.");
});

test("no one is marked where the noun could be someone already there, another of their kind, or no one in the frame", () => {
  // Two men, one marked: the other may be a stranger.
  expect(markByLooks("[Brandt Okafor: A heavy-set man] stands by the stove. A man in a helmet waits.", [{ name: "Ash", looks: "A lean man." }])).toBe(
    "[Brandt Okafor: A heavy-set man] stands by the stove. A man in a helmet waits.",
  );
  // "The man" points back at someone, and a possessive or compound pictures no one.
  expect(markByLooks("The man turns to the door.", [OKAFOR])).toBe("The man turns to the door.");
  expect(markByLooks("A woman's voice calls over a man-sized crate.", [INGRID, OKAFOR])).toBe("A woman's voice calls over a man-sized crate.");
  // A girl is never an adult woman, nor a woman someone whose looks say nothing.
  expect(markByLooks("A girl in a red hood runs past.", [INGRID])).toBe("A girl in a red hood runs past.");
  expect(markByLooks("A woman stands by the door.", [{ name: "Ash", looks: "Tall, grey hair." }])).toBe("A woman stands by the door.");
  // Nor anyone inside a likeness sentence left open.
  expect(markByLooks("Snow on the glass. {Keep a woman from image 1 as she is", [INGRID])).toBe("Snow on the glass. {Keep a woman from image 1 as she is");
});

test("the kind comes from the looks first, and the background only when the looks say none", () => {
  const tom = { name: "Tom", looks: "Tall and scarred.", about: "He was raised by his aunt; her inn burned down." };
  expect(markByLooks("A man waits at the door.", [tom])).toBe("[Tom: A man] waits at the door.");
  expect(markByLooks("A woman waits at the door.", [tom])).toBe("A woman waits at the door.");
  expect(markByLooks("A woman waits.", [{ name: "", looks: "A woman." }])).toBe("A woman waits.");
});

test("a woman whose looks say Female, or whose background names a man first, is never marked as a man (ticket 153)", () => {
  const about = "The only child of a seamstress and a man who went abroad. She keeps her uncle's office and lives alone above it.";
  expect(markByLooks("A gaunt man stands on the stair.", [{ name: "Dana", looks: "Female, late twenties; pale skin." }])).toBe(
    "A gaunt man stands on the stair.",
  );
  expect(markByLooks("A gaunt man stands on the stair.", [{ name: "Dana", looks: "Pale skin.", about }])).toBe("A gaunt man stands on the stair.");
  expect(markByLooks("A woman stands on the stair.", [{ name: "Dana", looks: "Pale skin.", about }])).toBe("[Dana: A woman] stands on the stair.");
  // Her pronouns about others don't make a man a woman, and a background with no She or He is read by its first word of a kind.
  const tom = { name: "Tom", looks: "Tall.", about: "He married Ilse. Her dowry, her title and her debts ruined her family." };
  expect(markByLooks("A woman in grey waits.", [tom])).toBe("A woman in grey waits.");
  expect(markByLooks("A woman waits on the pier.", [{ name: "Ro", looks: "Short.", about: "A woman raised on the docks." }])).toBe(
    "[Ro: A woman] waits on the pier.",
  );
});

test("describing words listed with commas still find the person", () => {
  expect(markByLooks("A lean, sun-browned woman in her thirties kneels by the pit.", [INGRID])).toBe(
    "[Ingrid: A lean, sun-browned woman] in her thirties kneels by the pit.",
  );
});
