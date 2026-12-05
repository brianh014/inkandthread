import { expect, test } from "bun:test";
import { applyOperations, endPassingLooks, openingState, type State } from "../src/state-applier";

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
  for (const name of ["Owen Price", "Owen", "Price"]) {
    const { next, refused } = applyOperations(forge, [{ op: "update_npc", name, appearance: "a young man in an apron", portrait: true }]);
    expect(refused).toEqual([{ op: "update_npc", reason: "no such NPC" }]);
    expect(next.npcs[0]!.appearance).toBe("a grey-bearded smith");
  }
  expect(applyOperations(forge, [{ op: "update_npc", name: "Thomas", appearance: "a smith, soot-black", portrait: true }]).refused).toEqual([]);
});

test("a passing change given under a shorter name isn't ended at once", () => {
  const operations = [{ op: "update_npc" as const, name: "Shen", appearance: "a slight woman in grey silk, soaked", portrait: false }];
  const next = applyOperations({ ...court, scene: { location: "The court", visibleCast: [] } }, operations).next;
  expect(endPassingLooks(court, next, operations)).toBe(0);
  expect(next.npcs[0]!.usual).toBe("a slight woman in grey silk");
});
