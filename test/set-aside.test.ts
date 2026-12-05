import { expect, test } from "bun:test";
import { applyEdit, applyOperations, openingState, type State } from "../src/state-applier";

const dressed: State = {
  ...openingState,
  inventory: { wearing: ["black uniform boots", "science-blue tunic"], carrying: ["a notebook"] },
  scene: { location: "Sorrell's quarters", visibleCast: ["Sorrell"] },
  npcs: [{ name: "Sorrell", appearance: "a tall woman with wiry red-brown hair, in a science-blue uniform tunic and black boots" }],
};

test("what the PC takes off is set aside with where, and comes back in its own words and slot", () => {
  const off = applyOperations(dressed, [{ op: "remove_item", item: "black uniform boots" }]).next;
  expect(off.inventory.wearing).toEqual(["science-blue tunic"]);
  expect(off.inventory.setAside).toEqual([{ item: "black uniform boots", slot: "wearing", place: "Sorrell's quarters" }]);
  // Put back on as carried and in fewer words, it is still the same boots, worn.
  const on = applyOperations(off, [{ op: "add_item", slot: "carrying", item: "uniform boots" }]).next;
  expect(on.inventory.wearing).toEqual(["science-blue tunic", "black uniform boots"]);
  expect(on.inventory.carrying).toEqual(["a notebook"]);
  expect(on.inventory.setAside).toEqual([]);
});

test("a Journal edit of the inventory keeps what was set aside", () => {
  const off = applyOperations(dressed, [{ op: "remove_item", item: "black uniform boots" }]).next;
  const edited = applyEdit(off, { edit: "inventory", wearing: ["science-blue tunic"], carrying: ["a pen"] });
  expect(edited.inventory.setAside).toEqual(off.inventory.setAside);
});

test("a thing that isn't the one set aside is added as it is, and the set-aside list keeps only the newest", () => {
  const off = applyOperations(dressed, [{ op: "remove_item", item: "science-blue tunic" }]).next;
  const other = applyOperations(off, [{ op: "add_item", slot: "wearing", item: "a grey work shirt" }]).next;
  expect(other.inventory.wearing).toEqual(["black uniform boots", "a grey work shirt"]);
  expect(other.inventory.setAside).toHaveLength(1);
  const many = applyOperations(
    { ...dressed, inventory: { wearing: [], carrying: Array.from({ length: 10 }, (_, at) => `pebble number ${at}`) } },
    Array.from({ length: 10 }, (_, at) => ({ op: "remove_item" as const, item: `pebble number ${at}` })),
  ).next;
  expect(many.inventory.setAside?.map(({ item }) => item)).toEqual(Array.from({ length: 8 }, (_, at) => `pebble number ${at + 2}`));
});

test("an NPC's looks before a change dropped part of them are kept until most of them are back", () => {
  const undressed = applyOperations(dressed, [
    { op: "update_npc", name: "Sorrell", appearance: "a tall woman with wiry red-brown hair, barefoot", portrait: false },
  ]).next;
  const was = dressed.npcs[0]!.appearance;
  expect(undressed.npcs[0]!.was).toBe(was);
  // A second change keeps the first looks, as they are what goes back on.
  const more = applyOperations(undressed, [
    { op: "update_npc", name: "Sorrell", appearance: "a tall woman with wiry red-brown hair, nude", portrait: false },
  ]).next;
  expect(more.npcs[0]!.was).toBe(was);
  const back = applyOperations(more, [{ op: "update_npc", name: "Sorrell", appearance: was, portrait: false }]).next;
  expect(back.npcs[0]!.was).toBeUndefined();
  // A rewording of a word or two keeps nothing.
  const reworded = applyOperations(dressed, [
    {
      op: "update_npc",
      name: "Sorrell",
      appearance: "a tall woman with wiry red-brown hair, in a science-blue uniform tunic and black shoes",
      portrait: false,
    },
  ]).next;
  expect(reworded.npcs[0]!.was).toBeUndefined();
});

test("a remove and an add of one thing in one reply tell it again, in the add's words and slot, and set nothing aside", () => {
  const jars = { ...dressed, inventory: { wearing: ["black uniform boots"], carrying: ["two squat clay jars with stoppers"] } };
  const told = applyOperations(jars, [
    { op: "remove_item", item: "two squat clay jars with stoppers" },
    { op: "add_item", slot: "carrying", item: "one squat clay jar with stopper" },
  ]).next;
  expect(told.inventory.carrying).toEqual(["one squat clay jar with stopper"]);
  expect(told.inventory.setAside).toEqual([]);
  // Moved from worn to carried, as the Narrator is told to do it.
  const moved = applyOperations(dressed, [
    { op: "remove_item", item: "black uniform boots" },
    { op: "add_item", slot: "carrying", item: "black uniform boots" },
  ]).next;
  expect(moved.inventory).toMatchObject({ wearing: ["science-blue tunic"], carrying: ["a notebook", "black uniform boots"], setAside: [] });
  // Something else picked up stays apart from what was put down.
  const swapped = applyOperations(jars, [
    { op: "remove_item", item: "two squat clay jars with stoppers" },
    { op: "add_item", slot: "carrying", item: "a brass lantern" },
  ]).next;
  expect(swapped.inventory.setAside).toHaveLength(1);
});

test("a remove in fewer words takes the one thing held so, but not what an add just renamed, nor one of two it could be", () => {
  const off = applyOperations(dressed, [{ op: "remove_item", item: "uniform boots" }]).next;
  expect(off.inventory.wearing).toEqual(["science-blue tunic"]);
  expect(off.inventory.setAside).toEqual([{ item: "black uniform boots", slot: "wearing", place: "Sorrell's quarters" }]);
  const renamed = applyOperations(dressed, [
    { op: "add_item", slot: "wearing", item: "muddy black uniform boots" },
    { op: "remove_item", item: "black uniform boots" },
  ]).next;
  expect(renamed.inventory.wearing).toEqual(["muddy black uniform boots", "science-blue tunic"]);
  const two = { ...dressed, inventory: { wearing: ["left uniform boot", "right uniform boot"], carrying: [] } };
  expect(applyOperations(two, [{ op: "remove_item", item: "uniform boot" }]).next.inventory.wearing).toHaveLength(2);
});

test("a thing picked up and handed over in one reply goes, and a remove naming more than is held, or another thing, takes nothing", () => {
  const given = applyOperations(dressed, [
    { op: "add_item", slot: "carrying", item: "a brass key" },
    { op: "remove_item", item: "brass key" },
  ]).next;
  expect(given.inventory.carrying).toEqual(["a notebook"]);
  const letter = { ...dressed, inventory: { wearing: [], carrying: ["a letter"] } };
  expect(applyOperations(letter, [{ op: "remove_item", item: "a letter from the captain" }]).next.inventory.carrying).toEqual(["a letter"]);
  const cloak = { ...dressed, inventory: { wearing: ["a wool cloak"], carrying: [] } };
  const swapped = applyOperations(cloak, [
    { op: "remove_item", item: "a wool cloak" },
    { op: "add_item", slot: "wearing", item: "Captain's heavy wool cloak" },
  ]).next;
  expect(swapped.inventory.setAside).toEqual([{ item: "a wool cloak", slot: "wearing", place: "Sorrell's quarters" }]);
  const dresses = { ...dressed, inventory: { wearing: [], carrying: ["two silk dresses"] } };
  const one = applyOperations(dresses, [
    { op: "remove_item", item: "two silk dresses" },
    { op: "add_item", slot: "carrying", item: "one silk dress" },
  ]).next;
  expect(one.inventory).toMatchObject({ carrying: ["one silk dress"], setAside: [] });
});

test("an add after the Turn's earlier operations put the thing down tells it again too, as Upkeep follows the Narrator", () => {
  const jars = { ...dressed, inventory: { wearing: [], carrying: ["two clay jars"] } };
  const narrated = applyOperations(jars, [{ op: "remove_item", item: "two clay jars" }]);
  const upkept = applyOperations(narrated.next, [{ op: "add_item", slot: "carrying", item: "one clay jar" }], "", narrated.putDown).next;
  expect(upkept.inventory).toMatchObject({ carrying: ["one clay jar"], setAside: [] });
});

test("Upkeep's add of what the Narrator added this Turn, in mostly its words, replaces it, and one reply's two like things stay two", () => {
  const bond = "sealed fair copy of the pledge-bond, witnessed by Kong Wen";
  const fuller = "sealed fair copy of the pledge-bond, in Qiao Yan's hand, witnessed by Kong Wen";
  const narrated = applyOperations(dressed, [{ op: "add_item", slot: "carrying", item: bond }]);
  const upkept = applyOperations(narrated.next, [{ op: "add_item", slot: "carrying", item: fuller }], "", narrated.putDown, narrated.added).next;
  expect(upkept.inventory.carrying).toEqual(["a notebook", fuller]);
  // Not something held from before, nor two in one reply.
  expect(applyOperations(narrated.next, [{ op: "add_item", slot: "carrying", item: fuller }]).next.inventory.carrying).toHaveLength(3);
  const both = applyOperations(dressed, [
    { op: "add_item", slot: "carrying", item: bond },
    { op: "add_item", slot: "carrying", item: fuller },
  ]).next;
  expect(both.inventory.carrying).toHaveLength(3);
});

test("an original and its copy, or an add like two the Narrator added, stay apart", () => {
  const added = (items: string[]) =>
    applyOperations(
      dressed,
      items.map((item) => ({ op: "add_item" as const, slot: "carrying" as const, item })),
    );
  const original = added(["pledge-bond of Nie Yuzhen, original, seal broken"]);
  const copy = { op: "add_item" as const, slot: "carrying" as const, item: "sealed fair copy of the Nie Yuzhen pledge-bond" };
  expect(applyOperations(original.next, [copy], "", original.putDown, original.added).next.inventory.carrying).toHaveLength(3);
  const two = added(["red wax-sealed letter to the abbot", "blue wax-sealed letter to the abbot"]);
  const third = { op: "add_item" as const, slot: "carrying" as const, item: "wax-sealed letter to the abbot, unopened" };
  expect(applyOperations(two.next, [third], "", two.putDown, two.added).next.inventory.carrying).toHaveLength(4);
});

test("Upkeep telling a thing the Narrator added in other words puts it in the slot it gives, and a key to another room stays a second key", () => {
  const narrated = applyOperations(dressed, [{ op: "add_item", slot: "carrying", item: "heavy wool travelling cloak" }]);
  const worn = applyOperations(
    narrated.next,
    [{ op: "add_item", slot: "wearing", item: "heavy travelling cloak of wool" }],
    "",
    narrated.putDown,
    narrated.added,
  ).next;
  expect(worn.inventory.wearing).toContain("heavy travelling cloak of wool");
  expect(worn.inventory.carrying).toEqual(["a notebook"]);
  const key = applyOperations(dressed, [{ op: "add_item", slot: "carrying", item: "small brass cellar key" }]);
  const attic = applyOperations(key.next, [{ op: "add_item", slot: "carrying", item: "small brass attic key" }], "", key.putDown, key.added).next;
  expect(attic.inventory.carrying).toHaveLength(3);
});
