import { expect, test } from "bun:test";
import { alike, applyEdit, applyOperations, openingState, type State } from "../src/state-applier";

const OLD = "Nell told him the candle stub matched the tallow in Crane's cuff.";
const AGAIN = "Nell told him the candle stub matched the tallow found in Crane's cuff.";
const empty = { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] };
const withKit = (knows: string[], parts: string[] = []): State => ({
  ...structuredClone(openingState),
  npcs: [{ name: "Kit", appearance: "a boy in a cap" }],
  npcKnows: { Kit: knows },
  npcParts: parts.length > 0 ? { Kit: parts } : {},
});

test("the same fact in other words is alike, but its denial and another fact are not", () => {
  expect(alike(OLD, AGAIN)).toBe(true);
  expect(alike(OLD, "Nell told him the candle stub never matched the tallow in Crane's cuff.")).toBe(false);
  expect(alike(OLD, "Kit saw the lantern go down to the fish house.")).toBe(false);
  expect(alike("Kit saw Ann take the ledger from the chapel.", "Kit saw Tom take the ledger from the chapel.")).toBe(false);
  expect(alike("Crane paid Nell to burn the mill down.", "Nell paid Crane to burn the mill down.")).toBe(false);
});

test("what someone learns again in other words replaces what they knew as the newest, and stays a part if it was one", () => {
  const { next, refused } = applyOperations(withKit([OLD, "Kit hides in the loft."], [OLD]), [{ op: "npc_learns", name: "Kit", fact: AGAIN }]);

  expect(refused).toEqual([]);
  expect(next.npcKnows.Kit).toEqual(["Kit hides in the loft.", AGAIN]);
  expect(next.npcParts.Kit).toEqual([AGAIN]);
});

test("a part World Moves On gives again in other words replaces the old part and entry", () => {
  const next = applyEdit(withKit([OLD], [OLD]), { edit: "world", update: empty, moved: true, knows: { Kit: [AGAIN] }, parts: {} });

  expect(next.npcKnows.Kit).toEqual([AGAIN]);
  expect(next.npcParts.Kit).toEqual([AGAIN]);
});

test("a merge or rename keeps who holds a thread's part under the new name, by another form of the old too", () => {
  const truth = "Silas Grout drowned the harbourmaster.";
  const state: State = {
    ...structuredClone(openingState),
    plotThreads: [truth],
    npcs: [
      { name: "Joe Grout", appearance: "a bent old ferryman" },
      { name: "Martha Grout", appearance: "a thin woman" },
    ],
    npcParts: { "Joe Grout": ["He saw the boat go out."] },
    npcKnows: { "Joe Grout": ["He saw the boat go out."] },
    threadParts: { [truth]: ["Joe", "Martha Grout"] },
    threadUnknowing: { [truth]: ["Ferryman Joe Grout", "Grout"] },
  };

  const { next } = applyOperations(state, [{ op: "merge_npc", name: "Joe Grout", into: "Old Tam" }]);

  expect(next.threadParts[truth]).toEqual(["Old Tam", "Martha Grout"]);
  // Not "Grout", which could be Martha.
  expect(next.threadUnknowing[truth]).toEqual(["Old Tam", "Grout"]);
  expect(next.npcParts["Old Tam"]).toEqual(["He saw the boat go out."]);
});

test("a World Change that rewrites a thread's truth keeps its question and who holds its parts under the new truth", () => {
  const [old, truth] = ["Silas Grout drowned the harbourmaster.", "Silas Grout drowned the harbourmaster for his ledger."];
  const state: State = {
    ...structuredClone(openingState),
    plotThreads: [old],
    threadsQuestion: { [old]: "Who drowned the harbourmaster?" },
    threadParts: { [old]: ["Silas Grout"] },
    threadUnknowing: { [old]: ["Ferryman"] },
  };

  const next = applyEdit(state, { edit: "world", update: { ...empty, plot_threads: [{ old, new: truth }] }, parts: { [truth]: ["Martha Grout"] } });

  expect(next.threadsQuestion).toEqual({ [truth]: "Who drowned the harbourmaster?" });
  expect(next.threadParts).toEqual({ [truth]: ["Silas Grout", "Martha Grout"] });
  expect(next.threadUnknowing).toEqual({ [truth]: ["Ferryman"] });
});
