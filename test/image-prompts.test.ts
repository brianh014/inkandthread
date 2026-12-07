import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promptStyle } from "../src/graph-builder";
import {
  chestUp,
  expandMarks,
  flashlights,
  imagePipeline,
  markNames,
  pcLooks,
  portraitsDue,
  restyledBy,
  unnamed,
  withoutHandMarks,
} from "../src/image-pipeline";
import { saveStore } from "../src/save-store";
import { settingsStore } from "../src/settings-store";
import type { PictureAsk } from "../src/world-creation";
import { assemblePrompt, IN_ITS_WORLD_AND_STYLE, requestedImagePrompt } from "../src/prompt-assembler";
import { applyOperations, findPerson, openingState } from "../src/state-applier";
import { drawnAsMeant } from "../src/world-creation";

const npcs = [
  { name: "Hesper", appearance: "a tall woman in oilskins" },
  { name: "Orin", appearance: "" },
];
const pc = "Ash Vane";

test("a mark gets the skin, hair and beard of someone's looks that its phrase leaves out, once, and nothing else of them", () => {
  const vik = { name: "Vik", appearance: "a big man with fair skin, a ragged blond beard and frostbitten fingers, in a torn smock" };

  expect(expandMarks("[Vik: a gaunt bearded man in a grey coat] stops. [Vik] waves.", [vik], pc, ["Vik"]).prompt).toBe(
    "the person from image 1, a gaunt bearded man in a grey coat, fair skin, a ragged blond beard, stops. the same person waves.",
  );
  expect(expandMarks("[Vik: a man with fair skin and a ragged blond beard] stops.", [vik], pc).prompt).toBe(
    "a man with fair skin and a ragged blond beard stops.",
  );
  // A moustache with no beard gets a bare chin, as it was drawn a full beard.
  const ossian = { name: "Ossian", appearance: "a thin man in his fifties with a long grey moustache" };
  expect(expandMarks("[Ossian: a thin man with a long grey moustache] waits.", [ossian], pc).prompt).toBe(
    "a thin man with a long grey moustache over a bare, clean-shaven chin waits.",
  );
});

test("each mark becomes the Narrator's own phrase, beside what they do, and says who is pictured", () => {
  expect(expandMarks("[Hesper: a tall woman in black] waves at [Ash Vane: a short man with a tin badge] on the quay", npcs, pc)).toEqual({
    prompt: "a tall woman in black waves at a short man with a tin badge on the quay",
    pictured: ["Hesper", null],
  });
});

test("a mark by someone's name without its epithet, lowercase particle and all, pictures them", () => {
  const yusuf = { name: "Yusuf al-Fahmy, the Drowned Apprentice", appearance: "a thin boy" };
  expect(expandMarks("[Yusuf al-Fahmy: a thin boy] sits.", [yusuf], pc, [yusuf.name]).pictured).toEqual([yusuf.name]);
  // Not by a lowercase word first, nor a particle or name they don't have, as that is someone else.
  expect(expandMarks("[the Apprentice: a thin boy] sits.", [yusuf], pc).pictured).toEqual([]);
  const tariq = { name: "Yusuf bin Tariq", appearance: "an old man" };
  expect(findPerson([yusuf, tariq], "Yusuf al-Fahmy")?.name).toBe(yusuf.name);
  expect(findPerson([yusuf, tariq], "Yusuf al-Rashid")).toBeUndefined();
  expect(findPerson([yusuf, tariq], "Yusuf the Elder")).toBeUndefined();
  expect(findPerson([yusuf, tariq], "Yusuf the")).toBeUndefined();
  expect(findPerson([yusuf, tariq], "Yusuf Al-Fahmy")?.name).toBe(yusuf.name);
  expect(findPerson([yusuf, tariq], "Sheikh Yusuf al-Fahmy")?.name).toBe(yusuf.name);
});

test("a sentence the Narrator repeats goes in once", () => {
  const likeness = "The people are the same people.";
  const looped = `[Hesper: a tall woman] waves. Fog fills the yard. {${likeness}} ${likeness} ${likeness}`;
  expect(expandMarks(looped, npcs, pc, ["Hesper"]).prompt).toBe(`the person from image 1, a tall woman, waves. Fog fills the yard. ${likeness}`);
});

test("anything written after the closing likeness sentence is cut", () => {
  expect(expandMarks("[Hesper: a tall woman] waves. {The people are the same people.} Fill in all fields.", npcs, pc, ["Hesper"]).prompt).toBe(
    "the person from image 1, a tall woman, waves. The people are the same people.",
  );
  // However long, and with a brace of its own, as notes on the reply's fields and its length were drawn.
  for (const stray of [
    " | hidden_information: secret plot content | false | context=benign_fiction",
    " → make it ≤150 words: adjust.} → The prompt above is too long; trim.",
  ])
    expect(expandMarks(`[Hesper: a tall woman] waves. {The people are the same people.}${stray}`, npcs, pc, ["Hesper"]).prompt).toBe(
      "the person from image 1, a tall woman, waves. The people are the same people.",
    );
});

test("JSON written after the likeness sentence is cut", () => {
  const prompt = '[Hesper: a tall woman] waves. {The people are the same people.}\n{"location":"The net loft","visibleCast":["Hesper"]}';
  expect(expandMarks(prompt, npcs, pc, ["Hesper"]).prompt).toBe("the person from image 1, a tall woman, waves. The people are the same people.");
});

test("the PC can be marked by their first name", () => {
  expect(expandMarks("[Ash] sits", npcs, pc).pictured).toEqual([null]);
});

test("a person goes in once, and neither an unknown name nor a missing phrase reaches the model", () => {
  expect(expandMarks("[Hesper: a tall woman] turns, and [Hesper] sighs", npcs, pc)).toEqual({
    prompt: "a tall woman turns, and the tall woman sighs",
    pictured: ["Hesper"],
  });
  // A described mark after a bare one keeps its words, as "the same person" there was drawn as someone else.
  expect(expandMarks("[Orin: an old man] beckons [Hesper] in. [Hesper: a tall woman] sits", npcs, pc, ["Orin", "Hesper"]).prompt).toBe(
    "the person from image 1, an old man, beckons the person from image 2 in. the person from image 2, a tall woman, sits",
  );
  expect(expandMarks("[Tobin] waits", npcs, pc)).toEqual({ prompt: "a person waits", pictured: [] });
  expect(expandMarks("[Orin] waits", npcs, pc)).toEqual({ prompt: "a person waits", pictured: ["Orin"] });
});

test("part of a name finds someone only when it can mean nobody else", () => {
  const people = [
    { name: "Dana Reyes", appearance: "a woman in a grey blazer" },
    { name: "Woman with notebook", appearance: "a woman with a notebook" },
    { name: "Woman with mesh sleeve", appearance: "a woman in mesh" },
  ];
  expect(expandMarks("[Dana: a woman in grey] waits", people, pc)).toEqual({ prompt: "a woman in grey waits", pictured: ["Dana Reyes"] });
  expect(expandMarks("[dana reyes] waits", people, pc).pictured).toEqual(["Dana Reyes"]);
  expect(expandMarks("[Woman] waits", people, pc)).toEqual({ prompt: "a person waits", pictured: [] });
});

test("a person named without a mark is marked, so their portrait goes in and their name never reaches the model", () => {
  const written = "Ash Vane, a short man, waves at Hesper. Hesper's boat bobs. Ashore, [Orin: an old man] naps by Orin. {Keep each face.}";
  const marked = markNames(written, npcs, pc);
  expect(marked).toBe("[Ash Vane], a short man, waves at [Hesper]. Hesper's boat bobs. Ashore, [Orin: an old man] naps by [Orin]. {Keep each face.}");
  expect(expandMarks(marked, npcs, pc, [null, "Hesper"]).prompt).toBe(
    "the person from image 1, a short man, waves at the person from image 2. Hesper's boat bobs. Ashore, an old man naps by the same person. Keep each face.",
  );
  expect(markNames("Vane nods", npcs, pc)).toBe("[Vane] nods");
  // A lowercase description is no name, as marking "boatman" alone broke the phrase around it.
  expect(markNames("A thick-set older boatman waits", [{ name: "boatman", appearance: "" }], pc)).toBe("A thick-set older boatman waits");
  expect(markNames("明美 waits by kit", [{ name: "明美", appearance: "" }], "kit")).toBe("[明美] waits by [kit]");
  // An article, a title or a place in someone's name is no name of its own.
  const titled = [
    { name: "The Ferryman", appearance: "" },
    { name: "Mira of Westhold", appearance: "" },
    { name: "Captain Rook", appearance: "" },
  ];
  expect(markNames("The harbour of Westhold, where the Captain waits for Rook and Mira", titled, pc)).toBe(
    "The harbour of Westhold, where the Captain waits for [Rook] and [Mira]",
  );
});

test("no stored looks are ever added, as the Narrator writes the whole prompt to its length", () => {
  expect(expandMarks("[Hesper: a tall woman in black] nods", npcs, pc).prompt).toBe("a tall woman in black nods");
  expect(expandMarks("[Tobin: a thin boy] sits", npcs, pc)).toEqual({ prompt: "a thin boy sits", pictured: [] });
});

test("each person with a portrait is pointed at their image by number, and the likeness sentence stays only then", () => {
  const prompt = "[Hesper: a tall woman] waves at [Ash: a short man] by [Orin: an old man]. {Keep each face.}";
  // The PC's portrait goes first, so Ash is image 1 though marked second, and Orin has no portrait.
  expect(expandMarks(prompt, npcs, pc, [null, "Hesper"]).prompt).toBe(
    "the person from image 2, a tall woman, waves at the person from image 1, a short man, by an old man. Keep each face.",
  );
  expect(expandMarks(prompt, npcs, pc).prompt).toBe("a tall woman waves at a short man by an old man.");
  expect(expandMarks("They wave at [Hesper: a tall woman].", npcs, pc, ["Hesper"]).prompt).toBe("They wave at the person from image 1, a tall woman.");
  // Models sometimes leave off the closing brace at the end.
  expect(expandMarks("[Hesper: a tall woman] waves. {Keep each face.", npcs, pc).prompt).toBe("a tall woman waves.");
  expect(expandMarks("[Hesper: a tall woman] waves. {Keep each face.", npcs, pc, ["Hesper"]).prompt).toBe(
    "the person from image 1, a tall woman, waves. Keep each face.",
  );
});

test.each([
  [{ imageProvider: "local", comfyMode: "simple", comfyFamily: "sd" }, "keywords"],
  [{ imageProvider: "local", comfyMode: "simple", comfyFamily: "flux2" }, "prose"],
  [{ imageProvider: "local", comfyMode: "advanced", comfyFamily: "sd" }, "prose"],
  [{ imageProvider: "openrouter", comfyMode: "simple", comfyFamily: "sd" }, "prose"],
] as const)("%o words its prompts as %s", (settings, style) => {
  expect(promptStyle(settings)).toBe(style);
});

const systemPrompt = (style: Parameters<typeof assemblePrompt>[0]["promptStyle"]) =>
  assemblePrompt({
    save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
    state: openingState,
    messages: [],
    modelInstructions: "",
    input: "I look around.",
    responseSchema: "{}",
    promptStyle: style,
  })[0]!.content;

test("the Narrator is asked for a prompt in the Prompt Style, which stands alone and opens with the Art Style", () => {
  const prose = systemPrompt("prose");
  const keywords = systemPrompt("keywords");
  expect(prose).toContain("connected sentences");
  expect(prose).toContain("Mark each person you picture as [Name: phrase]");
  expect(keywords).toContain("comma-separated keyword phrases");
  expect(keywords).not.toContain("[Name: phrase]");
  for (const system of [prose, keywords]) {
    expect(system).toContain("someone who has never read it");
    expect(system).toContain("Open the prompt with the picture's art style");
    expect(system).toContain('"art_style":');
    expect(system).toContain("40 to 60 words");
  }
});

test("with images off the Narrator writes no prompt", () => {
  const system = systemPrompt(null);
  expect(system).toContain("Images are off");
  expect(system).not.toContain("connected sentences");
});

const REQUESTED_IMAGE_PROMPT = { prose: requestedImagePrompt("prose", 2) };

test("a picture shows as many people as Settings allow, two unless raised", () => {
  expect(requestedImagePrompt("prose", 2)).toContain("as the narration has it, and at most two, leaving anyone else out of view");
  expect(requestedImagePrompt("keywords", 4)).toContain("as the narration has it, at most two, each as a short phrase");
  expect(requestedImagePrompt("prose", 4)).toContain("and at most four, leaving anyone else out of view");
  expect(systemPrompt("prose")).toContain("and at most two, leaving anyone else out of view");
});

test("the Narrator ends with a likeness sentence in braces, which asks to keep each face but not the portrait's clothing", () => {
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("end the prompt with one short sentence in curly braces");
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("the same people with their faces preserved");
});

test("an Image Prompt puts each person once in what they do, keeps props plain and sized, and holds to a real era", () => {
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("Make each mark the subject of the sentence that says what that person does");
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("never in a list of who is there");
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("keep their hands empty otherwise");
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain(
    "Picture only people physically there at this moment, as the narration has it, and at most two, leaving anyone else out of view.",
  );
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("say plainly where each body is, where each one's arms go and where each head is");
  expect(REQUESTED_IMAGE_PROMPT.prose).toContain("each named plainly with its size, material and place");
  expect(IN_ITS_WORLD_AND_STYLE).toContain("Say which real era and region the place, buildings and clothing resemble");
  expect(IN_ITS_WORLD_AND_STYLE).toContain("in a world set before about 1600, such as an ancient or medieval one, never write coat");
  expect(IN_ITS_WORLD_AND_STYLE).toContain("or for a future or invented world which real styles it borrows from");
});

test("a scene's looks leave out lasting marks on the hands, as they were drawn on the face", () => {
  expect(withoutHandMarks("a wiry woman, dark brown skin, amber eyes, pale scar on one palm")).toBe("a wiry woman, dark brown skin, amber eyes");
  expect(withoutHandMarks("a woman of forty with ink-stained fingers and thin cloth gloves")).toBe("a woman of forty and thin cloth gloves");
  expect(withoutHandMarks("a scar across his knuckles and a grey beard; in a coat")).toBe("a grey beard; in a coat");
  // Who they are and their skin stay, from the words before the mark.
  expect(withoutHandMarks("a man with calloused hands")).toBe("a man");
  expect(withoutHandMarks("brown skin ink-stained at the knuckles, a burn scar on one wrist")).toBe("brown skin");
  expect(withoutHandMarks("a burly man in his fifties whose tattooed knuckles are scabbed")).toBe("a burly man in his fifties");
  // Looks written as sentences keep the sentences after a mark, and their full stops.
  expect(withoutHandMarks("A tall woman. Scarred hands. Grey eyes.")).toBe("A tall woman. Grey eyes.");
  expect(withoutHandMarks("A tall woman, scarred hands. Grey eyes.")).toBe("A tall woman. Grey eyes.");
  // Not a mark on the face, a passing one, a thing they touch or hold, one far from the hands, or ink-black hair.
  for (const kept of [
    "a woman with ink on her cheek",
    "blood on his hands",
    "one hand on a scarred table",
    "ink-black hair and long nails",
    "an inkwell in her hand",
    "a scribe carrying a pot of ink in her hand",
    "a scarred old knight who folds his arms",
    "a tattooed sailor in rolled sleeves",
    "grey wool sleeves with ink-stained cuffs",
  ])
    expect(withoutHandMarks(kept)).toBe(kept);
  // In a mark's phrase and the looks it adds, someone unknown too, and not in what the prompt says they do.
  const sela = { name: "Sela", appearance: "a woman with brown skin ink-stained at the knuckles" };
  expect(expandMarks("[Sela: a woman, pale scar on one palm] opens her scarred palm.", [sela], pc)).toEqual({
    prompt: "a woman, brown skin opens her scarred palm.",
    pictured: ["Sela"],
    handMarks: 1,
  });
  expect(expandMarks("[the smith: a man with burned hands] works.", [sela], pc).prompt).toBe("a man works.");
  // Only the mark goes from a pose in the same item, someone doing it where nothing came before, and never a tail on the hands.
  expect(withoutHandMarks("a woman with ink-stained fingers holding a quill")).toBe("a woman holding a quill");
  expect(withoutHandMarks("a scar on her palm running to the wrist")).toBe("");
  expect(withoutHandMarks("a man, scarred hands during the war")).toBe("a man");
  expect(withoutHandMarks("a woman with burned hands bleeding into her sleeves")).toBe("a woman");
  expect(expandMarks("[the guard: Scarred hands, striking grey eyes] waits.", [sela], pc).prompt).toBe("striking grey eyes waits.");
  expect(expandMarks("[the clerk: ink-stained fingers writing a letter by candlelight] sits.", [sela], pc).prompt).toBe(
    "a person writing a letter by candlelight sits.",
  );
  expect(expandMarks("[Sela: ink-stained fingers writing a letter] sits.", [sela], pc, ["Sela"]).prompt).toBe(
    "the person from image 1, writing a letter, brown skin, sits.",
  );
});

test("a portrait's template keeps only what a head and shoulders frame shows", () => {
  const seren =
    "a woman in her late twenties, gaunt and hollow-cheeked, with long dark hair, pale bare feet streaked with mud, swallowed in a hooded brown wool cloak, her wrists bound behind her back";
  expect(chestUp(seren)).toBe("a woman in her late twenties, gaunt and hollow-cheeked, with long dark hair, swallowed in a hooded brown wool cloak");
  expect(chestUp("a man with charms on a thong, in those clothes")).toBe("a man with charms on a thong, in those clothes");
  // The first clause gives their age and sex, so only what the frame can't show goes from it.
  expect(chestUp("a gangly barefoot boy of about fourteen with red curly hair, freckles, in a green tunic")).toBe(
    "a gangly boy of about fourteen with red curly hair, freckles, in a green tunic",
  );
  expect(chestUp("a lanky stooped man of about forty with long thin arms, a bald head, in a smock")).toBe(
    "a lanky stooped man of about forty, a bald head, in a smock",
  );
  // Cuffs are at the wrists, as ink on them was drawn on the face (ticket 273).
  expect(chestUp("a woman in her forties, ink-stained grey cuffs showing beneath the sleeves, black hair under a head-wrap")).toBe(
    "a woman in her forties, black hair under a head-wrap",
  );
  expect(chestUp("a grizzled man-at-arms of about forty, in a mail shirt")).toBe("a grizzled man-at-arms of about forty, in a mail shirt");
  expect(chestUp("a woman holding a lantern, with grey hair")).toBe("a woman, with grey hair");
  expect(chestUp("a man in boots, grey hair")).toBe("a man, grey hair");
  expect(chestUp("barefoot, a boy of ten")).toBe("a boy of ten");
  expect(chestUp("a boy of ten with red hair and bare feet, in a tunic")).toBe("a boy of ten with red hair, in a tunic");
  // Marks on the hands, which were drawn on the face, go, by clause or by sentence, keeping the skin, hair or beard beside them.
  expect(chestUp("Female, late twenties, dry weather-browned skin, dark eyes, a pale scar across the left thumb, chapped knuckles.")).toBe(
    "Female, late twenties, dry weather-browned skin, dark eyes.",
  );
  expect(chestUp("Female, seventeen. Slight and wiry, wide dark eyes, a pale scar across one palm.")).toBe(
    "Female, seventeen. Slight and wiry, wide dark eyes.",
  );
  expect(chestUp("Female; grey eyes; a scar across one knuckle; dark hair cropped at the jaw.")).toBe("Female; grey eyes; dark hair cropped at the jaw.");
  expect(chestUp("a narrow man of sixty, deep brown skin and ink-blackened knuckles, in a kurta")).toBe("a narrow man of sixty, deep brown skin, in a kurta");
  expect(chestUp("a woman of thirty, olive skin, paint and plaster under her nails")).toBe("a woman of thirty, olive skin");
  expect(chestUp("He is a narrow, silver-haired man with ink-blackened knuckles and a key ring. He jingles it.")).toBe(
    "He is a narrow, silver-haired man. He jingles it.",
  );
  expect(chestUp("She is forty. A broad-shouldered woman with calloused hands. Grey eyes.")).toBe("She is forty. A broad-shouldered woman. Grey eyes.");
  expect(chestUp("a man, barefoot and grinning")).toBe("a man");
  // A height is no feet in the frame.
  expect(chestUp("a woman of 5.5 feet, dark hair")).toBe("a woman of 5.5 feet, dark hair");
  expect(chestUp("a tall man standing six feet tall, grey eyes, bare feet")).toBe("a tall man standing six feet tall, grey eyes");
  expect(chestUp("a man with one foot clubbed, dark hair")).toBe("a man, dark hair");
  // A hand's mark goes with the hand, as the stain was drawn on the face.
  expect(chestUp("a tall woman, brown skin ink-stained at the knuckles, grey eyes")).toBe("a tall woman, brown skin, grey eyes");
  expect(chestUp("A scarred old man raising his hands, grey eyes")).toBe("A scarred old man raising, grey eyes");
  expect(chestUp("Female, late twenties, a scar on the thumb. Dark hair.")).toBe("Female, late twenties. Dark hair.");
  // A palm-fibre belt names no palm, and trimmed looks trim to themselves, as the writer's template trims them again.
  const trimmed = chestUp("a boy of seventeen, a palm-fibre belt, river-silt under his nails");
  expect(trimmed).toBe("a boy of seventeen, a palm-fibre belt");
  expect(chestUp(trimmed)).toBe(trimmed);
});

test("a portrait's writer is given only the looks its frame shows, and a cover's people as they are", async () => {
  const asked: PictureAsk[] = [];
  const dir = mkdtempSync(join(tmpdir(), "chest-up-"));
  const images = imagePipeline(saveStore(dir), {} as never, settingsStore(join(dir, "settings.json")), async (ask, _style, template) => {
    asked.push(ask);
    return template;
  });
  const setting = { theme: "", world: "", artStyle: "" };
  const signal = new AbortController().signal;
  await images.writer({ kind: "portrait", looks: "a woman of thirty, dark hair, a scar across one thumb", ...setting })(signal);
  await images.writer({ kind: "cover", title: "T", people: ["a scar across one thumb"], ...setting })(signal);
  expect(asked.map((ask) => (ask.kind === "portrait" ? ask.looks : ask.people[0]))).toEqual(["a woman of thirty, dark hair", "a scar across one thumb"]);
});

test("a portrait's scar is said to be long healed, and a moustache with no beard gets a bare chin", () => {
  // A scar below the face goes last in a sentence of its own, as one among the face's features was drawn on the cheek.
  expect(drawnAsMeant("He has a shaved head, a black beard and a burn scar down the left side of his neck. He wears a coat.", "")).toBe(
    "He has a shaved head, a black beard. He wears a coat. A burn scar down the left side of his neck, old and long healed to smooth, pale skin. The face and cheeks are clear and unmarked.",
  );
  expect(drawnAsMeant("His beard is trimmed; a burn scar runs down his neck.", "")).toBe(
    "His beard is trimmed. A burn scar runs down his neck, old and long healed to smooth, pale skin. The face and cheeks are clear and unmarked.",
  );
  // A sentence of its own moves whole, at the start too, and one that would leave its sentence broken stays.
  expect(drawnAsMeant("A burn scar runs down his neck. He wears a coat.", "")).toBe(
    "He wears a coat. A burn scar runs down his neck, old and long healed to smooth, pale skin. The face and cheeks are clear and unmarked.",
  );
  expect(drawnAsMeant("He has a scar on his neck from an old fight, and a grey beard.", "")).toBe(
    "He has a scar, old and long healed to smooth, pale skin, on his neck from an old fight, and a grey beard.",
  );
  // The face isn't said to be clear where the prompt marks it.
  expect(drawnAsMeant("She has red hair and a scar on her neck. Freckles cross her cheeks.", "")).toBe(
    "She has red hair. Freckles cross her cheeks. A scar on her neck, old and long healed to smooth, pale skin.",
  );
  // One on the face stays where it is.
  expect(drawnAsMeant("A man has a burn scar running down his left cheek.", "a man with a burn scar")).toBe(
    "A man has a burn scar, old and long healed to smooth, pale skin, running down his left cheek.",
  );
  // A scar the words already date is left as it is, as is a scarf or anything scarred.
  expect(drawnAsMeant("a fresh red scar on her cheek, a scarf and a scarred jaw", "")).toBe("a fresh red scar on her cheek, a scarf and a scarred jaw");
  expect(drawnAsMeant("an old healed scar", "")).toBe("an old healed scar");
  expect(drawnAsMeant("She has a pale scar.", "")).toBe("She has a pale scar, old and long healed to smooth, pale skin.");
  expect(drawnAsMeant("He has a long grey moustache and grey hair.", "a thin man with a long grey moustache")).toBe(
    "He has a long grey moustache over a bare, clean-shaven chin and grey hair.",
  );
  expect(drawnAsMeant("He has a grey moustache.", "a man with a grey beard and moustache")).toBe("He has a grey moustache.");
  // An edit that copies the old prompt's reworded words isn't reworded twice.
  const once = drawnAsMeant("He has a scar on his cheek and a moustache.", "a man with a moustache");
  expect(drawnAsMeant(once, "a man with a moustache")).toBe(once);
  // Only the words joined to a scar date it, and a word joined to another isn't one.
  expect(drawnAsMeant("He wears a red cloak. A scar crosses his cheek.", "")).toBe(
    "He wears a red cloak. A scar, old and long healed to smooth, pale skin, crosses his cheek.",
  );
  expect(drawnAsMeant("A scar-faced man.", "")).toBe("A scar-faced man.");
  // "No beard" spelled out is no beard.
  expect(drawnAsMeant("He has a thin moustache and no beard.", "a man with a thin moustache and no beard")).toBe(
    "He has a thin moustache over a bare, clean-shaven chin and no beard.",
  );
});

test("someone's looks keep what lasts, not what they hold or where they are, and only a change a portrait shows redraws it", () => {
  const coat = "a broad man in his fifties with a grey moustache, in a dark blue coat";
  const before = { ...openingState, npcs: [{ name: "Price", appearance: coat }] };
  const passing = `${coat}, hat in hand, gone out into the rain, kneeling at the hearth, a lamp held high`;
  const { next } = applyOperations(before, [{ op: "update_npc", name: "Price", appearance: passing, portrait: null }]);
  expect(next.npcs[0]!.appearance).toBe(coat);
  // Soot on his wrists is below a portrait's frame, so it draws nothing new.
  const sooty = applyOperations(before, [{ op: "update_npc", name: "Price", appearance: `${coat}, soot to the wrists`, portrait: null }]).next;
  expect(sooty.npcs[0]!.appearance).toBe(`${coat}, soot to the wrists`);
  expect(restyledBy(before, sooty)).toEqual([]);
  const scarred = applyOperations(before, [{ op: "update_npc", name: "Price", appearance: `${coat}, a fresh scar on his cheek`, portrait: null }]).next;
  expect(restyledBy(before, scarred)).toEqual([scarred.npcs[0]!]);
});

test("someone's looks keep no weather, dust or thing carried, which pass with the scene", () => {
  const coat = "a broad man in his fifties with a grey moustache, in a dark blue coat";
  const before = { ...openingState, npcs: [{ name: "Price", appearance: coat }] };
  const passing = `${coat}, rain-dark shoulders, boots grey with road dust, a ledger carried hard against his ribs, soaked through, hair dripping, barefoot`;
  const { next } = applyOperations(before, [{ op: "update_npc", name: "Price", appearance: passing, portrait: null }]);
  expect(next.npcs[0]!.appearance).toBe(coat);
});

test("someone's looks keep no caked dirt, passing pallor, bonds or garment taken off and put down, but keep what they wear", () => {
  const coat = "a broad man in his fifties with a grey moustache, in a dark blue coat";
  const before = { ...openingState, npcs: [{ name: "Price", appearance: coat }] };
  const passing = `${coat}, heavy boots caked at the treads with pale sand, drained grey now, his wrists bound before him with rope, coat off and folded over a barrel, his hat left below on a chair`;
  const { next } = applyOperations(before, [{ op: "update_npc", name: "Price", appearance: passing, portrait: null }]);
  expect(next.npcs[0]!.appearance).toBe(coat);
  // Nor what they carry on an arm, as "another man's coat under his arm" stayed in a constable's looks.
  const carried = `${coat}, and a stranger's black coat under his arm, a bundle tucked close, a shawl over one arm`;
  expect(applyOperations(before, [{ op: "update_npc", name: "Price", appearance: carried, portrait: null }]).next.npcs[0]!.appearance).toBe(coat);
  const lasting = `${coat}, hair tied back, a scar left on his cheek, an anchor inked on his arm`;
  expect(applyOperations(before, [{ op: "update_npc", name: "Price", appearance: lasting, portrait: null }]).next.npcs[0]!.appearance).toBe(lasting);
});

test("a clothing clause keeps its clothes when a word in it passes with the scene", () => {
  const looksOf = (appearance: string) =>
    applyOperations({ ...openingState, npcs: [{ name: "Price", appearance: "a man" }] }, [{ op: "update_npc", name: "Price", appearance, portrait: null }]).next
      .npcs[0]!.appearance;
  expect(looksOf("a tall man, wearing a dusty blue officer's coat with brass buttons and a sabre at his hip")).toBe(
    "a tall man, wearing a blue officer's coat with brass buttons and a sabre at his hip",
  );
  expect(looksOf("a lanky boy with dusty brown skin and a shaven head, in a dust-caked orange coat")).toBe(
    "a lanky boy with brown skin and a shaven head, in an orange coat",
  );
  // Dirt told after it, up to what the clause says next.
  expect(looksOf("a woman, blonde hair in a long plait greyed with ash at the tip, a shirt black with soot and a leather cap")).toBe(
    "a woman, blonde hair in a long plait, a shirt and a leather cap",
  );
  for (const kept of [
    "a man, a shirt black with soot beneath a red leather coat, boots",
    "a woman, a blouse streaked with mud over the green skirt",
    "a man, hair dusted with snow around a scarred face",
    "a man dusted with snow on his red leather coat",
    "a man, his arms streaked with mud below a scarred face",
  ])
    expect(looksOf(kept)).toContain(kept.match(/red leather coat|green skirt|scarred face/)![0]);
  expect(looksOf("a man, a moustache white with frost and grease-blackened hands")).toBe("a man, a moustache and grease-blackened hands");
  // Told where it lies, at more length, and where no rule knows the place.
  expect(looksOf("a man, a shirt grey with dust across the shoulders from the road, hair greyed with ash at one temple, boots")).toBe(
    "a man, a shirt, hair, boots",
  );
  expect(looksOf("a man, boots white with dust up to the tops, a cap")).toContain("a cap");
  // Both halves of it, where it is told, and none of what it isn't on.
  expect(
    looksOf(
      "a woman, black hair grey with ash along the parting, trousers black with mud to the knee, sleeves streaked with mud at the cuffs below a red sash",
    ),
  ).toBe("a woman, black hair, trousers, sleeves below a red sash");
  expect(looksOf("a man, his hands dark with soot and water, sleeves smeared with soot above a dark waistcoat, boots, blackened with soot, a cap")).toBe(
    "a man, his hands, sleeves above a dark waistcoat, boots, a cap",
  );
  expect(looksOf("a woman, a short bob dark with ash blonde highlights, green eyes")).toBe("a woman, a short bob dark with ash blonde highlights, green eyes");
  expect(looksOf("a man, a fair beard streaked with ash-blonde, boots stained with grape must")).toBe(
    "a man, a fair beard streaked with ash-blonde, boots stained with grape must",
  );
  // Half of a compound says more than dirt.
  expect(looksOf("a man, dusty-haired and lean, blue eyes")).toBe("a man, dusty-haired and lean, blue eyes");
  // A colour, not dirt.
  expect(looksOf("a woman, in a dust-grey coat buttoned to the throat")).toBe("a woman, in a dust-grey coat buttoned to the throat");
  expect(looksOf("a man, in brown trousers tucked into scuffed riding boots, canvas breeches held up by one suspender and bare feet")).toBe(
    "a man, in brown trousers tucked into scuffed riding boots, canvas breeches held up by one suspender",
  );
  expect(looksOf("a girl with wet hair, in a grey cloak with hood up, a black beard with rime in it, mud-brown eyes")).toBe(
    "a girl, in a grey cloak, a black beard, mud-brown eyes",
  );
  // Weather on what the next words name goes alone, as a man's hair, tunic and sandals went with it and his portrait invented clothes.
  expect(
    looksOf(
      "a wiry young man with dark brown skin, rain-flattened black hair and a thin, anxious face, wearing a soaked river-blue linen tunic over a pale under-smock, a knotted cord at his waist and mud-caked leather sandals",
    ),
  ).toBe(
    "a wiry young man with dark brown skin, black hair and a thin, anxious face, wearing a river-blue linen tunic over a pale under-smock, a knotted cord at his waist and leather sandals",
  );
  // From what is held on, so the clothes before it stay, even where both sides of an "and" are held, as a kept thing costs less
  // than lost clothes. Dirt that follows its garment goes whole, and so does all other dirt.
  expect(looksOf("a man, a scar on his cheek, his hat and gloves under his arm")).toBe("a man, a scar on his cheek, his hat");
  // But a list held together, with nothing worn before it, goes whole.
  for (const passing of [
    "a sword and shield in hand",
    "a lantern and a rope held high",
    "skirts muddied up to the knee",
    "boots dusty after the road",
    "boots grey with road dust",
    "coat rain-darkened",
    "soaked through",
    "a collar damp around the edge",
    "soaked past the ankle",
    "dripping still",
    "hands tucked into his armpits",
    "hood up",
  ])
    expect([passing, looksOf(`a man, a scar on his cheek, ${passing}`)]).toEqual([passing, "a man, a scar on his cheek"]);
});

test("looks given the PC that are an NPC's are left out", () => {
  const price = "a broad man in his fifties with a grey walrus moustache and a red face, in a dark blue constable's coat";
  const before = { ...openingState, npcs: [{ name: "Price", appearance: price }], pcAppearance: "a tall woman with red hair" };
  const set = (appearance: string) => applyOperations(before, [{ op: "set_pc_appearance", appearance }]);
  const taken = set("a broad man in his fifties with a red face, a grey walrus moustache, in a dark blue constable's coat buttoned wrong");
  expect([taken.next.pcAppearance, taken.refused, taken.ignored.length]).toEqual(["a tall woman with red hair", [], 1]);
  // A PC only alike keeps their own.
  const mara = {
    ...openingState,
    npcs: [{ name: "Mara", appearance: "a tall woman in her forties with long dark hair, brown eyes and pale skin, in a green coat" }],
  };
  const own = "a tall woman in her thirties with long dark brown hair, brown eyes and olive skin and a scar on her cheek";
  expect(applyOperations(mara, [{ op: "set_pc_appearance", appearance: own }]).next.pcAppearance).toBe(own);
  expect(set("a tall woman with red hair cropped short and a scar").next.pcAppearance).toContain("scar");
});

test("a person named again beside others is told by their image", () => {
  const npcs = [
    { name: "Vane", appearance: "a tall man" },
    { name: "Jory", appearance: "a boy" },
  ];
  expect(expandMarks("[Vane: a tall man] rides beside [Jory: a boy], and [Vane] listens while [Jory] talks.", npcs, "Wren", ["Vane", "Jory"]).prompt).toBe(
    "the person from image 1, a tall man, rides beside the person from image 2, a boy, and the same person from image 1 listens while the same person from image 2 talks.",
  );
  expect(expandMarks("[Vane: a tall man] turns, and [Vane] sighs.", npcs, "Wren", ["Vane"]).prompt).toBe(
    "the person from image 1, a tall man, turns, and the same person sighs.",
  );
});

test("a person named again with no image is told by their looks, so two without one aren't merged", () => {
  const people = [
    { name: "Ana", appearance: "" },
    { name: "Bo", appearance: "" },
    { name: "Cal", appearance: "" },
  ];
  const twice = "[Ana: a tall woman in a red coat] sits by [Bo: kneeling, a stocky man in his fifties]. [Ana] drinks while [Bo] talks";
  expect(expandMarks(twice, people, "Wren").prompt).toBe(
    "a tall woman in a red coat sits by kneeling, a stocky man in his fifties. the tall woman drinks while the stocky man talks",
  );
  // Their own words again begin with "the", as "a woman" again drew a second woman; a possessive reads the same.
  expect(expandMarks("[Ana: a tall woman] waves at [Bo: a boy in oilskins]. [Ana: a woman in red] laughs at [Bo]'s hat", people, "Wren").prompt).toBe(
    "a tall woman waves at a boy in oilskins. the woman laughs at the boy's hat",
  );
  // The PC with no portrait beside someone with one, as the count of portraits leaves some out.
  expect(expandMarks("[Ana: a tall woman] greets [Wren: a girl]. [Wren] bows", people, "Wren", ["Ana"]).prompt).toBe(
    "the person from image 1, a tall woman, greets a girl. the girl bows",
  );
  expect(expandMarks("[Ana: a tall woman] waits by [Bo: a boy]. A dog sleeps behind the [Ana]", people, "Wren").prompt).toBe(
    "a tall woman waits by a boy. A dog sleeps behind the tall woman",
  );
  // As before where their noun names anyone else in the prompt, marked, unknown or unmarked, or no "a ... woman" opens their
  // looks or a part of it, as a pose, hair alone or someone they hold would name the wrong thing.
  const same = (prompt: string, among = people) => expect(expandMarks(prompt, among, "Wren").prompt).toEndWith("the same person bows");
  same("[Ana: a tall woman] greets [Bo: a short woman]. [Ana] bows");
  same("[Ana: a man] greets [Stranger: a man]. [Ana] bows");
  same("[Ana: a man] greets an old man. [Ana] bows");
  same("[Ana: kneeling by the fire] greets [Cal: a boy]. [Ana] bows");
  same("[Ana: clinging to a wounded man] greets [Cal: a boy]. [Ana] bows");
  same("[Ana] greets [Cal: a boy]. [Ana] bows", [{ name: "Ana", appearance: "a tall woman with red hair" }, ...people.slice(1)]);
});

test("an injury told as someone else's isn't the PC's", () => {
  const before = { ...openingState, npcs: [{ name: "Barra", appearance: "a woman" }] };
  const injured = (text: string) => applyOperations(before, [{ op: "add_status", kind: "injuries", text }]);
  for (const text of [
    "Barra has a crossbow bolt through the thigh",
    "Barra is bleeding from the thigh",
    "Crossbow bolt through Barra's left thigh",
    "Bolt through Barra's thigh",
    "Cut across Barra's cheek",
    "Crossbow bolt through Barra's torso",
    "Gash on Barra's temple",
  ])
    expect([injured(text).next.status.injuries, injured(text).refused]).toEqual([[], []]);
  // Taken back with no Turn lost to it.
  const back = applyOperations(before, [
    { op: "add_status", kind: "injuries", text: "Barra is cut" },
    { op: "remove_status", kind: "injuries", text: "Barra is cut" },
  ]);
  expect(back.refused).toEqual([]);
  expect(applyOperations(before, [{ op: "add_status", kind: "conditions", text: "Barra has you pinned" }]).next.status.conditions).toHaveLength(1);
  for (const text of [
    "palm cut on Barra's blade",
    "split knuckles on Barra's face",
    "fingers crushed in Barra's hand",
    "a bite from Barra's dog",
    "cut thumb, bound by Barra",
    "bruised by Barra's grip",
  ])
    expect(injured(text).next.status.injuries).toEqual([text]);
});

test("the era is set once, and a later set_era is ignored rather than failing the Turn, so pictures never drift", () => {
  const first = applyOperations(openingState, [{ op: "set_era", era: "early medieval Arabia" }]);
  const again = applyOperations(first.next, [{ op: "set_era", era: "1870s American West" }]);
  expect(again.next.era).toBe("early medieval Arabia");
  expect(again.refused).toEqual([]);
});

test("someone the story names as a body or corpse is given no portrait, as one drawn alive", () => {
  const living = { name: "Owen Price", appearance: "a broad constable" };
  const dead = [
    { name: "Tobias Crane's body", appearance: "a drowned man" },
    { name: "The corpse", appearance: "a still form" },
  ];
  const after = { ...openingState, npcs: [living, ...dead], scene: { location: "The loft", visibleCast: ["Owen Price", "Tobias Crane's body", "The corpse"] } };

  expect(portraitsDue(openingState, after)).toEqual([living]);
});

test("someone whose own Lore Entry the world keys as a body is given no portrait, though named plainly", () => {
  const living = { name: "Owen Price", appearance: "a broad constable" };
  const drowned = { name: "Tobias Crane", appearance: "a lean old man, soaked" };
  const worldBible = [{ title: "Tobias Crane", keywords: ["Crane", "body"], content: "The harbourmaster.", alwaysOn: false }];
  const after = { ...openingState, worldBible, npcs: [living, drowned], scene: { location: "The loft", visibleCast: ["Owen Price", "Tobias Crane"] } };

  expect(portraitsDue(openingState, after)).toEqual([living]);
});

test("someone known and heard from out of view is due no portrait again each Turn, but is on coming into view", () => {
  const voice = { name: "Owen Price", appearance: "a broad constable" };
  const known = { ...openingState, npcs: [voice], pcKnown: { facts: [], npcs: ["Owen Price"] }, scene: { location: "The loft", visibleCast: [] } };

  expect(portraitsDue(known, known, ["Owen Price"])).toEqual([]);
  expect(portraitsDue(known, { ...known, scene: { location: "The loft", visibleCast: ["Owen Price"] } })).toEqual([voice]);
});

test("someone in view added with no looks is due a portrait once given some", () => {
  const scene = { location: "The loft", visibleCast: ["Shen Yü"] };
  const bare = { ...openingState, npcs: [{ name: "Shen Yü", appearance: "" }], pcKnown: { facts: [], npcs: ["Shen Yü"] }, scene };
  const looked = { ...bare, npcs: [{ name: "Shen Yü", appearance: "a slight woman in grey silk" }] };

  expect(portraitsDue(bare, bare)).toEqual([]);
  expect(portraitsDue(bare, looked)).toEqual(looked.npcs);
  expect(portraitsDue(looked, looked)).toEqual([]);
  // Nor redrawn, as the portrait they may have is the New Story form's, the player's choice.
  expect(restyledBy(bare, looked)).toEqual([]);
});

test("a PC built like an NPC is still given new looks, by the words they had and the player's", () => {
  const own = "a lean man in his thirties with cropped hair, stubble and broad shoulders";
  const before = { ...openingState, npcs: [{ name: "Tam", appearance: `${own}, a bandaged scar` }] };
  const looks = [{ op: "set_pc_appearance" as const, appearance: `${own}, a bandaged eye` }];
  expect(applyOperations({ ...before, pcAppearance: own }, looks).next.pcAppearance).toContain("eye");
  expect(applyOperations(before, looks, own).next.pcAppearance).toContain("eye");
  // Back out of a disguise, and into clothes like theirs.
  expect(applyOperations({ ...before, pcAppearance: "a bent old beggar in rags" }, looks, own).next.pcAppearance).toContain("eye");
  const dressed = { op: "set_pc_appearance" as const, appearance: `${own}, now in a constable's uniform with brass buttons, helmet and polished belt` };
  const constable = { ...before, npcs: [{ name: "Tam", appearance: "a man in a constable's uniform with brass buttons, helmet and polished belt" }] };
  expect(applyOperations(constable, [dressed], own).next.pcAppearance).toContain("helmet");
});

test("an electric torch is told to the image model as a flashlight, and one that burns as a torch", () => {
  for (const [era, written, drawn] of [
    ["", "a woman with a head torch on her brow", "a woman with a headlamp on her brow"],
    ["", "Torch beams cross the yard, a pen torch in her hand", "Flashlight beams cross the yard, a pen flashlight in her hand"],
    ["Antarctic research station, 1978", "holding a torch low. Torchlight rakes the drift", "holding a flashlight low. Flashlight beam rakes the drift"],
    ["present day rural Italy", "two torches on the floor", "two flashlights on the floor"],
    // Stays, as it burns, the era has no other, or it isn't a torch.
    ["present-day southern Italy", "a burning torch held at his side", "a burning torch held at his side"],
    ["present-day southern Italy", "torches in iron brackets", "torches in iron brackets"],
    ["early modern Levant", "a torch in his hand", "a torch in his hand"],
    ["1890s northern England", "a torch in his hand", "a torch in his hand"],
    ["", "a torch in his hand", "a torch in his hand"],
    ["1978", "a blowtorch on the bench", "a blowtorch on the bench"],
    ["1978", "a welding torch, a torch-lit hall", "a welding torch, a torch-lit hall"],
    ["circa 2000 BC Mesopotamia", "a torch in his hand", "a torch in his hand"],
    ["pre-modern Japan", "a torch in his hand", "a torch in his hand"],
    // Words that only look like fire.
    ["late 20th century Britain", "a woman in a blazer, a torch in her hand", "a woman in a blazer, a flashlight in her hand"],
    ["early 21st-century London", "a firearm at his belt, a torch raised", "a firearm at his belt, a flashlight raised"],
  ] as const)
    expect([era, flashlights(written, era)]).toEqual([era, drawn]);
});

test("a person is never something the PC wears or carries, at no cost to the Turn", () => {
  const before = { ...openingState, npcs: [{ name: "Ossery", appearance: "a man" }] };
  const { next, refused } = applyOperations(before, [
    { op: "add_item", slot: "wearing", item: "Ossery" },
    { op: "add_item", slot: "carrying", item: "Ossery's letter" },
    { op: "remove_item", item: "Ossery" },
    // Nor is a note on what someone did.
    { op: "add_item", slot: "carrying", item: "Ossery is holding the map for the meeting." },
  ]);
  expect([next.inventory, refused]).toEqual([{ ...openingState.inventory, carrying: [...openingState.inventory.carrying, "Ossery's letter"] }, []]);
});

test("an NPC's looks given the PC whole are refused, though theirs were kept without what passes", () => {
  const given =
    "a gaunt, lean man in his forties with windburned cracked skin, a straggling grey-brown beard, deep-set eyes and frost-split lips, wearing a torn orange nylon flight suit under a cracked canvas anorak with a fur-lined hood and leather straps crusted with ice, dark trousers and mitts with the wool showing through";
  const own = "a strong, rawboned woman in her forties with a weathered pale face and short ash-blonde hair";
  const met = applyOperations({ ...openingState, pcAppearance: own }, [{ op: "add_npc", name: "Halvorsen", appearance: given }]).next;
  expect(applyOperations(met, [{ op: "set_pc_appearance", appearance: given }], own).next.pcAppearance).toBe(own);
  // And one's kept as written, while a PC who only shares some of theirs keeps their own.
  const raw = { ...openingState, pcAppearance: own, npcs: [{ name: "Halvorsen", appearance: given }] };
  expect(applyOperations(raw, [{ op: "set_pc_appearance", appearance: given }], own).next.pcAppearance).toBe(own);
  const sailor = { name: "Olsen", appearance: "a broad bearded sailor with a broken nose, scarred cheek, cropped greying temples and weathered forehead" };
  const hurt =
    "a slight woman with a broken nose, scarred cheek, cropped temples and weathered forehead, left shoulder caked in dried blood, knuckles split from gripping rope";
  expect(applyOperations({ ...raw, npcs: [sailor] }, [{ op: "set_pc_appearance", appearance: hurt }], own).next.pcAppearance).toBe(hurt);
});

test("a name is taken out of picture words only where it stands as a word", () => {
  expect(unnamed(["Al"], "Al wears an Albanian coat")).toBe("someone wears an Albanian coat");
  expect(pcLooks({ name: "Ed", physicalTraits: "Ed is an Edwardian gent" }, ["a coat"])).toContain("this person is an Edwardian gent");
});
