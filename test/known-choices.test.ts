import { expect, test } from "bun:test";
import { join } from "node:path";
import { UPKEEP_LIMIT } from "../src/state-upkeep";
import {
  askedOfDead,
  CHOICES_BUSY_WAIT,
  knownChoices,
  leftBehind,
  leftSent,
  takenBack,
  unknownWords,
  unreadIn,
  withMovingOn,
  withoutLeftBehind,
  withoutTheDead,
  withoutUnread,
  writeChoices,
} from "../src/known-choices";
import { openingState, type State } from "../src/state-applier";
import { narration, scriptedTextProvider, startApp, tempFolder } from "./support";
import { ProviderBusy, stillDead, type TextProvider, TextProviderFailed } from "../src/turn-engine";

const state: State = {
  ...openingState,
  npcs: [{ name: "Ossery", appearance: "a thin man" }],
  worldBible: [
    { title: "The old hut", keywords: ["old hut", "drums", "Free Wells"], content: "Fuel drums are buried at the old hut.", alwaysOn: false },
    { title: "The road", keywords: ["salt road"], content: "The road.", alwaysOn: true },
  ],
  pcKnown: { facts: ["Jory works the lead strings."], npcs: [] },
};

test("a Choice naming someone or a Lore keyword the player has never read of is caught, and nothing else", () => {
  const choices = ["Ask Tamsin about the old hut.", "Tell Jory that Ossery paid him.", "Ride on and count the drums."];
  // A lone common keyword, such as "drums", is too likely in an honest Choice to count.
  expect(unknownWords(choices, state, "Tamsin rides ahead.")).toEqual([["old hut"], ["Ossery"], []]);
  // Once the player has read of it, it's theirs to ask about.
  expect(unknownWords(choices, state, "Tamsin hears Jory mumble about the old hut and a well-keeper called Ossery.")).toEqual([[], [], []]);
});

test("a Choice naming a place no one has spoken of, or a thing only the secrets hold, is caught, but not a sentence's first word", () => {
  const secret = { ...state, plotThreads: ["Ossery hides the ledger in an oilskin under the well."] };
  const choices = ["Ride for Qasr before dark.", "Search the wagon for an oilskin.", "Tell Tamsin, quietly, what I found."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead. Before dark she searched the wagon.")).toEqual([["Qasr"], ["oilskin"], []]);
});

test("an everyday word, or another form of one the page used, isn't taken for a secret though the secrets hold it", () => {
  const secret = { ...state, plotThreads: ["A silent man with a lantern would sooner kill than hang, and wraps the ledger in oilskin."] };
  const choices = ["I'd sooner wait here.", "I stay silent and watch.", "I go up by lantern light.", "I look for an oilskin."];
  // "sooner" is read as "soon"; "silent" and "lantern" pass once the page has used them, and are caught while it hasn't.
  expect(unknownWords(choices, secret, "She will be back soon, silent, with a lantern.")).toEqual([[], [], [], ["oilskin"]]);
  expect(unknownWords(choices, secret, "She will be back soon.")).toEqual([[], ["silent"], ["lantern"], ["oilskin"]]);
});

test('a plural in -ses counts its singular as read, and the singular its plural, as "cases" is a case', () => {
  const unread = unreadIn("Cases of horses stood by the boxes.");
  expect(["case", "horse", "box", "cases"].filter(unread)).toEqual([]);
  expect(unread("crate")).toBe(true);
  expect(["cases", "horses", "boxes"].filter(unreadIn("A case, a horse and a box."))).toEqual([]);
  const secret = { ...state, plotThreads: ["The smugglers stole the horses from the stable."] };
  expect(unknownWords(["I follow the horses."], secret, "A horse stands saddled.")).toEqual([[]]);
});

test("an everyday word the secrets happen to hold isn't taken for something the PC never heard of", () => {
  const secret = { ...state, plotThreads: ["Whatever anyone may examine, the ledger lies hidden in the chimney."] };
  const choices = ["I ask whether anyone saw him.", "I examine whatever is on the desk.", "I check the chimney."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead.")).toEqual([[], [], ["chimney"]]);
});

test("a common word of plain English, in any of its forms, isn't taken for a secret, but a thing someone could hide still is", () => {
  const secret = { ...state, plotThreads: ["Ossery recorded the changes in his office, running exactly to plan, and bypassed the sexton's ledger."] };
  const choices = ["I ask what changes were recorded.", "I go running to the office.", "I say exactly who bypassed it.", "I ask the sexton."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead.")).toEqual([[], [], [], ["sexton"]]);
  // Its stem is no common word's, and a place can be what's hidden.
  const hiding = { ...state, plotThreads: ["The letter lies in a folder in the basement."] };
  const asked = ["I ask about the letter.", "I look for a folder.", "I search the basement."];
  expect(unknownWords(asked, hiding, "Tamsin rides ahead.")).toEqual([["letter"], ["folder"], ["basement"]]);
});

test("a Choice copying four words in a row from the secrets is caught, unless the player has read them too or they are all everyday words", () => {
  const secret = { ...state, plotThreads: ["Nobody can yet tell whose side the lie falls on, as it is not so simple."] };
  const choices = ["I find out whose side the lie falls on.", "I ask Tamsin whose side she is on.", "I tell her it is not so."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead.")).toEqual([["whose side the lie", "side the lie falls", "the lie falls on"], [], []]);
  // Read by the player too, it's theirs to say.
  expect(unknownWords(choices, secret, "Tamsin asks: whose side does the lie fall on? She wonders whose side the lie falls on.")).toEqual([[], [], []]);
});

test("a Choice is never dropped for another form of a word read or an everyday one, nor for a word of the World Brief", () => {
  const secret = {
    ...state,
    worldBrief: "A harbour town whose harbourmaster has drowned.",
    plotThreads: ["The sexton, holding him under, drowned the harbourmaster; whoever he thinks saw it, he kills, and the cottage is searched."],
  };
  const choices = ["I ask whose hand was holding it.", "I ask who he thinks did it, and whether the room was searched.", "I ask after the harbourmaster."];
  expect(unknownWords(choices, secret, "Tamsin holds the lamp.")).toEqual([[], [], []]);
});

test("a day or month is never taken for a made-up name, nor an everyday word the secrets hold for one", () => {
  const secret = { ...state, plotThreads: ["By Sunday the honest clerk has written the ledger out in March."] };
  const choices = ["I wait until Sunday, then go.", "I ask for an honest answer, written down.", "I ride north before March."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead.")).toEqual([[], [], []]);
});

test("a known fact, summary or Loose End naming someone or somewhere the player has only in the secrets is dropped, even if an earlier fact named it", () => {
  const secret = {
    ...state,
    plotThreads: ["Ossery hides the ledger in an oilskin under the well."],
    pcKnown: { facts: ["Ossery wraps it in oilskin."], npcs: [] },
  };
  const operations = [
    { op: "add_known_fact", fact: "Ossery has the ledger." },
    { op: "set_known_npc_summary", name: "Tamsin", summary: "A driver who knows Ossery." },
    { op: "add_loose_end", loose_end: "Tamsin wants the ledger found." },
    { op: "npc_learns", name: "Tamsin", fact: "Ossery has the oilskin." },
  ] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, secret, "Tamsin rides ahead and speaks of a ledger.")).toEqual(operations.slice(2));
  // Kept once the player has read it.
  expect(withoutUnread(operations, secret, "Tamsin sees Ossery with the ledger.")).toEqual(operations);
});

test("a known fact is never dropped for a long word only the secrets hold, as the PC names what they read in their own words", () => {
  const secret = { ...state, plotThreads: ["Ossery carried a lantern down to the crypt, and his daughter saw it."] };
  const operations = [
    { op: "add_known_fact", fact: "Jory saw a lantern in the crypt." },
    { op: "set_known_npc_summary", name: "Tamsin", summary: "Ossery's daughter, by her word." },
  ] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, secret, "Jory says he saw a light down in the crypt. Ossery? Tamsin says: my father.")).toEqual(operations);
});

test("a Choice may use the words of an open Loose End, as the player reads it in the Journal", () => {
  const secret = { ...state, plotThreads: ["Ossery altered the will."] };
  const choices = ["Ask the clerk who altered the will."];
  expect(unknownWords(choices, secret, "Someone changed the will.")).toEqual([["altered"]]);
  expect(unknownWords(choices, { ...secret, looseEnds: ["Learn who altered the will."] }, "Someone changed the will.")).toEqual([[]]);
});

test("a Loose End is dropped for a name only the secrets hold, never for a word of theirs, as State Upkeep is sent no secret", () => {
  const secret = { ...state, plotThreads: ["Ossery altered the will, and hides the ledger under the well."] };
  const operations = [
    { op: "add_loose_end", loose_end: "Learn who altered the will." },
    { op: "add_loose_end", loose_end: "Ask Ossery about the will." },
  ] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, secret, "Someone changed the will after it was signed.")).toEqual(operations.slice(0, 1));
});

test("a Journal entry naming a many-word name or keyword is kept when the player has read the word that tells it apart", () => {
  const judge = {
    ...state,
    worldBible: [...state.worldBible, { title: "The judge", keywords: ["Mr Pell", "Pell's court"], content: "", alwaysOn: false }],
  };
  const operations = [
    { op: "add_known_fact", fact: "Mr Pell sits at Pell's court on Tuesday." },
    { op: "add_loose_end", loose_end: "What Ossery saw." },
  ] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, judge, "Tamsin says Pell will hear the case.")).toEqual(operations.slice(0, 1));
});

test("a Journal entry naming a Lore Entry by another of its keywords is kept once the player has read one of them", () => {
  const operations = [{ op: "add_known_fact", fact: "Fuel is hidden at Free Wells." }] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, state, "Tamsin rides ahead.")).toEqual([]);
  expect(withoutUnread(operations, state, "Tamsin kicks one of the drums.")).toEqual(operations);
});

test("a thread's now, the World Rules and every word of a name the player has read never drop a true note", () => {
  const vicar = {
    ...state,
    npcs: [...state.npcs, { name: "Reverend Amos Thorne", appearance: "a vicar" }],
    worldRules: ["Brandy comes ashore through the crypt, which is smuggling."],
    plotThreads: ["Reverend Amos Thorne pays the constable from the brandy."],
    // A now retells play, so its words are no secret: these three each dropped a true note on the bench.
    threadsNow: { "Reverend Amos Thorne pays the constable from the brandy.": "Thorne arrived at the hearthstone with the payments." },
  };
  const operations = [
    { op: "add_known_fact", fact: "Reverend Thorne offered for the cottage." },
    { op: "add_known_fact", fact: "The constable is on the smuggling payroll." },
    { op: "add_loose_end", loose_end: "Someone arrived at the hearthstone with payments." },
  ] as Parameters<typeof withoutUnread>[0];
  expect(withoutUnread(operations, vicar, "Thorne called at the inn and paid the constable.")).toEqual(operations);
});

test("a Choice is dropped for four words copied from the secrets only when one of them is a word the player hasn't read", () => {
  const secret = { ...state, plotThreads: ["Ossery goes to the long room at noon to burn the ledger."] };
  const choices = ["I go to the long room at noon.", "I stop him going to burn the ledger.", "Ride on."];
  expect(unknownWords(choices, secret, "Tamsin says the long room opens at noon, and Ossery keeps a ledger.")).toEqual([[], ["to burn the ledger"], []]);
});

test("a Lore keyword the player has read clears that keyword and the entry's names, not the rest of what it hides", () => {
  const choices = ["I ride to Free Wells.", "I count the fuel drums buried there."];
  expect(unknownWords(choices, { ...state, plotThreads: [] }, "Tamsin rides past the old hut.")).toEqual([[], ["buried"]]);
  expect(unknownWords(choices, { ...state, plotThreads: [] }, "Tamsin rides past the old hut, where something is buried.")).toEqual([[], []]);
});

test("Choices asked for alone are sent the PC's Journal, so they build on what the PC knows", async () => {
  const { textProvider, prompts } = scriptedTextProvider(JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] }));
  await writeChoices(textProvider, "Jory looks away.", new AbortController().signal, "", "", {
    facts: ["Jory works the lead strings."],
    looseEnds: ["Who paid Jory?"],
    storyTime: { day: 3, date: "3rd of Thaw", timeOfDay: "dusk" },
  });
  expect(JSON.parse(prompts[0]!.at(-1)!.content)).toMatchObject({ journal: { facts: ["Jory works the lead strings."], loose_ends: ["Who paid Jory?"] } });
  // The story time too, as facts never retire and Choices offered to wait for an event the story had already held.
  expect(JSON.parse(prompts[0]!.at(-1)!.content).story_time).toEqual({ day: 3, date: "3rd of Thaw", timeOfDay: "dusk" });
  // And the clock, as the words lag it.
  const clocked = scriptedTextProvider(JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] }));
  await writeChoices(clocked.textProvider, "Jory looks away.", new AbortController().signal, "", "", {
    facts: [],
    looseEnds: [],
    storyTime: { day: 3, date: "3rd of Thaw", timeOfDay: "early evening", hours: 18.7 },
  });
  expect(JSON.parse(clocked.prompts[0]!.at(-1)!.content).story_time).toEqual({ day: 3, date: "3rd of Thaw", timeOfDay: "early evening", clock: "18:42" });
  // The journal first and the replies last, so the provider's cache reaches past the journal, which mostly grows at its end.
  expect(Object.keys(JSON.parse(prompts[0]!.at(-1)!.content))).toEqual(["journal", "story_time", "previous_reply", "player_move", "reply"]);
  expect(prompts[0]![0]!.content).toContain("the story time now");
  // A refused ask isn't offered again until something new gives reason, as Choices pressed the same ask round after round.
  expect(prompts[0]![0]!.content.match(/nor an ask someone refused, stopped or put off unless something new gives reason to ask again/g)).toHaveLength(2);
  // A failed move comes back only a different way, as a failed Check offered the same attempt again.
  expect(prompts[0]![0]!.content.match(/one that failed may be tried a different way/g)).toHaveLength(2);
});

test("Choices asked for alone are sent the story so far, its summary by the Journal and the recent one by the replies", async () => {
  const { textProvider, prompts } = scriptedTextProvider(JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] }));
  await writeChoices(textProvider, "Jory looks away.", new AbortController().signal, "", "", {
    facts: [],
    looseEnds: [],
    summary: "The ledger was taken.",
    recentSummary: "Jory lied.",
  });
  const sent = JSON.parse(prompts[0]!.at(-1)!.content);
  expect(sent).toMatchObject({ summary: "The ledger was taken.", recent_summary: "Jory lied." });
  expect(Object.keys(sent)).toEqual(["journal", "summary", "recent_summary", "previous_reply", "player_move", "reply"]);
});

test("a Choice built on what the PC hasn't learned is dropped, not reworded, and the others are kept", () => {
  // A rewording kept the secret in other words, so no one is asked to write it again.
  const choices = ["Ask Tamsin about the old hut.", "Ask Jory what scares him.", "Ride on."];

  expect(knownChoices(choices, state, "Tamsin rides ahead.", "Jory looks away.")).toEqual(["Ask Jory what scares him.", "Ride on."]);
  expect(knownChoices(["Ask Jory what scares him.", "Ride on.", "Wait."], state, "", "")).toHaveLength(3);
});

test("Choices asked for alone see the player's earlier moves, and one more that moves on once the PC has long been in one place", async () => {
  const choices = ["Ask Jory.", "Search the well.", "Wait here."];
  const { textProvider, prompts } = scriptedTextProvider(
    JSON.stringify({ choices, moves_on: "I ride for the salt road." }),
    // Left out, as a provider without schemas may, which must never cost another ask.
    JSON.stringify({ choices }),
    JSON.stringify({ choices }),
  );
  const ask = (settled: boolean) =>
    writeChoices(textProvider, "Jory looks away.", new AbortController().signal, "", "", {
      facts: [],
      looseEnds: [],
      moves: ["I wait by the well."],
      settled,
    });
  const offered = await ask(true);
  expect(offered!.slice(0, 3)).toContain("I ride for the salt road.");
  expect(offered!.filter((choice) => choice !== "I ride for the salt road.")).toEqual(choices);
  expect(await ask(true)).toEqual(choices);
  expect(await ask(false)).toEqual(choices);
  expect(JSON.parse(prompts[0]!.at(-1)!.content)).toMatchObject({ earlier_moves: ["I wait by the well."] });
  expect(prompts[0]![0]!.content).toContain("which show how the player plays the PC");
  expect(prompts.map(([system]) => system!.content.includes("moves_on"))).toEqual([true, true, false]);
});

test("a Choice that moves on is left out when it is too long, empty or says what another does", () => {
  const choices = ["I ask Jory about the well.", "I search the well.", "I wait here."];
  for (const movesOn of [undefined, "", "...", "I search the well.", `I leave ${"and ride ".repeat(30)}`])
    expect(withMovingOn(choices, movesOn, "")).toEqual(choices);
  expect(withMovingOn(choices, 'I ride for the salt road."],', "ab")).toEqual([...choices.slice(0, 2), "I ride for the salt road.", choices[2]!]);
});

test("Choices asked for alone get no date the clock has passed midnight beyond, only the time of day", async () => {
  const { textProvider, prompts } = scriptedTextProvider(JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] }));
  await writeChoices(textProvider, "Jory looks away.", new AbortController().signal, "", "", {
    facts: [],
    looseEnds: [],
    storyTime: { day: 4, date: "3rd of Thaw", timeOfDay: "the small hours", hours: 75, dateDue: true },
  });
  expect(JSON.parse(prompts[0]!.at(-1)!.content).story_time).toEqual({ day: 4, timeOfDay: "the small hours", clock: "03:00" });
});

test("the Choices are asked thinking off from the first try, so the player never waits through one cut and asked again", async () => {
  let sent: { thinkingBudget?: number; thinkingMs?: number; thinkingOff?: boolean } = {};
  await writeChoices(
    async (_prompt, request) => {
      sent = request;
      return JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] });
    },
    "Jory looks away.",
    new AbortController().signal,
  );
  expect(sent.thinkingOff).toBe(true);
  // Kept for a host that takes thinking off and thinks anyway, so it still has time to be asked again.
  expect(sent.thinkingBudget).toBe(1000);
  expect(sent.thinkingMs).toBeLessThan(UPKEEP_LIMIT.ms / 2);
});

test("the Choices are told who the PC is and the theme, ahead of the journal, where there are any", async () => {
  const { textProvider, prompts } = scriptedTextProvider(JSON.stringify({ choices: ["I ask Jory why.", "I go out to the well.", "I sit by the fire."] }));
  await writeChoices(textProvider, "Jory looks away.", new AbortController().signal, "", "", {
    facts: [],
    looseEnds: [],
    about: { pc: "Quick to care and quicker to leave.", theme: "Romance" },
  });
  expect(Object.keys(JSON.parse(prompts[0]![1]!.content)).slice(0, 3)).toEqual(["about", "theme", "journal"]);
});

test("a Turn's Choices are the Scribe's, sent the player's notes on the PC, and a word of theirs doesn't drop a Choice", async () => {
  const folder = tempFolder();
  const upkeep = scriptedTextProvider(JSON.stringify({ state_operations: [] }));
  const script = scriptedTextProvider(JSON.stringify({ choices: ["I ask Anselm about the Salvatori fresco.", "I go out to the well.", "I sit by the fire."] }));
  const review: TextProvider = async (prompt, request) => (request.call === "choices" ? script : upkeep).textProvider(prompt, request);
  // The Narrator's script holds only the reply, so Choices asked of it would find it exhausted.
  const narrator = scriptedTextProvider(narration("Anselm looks up."));
  const app = startApp(join(folder.path, "Saves"), narrator.textProvider, undefined, undefined, undefined, undefined, undefined, review, true);
  await app.patch("/settings", { textModel: "narrator/model" });
  const { id } = (await (
    await app.post("/saves", {
      worldBrief: "A vineyard",
      pc: { name: "Mara", background: "She restored the Salvatori fresco.", personality: "Quick to care." },
    })
  ).json()) as { id: string };

  const turn = (await (await app.post(`/saves/${id}/turns`, { input: "I wait." })).json()) as { messages: { choices?: string[] }[] };

  const choices = script.prompts.find(([system]) => system!.content.startsWith("You offer the player"))!;
  expect(JSON.parse(choices[1]!.content).about).toBe("Quick to care. She restored the Salvatori fresco.");
  expect(JSON.stringify(turn)).toContain("Salvatori");
  await app.stop();
  folder.remove();
});

test("a Choice that asks something of someone dead is dropped, and the others kept", () => {
  const cast = { scene: { location: "the galley", visibleCast: ["Lise"] }, dead: ["Pavel Duda"] };
  const choices = ["Wake Pavel and ask about the rope.", "Tell Lise about Pavel's boots.", "Ask Brandt for the key.", "Bury Pavel."];
  // Only by a verb right before the name, so telling someone of the dead, or burying them, stands, and so does asking the absent.
  expect(askedOfDead(choices, cast)).toEqual(["Pavel", undefined, undefined, undefined]);
  expect(withoutTheDead(choices, cast)).toEqual(choices.slice(1));
  // Not the dead's kin, belongings or body, nor a word a name happens to be, nor a living namesake in view.
  const fair = ["Ask Pavel's widow about the rope.", "Give Pavel a burial.", "Kiss Pavel goodbye.", "Ask Pavel for the lantern.", "Tell hope to wait."];
  const namesake = { scene: { location: "the galley", visibleCast: ["Lise", "Pavel Novak"] }, dead: ["Pavel Duda", "Hope Calder"] };
  expect(askedOfDead(fair, namesake)).toEqual(fair.map(() => undefined));
});

test("a Choice claiming a thing the PC left elsewhere is on them is dropped, but not where it was left, nor once held or named in the reply", () => {
  const inventory = {
    wearing: ["felt cap"],
    carrying: ["Old Bao's receipt for Madam Yao's hand"],
    setAside: [
      { item: "sealed wrapper with the roster and false wax inside", slot: "carrying" as const, place: "The Yao house" },
      { item: "pair of boots", slot: "wearing" as const, place: "The inn" },
    ],
  };
  const atGate = { inventory, scene: { location: "The Academy gate", visibleCast: [] } };
  const choices = [
    "I keep silent about the wrapper in my sleeve and give my name.",
    "I show the gatekeeper the receipt.",
    "I ask what the roster says.",
    "I pull on my muddy boots.",
  ];
  // The head noun only, so the roster inside the wrapper is still fair to speak of.
  expect(leftBehind(choices, atGate, "The gatekeeper waits.")).toEqual(["wrapper", undefined, undefined, "boots"]);
  expect(withoutLeftBehind(choices, atGate, "The gatekeeper waits.")).toEqual(choices.slice(1, 3));
  // Where it was left, picking it up is fair; a reply naming it may have handed it back.
  expect(leftBehind(choices, { ...atGate, scene: { location: "the Yao house", visibleCast: [] } }, "")[0]).toBeUndefined();
  expect(leftBehind(choices, atGate, "Du Lan presses the wrapper into her hand.")[0]).toBeUndefined();
  // Nor when another of it is held, nor someone else's.
  const another = { ...atGate, inventory: { ...inventory, carrying: ["paper wrapper of tea"] } };
  expect(leftBehind(choices, another, "")[0]).toBeUndefined();
  expect(leftBehind(["Ask Pei Yuan about his wrapper."], atGate, "")).toEqual([undefined]);
  // Only a Choice claiming it is on the PC, as going back for it or asking after it is fair.
  const claims = [
    "I hand Shi Qinghe the sealed wrapper.",
    "I go back to the Yao house for the wrapper.",
    "Ask Madam Yao to keep the wrapper safe.",
    "I go back to the inn for my boots.",
    "I ask Madam Yao where my wrapper is now.",
    "Ask Madam Yao to show me the wrapper.",
  ];
  expect(leftBehind(claims, atGate, "")).toEqual(["wrapper", undefined, undefined, undefined, undefined, undefined]);
  // Held under another head noun, or in another number, is still held; a plural left matches a singular claimed.
  const coins = {
    inventory: {
      wearing: [],
      carrying: ["purse of coins", "boot knife"],
      setAside: [
        { item: "handful of coins", slot: "carrying" as const, place: "The market" },
        { item: "boots", slot: "wearing" as const, place: "The market" },
        { item: "letters from home", slot: "carrying" as const, place: "The inn" },
      ],
    },
    scene: atGate.scene,
  };
  expect(leftBehind(["I show the gatekeeper my coins.", "I pull on my boot.", "I read my letter again."], coins, "")).toEqual([
    undefined,
    undefined,
    "letters",
  ]);
  // A plural ending in -es after an "e" word is that word, and "notes" no "not" a reply is full of.
  const cases = {
    inventory: {
      wearing: [],
      carrying: [],
      setAside: [
        { item: "sample cases", slot: "carrying" as const, place: "The station" },
        { item: "notes", slot: "carrying" as const, place: "The station" },
        { item: "boxes of tea", slot: "carrying" as const, place: "The station" },
        { item: "keys", slot: "carrying" as const, place: "The station" },
      ],
    },
    scene: atGate.scene,
  };
  expect(leftBehind(["I open the sample case.", "I read my note.", "I open the box.", "I use the key."], cases, "She does not answer.")).toEqual([
    "cases",
    "notes",
    "boxes",
    "keys",
  ]);
  // Going first to where it was left is fair, even a place of plain words, but not a name or word of the place without going there.
  const ring = {
    inventory: {
      wearing: [],
      carrying: [],
      setAside: [
        { item: "letters from home", slot: "carrying" as const, place: "The inn" },
        { item: "silver ring", slot: "wearing" as const, place: "Mara's cottage kitchen" },
        { item: "map", slot: "carrying" as const, place: "The back room" },
      ],
    },
    scene: atGate.scene,
  };
  expect(
    leftBehind(
      [
        "Go back to the inn and read the letter I left there.",
        "Show Mara the ring.",
        "Read the letter in the inn's back room.",
        "Hurry to Mara's and put on the ring.",
        "Tell Mara the truth and show her the ring.",
        "Go back and unfold the map.",
        "Sit in the back room and unfold the map.",
      ],
      ring,
      "",
    ),
  ).toEqual([undefined, "ring", "letters", undefined, "ring", undefined, "map"]);
  // Sent to the Choices call only once something is set aside.
  expect(leftSent({ inventory })).toEqual({ left: inventory.setAside.map(({ item, place }) => ({ item, place })) });
  expect(leftSent({ inventory: { wearing: [], carrying: [] } })).toEqual({});
});

test("someone marked dead who speaks in the reply is no longer dead, unless they died in it", () => {
  const npcs = [
    { name: "Pavel Duda", appearance: "a big man" },
    { name: "Vik", appearance: "a lean man" },
  ];
  const reply = "[Pavel Duda]: Not dead yet.\n[Vik]: Help me.";
  expect(stillDead(reply, { npcs, dead: ["Pavel Duda", "Vik"] }, [{ op: "npc_dies", name: "Vik" }])).toEqual(["Vik"]);
});

test("a word for fear is never taken for a secret, though the secrets hold it and the page hasn't used it", () => {
  // A fair Choice was dropped for "frightened", which only the hidden lore had used.
  const secret = { ...state, plotThreads: ["Ossery is afraid of the well, and the frightened boy hid the ledger in a chimney."] };
  const choices = ["I tell the frightened boy he is safe.", "I ask why Tamsin is afraid.", "I check the chimney."];
  expect(knownChoices(choices, secret, "Tamsin rides ahead.", "")).toEqual(choices.slice(0, 2));
});

test("Choices met by a busy provider are asked once more after a wait, and kept without only if it's busy again", async () => {
  const waited = CHOICES_BUSY_WAIT.ms;
  CHOICES_BUSY_WAIT.ms = 0;
  try {
    let calls = 0;
    const busyThen =
      (busyTimes: number): TextProvider =>
      async () => {
        if (++calls <= busyTimes) throw new ProviderBusy("busy");
        return JSON.stringify({ choices: ["Ask Jory.", "Ride on now.", "Wait here."] });
      };
    expect(await writeChoices(busyThen(1), "Jory looks away.", new AbortController().signal)).toEqual(["Ask Jory.", "Ride on now.", "Wait here."]);
    expect(calls).toBe(2);
    calls = 0;
    expect(await writeChoices(busyThen(2), "Jory looks away.", new AbortController().signal)).toBeUndefined();
    expect(calls).toBe(2);
    // Any other failure isn't asked again.
    calls = 0;
    const failing: TextProvider = async () => {
      calls++;
      throw new TextProviderFailed("down");
    };
    expect(await writeChoices(failing, "Jory looks away.", new AbortController().signal)).toBeUndefined();
    expect(calls).toBe(1);
  } finally {
    CHOICES_BUSY_WAIT.ms = waited;
  }
});

test("a Choice giving a sum or count no one gave is dropped, in figures or words, but not one given nor a small or round one", () => {
  const choices = [
    "I write the six hundred and twenty into the ledger.",
    "I pay him the 1,240 dinars.",
    "I offer him fifty, and wait forty-five minutes.",
    "I give him two coins.",
  ];
  expect(knownChoices(choices, state, "Tamsin rides ahead.", "She waits.")).toEqual(choices.slice(2));
  // The page's own figure, in either way of writing it, or the Journal's.
  const noted = { ...state, pcKnown: { ...state.pcKnown, facts: ["He owes twelve hundred and forty dinars."] } };
  expect(knownChoices(choices, noted, "He owes 620.", "She waits.")).toEqual(choices);
  // A stop ends a number, so the page's "twenty. Seventeen" gives 17, not 37.
  expect(knownChoices(["I count the seventeen."], state, "He paid twenty. Seventeen died.", "")).toEqual(["I count the seventeen."]);
});

test("an ordinary word the secrets hold, such as cannot or mistake, isn't taken for a secret", () => {
  const secret = { ...state, plotThreads: ["The clerk cannot admit his mistake to the council."] };
  const choices = ["I say I cannot stay.", "I own my mistake.", "I go before the whole council."];
  expect(unknownWords(choices, secret, "Tamsin rides ahead.")).toEqual([[], [], []]);
});

test("a thing set aside comes back when the move takes or keeps it where it was left, and not when only looked at, asked about or held already", () => {
  const wrapper = { item: "sealed wrapper with the roster and false wax inside", slot: "carrying" as const, place: "The Yao house" };
  const boots = { item: "pair of boots", slot: "wearing" as const, place: "The inn" };
  const state = { inventory: { wearing: ["felt cap"], carrying: ["grey letter"], setAside: [wrapper, boots] } };
  // Where the PC was when the move began, though the reply has them on the road.
  const here = ["The Yao house", "The market road"];
  expect(takenBack("Let us set out now by the market road, and I will keep the wrapper in my sleeve.", state, here)).toEqual([wrapper]);
  expect(takenBack("I keep silent about the wrapper in my sleeve and give my name.", state, here)).toEqual([wrapper]);
  expect(takenBack("Let me take back the wrapper from the table.", state, here)).toEqual([wrapper]);
  // Not someone else's taking, nor looking or asking, nor one left elsewhere.
  for (const move of [
    "I ask Du Lan to wait and keep the wrapper safe.",
    "I take a look at the wrapper on the table.",
    "I keep an eye on the wrapper.",
    "Should I take the wrapper?",
  ])
    expect(takenBack(move, state, here)).toEqual([]);
  expect(takenBack("I will keep the wrapper in my sleeve.", state, ["The Academy gate"])).toEqual([]);
  // Nor when another of it is held, nor when two of it were left.
  const held = { inventory: { ...state.inventory, carrying: ["paper wrapper of tea"] } };
  expect(takenBack("I will keep the wrapper in my sleeve.", held, here)).toEqual([]);
  const two = { inventory: { ...state.inventory, setAside: [wrapper, { ...wrapper, item: "oilcloth wrapper" }] } };
  expect(takenBack("I will keep the wrapper in my sleeve.", two, here)).toEqual([]);
});
