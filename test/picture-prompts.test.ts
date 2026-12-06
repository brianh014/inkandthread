import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { settingsStore } from "../src/settings-store";
import { TextProviderFailed } from "../src/turn-engine";
import { coverPrompt } from "../src/image-pipeline";
import { type PictureAsk, reviewScenePrompt, writePicturePrompt } from "../src/world-creation";
import { logOf, png, scriptedImages, scriptedTextProvider, startApp, tempFolder } from "./support";

let folder: ReturnType<typeof tempFolder>;
let app: ReturnType<typeof startApp> | undefined;

beforeEach(() => {
  folder = tempFolder();
});

afterEach(async () => {
  await app?.stop();
  app = undefined;
  folder.remove();
});

const setting = { theme: "High Fantasy", world: "A drowned city", artStyle: "Ink wash: loose black brushwork" };
const cover: PictureAsk = { kind: "cover", title: "The Salt Reckoning", people: ["a tall woman in an oilskin coat"], ...setting };
const portrait: PictureAsk = { kind: "portrait", looks: "a tall woman, wearing an oilskin coat", ...setting };

const write = (ask: PictureAsk, style: "prose" | "keywords", ...replies: (string | Error)[]) => {
  const script = scriptedTextProvider(...replies);
  const settings = settingsStore(join(folder.path, "settings.json"));
  const written = writePicturePrompt({ textProvider: script.textProvider, settings }, ask, style, new AbortController().signal);
  return { written, prompts: script.prompts };
};

const text = (words: string) => JSON.stringify({ text: words });

const SCENE = "[Ash: a short person in grey] kneels by the fire, a cup in each hand. {The people from the images are the same people.}";
const review = (style: "prose" | "keywords", ...replies: (string | Error)[]) => {
  const script = scriptedTextProvider(...replies);
  const settings = settingsStore(join(folder.path, "settings.json"));
  const reviewed = reviewScenePrompt({ textProvider: script.textProvider, settings }, SCENE, style, new AbortController().signal);
  return { reviewed, prompts: script.prompts };
};
const checked = (prompt: string) => JSON.stringify({ prompt });

test("a review sends only the prompt, checks the picture holds together, and its fix is drawn", async () => {
  const fixed = "[Ash: a short person in grey] kneels by the fire, a cup in one hand. {The people from the images are the same people.}";
  const { reviewed, prompts } = review("prose", checked(fixed));

  expect(await reviewed).toBe(fixed);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]![0]!.content).toContain("each hand doing one thing");
  expect(prompts[0]![0]!.content).toContain("Copy every part in square brackets");
  expect(prompts[0]![1]!.content).toBe(JSON.stringify({ prompt: SCENE }));
});

test("a review that changes a mark or the portrait sentence, or runs long, is retried, and then the prompt is drawn as written", async () => {
  const lostMark = checked("[Ash: a tall person in red] kneels by the fire. {The people from the images are the same people.}");
  const lostLikeness = checked("[Ash: a short person in grey] kneels by the fire.");
  const long = checked(`[Ash: a short person in grey] kneels. {The people from the images are the same people.} ${"word ".repeat(400)}`);
  const { reviewed, prompts } = review("prose", lostMark, lostLikeness, long);

  const line = await logOf(() => reviewed, "warning");

  expect(await reviewed).toBe(SCENE);
  expect(prompts).toHaveLength(3);
  expect(line).toContain("drawn unchecked");
  expect(line).not.toContain("fire");
});

test("a review that leaves a stray quote at the end of the portrait sentence is drawn, without the quote", async () => {
  const fixed = "[Ash: a short person in grey] kneels by the fire, a cup in one hand.";
  const { reviewed, prompts } = review("prose", checked(`${fixed} {The people from the images are the same people."}`));

  expect(await reviewed).toBe(`${fixed} {The people from the images are the same people.}`);
  expect(prompts).toHaveLength(1);
});

test("a prompt whose likeness sentence was never closed is closed before review, so a review that closes it is drawn", async () => {
  const open = SCENE.slice(0, -1);
  const script = scriptedTextProvider(checked(SCENE));
  const settings = settingsStore(join(folder.path, "settings.json"));

  const reviewed = await reviewScenePrompt({ textProvider: script.textProvider, settings }, open, "prose", new AbortController().signal);

  expect(reviewed).toBe(SCENE);
  expect(script.prompts).toHaveLength(1);
});

test("a review may take out someone who shouldn't be in the picture, and is told never to add a name or writing", async () => {
  const two = "[Ash: a short person in grey] kneels. [Mara: a tall woman] waits. {The people from the images are the same people.}";
  const script = scriptedTextProvider(checked("[Ash: a short person in grey] kneels. {The people from the images are the same people.}"));
  const settings = settingsStore(join(folder.path, "settings.json"));

  const reviewed = await reviewScenePrompt({ textProvider: script.textProvider, settings }, two, "prose", new AbortController().signal);

  expect(reviewed).not.toContain("Mara");
  expect(script.prompts).toHaveLength(1);
  expect(script.prompts[0]![0]!.content).toContain("Never add anyone's name or the name of a place, nor any writing");
});

test("a review may mark someone in view the prompt left unmarked, and no one else", async () => {
  const bare = "A tall woman in a duster kneels by the fire. {The people from the images are the same people.}";
  const marked = "[Mara Vukas: A tall woman in a duster] kneels by the fire. {The people from the images are the same people.}";
  // A name not in cast, then someone described anew, are refused.
  const script = scriptedTextProvider(checked(marked.replace("Mara Vukas", "Nobody")), checked(marked.replace("tall", "fat")), checked(marked));
  const settings = settingsStore(join(folder.path, "settings.json"));
  const cast = [{ name: "Mara Vukas", looks: "a tall woman of forty" }];

  const log = await logOf(async () => {
    const reviewed = await reviewScenePrompt(
      { textProvider: script.textProvider, settings },
      bare,
      "prose",
      new AbortController().signal,
      cast,
      "Mara kneels by the fire.",
    );
    expect(reviewed).toBe(marked);
  }, "info");

  expect(script.prompts).toHaveLength(3);
  expect(script.prompts[0]![0]!.content).toContain("Never add anyone's name outside a mark");
  expect(JSON.parse(script.prompts[0]![1]!.content)).toEqual({ prompt: bare, cast, moment: "Mara kneels by the fire." });
  expect(log).toContain('"unmarked":1,"marked":1');
});

test("a failed review draws the prompt as written", async () => {
  const { reviewed } = review("keywords", new TextProviderFailed("down"), new TextProviderFailed("down"), new TextProviderFailed("down"));

  expect(await reviewed).toBe(SCENE);
});

test("a Cover's prompt is written whole, Art Style and world included, from only what the player reads, and must letter the title", async () => {
  const { written, prompts } = write(
    cover,
    "prose",
    text("A drowned city at night."),
    text("The Salt Reckoning, a drowned city at night."),
    text(`A drowned city at night, its title "The Salt Reckoning" lettered above.`),
  );

  expect(await written).toBe(`A drowned city at night, its title "The Salt Reckoning" lettered above.`);
  expect(prompts).toHaveLength(3);
  const [system, user] = prompts[0]!;
  expect(system!.content).toContain("front cover of a novel");
  expect(system!.content).toContain("about 170 words and never over 250");
  expect(system!.content).toContain("Never name anyone");
  expect(system!.content).toContain("Open the prompt with the picture's art style");
  expect(system!.content).toContain("as that world and its era have them");
  expect(JSON.parse(user!.content)).toEqual({ title: cover.title, people: cover.people, ...setting });
});

test.each([
  ["prose", 120],
  ["keywords", 60],
] as const)("a %s portrait's prompt keeps to %i words, retrying one half over", async (style, words) => {
  const { written, prompts } = write(portrait, style, text("tall ".repeat(Math.ceil(words * 1.5) + 1)), text("A tall woman in an oilskin coat."));

  expect(await written).toBe("A tall woman in an oilskin coat.");
  expect(prompts[0]![0]!.content).toContain(`about ${Math.round(words * 0.75)} words and never over ${words}`);
  expect(prompts[0]![0]!.content).toContain(style === "keywords" ? "comma-separated keyword phrases" : "connected sentences");
});

test("a portrait prompt naming a hex colour is taken at once", async () => {
  const { written, prompts } = write(portrait, "prose", text("A tall woman in an oilskin coat of #2b1d0e brown."));

  expect(await written).toBe("A tall woman in an oilskin coat of #2b1d0e brown.");
  expect(prompts).toHaveLength(1);
});

test("a garbled portrait prompt is written again, with only the reason logged, and one never written fails", async () => {
  const garbled = text("A cinematic portrait. Head and张 shoulders ofEXPOSED of##. Let's just produce proper text.{");
  const { written, prompts } = write(portrait, "prose", garbled, text("A tall woman in an oilskin coat."));

  const line = await logOf(() => written, "warning");

  expect(await written).toBe("A tall woman in an oilskin coat.");
  expect(prompts).toHaveLength(2);
  expect(line).toContain("letters of another script");
  expect(line).toContain("a note to yourself");
  expect(line).toContain("stray braces or hashes");
  expect(line).not.toContain("EXPOSED");
  const edit = JSON.stringify({ keep: "The same woman.", changes: "Let me think: she wears a coat." });
  await expect(write({ ...portrait, was: "A tall woman." }, "prose", edit, edit, edit).written).rejects.toThrow("couldn't write this picture's prompt");
  // A word in another script, set apart, or a reign number, is no garble.
  expect(await write(portrait, "prose", text("A man of the World War I era with a 塩 charm.")).written).toBe("A man of the World War I era with a 塩 charm.");
  // A Cover's own title may hold any letters.
  const titled = write({ ...cover, title: "Salt #9 塩" }, "prose", text(`A drowned city, "Salt #9 塩" lettered above.`));
  expect(await titled.written).toBe(`A drowned city, "Salt #9 塩" lettered above.`);
});

test("a review's mark on a person keeps the words the prompt has of them, and what it adds follows", async () => {
  const bare = "A pit. A slight woman in her early thirties kneeling at the lip. {The people are the same people.}";
  const cast = [{ name: "Mara Vukas", looks: "a slight woman of thirty-two" }];
  const reply = (marked: string) => checked(`A pit. ${marked} {The people are the same people.}`);
  const reviewed = (marked: string) => {
    const script = scriptedTextProvider(reply(marked), reply(marked), reply(marked));
    const settings = settingsStore(join(folder.path, "settings.json"));
    return reviewScenePrompt({ textProvider: script.textProvider, settings }, bare, "prose", new AbortController().signal, cast);
  };
  expect(await reviewed("[Mara Vukas: A slight woman in her early thirties with olive skin, kneeling at the lip].")).toContain(
    "[Mara Vukas: A slight woman in her early thirties] with olive skin, kneeling at the lip.",
  );
  // Its comma isn't the prompt's, and a mark never ends half way through a phrase.
  expect(await reviewed("[Mara Vukas: A slight woman in her early thirties, olive-skinned, kneeling at the lip].")).toContain(
    "[Mara Vukas: A slight woman in her early thirties], olive-skinned, kneeling at the lip.",
  );
  expect(await reviewed("[Mara Vukas: A slight woman in her early forties].")).toBe(bare);
  // Described anew from the start is still refused.
  expect(await reviewed("[Mara Vukas: A grey old woman kneeling at the lip].")).toBe(bare);
});

test("an Update's portrait prompt keeps the hair and beard of their looks it leaves out, but not their skin", async () => {
  const reply = JSON.stringify({ keep: "The same man with his face preserved.", changes: "He wears a white shirt." });
  const looks = "a tall man with weathered olive skin, close-cut greying hair, a short beard and grey-green eyes, wearing a white shirt";
  const { written } = write({ ...portrait, looks, was: "A tall man." }, "prose", reply);

  expect(await written).toBe(
    `The same man with his face preserved. With close-cut greying hair and a short beard. He wears a white shirt. ${setting.artStyle}`,
  );
});

test("an edit says the skin where facial hair has gone, dark skin with any beard, and not otherwise", async () => {
  const looks = "a heavy-set man of fifty with dark brown skin, clean-shaven";
  const reply = JSON.stringify({
    keep: "The same man with his face preserved.",
    changes: "He is clean-shaven. Standing in front of a plain neutral background.",
  });
  expect(await write({ ...portrait, looks, was: "A heavy-set man with a black beard." }, "prose", reply).written).toContain("With dark brown skin.");
  const off = "a heavy-set man of fifty with dark brown skin, his beard shaved off";
  expect(await write({ ...portrait, looks: off, was: "A heavy-set man with a black mustache." }, "prose", reply).written).toContain("With dark brown skin");
  expect(await write({ ...portrait, looks, was: "A heavy-set man." }, "prose", reply).written).not.toContain("brown skin");
  // Dark skin with any beard too.
  const bearded = "a heavy-set man of fifty with dark brown skin and a grey-shot black beard";
  const kept = JSON.stringify({
    keep: "The same man with his face preserved.",
    changes: "He wears a sweater. Standing in front of a plain neutral background.",
  });
  expect(await write({ ...portrait, looks: bearded, was: "A heavy-set man with a black beard." }, "prose", kept).written).toContain(
    "With dark brown skin and a grey-shot black beard.",
  );
  const named = "a tall dark-skinned man of fifty with a black beard";
  expect(await write({ ...portrait, looks: named, was: "A tall man with a black beard." }, "prose", kept).written).toContain(
    "With dark skin and a black beard.",
  );
  for (const other of ["a man with fair skin under a black beard", "a woman with dark brown skin and no beard"])
    expect(await write({ ...portrait, looks: other, was: "A tall person." }, "prose", kept).written).not.toMatch(/(?:fair|brown) skin/);
});

test("a prompt the text model can't write fails with a reason to show, and nothing is drawn from a template", async () => {
  const failed = new TextProviderFailed("offline");
  const { written } = write(portrait, "prose", failed, failed, failed);

  expect(written).rejects.toThrow("The text model couldn't write this picture's prompt. Try again.");
});

test("the server draws a form's portrait from the written prompt, and shows that prompt for a Redraw", async () => {
  const script = scriptedTextProvider(text("A tall woman in an oilskin coat, facing the viewer."));
  const drawn = scriptedImages(png(1));
  const settings = settingsStore(join(folder.path, "settings.json"));
  app = startApp(join(folder.path, "Saves"), script.textProvider, undefined, undefined, drawn.imageAdapter, (ask, style, _template, signal) =>
    writePicturePrompt({ textProvider: script.textProvider, settings }, ask, style, signal),
  );
  await app.patch("/settings", { imageModel: "fake/image", imageApiKey: "image-key" });

  const response = await app.post("/worlds/draw", { kind: "portrait", name: "Ash", physicalTraits: "Tall", inventory: "an oilskin coat", artStyle: "" });
  const { id } = (await response.json()) as { id: string };
  const details = (await (await app.get(`/worlds/${id}/portrait/details`)).json()) as { prompt: string };

  expect(drawn.payloads[0]!.prompt).toBe("A tall woman in an oilskin coat, facing the viewer.");
  expect(details.prompt).toBe("A tall woman in an oilskin coat, facing the viewer.");
  expect(script.prompts[0]![1]!.content).not.toContain("Ash");
});

test("a Cover's title may be lettered in capitals", async () => {
  const { written, prompts } = write(cover, "prose", text(`A drowned city, "THE SALT RECKONING" lettered above.`));

  expect(await written).toBe(`A drowned city, "THE SALT RECKONING" lettered above.`);
  expect(prompts).toHaveLength(1);
});

test("a Cover's template takes only the opening of a long world and of each person", () => {
  const long = coverPrompt({
    title: "The Salt Reckoning",
    theme: "Western",
    world: `Rain never stops. ${"word ".repeat(500)}`,
    people: [
      `Tall.

${"more ".repeat(500)}`,
    ],
  });

  expect(long).toContain("Rain never stops.");
  expect(long).toContain("(Tall. more");
  expect(long.split(/\s+/).length).toBeLessThan(300);
});

test("a nudge is the player's request for that picture, which the prompt must show", async () => {
  const { written, prompts } = write({ ...portrait, nudge: "smiling" }, "prose", text("A tall woman, smiling."));

  expect(await written).toBe("A tall woman, smiling.");
  expect(prompts[0]![0]!.content).toContain("nudge is the player's own request for this picture");
  expect(JSON.parse(prompts[0]![1]!.content)).toMatchObject({ nudge: "smiling" });
  const plain = write(portrait, "prose", text("A tall woman."));
  await plain.written;
  expect(plain.prompts[0]![0]!.content).not.toContain("nudge");
});

test("an Update's portrait prompt is written again when it adds a mark the looks don't have, as soot smudges drew a beard", async () => {
  const keep = "The same man with his face preserved.";
  const marked = JSON.stringify({ keep, changes: "Soot-grey smudges mark his neck. He wears a black coat." });
  const plain = JSON.stringify({ keep, changes: "He wears a black coat." });
  const ask = { ...portrait, looks: "a huge man in a black coat, soot grey to the wrists", was: "A huge man." };
  const { written, prompts } = write(ask, "prose", marked, plain);
  expect(await written).toBe(`${keep} He wears a black coat. ${setting.artStyle}`);
  expect(prompts).toHaveLength(2);
  // A plain "mark" too, as a faint red one was painted as blood, and the schema's example names no mark to prime one.
  const red = write(ask, "prose", JSON.stringify({ keep, changes: "A faint red mark shows on his neck. He wears a black coat." }), plain);
  expect(await red.written).toBe(`${keep} He wears a black coat. ${setting.artStyle}`);
  expect(red.prompts[0]![0]!.content).not.toMatch(/bruise/i);
  // The retry is told which mark, as one told only "a mark" added it again.
  expect(JSON.stringify(red.prompts[1])).toContain("a mark the looks don't have: mark");
});

test("an Update's portrait gives a moustache with no beard a bare chin, though it comes in with the features", async () => {
  const keep = "The same man with his face preserved.";
  const ask = { ...portrait, looks: "a thin man in his fifties with a long grey moustache, in a blue coat", was: "A man." };
  const { written } = write(ask, "prose", JSON.stringify({ keep, changes: "He wears a blue coat." }));
  expect(await written).toContain("long grey moustache over a bare, clean-shaven chin");
});

test("an Update's portrait keeps a scarf, a wrap wound close, a low-cut sweater and a named scar's verb, which are no new marks", async () => {
  const keep = "The same woman with her face preserved.";
  const ask = { ...portrait, looks: "a woman with a scarred jaw, ash on her cheek, blood on her collar and a bolt wound in her shoulder", was: "A woman." };
  for (const changes of [
    "A wool scarf is wound around her neck. Her indigo head-wrap is wound close.",
    "She wears a low-cut grey sweater. Her hair is cut short, a pixie cut. The cut of her coat is plain.",
    "A scar marks her jaw. Ash smudges her cheek. A bolt wound shows high in her shoulder. Her collar is bloodied.",
  ]) {
    const { written, prompts } = write(ask, "prose", JSON.stringify({ keep, changes }));
    // A scar is said to be long healed, as the image model draws a plain one fresh.
    expect(await written).toBe(`${keep} ${changes.replace("A scar", "A scar, old and long healed to smooth, pale skin,")} ${setting.artStyle}`);
    expect(prompts).toHaveLength(1);
  }
  // A mark the looks don't name is still refused, its verb or not.
  const plain = { ...portrait, looks: "a woman in a grey coat", was: "A woman." };
  for (const changes of [
    "A smear of soot marks her collarbone.",
    "A fresh wound across her neck.",
    "Scarring runs down her neck.",
    "A cut on her neck.",
    "A cut high on her cheek.",
    "A knife-cut on her jaw.",
  ]) {
    const refused = write(plain, "prose", JSON.stringify({ keep, changes }), JSON.stringify({ keep, changes: "She wears a grey coat." }));
    await refused.written;
    expect(refused.prompts).toHaveLength(2);
    expect(refused.prompts[0]![0]!.content).toContain("a mark below the face only where looks or nudge names one");
  }
});

test("an Update's portrait prompt is a short edit of the old portrait: the same face, then how they look now", async () => {
  const reply = JSON.stringify({
    keep: "The same woman with her face preserved.",
    changes: "She is wearing an oilskin coat. Standing in front of a plain neutral background.",
  });
  const { written, prompts } = write({ ...portrait, was: "A tall woman in a green shirt." }, "prose", reply);

  // The person first, as the text model ignored the order it was given, and the Art Style last, as an edit without it came out a photograph.
  expect(await written).toBe(
    "The same woman with her face preserved. She is wearing an oilskin coat. Standing in front of a plain neutral background. Ink wash: loose black brushwork",
  );
  const system = prompts[0]![0]!.content;
  expect(system).toContain("The image model is given the portrait that was describes, and edits it.");
  expect(system).toContain("the same person with their face preserved");
  expect(system).toContain("Never describe their face's features");
  expect(system).toContain("Only when nudge asks for an expression, start changes with it as a mild one");
  expect(system).toContain("a last sentence placing them in front of a plain neutral background");
  expect(system).not.toContain("Open the prompt with the picture's art style");
  expect(system).not.toContain("never what isn't");
  expect(JSON.parse(prompts[0]![1]!.content)).toMatchObject({ was: "A tall woman in a green shirt.", looks: portrait.looks, theme: portrait.theme });
  // As the looks say what she wears, and the world's customs overrode the clothes they gave.
  expect(JSON.parse(prompts[0]![1]!.content)).not.toHaveProperty("world");
  const whole = write(portrait, "prose", text("A tall woman."));
  await whole.written;
  expect(whole.prompts[0]![0]!.content).not.toContain("edits it");
});

test("a Cover or portrait follows the Image Instructions, and never the Model Instructions", async () => {
  const script = scriptedTextProvider(text("A tall woman in soft light."));
  const settings = settingsStore(join(folder.path, "settings.json"));
  settings.update({ modelInstructions: "model-words", imageInstructions: "image-words" });

  await writePicturePrompt({ textProvider: script.textProvider, settings }, portrait, "prose", new AbortController().signal);

  const sent = JSON.stringify(script.prompts[0]);
  expect(sent).toContain("image-words");
  expect(sent).not.toContain("model-words");
});

test("a portrait drawn from an older one's face, with no prompt to edit, is written to say the face is all it takes", async () => {
  const { written, prompts } = write({ ...portrait, face: true }, "prose", text("A tall woman. The older portrait shows only her face and hair."));
  await written;

  expect(prompts[0]![0]!.content).toContain("given an older portrait of this person");
  expect(JSON.parse(prompts[0]![1]!.content)).not.toHaveProperty("face");
  const plain = write(portrait, "prose", text("A tall woman."));
  await plain.written;
  expect(plain.prompts[0]![0]!.content).not.toContain("older portrait");
});

test("a picture with more people than Settings allow is cut by its review to those the moment is most about", async () => {
  const crowd =
    "[Ash: a short person in grey] kneels by the fire, [Bo: a tall man in red] stands behind, [Cy: a girl in blue] sits on a crate. {The same people.}";
  const cut = "[Ash: a short person in grey] kneels by the fire, [Bo: a tall man in red] stands behind. {The same people.}";
  const script = scriptedTextProvider(checked(cut));
  const settings = settingsStore(join(folder.path, "settings.json"));
  const reviewed = await reviewScenePrompt({ textProvider: script.textProvider, settings }, crowd, "prose", new AbortController().signal);
  expect(reviewed).toBe(cut);
  expect(script.prompts[0]![0]!.content).toContain("more than 2 people, which an image model merges or drops, so first take out all but the 2");
  expect(script.prompts[0]![0]!.content).toContain("give back the prompt as cut");

  // Within the count, nothing is asked to go.
  settings.update({ scenePeople: 3 });
  const roomy = scriptedTextProvider(checked(crowd));
  await reviewScenePrompt({ textProvider: roomy.textProvider, settings }, crowd, "prose", new AbortController().signal);
  expect(roomy.prompts[0]![0]!.content).not.toContain("take out all but");
});

test("a crowded picture's review keeps the PC it marks, but not with one place nor when not told who the PC is", async () => {
  const crowd = "[Ash: a short person in grey] kneels, [Bo: a tall man in red] stands, [Cy: a girl in blue] sits. {The same people.}";
  const settings = settingsStore(join(folder.path, "settings.json"));
  const reviewOf = async (pc?: string) => {
    const script = scriptedTextProvider(checked(crowd));
    await reviewScenePrompt({ textProvider: script.textProvider, settings }, crowd, "prose", new AbortController().signal, [], "", pc);
    return script.prompts[0]![0]!.content;
  };
  expect(await reviewOf("Ash")).toContain("the moment is most about, keeping Ash, the PC, when they are part of it");
  expect(await reviewOf()).not.toContain("the PC");
  expect(await reviewOf("Dee")).not.toContain("the PC");
  settings.update({ scenePeople: 1 });
  expect(await reviewOf("Ash")).not.toContain("the PC");
});
