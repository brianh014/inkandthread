import { expect, test } from "bun:test";
import { readsPage } from "../src/pages-read";

test("a move has the PC read a page by what it names, or by what the reply before told of", () => {
  for (const move of [
    "I hold the leaf up to the light and read it, out loud, before he can get to it.",
    "I drag the oldest one down and find the roll at the front. I read the names off against mine.",
    "I move his finger off the line and read the whole slip, top to bottom.",
    "I turn the key. Then I unfold the sheet he brought.",
    "I don't answer. I read the letter.",
    "I turn the two cards face up under the lamp and read them both.",
    "When he's gone I open the letter from the harbour.",
    "Read the folded sheet aloud to the woman and ask her who copies them.",
    "I go up to the board and read the whole page to myself.",
    "I'll ask Idris to read out what the paper says.",
    "And I read the corner out loud, into the room, every word that's on it.",
  ])
    expect(readsPage(move, "")).toBe(true);
  expect(readsPage("I'll read it out, then ask whose mark that is.", "The runner lays the packet across his palms.")).toBe(true);
  expect(readsPage("read it", "A letter lies on the desk.")).toBe(true);
});

test("a move that reads no page is left alone", () => {
  for (const move of [
    "I open the door and look for a letter box.",
    "You're not on the register. I've read it.",
    "I write her name in my notebook.",
    "I try to read his face.",
    "I'll set my hand on the first bolt and read its grain for him now.",
    "I wait for him to finish the letter.",
    "I burn the letter without reading it.",
    "Did you read the letter I sent?",
    "I read his face as he leaves.",
    "I read the lines on her face.",
    "I ask him not to read the letter yet.",
    "I refuse to read the note and hand it back.",
    "I don't open the letter.",
    "I won't let him read the page.",
  ])
    expect(readsPage(move, "The ledger lies shut on the bench.")).toBe(false);
  expect(readsPage("I'll read it out.", "The kettle ticks.")).toBe(false);
});
