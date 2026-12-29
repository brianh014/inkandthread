import { expect, test } from "bun:test";
import { LONG_TEXT } from "../src/limits";
import { OWN_TONE, TONES, toneFor, toneText, WORLDS_OWN } from "../src/tones";
import { OWN_ART_STYLE } from "../src/web/art-style-picker";
import { blank, draftFrom, draftFromIdea, hasBlanks, isFilledIn, OWN_THEME, THEMES, themeFor } from "../src/web/wizard-draft";

const setup = (fields: Partial<Parameters<typeof draftFrom>[0]> = {}): Parameters<typeof draftFrom>[0] => ({
  worldBrief: "A drowned city",
  title: "Tides",
  theme: `Noir: ${THEMES.Noir}`,
  tone: "",
  startingHook: "",
  pc: { name: "Ash", background: "A diver.", physicalTraits: "Tall." },
  importantCharacters: [{ name: "Mara", description: "A smuggler." }],
  ...fields,
});

test("Quick Start fills a fresh form, with the theme picked where the Narrator named one of ours, and keeps only the idea and art style", () => {
  const before = {
    ...structuredClone(blank),
    idea: "A diver's debt",
    id: "old",
    artStyle: "Ink",
    authorsNotes: "Old",
    drawn: { cover: 1 },
    nudges: { cover: "darker" },
  };
  const written = {
    theme: "noir: Crooked harbours.",
    basedOn: "",
    title: "Tides",
    worldBrief: "A drowned city",
    startingHook: "The tide is late.",
    name: "Ash",
    background: "A diver.",
    physicalTraits: "Tall.",
    inventory: "a knife",
    characters: [{ name: "Mara", description: "A smuggler." }],
  };

  const draft = draftFromIdea(before, written);

  expect(draft).toMatchObject({
    theme: "Noir",
    idea: "A diver's debt",
    artStyle: "Ink",
    authorsNotes: "",
    title: "Tides",
    pc: { name: "Ash", background: "A diver.", physicalTraits: "Tall.", inventory: "a knife" },
    characters: [{ name: "Mara", description: "A smuggler.", onCover: false }],
    drawn: {},
    nudges: {},
  });
  // Pictures drawn for the form before are of someone else.
  expect(draft.id).not.toBe("old");
  expect(hasBlanks(draft)).toBe(false);
  expect(isFilledIn(draft)).toBe(true);
  expect(isFilledIn(blank)).toBe(false);
  expect(isFilledIn({ ...blank, tone: "Wry" })).toBe(true);
  // A style of their own left blank can't draw the world's pictures.
  expect(draftFromIdea({ ...before, artStyle: OWN_ART_STYLE }, written).artStyle).toBe(blank.artStyle);
  expect(draftFromIdea(before, { ...written, theme: "Salvage: Wrecks and debts." })).toMatchObject({
    theme: OWN_THEME,
    ownTheme: "Salvage: Wrecks and debts.",
  });
});

test("a built-in theme comes back as itself, and anything else as the player's own", () => {
  expect(themeFor(`Noir: ${THEMES.Noir}`)).toEqual({ theme: "Noir", ownTheme: "" });
  expect(themeFor(`Romantasy: ${THEMES.Romantasy}`)).toEqual({ theme: "Romantasy", ownTheme: "" });
  expect(themeFor("Noir")).toEqual({ theme: OWN_THEME, ownTheme: "Noir" });
  expect(themeFor("Sunken kingdoms")).toEqual({ theme: OWN_THEME, ownTheme: "Sunken kingdoms" });
  expect(themeFor("")).toEqual({ theme: OWN_THEME, ownTheme: "" });
});

test("a Tone comes back as its pick, a player's own as their words, and none as the world's own", () => {
  for (const [tone, ownTone] of [
    ["Wry", ""],
    [OWN_TONE, "Like a fireside tale"],
    [WORLDS_OWN, ""],
  ] as const) {
    expect(toneFor(toneText(tone, ownTone))).toEqual({ tone, ownTone });
  }
  expect(toneText("Grim", "")).toBe(`Grim: ${TONES.Grim}`);
  // An empty own Tone is none.
  expect(toneText(OWN_TONE, "  ")).toBe("");
  expect(draftFrom(setup({ tone: `Wry: ${TONES.Wry}` }))).toMatchObject({ tone: "Wry", ownTone: "" });
});

test("Start Over fills only the first step, with no world or pictures", () => {
  const draft = draftFrom(setup({ basedOn: "Middle-earth" }));

  expect(draft).toMatchObject({
    theme: "Noir",
    basedOn: "Middle-earth",
    worldBrief: "A drowned city",
    title: "Tides",
    hookOn: false,
    startingHook: "",
    pc: { name: "Ash", background: "A diver.", physicalTraits: "Tall.", inventory: "" },
    artStyle: blank.artStyle,
    pcOnCover: blank.pcOnCover,
    id: "",
    world: undefined,
    drawn: {},
    nudges: {},
  });
  expect(draft.characters).toEqual([{ name: "Mara", description: "A smuggler.", ref: expect.any(String), onCover: false }]);
});

test("a Starting Hook is kept on, and an older PC's other fields join the background, cut to what the form takes", () => {
  const draft = draftFrom(
    setup({ startingHook: "A knock at night.", pc: { name: "Ash", background: "A diver.", skills: "Swims.", personality: "x".repeat(LONG_TEXT) } }),
  );

  expect(draft).toMatchObject({ hookOn: true, startingHook: "A knock at night." });
  expect(draft.pc.background.startsWith("A diver.\n\nSwims.\n\nx")).toBe(true);
  expect(draft.pc.background).toHaveLength(LONG_TEXT);
});
