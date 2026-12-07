// Ticket 262's pick-up set: State Upkeep replayed alone on kept replies, so the reply stays fixed and only Upkeep varies, as a
// fresh 45-round run holds too few pick-ups and a `--from --at` replay writes the reply again each play. Code marks each Upkeep:
// a pick-up is right when the PC newly holds a thing one of its words names once its operations are applied, a look-alike ("take
// her hand") right when they don't. No judge. Upkeeps run two at once, so a run of 13 Turns × 5 takes about ten minutes.
//   bun bench upkeep --label <name> [--set bench/upkeep/pickups.json] [--plays 5] [--upkeep-thinking on|off] [--against <run folder>]
//                    [--settings, --reviewer, --review-thinking, --host as for run] [--yes]
// --upkeep-thinking starts every Upkeep with thinking on (as a fresh app does, the default) or already off (as the switch turns it
// after three cuts in a row, which a one-Turn replay never reaches; bug 261). --against sets each Turn's rights beside another
// run's of the set and counts the Turns that did better or worse. Run both arms in the same hour, as DeepInfra's speed decides
// the thinking cuts.
// Forcing the switch measures what each of its states costs an Upkeep, not a fix to how it turns (bug 261): its unit tests do that.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { log, startLog } from "../src/logger";
import { type SaveStore, saveStore } from "../src/save-store";
import type { TextSettings } from "../src/settings-store";
import { applyOperations, type State, type StateOperation } from "../src/state-applier";
import { slowReviewer, startUpkeepThinking, upkeepOperations } from "../src/state-upkeep";
import { type TextProvider, ThinkingBudgetReached } from "../src/turn-engine";
import { plain } from "./callbacks";

const ROOT = resolve(import.meta.dir, "..");
const SET = join(import.meta.dir, "upkeep", "pickups.json");
const RUNS = join(import.meta.dir, "runs", "upkeep");
// Two at once, as more raise DeepInfra's latency, and the cuts are by time.
const AT_ONCE = 2;
// What one DeepSeek Flash Upkeep cost in ticket 201's replays.
const ROUGH_COST = 0.001;

export const UpkeepSet = z.object({
  about: z.string().optional(),
  turns: z
    .array(
      z.object({
        name: z.string().min(1),
        /** The kept Saves folder, from the repo root; its one Save is played. */
        saves: z.string().min(1),
        /** The Narrator's reply whose Upkeep is replayed. */
        message: z.number().int().min(2),
        kind: z.enum(["pickup", "lookalike"]),
        /** Any of these in an add_item's item is the thing taken. */
        words: z.array(z.string().trim().min(1)).min(1),
      }),
    )
    .min(1)
    .refine((turns) => new Set(turns.map(({ name }) => name)).size === turns.length, "two Turns share a name, so their plays would be counted as one"),
});
type SetTurn = z.infer<typeof UpkeepSet>["turns"][number];

const heldIn = ({ inventory }: State) => [...inventory.wearing, ...inventory.carrying];
/** What the PC holds once the operations are applied that they didn't before, so an add put down again or held already counts for nothing. */
export const newlyHeld = (state: State, operations: StateOperation[]) =>
  heldIn(applyOperations(state, operations).next).filter((item) => !heldIn(state).includes(item));
/**
 * The word whole, or with s or es, so "pot" never finds "potion" or "teapot", nor "arm" "armour". A set lists any other plural
 * ("leaves") as a word of its own.
 */
const names = (item: string, word: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(plain(word.trim()))}(?:e?s)?(?![\\p{L}\\p{N}])`, "iu").test(plain(item));
/** A pick-up is right when the PC newly holds something one of its words names, a look-alike when they don't. */
export const markOf = (kind: SetTurn["kind"], words: string[], added: string[]) =>
  added.some((item) => words.some((word) => names(item, word))) === (kind === "pickup") ? "right" : "wrong";
/** Another run's plays marked again by this set's words, as that run may have been marked by older ones. */
export const markedAgain = (plays: Pick<Played, "turn" | "verdict" | "added">[], turns: SetTurn[]): typeof plays =>
  plays.map((one) => {
    const turn = turns.find(({ name }) => name === one.turn);
    return turn && one.verdict ? { ...one, verdict: markOf(turn.kind, turn.words, one.added) } : one;
  });
/**
 * The Turns only this set has and only the other run marked, as a run keeps its set's path but not its Turns. A Turn whose plays
 * there all failed has nothing to compare, so it counts as missing.
 */
export const turnsApart = (plays: Pick<Played, "turn" | "verdict">[], turns: SetTurn[]) => {
  const there = new Set(plays.filter(({ verdict }) => verdict).map(({ turn }) => turn));
  const here = new Set(turns.map(({ name }) => name));
  return { onlyHere: [...here].filter((name) => !there.has(name)), onlyThere: [...there].filter((name) => !here.has(name)) };
};

/** What Upkeep was given for reply `message`: the state the move's Turn began from, the reply before the move, the move, its Check. */
export function turnOf(saves: SaveStore, id: string, message: number) {
  const messages = saves.messages(id);
  const reply = messages.find((each) => each.id === message && each.role === "narrator");
  const move = messages.findLast((each) => each.role === "player" && each.id < message);
  if (!reply || !move) throw new Error(`M${message} is no Narrator reply after a move.`);
  const { pc } = saves.setup(id);
  const stored = saves.checks(id).find(({ messageId }) => messageId === message);
  const { messageId: _, ...check } = stored ?? { messageId: 0 };
  return {
    // The player Message's Snapshot is the state before the Turn. shortcut: the Narrator's own operations, which no Save keeps, are
    // missing from it; the DeepSeek replies in the set gave no add_item, so pick-ups are the same.
    state: saves.snapshot(id, move.id),
    input: move.text,
    previous: messages.findLast((each) => each.role === "narrator" && each.id < move.id)?.text ?? "",
    reply: reply.text,
    pcName: pc.name,
    traits: pc.physicalTraits ?? "",
    check: stored ? (check as Parameters<typeof upkeepOperations>[3]) : undefined,
  };
}
type Turn = ReturnType<typeof turnOf>;

/** One Upkeep on the kept reply, with what it added, whether its thinking was cut, its time and what it used. */
export async function upkeepOnce(turn: Turn, provider: TextProvider, settings: TextSettings, thinking: "on" | "off") {
  const used = { cut: false, in: 0, cached: 0, out: 0, reasoning: 0, cost: 0 };
  const watched: TextProvider = async (prompt, request) => {
    try {
      return await provider(prompt, {
        ...request,
        onUsage: (usage) => {
          used.in += usage.prompt_tokens ?? 0;
          used.cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
          used.out += usage.completion_tokens ?? 0;
          used.reasoning += usage.completion_tokens_details?.reasoning_tokens ?? 0;
          used.cost += usage.cost ?? 0;
          request.onUsage?.(usage);
        },
      });
    } catch (error) {
      if (error instanceof ThinkingBudgetReached) used.cut = true;
      throw error;
    }
  };
  // Just before the call, which reads the switch before its first await, so Upkeeps run at once each start as asked.
  startUpkeepThinking(settings, thinking);
  // And at Review thinking, as one Upkeep's time-out lowers it for every later one in the process.
  slowReviewer.steps = 0;
  const started = performance.now();
  // shortcut: never `timed`, so Upkeep always gives story time, as no Save keeps whether the Narrator moved it; a little more to write.
  const upkept = await upkeepOperations(
    { provider: watched, settings, input: turn.input, traits: turn.traits },
    turn.pcName,
    turn.state,
    turn.check,
    turn.previous,
    turn.reply,
    AbortSignal.timeout(120_000),
  );
  return { ...used, ms: Math.round(performance.now() - started), operations: upkept?.operations };
}

export type Played = {
  turn: string;
  kind: SetTurn["kind"];
  play: number;
  /** None when Upkeep was skipped. */
  verdict?: "right" | "wrong";
  added: string[];
  cut: boolean;
  ms: number;
  in: number;
  cached: number;
  out: number;
  reasoning: number;
  cost: number;
};
type Run = { label: string; date: string; set: string; thinking: "on" | "off"; models: Record<string, string>; plays: Played[] };

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const median = (values: number[]) => (values.length ? values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]! : 0);

/** Each Turn's rights out of its plays, then the set's: pick-ups added, look-alikes added falsely, cuts, time and cost. */
export function upkeepTable(plays: Played[]) {
  const names = [...new Set(plays.map(({ turn }) => turn))];
  const rows = names.map((name) => {
    const each = plays.filter(({ turn }) => turn === name);
    const count = (keep: (one: Played) => boolean) => String(each.filter(keep).length).padStart(7);
    return `${name.padEnd(30)} ${each[0]!.kind.padEnd(9)} ${count(({ verdict }) => verdict === "right")} ${count(({ verdict }) => verdict === "wrong")} ${count(({ verdict }) => !verdict)} ${count(({ cut }) => cut)}`;
  });
  const kept = (kind: SetTurn["kind"]) => plays.filter((each) => each.kind === kind && each.verdict);
  const right = (kind: SetTurn["kind"]) => kept(kind).filter(({ verdict }) => verdict === "right").length;
  const ms = plays.map((each) => each.ms);
  const lines = [
    `${"turn".padEnd(30)} ${"kind".padEnd(9)} ${"right".padStart(7)} ${"wrong".padStart(7)} ${"skipped".padStart(7)} ${"cut".padStart(7)}`,
    ...rows,
    "",
    ...plays.filter((each) => each.kind === "lookalike" && each.added.length).map(({ turn, play, added }) => `${turn} play ${play} added: ${added.join("; ")}`),
    `Pick-ups added in ${right("pickup")} of ${kept("pickup").length}; look-alikes added falsely in ${kept("lookalike").length - right("lookalike")} of ${kept("lookalike").length}; skipped ${plays.filter(({ verdict }) => !verdict).length} of ${plays.length}.`,
    `Thinking cut in ${plays.filter(({ cut }) => cut).length} of ${plays.length}. Upkeep ms median ${median(ms)}, mean ${Math.round(mean(ms))}; per Upkeep ${Math.round(mean(plays.map((each) => each.in)))} in (${Math.round(mean(plays.map((each) => each.cached)))} cached), ${Math.round(mean(plays.map((each) => each.out)))} out (${Math.round(mean(plays.map((each) => each.reasoning)))} reasoning), $${mean(plays.map((each) => each.cost)).toFixed(5)}.`,
  ];
  return lines.join("\n");
}

/**
 * Each Turn's rights in two runs of one set, out of its plays not skipped, and the Turns that did better or worse here, as a sign
 * count. Turns, not plays, are paired, as a Turn's plays are random draws: play 3 here has nothing to do with play 3 there.
 */
export function turnsAgainst(here: Played[], there: Pick<Played, "turn" | "verdict">[]) {
  const share = (plays: Pick<Played, "turn" | "verdict">[], name: string) => {
    const kept = plays.filter(({ turn, verdict }) => turn === name && verdict);
    return { right: kept.filter(({ verdict }) => verdict === "right").length, of: kept.length };
  };
  const rate = ({ right, of }: { right: number; of: number }) => (of ? right / of : Number.NaN);
  const names = [...new Set(here.map(({ turn }) => turn))].filter((name) => there.some(({ turn }) => turn === name));
  const rows = names.map((name) => ({ name, here: share(here, name), there: share(there, name) }));
  return {
    rows,
    better: rows.filter((row) => rate(row.here) > rate(row.there)).length,
    worse: rows.filter((row) => rate(row.here) < rate(row.there)).length,
  };
}

// What --against reads of another run, checked before any Upkeep is paid for.
const Against = z.object({
  thinking: z.enum(["on", "off"]),
  plays: z.array(z.object({ turn: z.string(), verdict: z.enum(["right", "wrong"]).optional(), added: z.array(z.string()) })),
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export async function upkeepSet(
  settings: TextSettings,
  provider: TextProvider,
  models: Record<string, string>,
  given: { label?: string; set?: string; plays?: string; thinking?: string; against?: string; yes: boolean },
) {
  const setPath = resolve(given.set ?? SET);
  if (!existsSync(setPath)) fail(`No pick-up set at ${setPath}.`);
  const set = UpkeepSet.parse(JSON.parse(readFileSync(setPath, "utf8")));
  const plays = given.plays === undefined ? 5 : Number(given.plays);
  if (!Number.isInteger(plays) || plays < 1) fail("--plays takes a whole number of at least 1.");
  const thinking = given.thinking ?? "on";
  if (thinking !== "on" && thinking !== "off") fail("--upkeep-thinking takes on or off.");
  if (!given.label) fail("--label is required.");
  let against: z.infer<typeof Against> | undefined;
  if (given.against) {
    const file = join(resolve(given.against), "result.json");
    if (!existsSync(file)) fail(`No result.json in ${resolve(given.against)}.`);
    const parsed = Against.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) fail(`${file} is no upkeep run's result: ${parsed.error.message}`);
    against = parsed.data;
    const { onlyHere, onlyThere } = turnsApart(against.plays, set.turns);
    if (onlyHere.length === set.turns.length) fail(`${given.against} marked none of this set's Turns, so there is nothing to compare.`);
    if (onlyHere.length) console.warn(`Not in ${given.against}, so left out of the comparison: ${onlyHere.join(", ")}.`);
    if (onlyThere.length) console.warn(`Not in this set, so left out of the comparison: ${onlyThere.join(", ")}.`);
  }

  // Copies, as opening a Save may bring its tables up to date.
  const copies = new Map<string, { saves: SaveStore; id: string }>();
  const temp = mkdtempSync(join(tmpdir(), "inkandthread-upkeep-"));
  process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
  const turns = set.turns.map((each) => {
    const from = resolve(ROOT, each.saves);
    if (!copies.has(from)) {
      if (!existsSync(from)) fail(`No Saves folder at ${from}.`);
      const copy = join(temp, String(copies.size));
      cpSync(from, copy, { recursive: true });
      const saves = saveStore(copy);
      const [only] = saves.list();
      if (!only) fail(`No Save in ${from}.`);
      copies.set(from, { saves, id: only.id });
    }
    const { saves, id } = copies.get(from)!;
    return { ...each, given: turnOf(saves, id, each.message) };
  });

  const count = turns.length * plays;
  console.log(
    `${count} Upkeeps (${turns.length} Turns × ${plays}) on ${models.reviewer}${models.host ? ` on ${models.host}` : ""} at ${models.reviewThinking} thinking, thinking ${thinking} at the start: about $${(count * ROUGH_COST).toFixed(2)}.`,
  );
  if (!given.yes && prompt("Start? [y/N]")?.trim().toLowerCase() !== "y") fail("Not started.");

  const date = new Date().toISOString();
  const folder = join(RUNS, `${date.slice(0, 19).replace(/[T:]/g, "-")}-${given.label.replace(/[\\/:*?"<>|\s]+/g, "-")}`);
  if (existsSync(folder)) fail(`${folder} is taken.`);
  mkdirSync(folder, { recursive: true });
  startLog("verbose", folder, Number.POSITIVE_INFINITY);
  // The log goes to the run's folder only, as each Upkeep's line would bury the table.
  const { info } = console;
  console.info = () => {};
  const jobs = turns.flatMap((turn) => Array.from({ length: plays }, (_, at) => ({ turn, play: at + 1 })));
  const played: Played[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < jobs.length) {
        const { turn, play } = jobs[next++]!;
        // One that fails is skipped, as Upkeep in play is, so the rest still count.
        const { operations, ...used } = await upkeepOnce(turn.given, provider, settings, thinking).catch((error) => {
          log.warning("bench", "Upkeep failed", { turn: turn.name, play, type: error instanceof Error ? error.name : typeof error });
          return { operations: undefined, cut: false, ms: 0, in: 0, cached: 0, out: 0, reasoning: 0, cost: 0 };
        });
        const added = operations ? newlyHeld(turn.given.state, operations) : [];
        played.push({ turn: turn.name, kind: turn.kind, play, verdict: operations && markOf(turn.kind, turn.words, added), added, ...used });
      }
    }),
  );
  console.info = info;
  const order = (each: Played) => turns.findIndex(({ name }) => name === each.turn) * 1000 + each.play;
  played.sort((a, b) => order(a) - order(b));
  const run: Run = { label: given.label, date, set: setPath, thinking, models, plays: played };
  writeFileSync(join(folder, "result.json"), JSON.stringify(run, null, 2));
  log.info("bench", "Upkeep set played", {
    turns: turns.length,
    plays,
    thinking,
    right: played.filter(({ verdict }) => verdict === "right").length,
    wrong: played.filter(({ verdict }) => verdict === "wrong").length,
    skipped: played.filter(({ verdict }) => !verdict).length,
    cut: played.filter(({ cut }) => cut).length,
  });
  console.log(`\n${upkeepTable(played)}`);
  if (against) {
    const { rows, better, worse } = turnsAgainst(played, markedAgain(against.plays, set.turns));
    console.log(`
Against ${given.against} (${against.thinking}), rights here : there`);
    for (const row of rows) console.log(`${row.name.padEnd(30)} ${row.here.right}/${row.here.of} : ${row.there.right}/${row.there.of}`);
    console.log(`${better} Turns did better here, ${worse} worse, ${rows.length - better - worse} the same.`);
  }
  console.log(`\nKept in ${folder}.`);
}
