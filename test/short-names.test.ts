import { expect, test } from "bun:test";
import { applyOperations, endPassingLooks, findNamed, introduce, openingState, type State } from "../src/state-applier";
import { spokenLineFault } from "../src/turn-engine";

const court: State = {
  ...openingState,
  scene: { location: "The court", visibleCast: ["Shen Yü"] },
  npcs: [
    { name: "Shen Yü", appearance: "a slight woman in grey silk" },
    { name: "Mara Vell", appearance: "a tall woman" },
    { name: "Mara Quill", appearance: "a short woman" },
  ],
};

test("operations find someone by a shorter form of their name", () => {
  const { next, refused, ignored } = applyOperations(court, [
    { op: "update_npc", name: "Shen", appearance: "a slight woman in black silk", portrait: true },
    { op: "add_known_npc", name: "Shen" },
    { op: "set_known_npc_summary", name: "Shen", summary: "The magistrate's clerk." },
    { op: "set_scene", location: "The court", visible_cast: ["Shen", "Shen Yü", "Nobody"] },
  ]);
  expect([...refused, ...ignored]).toEqual([]);
  expect(next.npcs[0]!.appearance).toBe("a slight woman in black silk");
  expect(next.pcKnown.npcs).toEqual(["Shen Yü"]);
  expect(next.pcKnown.summaries).toEqual({ "Shen Yü": "The magistrate's clerk." });
  expect(next.scene.visibleCast).toEqual(["Shen Yü"]);
});

test("a shorter name two people share finds neither", () => {
  const { next, refused } = applyOperations(court, [
    { op: "update_npc", name: "Mara", appearance: "someone else", portrait: true },
    { op: "set_scene", location: "The court", visible_cast: ["Mara"] },
  ]);
  expect(refused).toEqual([{ op: "update_npc", reason: "no such NPC" }]);
  expect(next.scene.visibleCast).toEqual([]);
});

test("looks for a son not yet added never go to his father, whose name holds his", () => {
  const forge: State = { ...openingState, npcs: [{ name: "Thomas Owen Price", appearance: "a grey-bearded smith" }] };
  for (const name of ["Owen Price", "Owen"]) {
    const { next, refused } = applyOperations(forge, [{ op: "update_npc", name, appearance: "a young man in an apron", portrait: true }]);
    expect(refused).toEqual([{ op: "update_npc", reason: "no such NPC" }]);
    expect(next.npcs[0]!.appearance).toBe("a grey-bearded smith");
  }
  // His given name or his surname alone is him, as a reply calls someone it has met.
  for (const name of ["Thomas", "Price"])
    expect(applyOperations(forge, [{ op: "update_npc", name, appearance: "a smith, soot-black", portrait: true }]).refused).toEqual([]);
});

test("a passing change given under a shorter name isn't ended at once", () => {
  const operations = [{ op: "update_npc" as const, name: "Shen", appearance: "a slight woman in grey silk, soaked", portrait: false }];
  const next = applyOperations({ ...court, scene: { location: "The court", visibleCast: [] } }, operations).next;
  expect(endPassingLooks(court, next, operations)).toBe(0);
  expect(next.npcs[0]!.usual).toBe("a slight woman in grey silk");
});

const forge: State = {
  ...openingState,
  scene: { location: "The forge", visibleCast: [] },
  npcs: [{ name: "Thomas Owen Price", appearance: "a grey-bearded smith in an apron", usual: "a grey-bearded smith" }],
  pcKnown: { ...openingState.pcKnown, npcs: ["Thomas Owen Price"], summaries: { "Thomas Owen Price": "The smith." } },
};

test("no operation takes a son not yet added for his father, whose name holds his", () => {
  const { next } = applyOperations({ ...forge, pcKnown: { ...forge.pcKnown, npcs: [] } }, [
    { op: "add_known_npc", name: "Owen Price" },
    { op: "set_scene", location: "The forge", visible_cast: ["Owen Price"] },
  ]);
  expect(next.pcKnown.npcs).toEqual([]);
  expect(next.scene.visibleCast).toEqual([]);
  const summary = applyOperations(forge, [{ op: "set_known_npc_summary", name: "Owen Price", summary: "The smith's son." }]).next;
  expect(summary.pcKnown.summaries).toEqual({ "Thomas Owen Price": "The smith." });
  // His father's passing change still ends when he leaves view, as the update was the son's.
  const operations = [{ op: "update_npc" as const, name: "Owen Price", appearance: "a young man", portrait: true }];
  const after = structuredClone(forge);
  expect(endPassingLooks(forge, after, operations)).toBe(1);
});

test("a shorter name finds someone by a given name however short, past a rank, or before an epithet", () => {
  const market: State = {
    ...openingState,
    npcs: [
      { name: "Li Wei", appearance: "a tea seller" },
      { name: "Constable Owen Price", appearance: "a constable" },
      { name: "Hamid, keeper of the sluice", appearance: "an old man" },
      { name: "Sherlock Holmes", appearance: "a lean man" },
      { name: "The Captain", appearance: "a tall woman" },
      { name: "J. Robert Oppenheimer", appearance: "a thin man" },
    ],
  };
  const { next, refused } = applyOperations(market, [
    { op: "update_npc", name: "Li", appearance: "a tea seller, laughing", portrait: true },
    { op: "update_npc", name: "Owen Price", appearance: "a constable in a cape", portrait: true },
    { op: "update_npc", name: "Hamid", appearance: "an old man, muddy", portrait: true },
    { op: "set_scene", location: "The market", visible_cast: ["Holmes", "Captain", "Robert"] },
  ]);
  expect(refused).toEqual([]);
  expect(next.npcs.slice(0, 3).map(({ appearance }) => appearance)).toEqual(["a tea seller, laughing", "a constable in a cape", "an old man, muddy"]);
  expect(next.scene.visibleCast).toEqual(["Sherlock Holmes", "The Captain", "J. Robert Oppenheimer"]);
  // Someone listed by their surname alone is the one there, not a second person.
  const listed = introduce(market, [{ name: "Holmes", appearance: "a lean man, wet" }], "Ash", []);
  expect(listed.state.npcs).toHaveLength(market.npcs.length);
});

test("a son named in a reply is added and known as himself, not found as his father", () => {
  const { pcKnown, ...rest } = forge;
  const { state, operations } = introduce(
    { ...rest, pcKnown: { ...pcKnown, npcs: [] } },
    [{ name: "Owen Price", appearance: "a young man" }],
    "Ash",
    [{ op: "add_known_npc", name: "Owen Price" }],
    (name) => name === "Thomas Owen Price",
  );
  expect(state.npcs.map(({ name }) => name)).toEqual(["Thomas Owen Price", "Owen Price"]);
  expect([...state.pcKnown.npcs, ...operations.flatMap((operation) => (operation.op === "add_known_npc" ? [operation.name] : []))]).toContain("Owen Price");
});

const court2: State = {
  ...openingState,
  npcs: [
    { name: "Prince Aldric Varn", appearance: "a young man in a gold circlet" },
    { name: "Old Tom Barker", appearance: "a stooped ferryman" },
    { name: "Owen Kade the Elder", appearance: "a white-bearded elder" },
    { name: "Earl Hines", appearance: "a pianist" },
  ],
};

test("a title it might not know hides no one's given name", () => {
  const { next, ignored } = applyOperations(court2, [{ op: "npc_dies", name: "Aldric" }]);
  expect(ignored).toEqual([]);
  expect(next.dead).toEqual(["Prince Aldric Varn"]);
});

test("an epithet before the given name hides it", () => {
  const { next, ignored } = applyOperations(court2, [{ op: "npc_learns", name: "Tom", fact: "The ferry was cut loose." }]);
  expect(ignored).toEqual([]);
  expect(next.npcKnows["Old Tom Barker"]).toEqual(["The ferry was cut loose."]);
});

test("an epithet after the surname hides it", () => {
  const { next, ignored } = applyOperations(court2, [{ op: "npc_learns", name: "Kade", fact: "The well is poisoned." }]);
  expect(ignored).toEqual([]);
  expect(next.npcKnows["Owen Kade the Elder"]).toEqual(["The well is poisoned."]);
});

test("a given name that is also a title still finds its owner", () => {
  expect(applyOperations(court2, [{ op: "npc_dies", name: "Earl" }]).next.dead).toEqual(["Earl Hines"]);
});

test("a surname after 'the' still finds its owner", () => {
  const ripper: State = { ...openingState, npcs: [{ name: "Jack the Ripper", appearance: "a man in a long coat" }] };
  expect(applyOperations(ripper, [{ op: "npc_dies", name: "Ripper" }]).next.dead).toEqual(["Jack the Ripper"]);
});

test("someone met and listed again with looks, known by a short name the player hasn't read, stays out of the Journal", () => {
  const { operations } = introduce(
    court,
    [{ name: "Shen Yü", appearance: "a slight woman in grey silk" }],
    "Ash",
    [{ op: "add_known_npc", name: "Shen" }],
    (name) => name === "Shen Yü",
  );
  expect(operations).toEqual([]);
});

test("a title it doesn't list but that leads a longer name hides no one's given name", () => {
  const camp: State = { ...openingState, npcs: [{ name: "General Mara Voss", appearance: "a scarred woman" }] };
  for (const name of ["Mara", "Mara Voss"]) expect(applyOperations(camp, [{ op: "npc_dies", name }]).next.dead).toEqual(["General Mara Voss"]);
});

test("relatives who share a first word, as in names written family name first, both join and are each found by their own name", () => {
  const people = [
    { name: "Nie Yuzhen", appearance: "a grey-haired woman" },
    { name: "Nie An", appearance: "a boy with a cut lip" },
  ];
  const met = introduce(openingState, people, "Ash", [{ op: "add_npc", name: "Nie Suxin", appearance: "a tall man" }]);
  expect([met.refused, met.shared]).toEqual([[], 2]);
  const { next, refused } = applyOperations(met.state, met.operations);
  expect([refused, next.npcs.map(({ name }) => name)]).toEqual([[], ["Nie Yuzhen", "Nie An", "Nie Suxin"]]);
  expect(["Yuzhen", "An", "Suxin", "Nie An"].map((name) => findNamed(next.npcs, name)?.name)).toEqual(["Nie Yuzhen", "Nie An", "Nie Suxin", "Nie An"]);
  // The name they share finds no one, as it could be any of them.
  expect(findNamed(next.npcs, "Nie")).toBeUndefined();
});

test("a line for a relative who shares the PC's first word isn't the PC's", () => {
  // What the PC reads is labelled too, and a page of the PC's own isn't the PC speaking.
  for (const label of ["Nie Yuzhen's notebook", "Letter to Nie Yuzhen"]) expect(spokenLineFault(`[${label}]: "Hold."`, "Nie Yuzhen")).toBeUndefined();
  expect(spokenLineFault('[Nie An]: "Hold."', "Nie Yuzhen")).toBeUndefined();
  expect(spokenLineFault('[Elena Vasquez]: "Hold."', "Captain Elena Reyes")).toBeUndefined();
  for (const label of ["Nie Yuzhen", "Nie"]) expect(spokenLineFault(`[${label}]: "Hold."`, "Nie Yuzhen")).toBe("a spoken line for the PC");
  for (const label of ["Elena", "Captain Elena", "Elena Reyes", "Elena R."])
    expect(spokenLineFault(`[${label}]: "Hold."`, "Captain Elena Reyes")).toBe("a spoken line for the PC");
});

test("a line under the PC's given name is the PC's where the family name comes first, but not a family name kin share", () => {
  expect(spokenLineFault('[Yuzhen]: "Hold."', "Nie Yuzhen")).toBe("a spoken line for the PC");
  expect(spokenLineFault('[Yuzhen]: "Hold."', "Nie Yuzhen", "", ["Nie An"])).toBe("a spoken line for the PC");
  for (const label of ["Nie", "Nie An", "An"]) expect(spokenLineFault(`[${label}]: "Hold."`, "Nie Yuzhen", "", ["Nie An"])).toBeUndefined();
  // Initials and titles still read as the PC with someone else known.
  for (const label of ["Nie Y.", "Nie Yuzhen"]) expect(spokenLineFault(`[${label}]: "Hold."`, "Nie Yuzhen", "", ["Nie An"])).toBe("a spoken line for the PC");
  expect(spokenLineFault('[Captain Elena]: "Hold."', "Captain Elena Reyes", "", ["Tom Reed"])).toBe("a spoken line for the PC");
  // A surname alone is the PC's only where no one known or added shares it, as the orders can't be told apart.
  expect(spokenLineFault('[Reyes]: "Hold."', "Elena Reyes")).toBe("a spoken line for the PC");
  expect(spokenLineFault('[Reyes]: "Hold."', "Elena Reyes", "", ["Marco Reyes"])).toBeUndefined();
});

test("siblings sharing every later name, or a name that is a word of a description, are not someone already there", () => {
  const state = {
    ...openingState,
    npcs: [
      { name: "Maria Garcia Lopez", appearance: "tall" },
      { name: "Man in grey coat", appearance: "tall" },
    ],
  };
  const adds = ["Juan Garcia Lopez", "Grey"].map((name) => ({ op: "add_npc" as const, name, appearance: "short" }));
  expect(introduce(state, [], "Ash", adds).refused).toEqual([]);
});
