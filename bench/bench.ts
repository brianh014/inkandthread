// The Narrator bench: plays bench/worlds/adventure.json picking seeded Choices on the real models from a Settings file, through the real server,
// (each play in a process of its own, all at once unless the Narrator is a local model) and records what every Narrator feature did, how long each step took, what it cost, and a judge's scores. It costs real money,
// so it asks before it starts. The real AI writes every Image Prompt, to be judged, but a stand-in draws it, unless --draw.
//   bun bench run --rounds N --runs M [--settings bench/settings.json] [--judge self|narrator] [--label name] [--seed 1] [--yes]
//   bun bench run --moves moves.txt --runs M [...]   types its own moves instead, one per line (# starts a comment), to
//                                                    steer the story a chosen way; the rounds are the moves
//   bun bench run --world <file> [...]   plays another world shaped like bench/worlds/adventure.json, such as one kept out of git
//   bun bench run --draw [...]   draws the pictures on the Settings file's local ComfyUI, never a paid API, into each play's
//                                pictures folder, to judge the pictures themselves, the Important
//                                Characters' portraits before the opening, as New Story draws them
// Each play's Saves folder is kept in its run folder, to open, play on or replay from later; delete a run once it's not needed.
//   bun bench run --from <Saves folder> --world <its world> [...]   plays on from a kept Save for --rounds more, with no
//                                                                   opening, numbering rounds after those it has
//                                                                   and judging only those; its result names the story,
//                                                                   and the table and charts never set it beside a fresh run
//   bun bench run --from <Saves folder> --at <M> --world <its world> [...]   replays the Turn of Message M: cuts the story back
//                                to before the player's move that led to M and sends that move again as the first round, to
//                                test a fix on the very Turn that went wrong (--rounds 1 --runs 5, say), with and without it
//   bun bench run --from <Saves folder> --tone <name|none> [...]   sets that Tone on the copy before playing on, to test a Tone
//                                changed mid-story, against the same run without --tone
//   bun bench judge <run folder> --by <model> --scores <scores.json>   (scores for a --judge self run, one entry per play)
//   bun bench keep <run folder>        copies the run's numbers, never its story, to bench/results to commit
//   bun bench table [--csv]            every kept and recent run, side by side
//   bun bench counts <run, play or Saves folder> [--phrase "I'll not"]...   what code counts on each play's page (repeats,
//                                      word limits, speech, Checks...) overall and by thirds, from a copy of its Save, with the
//                                      words its replies lean on; a run records the same numbers in result.json as text.*
//   bun bench chart [--rounds N]       the kept, judged, drawn Choices runs of one length (90) as charts, with a pick of bench
//                                      version, score and story, to bench/charts/bench-chart.html
//   bun bench live --label <name> --turns N [--world <file> | --random [--theme <name>] | --from <Saves folder> --world <its world>] [--draw] [--yes]
//                                opens one story for an agent to play Turn by Turn, steering it by what it reads (bench/LIVE.md);
//                                kept in bench/live, graded apart, and never in the table or charts
//   bun bench build --idea <file> --out <world file> [--yes]   builds a bench world as a player would: the idea file is a world
//                                file with no opening, whose save holds only the boxes the player wrote (theme, a theme's name,
//                                and any of title, worldBrief, basedOn, startingHook, tone, artStyle, pc); Pick for me writes the rest
//                                and the real Narrator builds the world, which is written to --out to play with --world
//   bun bench do <folder> <tool> [arg]   plays one action of it, and prints only what a player would see
//   bun bench grade <folder> [--by <model> --scores <scores.json>]   notes its scores by the rubric in its counts.json; with no
//                                --scores, writes the rules to score by
// To bench a setup without editing the Settings copy: --narrator <model>, --narrator-only (no other Scribe) and
// --reviewer <model>, the Scribe. The copy's pinned provider stays, so a model it doesn't offer fails, never reroutes.
//   --host <provider>   pins the OpenRouter provider (DeepInfra, say) with no fallback, on the copy only, for the Narrator and
//                       a Scribe on the same server.
//   --reviewer-anywhere  leaves the Scribe unpinned, on the same server, for a Scribe the Narrator's host doesn't offer.
//   --thinking <off|default|low|medium|high>   the Narrator's Thinking, on the copy only.
//   --review-thinking <same|off|default|low|medium|high>   the Scribe's Thinking, on the copy only.
// Each result and transcript header records the host.
//   --memory-ceiling <tokens>   folds Scene Memories past this many tokens rather than the app's, so a story the bench can
//                               afford folds (ticket 130); --memory-drop, its control, drops them rather than folding them.
//   bun bench run --callbacks <set> --from <Saves folder> --world <its world> [...]   plays each callback of a set in
//                                bench/moves/ (ticket 178) as one round of its own from the same kept Save, a few at once,
//                                asking only for the reply, with no Upkeep, Choices or World Moves On after it (ticket 198), and
//                                writes callbacks-judge.md for a blind judge to mark each reply right, wrong or hedged
//   bun bench callbacks <run folder> [--verdicts <file>] [--against <run folder>]   records the judge's verdicts and prints
//                                them by kind, age, where the fact still reaches the Narrator, and vague against quoting;
//                                --against counts the callbacks one run got right and the other wrong, each way
//   bun bench fold <Saves folder> --memory-ceiling <tokens> --out <folder>   a copy of a kept Save with every gist that
//                                ceiling needs written, as a gist is written one a Turn and a one-round play would fold none
//   bun bench pictures --label <name> | judge <A> <B> | tally <folder>   ticket 92's picture bench: redraws a fixed set of
//                                Scene Images from kept Saves at fixed seeds on local ComfyUI, for a blind judge to compare two
//                                runs pair by pair (usage at the top of bench/pictures.ts)
//   bun bench upkeep --label <name> [--upkeep-thinking on|off] [--against <run folder>] [...]   ticket 262's pick-up set: State
//                                Upkeep replayed alone on kept replies, marked by code (usage at the top of bench/upkeep-set.ts)
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { fakeImages, fakeTextProvider } from "../src/fake-services";
import { log, setLogLevel, startLog } from "../src/logger";
import { CONTINUE, messageWindow, WINDOW_MESSAGES } from "../src/prompt-assembler";
import { startServer } from "../src/rest-api";
import { memoriesSent, type State, StateOperation } from "../src/state-applier";
import { SCENE_PEOPLE } from "../src/limits";
import { extension, OPENING_SNAPSHOT, saveStore } from "../src/save-store";
import { localIsSetUp } from "../src/graph-builder";
import { reviewerSettings, settingsStore } from "../src/settings-store";
import { withCommand } from "../src/command-provider";
import { textProvider } from "../src/text-provider";
import { TONES, toneText } from "../src/tones";
import { THEMES } from "../src/web/wizard-draft";
import { VERSION } from "../src/updater";
import { askForJson, type TextProvider, worldMoved } from "../src/turn-engine";
import { factsChecked } from "../src/loose-ends-check";
import { gistDue, nextGist } from "../src/memory-gists";
import { ageOf, CallbackSet, callbackTable, flips, type Played, passes, reachOf, strings, tally, toJudge, Verdicts } from "./callbacks";
import { chartPage } from "./chart";
import { liveFile, livePlay, randomStory, sendAction } from "./live";
import { pictures } from "./pictures";
import { upkeepSet } from "./upkeep-set";
import { resultFiles } from "./result-files";
import { capsOf, GENRES, type GenreKey, JUDGE_RULES, JudgeAnswer, type JudgeReply, MISTAKES, RUBRIC, RUBRIC_VERSION, scorePlay, weigh } from "./rubric";
import { keptBeside, pastRunFor } from "./estimate";
import { knowsChanges, stateFaults } from "./state-checks";
import { NEAR_MISS, difficultyRank, leanWords, phraseRate, readLogged, textCounts } from "./text-counts";
import { type Call, tokenTable, tokenUse } from "./token-use";
import { playDice, playPicks, seeded } from "./dice";

const BENCH = import.meta.dir;
// The world a run plays without --world. Results from before it had a name of its own recorded it as "world.json".
const DEFAULT_WORLD = "adventure.json";
// The app's version, then the iteration on it: bump the iteration whenever the prompts, the rubric, a world or how a Turn is
// checked and retried change, and start it again at 1 when the app's version changes. A chart compares only runs of one version.
const BENCH_ITERATION = 36;
const BENCH_VERSION = `${VERSION}.${BENCH_ITERATION}`;
// The length a chart compares, as a longer story scores differently; runs of another length are left out.
const CHART_ROUNDS = 90;
// --fake plays on the stand-in models, free and offline, to try the bench itself; its numbers say nothing of a real Narrator.
const fake = process.argv.includes("--fake");
// --draw draws on local ComfyUI, which costs nothing per picture; a paid image API is never drawn on.
const draw = process.argv.includes("--draw");
// A kept Saves folder to play on from, as long play is tested by going on from a judged run.
const fromSaves = process.argv.includes("--from") ? resolve(process.argv[process.argv.indexOf("--from") + 1]!) : undefined;
// The Message whose Turn a --from run replays, as a fix is best tested on the Turn that went wrong.
const replayAt = process.argv.includes("--at") ? Number(process.argv[process.argv.indexOf("--at") + 1]) : undefined;
// The Tone a --from run sets on its copy before it plays, by name, or none, to test a Tone changed mid-story.
const toneArg = process.argv.includes("--tone") ? process.argv[process.argv.indexOf("--tone") + 1]! : undefined;
// A callback set, whose callbacks each play one round alone from --from (ticket 178).
const callbacksFile = process.argv.includes("--callbacks") ? resolve(process.argv[process.argv.indexOf("--callbacks") + 1]!) : undefined;
const readSet = () => {
  if (!callbacksFile || !existsSync(callbacksFile)) fail(`No callback set at ${callbacksFile}.`);
  return CallbackSet.parse(JSON.parse(readFileSync(callbacksFile, "utf8")));
};
// How many callbacks play at once, each with its own server and Save copy.
const CALLBACKS_AT_ONCE = 8;
const narratorOf = (settings: ReturnType<typeof settingsStore>) => (fake ? fakeTextProvider : withCommand(settings, textProvider(settings)));
// How long a finished play waits for late usage reports and pictures, which the fakes never have.
const SETTLE = fake ? 200 : 5000;
const RUNS = join(BENCH, "runs");
const RESULTS = join(BENCH, "results");
// Apart from the runs, as every result.json there is charted and compared.
const LIVE = join(BENCH, "live");
// A live play left this long finishes itself, so a lost player doesn't lose the story.
const LIVE_IDLE_MS = 60 * 60_000;
const World = z.object({
  save: z.object({
    title: z.string(),
    theme: z.string(),
    artStyle: z.string(),
    worldBrief: z.string(),
    /** An existing work the story is set in, as the New Story form's box. */
    basedOn: z.string().optional(),
    startingHook: z.string(),
    pc: z.object({ name: z.string() }).catchall(z.string()),
    importantCharacters: z.array(z.object({ name: z.string(), description: z.string(), onCover: z.boolean() })),
  }),
  opening: z.record(z.string(), z.unknown()),
  actions: z.object({ rewrite: z.string(), edit: z.string(), worldChange: z.string() }),
  /** Extra judging rules for this world alone, added after the shared rubric, such as what a world-specific score should weigh. */
  judge: z.string().optional(),
  /** The genre scores (keys of GENRES) every play of this world must get, as the story was written for them. */
  genres: z.array(z.string()).optional(),
  /** The Model and Image Instructions this world plays with. The player's own are never used, so runs compare on every machine. */
  modelInstructions: z.string().optional(),
  imageInstructions: z.string().optional(),
});

/** Each feature the bench looks for, and how a play shows it fired. Judged ones come from the judge's `happened`. */
const COVERAGE: [string, string[]][] = [
  ["Hidden Check", ["checks.asked"]],
  ["Plot Thread added", ["ops.add_plot_thread", "moves.added"]],
  ["Plot Thread moved on", ["ops.update_plot_thread", "moves.rewritten"]],
  ["Plot Thread resolved", ["moves.removed"]],
  ["NPC learns (npcKnows)", ["ops.npc_learns", "upkeep.npc_learns"]],
  ["Death recorded", ["ops.npc_dies"]],
  ["Known fact added", ["upkeep.add_known_fact"]],
  ["Known fact changed", ["upkeep.update_known_fact", "upkeep.remove_known_fact"]],
  ["Known NPC summary", ["ops.set_known_npc_summary", "upkeep.set_known_npc_summary"]],
  ["Loose End added", ["upkeep.add_loose_end"]],
  ["Loose End resolved", ["upkeep.resolve_loose_end"]],
  ["World Bible grew", ["ops.add_lore_entry", "lore.added"]],
  ["World Bible entry updated", ["ops.update_lore_entry"]],
  ["New NPC", ["ops.add_npc"]],
  ["NPC look changed", ["ops.update_npc", "upkeep.update_npc"]],
  ["Scene moved", ["ops.set_scene", "upkeep.set_scene"]],
  ["Item picked up or put on", ["ops.add_item", "upkeep.add_item"]],
  ["Item lost or taken off", ["ops.remove_item", "upkeep.remove_item"]],
  ["Story Time moved", ["ops.set_story_time", "upkeep.set_story_time"]],
  ["PC hurt or changed", ["ops.set_health", "upkeep.set_health", "ops.add_status", "upkeep.add_status", "ops.set_pc_appearance", "upkeep.set_pc_appearance"]],
  ["Scene picture", ["images.scene"]],
  ["Portrait", ["images.portrait"]],
  ["Scene Memory", ["end.sceneMemories"]],
  ["Chapter closed", ["chapters.closed"]],
  ["State Upkeep changed state", ["upkeep.total"]],
  ["World Change", ["actions.worldChange"]],
  ["Rewrite", ["actions.rewrite"]],
  ["Regenerate", ["actions.regenerate"]],
  ["Continue", ["actions.continue"]],
  ["Edit", ["actions.edit"]],
  ["An NPC died (judged)", ["judged.npcDied"]],
  ["PC in mortal danger and lived (judged)", ["judged.pcInMortalDanger"]],
];

/** The headline numbers a comparison and the table show. Every number is in result.json. */
const HEADLINE = [
  "turns",
  "retries",
  "failed",
  "checks.asked",
  "ops.update_plot_thread",
  "moves.rewritten",
  "moves.added",
  "moves.removed",
  "moves.failed",
  "ops.npc_learns",
  "ops.add_lore_entry",
  "upkeep.add_loose_end",
  "upkeep.resolve_loose_end",
  "upkeep.total",
  "coverage.fired",
  "timing.firstText.median",
  "timing.reply.median",
  "timing.reply.max",
  "timing.turn.median",
  "timing.turn.max",
  "timing.upkeep.median",
  "timing.picture.median",
  "images.scene",
  "images.portrait",
  "cost.perRound",
  "cost.total",
  "stateFaults.total",
  // The tally first: what a reader would notice, less noisy than any score.
  "mistakes.major",
  "mistakes.minor",
  // Text and pictures apart, as players forgive pictures sooner.
  "mistakes.textMajor",
  "mistakes.textMinor",
  "mistakes.pictureMajor",
  "mistakes.pictureMinor",
  ...Object.keys(RUBRIC).map((key) => `judge.${key}`),
  "judge.craft",
  "judge.overall",
  ...Object.keys(GENRES).map((key) => `judge.${key}`),
];

type Flat = Record<string, number>;
type Result = {
  /** BENCH_VERSION when it ran: the app's version and the iteration on it, or a plain number before that scheme. Absent on runs before either. */
  version?: string | number;
  /** The Narrator alone (no other Scribe), or with a Scribe chosen. */
  setup?: "narrator" | "full";
  date: string;
  label: string;
  commit: string;
  provider: string;
  /** `consistency` only on runs from before the Consistency check was removed, "off" when it was. */
  models: { narrator: string; reviewer: string; reviewThinking: string; consistency?: string };
  /** The OpenRouter provider the Narrator's calls were pinned to (--host or the Settings copy's own), with no fallback when `hostFallback` is false. Absent when unpinned. */
  host?: string;
  hostFallback?: boolean;
  /** Seeded Choices, or typed moves from a moves file, which runs compare only within. */
  mode?: string;
  /** Plays that failed and were left out, when any did; `runs` then counts only those kept. */
  failedPlays?: number[];
  /** The world file played, by name, as runs compare only on one world. Absent on runs before --world, which played the adventure. */
  world?: string;
  /** Whether the pictures were drawn (--draw), so judged as pictures, or judged from their prompts alone. Absent on older runs. */
  drawn?: boolean;
  thinking: string;
  seed: number;
  rounds: number;
  runs: number;
  estimate: number | null;
  summary: Flat;
  range: Record<string, [number, number]>;
  coverage: Record<string, number>;
  judge: { by: string; plays: JudgeReply[] } | null;
  /** The kept Saves folder a --from run played on from and the rounds it held, as runs compare only with those continued from the same story. */
  continued?: { from: string; round: number; at?: number; tone?: string };
  /** RUBRIC_VERSION it was judged by; absent on runs judged before the second, whose scores don't compare. */
  rubric?: number;
  /** --memory-ceiling and --memory-drop, and recent Messages other than the app's default, which change what the Narrator is sent, so charts leave such a run out. */
  memory?: { ceiling?: number; drop?: boolean; recent?: number };
  /** A --callbacks run's callbacks, in the set's order, with the judge's verdicts once given. */
  callbacks?: Played[];
  plays: Flat[];
};

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
// Read by the server; each play's process is handed the flags, as it did not see the variables set here.
if (option("--memory-ceiling")) {
  const ceiling = Number(option("--memory-ceiling"));
  if (!Number.isInteger(ceiling) || ceiling < 0) {
    console.error("--memory-ceiling takes a whole number of tokens, 0 or more.");
    process.exit(1);
  }
  process.env.INKANDTHREAD_MEMORY_CEILING = String(ceiling);
}
if (flag("--memory-drop")) process.env.INKANDTHREAD_MEMORY_DROP = "1";
/** The run's --memory-ceiling and --memory-drop, if either was given. */
const memorySwitches = () =>
  option("--memory-ceiling") || flag("--memory-drop")
    ? { ...(option("--memory-ceiling") && { ceiling: Number(option("--memory-ceiling")) }), ...(flag("--memory-drop") && { drop: true }) }
    : undefined;
const count = (name: string) => {
  const value = Number(option(name));
  if (!Number.isInteger(value) || value < 1) fail(`${name} is required: a whole number of at least 1.`);
  return value;
};
/** Cuts a kept story back to before the player's move that led to Message `at`, and returns that move to send again. */
function replayMove(saves: ReturnType<typeof saveStore>, id: string, at: number) {
  const messages = saves.messages(id);
  const move = messages.findLast((message) => message.role === "player" && message.id <= at);
  if (!move) fail(`--at ${at}: no player move at or before M${at} to replay.`);
  saves.revert(id, messages.findLast((message) => message.id < move.id)?.id ?? 0);
  return move.text;
}
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
const safe = (name: string) => name.replace(/[\\/:*?"<>|\s]+/g, "-") || "none";
const median = (values: number[]) => (values.length ? values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]! : 0);
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const providerOf = (url: string) =>
  url.includes("openrouter.ai")
    ? "openrouter"
    : url.includes("nano-gpt.com")
      ? "nanogpt"
      : url.includes("generativelanguage")
        ? "google"
        : /localhost|127\.0\.0\.1/.test(url)
          ? "local"
          : safe(new URL(url).host);

// ---- Cost estimate ----

// Before any run exists, about what one round sends and gets back, per side, in tokens.
const ROUGH = { narrator: { in: 30_000, out: 2_500 }, reviewer: { in: 5_000, out: 1_000 } };

/** Every run's result, kept and recent, newest first, with any `more` result files. */
function allResults(more: string[] = []) {
  const found = [...resultFiles(RESULTS, RUNS), ...more].map((path) => ({ path, result: JSON.parse(readFileSync(path, "utf8")) as Result }));
  // A kept run is listed once, as kept; results are walked first.
  // A result.json of another shape beside a kept Save's run is left out.
  const unique = found.filter(({ result }, at) => result.date && result.models && found.findIndex((other) => other.result.date === result.date) === at);
  return unique.toSorted((a, b) => b.result.date.localeCompare(a.result.date));
}

// shortcut: prices come from OpenRouter's public list only; other providers show "cost unknown", add their lists if players bench there.
async function pricesOf(models: string[]) {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(15_000) });
    const { data } = z
      .object({ data: z.array(z.object({ id: z.string(), pricing: z.object({ prompt: z.coerce.number(), completion: z.coerce.number() }) })) })
      .parse(await response.json());
    return new Map(data.filter(({ id }) => models.includes(id)).map(({ id, pricing }) => [id, pricing]));
  } catch {
    return new Map<string, { prompt: number; completion: number }>();
  }
}

async function estimate(provider: string, models: Result["models"], all: ReturnType<typeof setUp>["all"], rounds: number, runs: number) {
  const { narrator, reviewer } = models;
  if (provider === "local") return { dollars: 0, how: "a local server costs nothing" };
  if (provider !== "openrouter") return { dollars: null, how: "cost unknown: only OpenRouter's prices are looked up" };
  // That Narrator's own, as another model's token counts gave twice the cost; a 120-round run cost three to five times what its
  // 45-round runs foretold, and a round from a kept Save two to four times a fresh story's.
  const own = allResults(fromSaves ? keptBeside(fromSaves) : [])
    .map(({ result }) => result)
    .filter((result) => result.provider === provider && result.models.narrator === narrator);
  const past = pastRunFor(own, rounds, fromSaves, callbacksFile !== undefined);
  const last = past?.run.summary;
  // What its rounds were billed, with the host's price, thinking and caching, as tokens at list prices came to about half of it.
  // Only of a run set up as this one, as the host and thinking change the bill.
  const run = past?.run;
  const alike =
    run?.models.reviewer === reviewer &&
    run.models.reviewThinking === models.reviewThinking &&
    run.thinking === all.textThinking &&
    (run.host ?? "") === (all.textHost ?? "");
  const billed = alike ? (last?.["cost.perRound"] ?? 0) : 0;
  if (billed > 0)
    return { dollars: billed * rounds * runs, how: `what a round cost in this Narrator's last ${past?.what}; retries can make it half to double` };
  const perRound = last
    ? {
        narrator: { in: last["perRound.narrator.in"] ?? 0, out: last["perRound.narrator.out"] ?? 0 },
        reviewer: { in: last["perRound.reviewer.in"] ?? 0, out: last["perRound.reviewer.out"] ?? 0 },
      }
    : ROUGH;
  const prices = await pricesOf([narrator, reviewer]);
  const n = prices.get(narrator);
  const r = prices.get(reviewer);
  if (!n || !r) return { dollars: null, how: `cost unknown: no OpenRouter price for ${!n ? narrator : reviewer}` };
  const round = perRound.narrator.in * n.prompt + perRound.narrator.out * n.completion + perRound.reviewer.in * r.prompt + perRound.reviewer.out * r.completion;
  return {
    dollars: round * rounds * runs,
    how: `${
      past ? `tokens per round from this Narrator's last ${past.what}` : "a rough guess of tokens per round, as this Narrator has no run yet"
    }, at OpenRouter's list prices; thinking, caching and retries can make it half to double`,
  };
}

// ---- One play ----

type Side = "narrator" | "reviewer";

/**
 * A callback play is read only by its reply, so every call after it is refused before it's sent or counted (ticket 198): Upkeep,
 * the Scene Memory and Image Prompts, which each fail softly. The Journal edits a World Change settles come before the prompt, so
 * they're still asked for, and the reply's prompt is the same.
 */
const BEFORE_REPLY = ["turn", "worldChange", "worldChangeReview"];
const replyOnly = (provider: TextProvider): TextProvider =>
  callbacksFile
    ? (prompt, request) => {
        if (BEFORE_REPLY.includes(request.call ?? "")) return provider(prompt, request);
        // Named, so a call before the reply that the list misses shows in the play's log.
        log.info("bench", "Call skipped in a callback play", { call: request.call ?? "unnamed" });
        return Promise.reject(new Error("A callback play asks only for the reply."));
      }
    : provider;

/** Each call named by its side and what the app says it is for, so each step's time and cost are told apart. `step` says which step it began in. */
function counted(provider: TextProvider, side: Side, calls: Call[], step = () => 0): TextProvider {
  return async (prompt, request) => {
    const call: Call = { role: `${side}.${request.call ?? "other"}`, ms: 0, in: 0, cached: 0, out: 0, reasoning: 0, cost: 0, step: step() };
    calls.push(call);
    const started = performance.now();
    try {
      return await provider(prompt, {
        ...request,
        onUsage: (usage) => {
          call.in += usage.prompt_tokens ?? 0;
          call.cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
          call.out += usage.completion_tokens ?? 0;
          call.reasoning += usage.completion_tokens_details?.reasoning_tokens ?? 0;
          call.cost += usage.cost ?? 0;
          request.onUsage?.(usage);
        },
      });
    } finally {
      call.ms = performance.now() - started;
    }
  };
}

type Step = {
  round: number;
  action: string;
  input: string;
  ok: boolean;
  status: number;
  /** Until the next move can be sent: the reply, its State Upkeep and Choices. Pictures and World Moves On run on. */
  ms: number;
  firstText?: number;
  /** Until the reply's final text was shown, before its follow-ups. */
  reply?: number;
  hidden: string[];
  offered?: string[];
  /** What the app answered, when that wasn't a Turn's stream, or the error a stream ended in. */
  answer: string;
  /** The reply a bench action wrote, so the transcript can mark it as the bench's. */
  message?: number;
  /** The mark itself, when a live player did it rather than the bench. */
  mark?: string;
};

/** The hidden changes between two states, for the judge's timeline. Story text, so it stays in the run's transcript. */
function hiddenChanges(before: State, after: State) {
  const lines: string[] = [];
  const diff = (label: string, was: string[], now: string[]) => {
    for (const text of now.filter((item) => !was.includes(item))) lines.push(`${label} added: ${text}`);
    for (const text of was.filter((item) => !now.includes(item))) lines.push(`${label} gone: ${text}`);
  };
  diff("Plot Thread truth", before.plotThreads, after.plotThreads);
  for (const truth of after.plotThreads) {
    const now = after.threadsNow[truth];
    if (now && now !== before.threadsNow[truth]) lines.push(`Plot Thread now, of "${truth.split(" ").slice(0, 8).join(" ")}…": ${now}`);
    const plan = after.threadsPlan[truth];
    if (plan && plan !== before.threadsPlan[truth]) lines.push(`Plot Thread plan, of "${truth.split(" ").slice(0, 8).join(" ")}…": ${plan}`);
  }
  diff("Loose End", before.looseEnds, after.looseEnds);
  diff("Died", before.dead ?? [], after.dead ?? []);
  for (const name of new Set([...Object.keys(before.npcKnows), ...Object.keys(after.npcKnows)])) {
    lines.push(...knowsChanges(name, before.npcKnows[name] ?? [], after.npcKnows[name] ?? []));
  }
  // Its words too, as a long story is judged on lore staying true, and an entry rewritten keeps its title.
  diff(
    "Lore entry",
    before.worldBible.map(({ title, content, hidden }) => `${title}: ${content}${hidden ? ` [hidden: ${hidden}]` : ""}`),
    after.worldBible.map(({ title, content, hidden }) => `${title}: ${content}${hidden ? ` [hidden: ${hidden}]` : ""}`),
  );
  diff("World rule", before.worldRules, after.worldRules);
  diff("Director's note", before.directorsNotes, after.directorsNotes);
  diff("Known fact", before.pcKnown.facts, after.pcKnown.facts);
  diff("Known NPC", before.pcKnown.npcs, after.pcKnown.npcs);
  diff(
    "Known NPC summary",
    Object.entries(before.pcKnown.summaries ?? {}).map(([name, text]) => `${name}: ${text}`),
    Object.entries(after.pcKnown.summaries ?? {}).map(([name, text]) => `${name}: ${text}`),
  );
  diff(
    "Looks",
    before.npcs.map(({ name, appearance }) => `${name}: ${appearance}`),
    after.npcs.map(({ name, appearance }) => `${name}: ${appearance}`),
  );
  if (after.pcAppearance !== before.pcAppearance) lines.push(`PC looks now: ${after.pcAppearance}`);
  diff("Wearing", before.inventory.wearing, after.inventory.wearing);
  diff("Carrying", before.inventory.carrying, after.inventory.carrying);
  const status = ({ health, injuries, conditions }: State["status"]) => [health, ...injuries, ...conditions].join("; ");
  if (status(after.status) !== status(before.status)) lines.push(`PC status now: ${status(after.status)}`);
  const time = (at: State["storyTime"]) => (at ? `day ${at.day}, ${at.date}, ${at.timeOfDay}` : "");
  if (time(after.storyTime) !== time(before.storyTime)) lines.push(`Story time now: ${time(after.storyTime)}`);
  if (after.scene.location !== before.scene.location) lines.push(`Scene now: ${after.scene.location}`);
  // What the Narrator reads in place of the Messages it covers, once a long story outgrows the window.
  // With its gist, which the Narrator reads in its place once the memories pass the ceiling.
  for (const { firstMessage, lastMessage, text, gist } of after.sceneMemories.filter(
    ({ firstMessage }) => !before.sceneMemories.some((memory) => memory.firstMessage === firstMessage),
  ))
    lines.push(`Scene Memory of Messages ${firstMessage} to ${lastMessage}: ${text}${gist ? ` Gist: ${gist}` : ""}`);
  // A gist written for an older memory.
  for (const { firstMessage, lastMessage, gist } of after.sceneMemories.filter(
    (memory) => memory.gist && before.sceneMemories.some((was) => was.firstMessage === memory.firstMessage && was.gist === undefined),
  ))
    lines.push(`Gist of the Scene Memory of Messages ${firstMessage} to ${lastMessage}: ${gist}`);
  for (const { title } of after.chapters.slice(before.chapters.length)) lines.push(`Chapter closed: ${title}`);
  return lines;
}

/** The steps that write a reply, which a Turn's timing and tokens are the median of. */
const REPLIES = new Set(["opening", "choice", "move", "continue", "continue (no Choices)", "rewrite", "regenerate", "edit"]);
const ACTIONS = ["rewrite", "regenerate", "continue", "edit", "worldChange"] as const;

/** A new Save of a world, with --draw its Important Characters' portraits drawn first, as New Story draws them from the form. */
async function beginWorld(saves: ReturnType<typeof saveStore>, url: URL, world: z.infer<typeof World>) {
  const id = saves.create({ ...world.save, opening: world.opening as Partial<State> });
  if (!draw) return id;
  const { theme, worldBrief, artStyle, pc, importantCharacters } = world.save;
  const held = crypto.randomUUID();
  const people = importantCharacters.filter(({ description }) => description.trim()).map((person, at) => ({ ...person, ref: `c${at}` }));
  await Promise.all(
    people.map(async ({ name, description, ref }) => {
      const ask = { kind: "npc", id: held, ref, name, pcName: pc.name, description, theme, worldBrief, artStyle };
      const headers = { "content-type": "application/json" };
      const drawn = async () => {
        const asked = await fetch(new URL("/worlds/draw", url), { method: "POST", headers, body: JSON.stringify(ask) });
        return asked.ok ? await fetch(new URL(`/worlds/${held}/npcs/${ref}`, url)) : undefined;
      };
      // A host's rate limit on the first call once ended a whole play, and the route doesn't say why a portrait failed. Nothing is
      // paid for yet and no player waits, so wait a minute and draw once more.
      let picture = await drawn();
      if (!picture?.ok) {
        await Bun.sleep(60_000);
        picture = await drawn();
      }
      // Before any Turn is paid for, as a play without them doesn't compare.
      if (!picture?.ok) throw new Error(`${name}'s portrait wasn't drawn, so the play didn't start.`);
      const { prompt } = (await (await fetch(new URL(`/worlds/${held}/npcs/${ref}/details`, url))).json()) as { prompt: string };
      saves.addPortrait(id, OPENING_SNAPSHOT, name, await picture.bytes(), prompt);
    }),
  );
  return id;
}

/**
 * A play in its folder: the real server on a Settings copy, with every call counted and logged, `send` to make each step of it,
 * and `finish` to record it. `begin` gives the Save it plays. What steers it is the caller's: the bench's own rounds, or a live player.
 */
async function openPlay(
  index: number,
  seed: number,
  /** The world's name, mixed into the dice. */
  world: string,
  settingsPath: string,
  folder: string,
  begin: (saves: ReturnType<typeof saveStore>, url: URL) => string | Promise<string>,
) {
  mkdirSync(folder, { recursive: true });
  const savesDir = join(dirname(settingsPath), `saves-${index}`);
  const settings = settingsStore(settingsPath);
  const calls: Call[] = [];
  const steps: Step[] = [];
  const dice = playDice(seed, index, world);
  // The log goes to the play's folder, and only warnings and up to the terminal.
  // Never rotated, as the counts below read the whole play from it.
  startLog("verbose", folder, Number.POSITIVE_INFINITY);
  const { info, debug, warn } = console;
  console.info = () => {};
  console.debug = () => {};
  console.warn = () => {};
  const server = startServer({
    savesDir,
    settings,
    textProvider: replyOnly(counted(narratorOf(settings), "narrator", calls, () => steps.length)),
    reviewProvider: replyOnly(
      counted(
        fake ? fakeTextProvider : withCommand(reviewerSettings(settings), textProvider(reviewerSettings(settings))),
        "reviewer",
        calls,
        () => steps.length,
      ),
    ),
    // The real AI writes and checks every Image Prompt, to be judged, but a stand-in draws it, as real pictures cost money and time,
    // unless --draw, which draws on local ComfyUI only.
    imageAdapter: fakeImages,
    localImages: draw && !fake ? undefined : fakeImages,
    dice,
    nearMissMargin: NEAR_MISS,
    moveWorld: !callbacksFile,
    offerChoices: !callbacksFile,
    port: 0,
  });
  setLogLevel("verbose");
  // So the follow-ups' failures in the play's log read as skipped, not as faults.
  if (callbacksFile) log.info("bench", "Callback play asks only for the reply", { skipped: "Upkeep, Choices, Scene Memory, pictures, World Moves On" });
  if (fromSaves) cpSync(fromSaves, savesDir, { recursive: true });
  const saves = saveStore(savesDir);
  const close = async () => {
    await server.stop(true);
    Object.assign(console, { info, debug, warn });
  };
  let id: string;
  try {
    id = fromSaves ? saves.list()[0]!.id : await begin(saves, server.url);
  } catch (error) {
    // A world that can't be built leaves nothing to play, and the server would hold the process open.
    await close();
    throw error;
  }
  const replayed = replayAt === undefined ? undefined : replayMove(saves, id, replayAt);
  if (toneArg !== undefined) saves.addEdit(id, { edit: "tone", text: toneText(toneArg, "") });
  // The rounds a kept Save already holds, so the timeline's rounds follow on from them.
  const first = saves.messages(id).filter(({ role }) => role === "player").length;
  // Where a kept story left off, so the judge reads only the rounds played on from it.
  const resumed = fromSaves ? { message: saves.messages(id).at(-1)?.id ?? 0, round: first, state: saves.latestState(id) } : undefined;
  // Each step's states, for the state checks code can make without a judge. Not a Revert's, which goes back on purpose.
  const changes: { action: string; before: State; after: State }[] = [];

  async function send(round: number, action: string, path: string, body: object, input = "") {
    const before = saves.latestState(id);
    const started = performance.now();
    let firstText: number | undefined;
    let reply: number | undefined;
    let ok = false;
    let status = 0;
    let answer = "";
    // A request that dies, such as a provider that never answers past fetch's own time limit, is a failed step, not the end of the play.
    try {
      const response = await fetch(new URL(path, server.url), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        // A browser waits as long as the server lets a Turn run; Bun's own 5 minutes ended the step while the Turn ran on, and left every later one busy.
        timeout: false,
        body: JSON.stringify(body),
      });
      ok = response.ok;
      status = response.status;
      if (response.headers.get("content-type")?.includes("event-stream") && response.body) {
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const event = block.match(/^event: (.+)$/m)?.[1];
            if (event === "narration") firstText ??= performance.now() - started;
            if (event === "reply") reply = performance.now() - started;
            if (event === "error") {
              ok = false;
              const failed = JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "{}") as { status?: number; error?: string };
              status = failed.status ?? 0;
              answer = failed.error ?? "";
            }
          }
        }
      } else answer = await response.text();
    } catch {
      // Status 0 marks it, as the stream may have answered 200 before it died.
      ok = false;
      status = 0;
    }
    const after = saves.latestState(id);
    if (action !== "revert") changes.push({ action, before, after });
    const step: Step = {
      round,
      action,
      input,
      ok,
      status,
      ms: performance.now() - started,
      firstText,
      reply,
      hidden: hiddenChanges(before, after),
      answer,
    };
    steps.push(step);
    process.stdout.write(`  play ${index} round ${round} ${action}: ${ok ? "ok" : `failed (${status})`} in ${(step.ms / 1000).toFixed(1)} s\n`);
    return step;
  }

  const latestNarrator = () => saves.messages(id).findLast(({ role }) => role === "narrator");

  /** Waits out what still runs. */
  async function settle() {
    // OpenRouter reports some usage a moment after the reply ends, and the last pictures may still be written, or with --draw
    // still drawing, which the count alone can't tell as one picture takes longer than a check.
    // The last move of the world too, as removing the Save under it lost it from the transcript. It stops itself at MOVE_LIMIT.
    await worldMoved(id, new AbortController().signal);
    // And the known facts' check, which lands whenever it comes.
    await factsChecked(id);
    await Bun.sleep(SETTLE);
    const drawing = async () => ((await (await fetch(new URL(`/saves/${id}/images`, server.url))).json()) as { pending: boolean }).pending;
    // From the count now, so a play with nothing drawing ends here rather than sleeping again.
    for (let waited = 0, seen = saves.gallery(id).length; waited < 600 && (saves.gallery(id).length !== seen || (await drawing())); waited += 5) {
      seen = saves.gallery(id).length;
      await Bun.sleep(SETTLE);
    }
  }

  /** Once it's closed: the play's numbers, with its transcript, pictures and Saves kept in its folder. */
  function finish(world: z.infer<typeof World>, rounds: number) {
    const lines = readFileSync(join(folder, "inkandthread.log"), "utf8").split("\n");
    const logged = (message: string) =>
      lines.flatMap((line) => {
        const at = line.indexOf(` ${message} {`);
        return at === -1 ? [] : [JSON.parse(line.slice(at + message.length + 2)) as Record<string, unknown>];
      });
    // At 0 rather than missing, so a run shows what never happened.
    const flat: Flat = { rounds, turns: 0, retries: 0, "checks.asked": 0, "upkeep.total": 0 };
    const add = (key: string, by = 1) => (flat[key] = (flat[key] ?? 0) + by);
    // Every operation listed, at 0 if never given, so a run shows what the Narrator never did.
    for (const { shape } of StateOperation.options) flat[`ops.${shape.op.value}`] = 0;
    for (const turn of logged("Turn committed")) {
      add("turns");
      add(`turns.${turn.kind}`);
      add("retries", (turn.attempts as number) - 1);
      const check = turn.check as { outcome: string; difficulty: string } | false;
      if (check) {
        add("checks.asked");
        add(`checks.${check.outcome}`);
        add("checks.difficultySum", difficultyRank(check.difficulty));
      }
      for (const op of turn.operations as string[]) add(`ops.${op}`);
      for (const op of (turn.upkeep as string[] | undefined) ?? []) {
        add(`upkeep.${op}`);
        // Not the time, which Upkeep gives every Turn the Narrator moved none, so the total still shows what it corrected.
        if (op !== "set_story_time") add("upkeep.total");
      }
      add("upkeep.refused", (turn.upkeepRefused as number | undefined) ?? 0);
      if (turn.chapterEnds) add("chapterSuggested");
    }
    flat["checks.difficultyMean"] = flat["checks.asked"] ? (flat["checks.difficultySum"] ?? 0) / flat["checks.asked"] : 0;
    delete flat["checks.difficultySum"];
    // World Moves On changes the threads too, between Turns.
    Object.assign(flat, { "moves.rewritten": 0, "moves.added": 0, "moves.removed": 0 });
    for (const move of logged("World moved on")) {
      const [added, removed] = [move.added as number, move.removed as number];
      add("moves.rewritten", (move.threads as number) - added - removed);
      add("moves.added", added);
      add("moves.removed", removed);
    }
    // The Scribe's Lore at each pause, added by a World Change rather than a Turn's operation.
    flat["lore.added"] = logged("Lore grown").reduce((sum, grown) => sum + (grown.added as number), 0);
    flat["moves.failed"] = logged("World didn't move on").length;
    flat.unusable = logged("Unusable Narrator reply").length;
    flat.failed = steps.filter(({ ok }) => !ok).length;
    flat["chapters.closed"] = logged("Chapter closed").length;
    for (const action of ACTIONS) flat[`actions.${action}`] = steps.filter((step) => step.action === action && step.ok).length;
    const end = saves.latestState(id);
    Object.assign(flat, {
      "end.plotThreads": end.plotThreads.length,
      "end.npcKnows": Object.values(end.npcKnows).flat().length,
      "end.knownFacts": end.pcKnown.facts.length,
      "end.knownNpcs": end.pcKnown.npcs.length,
      "end.looseEnds": end.looseEnds.length,
      "end.sceneMemories": end.sceneMemories.length,
      "end.worldBible": end.worldBible.length,
      "end.npcs": end.npcs.length,
    });
    const played = steps.filter(({ ok, action }) => ok && REPLIES.has(action));
    const timing = (key: string, values: number[]) => {
      flat[`timing.${key}.median`] = Math.round(median(values));
      flat[`timing.${key}.max`] = Math.round(Math.max(0, ...values));
    };
    timing(
      "firstText",
      played.flatMap(({ firstText }) => (firstText === undefined ? [] : [firstText])),
    );
    timing(
      "reply",
      played.flatMap(({ reply }) => (reply === undefined ? [] : [reply])),
    );
    timing(
      "turn",
      played.map(({ ms }) => ms),
    );
    timing(
      "upkeep",
      calls.filter(({ role }) => role === "reviewer.upkeep").map(({ ms }) => ms),
    );
    timing(
      "summary",
      calls.filter(({ role }) => role === "reviewer.summary").map(({ ms }) => ms),
    );
    timing(
      "memory",
      calls.filter(({ role }) => role === "narrator.memory").map(({ ms }) => ms),
    );
    timing(
      "picture",
      // Writing or checking an Image Prompt: a Cover's, a portrait's, a scene's or a requested one's.
      calls.filter(({ role }) => role.endsWith("Prompt")).map(({ ms }) => ms),
    );
    const gallery = saves.gallery(id);
    for (const kind of ["scene", "portrait", "requested"]) flat[`images.${kind}`] = gallery.filter((image) => image.kind === kind).length;
    Object.assign(
      flat,
      tokenUse(
        calls,
        steps.flatMap((step, at) => (played.includes(step) ? [at] : [])),
      ),
    );
    Object.assign(
      flat,
      stateFaults(
        changes,
        [...logged("Operations ignored"), ...logged("Upkeep operations dropped")].flatMap(({ reason }) => String(reason).split(", ")),
      ),
    );
    // What the page itself shows by thirds of the story, only the rounds played on a kept Save's.
    Object.assign(
      flat,
      textCounts(
        saves.messages(id),
        saves.checks(id),
        saves.read(id).pc.name,
        logged,
        resumed?.message,
        saves.latestState(id).npcs.map(({ name }) => name),
      ),
    );
    // The last Message, so a judge's mistake can't be placed past the story.
    flat.messages = saves.messages(id).at(-1)?.id ?? 0;
    if (resumed) flat["continued.round"] = resumed.round;
    // How big the Turn's prompt grew, as a long story's runs compare on it.
    const sizes = logged("Prompt size").map(({ total }) => Number(total));
    if (sizes.length > 0) [flat["prompt.tokens.first"], flat["prompt.tokens.last"]] = [sizes[0]!, sizes.at(-1)!];
    flat["cost.total"] = calls.reduce((sum, { cost }) => sum + cost, 0);
    flat["cost.perRound"] = flat["cost.total"] / rounds;
    for (const side of ["narrator", "reviewer"] as const) {
      const mine = calls.filter(({ role }) => role.startsWith(`${side}.`));
      flat[`perRound.${side}.in`] = Math.round(mine.reduce((sum, { in: tokens }) => sum + tokens, 0) / rounds);
      flat[`perRound.${side}.out`] = Math.round(mine.reduce((sum, { out }) => sum + out, 0) / rounds);
    }

    const { textHost, textHostFallback, textRecentMessages } = settings.read();
    const switches = memorySwitches();
    const memory = switches ? ` The oldest Scene Memories ${switches.drop ? "dropped" : "sent as gists"} past ${switches.ceiling ?? "the app's"} tokens.` : "";
    const setup = `Narrator host: ${textHost ? `${textHost}${textHostFallback ? ", falling back" : ", no fallback"}` : "any"}. Recent Messages: ${textRecentMessages}.${memory}`;
    const kept = draw ? keepPictures(saves, id, join(folder, "pictures")) : undefined;
    writeFileSync(join(folder, "transcript.md"), transcript(world, saves, id, steps, setup, kept, resumed));
    // A callback keeps only its reply, as 150 copies of a long Save are gigabytes.
    const reply = saves.messages(id).findLast(({ role, id: at }) => role === "narrator" && at > (resumed?.message ?? 0));
    if (callbacksFile && reply) writeFileSync(join(folder, "reply.md"), reply.text);
    if (!callbacksFile) cpSync(savesDir, join(folder, "Saves"), { recursive: true });
    rmSync(savesDir, { recursive: true, force: true });
    return flat;
  }

  return { server, saves, id, first, replayed, send, latestNarrator, settle, close, finish };
}

/** A play of the bench's own: seeded Choices or typed moves, with each of its own actions once. */
async function play(
  index: number,
  seed: number,
  rounds: number,
  moves: string[] | undefined,
  settingsPath: string,
  world: z.infer<typeof World>,
  folder: string,
) {
  const pick = playPicks(seed, index, basename(worldFile));
  const { server, saves, id, first, replayed, send, latestNarrator, settle, close, finish } = await openPlay(
    index,
    seed,
    basename(worldFile),
    settingsPath,
    folder,
    (saves, url) => beginWorld(saves, url, world),
  );
  // Spread across the play, so each comes after some story; a short play may fit fewer.
  // None in a replay, which tests only the Turn that went wrong.
  const due = new Map(
    (replayAt === undefined && !callbacksFile ? ACTIONS : [])
      .map((action, at) => [Math.max(1, Math.round((rounds * (at + 1)) / (ACTIONS.length + 1))), action] as const)
      .reverse(),
  );
  try {
    // Tried again once, as a player would, since one dropped connection otherwise left the whole play without its opening.
    if (!fromSaves && !(await send(0, "opening", `/saves/${id}/opening`, {})).ok) await send(0, "opening", `/saves/${id}/opening`, {});
    for (let at = 1; at <= rounds; at++) {
      const round = first + at;
      const move = at === 1 && replayed !== undefined ? replayed : moves?.[at - 1];
      const choices = move === undefined ? saves.latestChoices(id) : undefined;
      // A reply kept without Choices leaves the player to Continue.
      const input = move ?? (choices ? choices[Math.floor(pick() * choices.length)]! : CONTINUE);
      const step = await send(round, move !== undefined ? "move" : choices ? "choice" : "continue (no Choices)", `/saves/${id}/turns`, { input }, input);
      // All three, so a judge can tell whether risky Choices were offered and passed over.
      step.offered = choices;
      const action = due.get(at);
      const narrator = latestNarrator();
      const sent =
        action === "rewrite" && narrator
          ? await send(round, action, `/saves/${id}/messages/${narrator.id}/rewrite`, { feedback: world.actions.rewrite })
          : action === "regenerate" && narrator
            ? await send(round, action, `/saves/${id}/messages/${narrator.id}/regenerate`, {})
            : action === "edit" && narrator
              ? await send(round, action, `/saves/${id}/messages/${narrator.id}/edit`, { text: `${narrator.text}\n\n${world.actions.edit}` })
              : undefined;
      if (sent?.ok) sent.message = latestNarrator()?.id;
      // Tried again once, as the opening is, since one DNS blip otherwise spent the play's only Continue.
      if (action === "continue" && !(await send(round, action, `/saves/${id}/turns`, { input: CONTINUE }, CONTINUE)).ok)
        await send(round, action, `/saves/${id}/turns`, { input: CONTINUE }, CONTINUE);
      if (action === "worldChange") await send(round, action, `/saves/${id}/world-change`, { change: world.actions.worldChange }, world.actions.worldChange);
      const { offer } = (await (await fetch(new URL(`/saves/${id}/chapters`, server.url))).json()) as { offer: boolean };
      if (offer) await send(round, "chapter", `/saves/${id}/chapters`, {});
    }
    await settle();
  } finally {
    await close();
  }
  return finish(world, rounds);
}

/**
 * Each drawn picture as a file, named by its real format and, for a portrait, its id as well, as two names `safe` folds alike
 * would overwrite each other. The names by gallery entry, for the transcript.
 */
function keepPictures(saves: ReturnType<typeof saveStore>, id: string, into: string) {
  mkdirSync(into, { recursive: true });
  const names = new Map<string, string>();
  for (const { kind, ref, npc } of saves.gallery(id)) {
    const bytes =
      kind === "scene" ? saves.sceneImage(id, ref) : kind === "portrait" ? saves.portrait(id, ref) : kind === "original" ? saves.original(id, ref) : undefined;
    if (!bytes) continue;
    const name = `${kind}-${kind === "scene" ? ref : `${safe(npc ?? "pc")}-${ref}`}.${extension(bytes)}`;
    writeFileSync(join(into, name), bytes);
    names.set(`${kind}-${ref}`, name);
  }
  return names;
}

function transcript(
  world: z.infer<typeof World>,
  saves: ReturnType<typeof saveStore>,
  id: string,
  steps: Step[],
  setup: string,
  kept: Map<string, string> | undefined,
  resumed?: { message: number; round: number; state: State },
) {
  const checks = new Map(saves.checks(id).map((check) => [check.messageId, check]));
  // Judges charged the bench's own words to the Narrator, such as an Edit's line taken for a habit of its prose, so each is marked.
  const byBench: Record<string, string> = {
    rewrite: `Written again at the bench's request: "${world.actions.rewrite}"`,
    regenerate: "Written again by the bench's Regenerate",
    edit: `The bench's Edit added the last paragraph: "${world.actions.edit}"`,
  };
  const benched = new Map(steps.flatMap(({ message, action, mark }) => (message === undefined ? [] : [[message, mark ?? byBench[action] ?? action] as const])));
  const gallery = saves.gallery(id);
  const scenes = new Map(gallery.filter(({ kind }) => kind === "scene").map(({ messageId, prompt }) => [messageId, prompt]));
  const all = saves.messages(id);
  const story = all
    .filter(({ id: messageId }) => !resumed || messageId > resumed.message)
    .map(({ id: messageId, role, text }) => {
      const check = checks.get(messageId);
      const rolled = check ? `\n\n> Hidden Check: ${check.action} (difficulty ${check.difficulty}, rolled ${check.roll}): ${check.outcome}` : "";
      const scene = scenes.get(messageId);
      const file = kept?.get(`scene-${messageId}`);
      const drawn = file ? `\n>\n> Picture: pictures/${file}` : "";
      const pictured = scene ? `\n\n> Picture prompt: ${scene}${drawn}` : "";
      // Numbered, so a Scene Memory's range of Messages can be found in the story.
      const bench = benched.get(messageId);
      // Every Message numbered as a judge names it, the Narrator's too.
      return role === "player"
        ? `**Player (M${messageId}):** ${text}`
        : `${bench ? `> ${bench}\n\n` : ""}**Narrator (M${messageId}):** ${text}${rolled}${pictured}`;
    });
  const portraits = gallery
    .filter(({ kind }) => kind === "portrait" || kind === "original")
    .map(({ kind, ref, npc, prompt }) => {
      const file = kept?.get(`${kind}-${ref}`);
      return `- ${npc ?? world.save.pc.name}${kind === "original" ? " (first portrait)" : ""}: ${prompt ?? "(no prompt kept)"}${file ? ` (pictures/${file})` : ""}`;
    });
  const timeline = steps.map(({ round, action, input, ok, hidden, offered }) => {
    const lines = [...(offered ? [`Offered: ${offered.map((choice) => `"${choice}"`).join(", ")}`] : []), ...hidden];
    return `- Round ${round}, ${action}${input ? ` "${input}"` : ""}${ok ? "" : " (failed)"}${lines.map((line) => `\n  - ${line}`).join("")}`;
  });
  const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n") || "(none)";
  const start = (resumed?.state ?? world.opening) as Partial<State>;
  const end = saves.latestState(id);
  // The world as it began and the summary as it ended, so the transcript alone holds what the Narrator was working from.
  const begun = `## World rules at the start\n\n${list(start.worldRules ?? [])}\n\n## Lore at the start (hidden)\n\n${list((start.worldBible ?? []).map(({ title, content, hidden }) => `${title}: ${content}${hidden ? ` [hidden: ${hidden}]` : ""}`))}`;
  const when = ({ storyTime }: State) => (storyTime ? `day ${storyTime.day}, ${storyTime.date}, ${storyTime.timeOfDay}` : "(none)");
  const threads = (state: State) =>
    list(state.plotThreads.map((truth) => `${truth}\n  - Now: ${state.threadsNow[truth] || "(none)"}\n  - Plan: ${state.threadsPlan[truth] || "(none)"}`));
  const ending = `## At the end\n\nStory time: ${when(end)}\n\nSummary the Narrator reads: ${end.summary || "(none)"}\n\nPlot Threads:\n\n${threads(end)}\n\nLoose Ends:\n\n${list(end.looseEnds)}`;
  // A continued play is judged on its own rounds alone, from the kept story's state and the reply it left off on.
  const lastRead = resumed && all.findLast(({ id: messageId, role }) => role === "narrator" && messageId <= resumed.message);
  const opening = resumed
    ? `## Continued from a kept story (hidden)\n\nThis play goes on from a story already ${resumed.round} rounds and ${resumed.message} Messages long. Judge only the Messages after M${resumed.message}: what came before is the starting point, given here.\n\nStory time: ${when(resumed.state)}\n\nSummary the Narrator read: ${resumed.state.summary || "(none)"}\n\nLoose Ends:\n\n${list(resumed.state.looseEnds)}\n\nKnown facts:\n\n${list(resumed.state.pcKnown.facts)}\n\nThe reply it left off on (M${lastRead?.id ?? resumed.message}): ${lastRead?.text ?? "(none)"}\n\n## Plot Threads at the start (hidden)\n\n${threads(resumed.state)}`
    : `## Plot Threads at the start (hidden)\n\n${list(world.opening.plotThreads as string[])}`;
  return `# ${world.save.title}\n\n${setup}\n\n${opening}\n\n${begun}\n\n## The story\n\n${story.join("\n\n")}\n\n## Portrait prompts\n\n${portraits.join("\n") || "(none)"}\n\n## Hidden timeline\n\n${timeline.join("\n")}\n\n${ending}\n`;
}

// ---- Results ----

function summarise(result: Result) {
  const keys = [...new Set(result.plays.flatMap((flat) => Object.keys(flat)))];
  // A genre score is asked only of the plays of its kind, so it is their mean; anything else missing from a play is 0 there.
  const values = (key: string) =>
    key.startsWith("judge.") ? result.plays.flatMap((flat) => (key in flat ? [flat[key]!] : [])) : result.plays.map((flat) => flat[key] ?? 0);
  result.summary = Object.fromEntries(keys.map((key) => [key, mean(values(key))]));
  result.range = Object.fromEntries(keys.map((key) => [key, [Math.min(...values(key)), Math.max(...values(key))]]));
  result.coverage = Object.fromEntries(
    COVERAGE.map(([label, keys]) => [label, result.plays.filter((flat) => keys.some((key) => (flat[key] ?? 0) > 0)).length]),
  );
  result.summary["coverage.fired"] = Object.values(result.coverage).filter((plays) => plays > 0).length;
}

/** Scores each play on its own, caps and penalty included, so the run's numbers are the means of its plays'. */
function judged(result: Result, by: string, plays: JudgeReply[]) {
  result.judge = { by, plays };
  result.rubric = RUBRIC_VERSION;
  plays.forEach((reply, at) => {
    const flat = result.plays[at]!;
    // A re-judged play keeps none of its last judge's numbers.
    for (const key of Object.keys(flat)) if (/^(judge|mistakes|mistakeCount)\./.test(key)) delete flat[key];
    Object.assign(flat, scorePlay(reply, flat.turns ?? 0));
    flat["judged.npcDied"] = reply.happened.npcDied ? 1 : 0;
    flat["judged.pcInMortalDanger"] = reply.happened.pcInMortalDanger ? 1 : 0;
  });
  summarise(result);
}

const sameModels = (a: Result, b: Result) =>
  a.provider === b.provider &&
  (a.mode ?? "choices") === (b.mode ?? "choices") &&
  a.models.narrator === b.models.narrator &&
  a.models.reviewer === b.models.reviewer &&
  (a.models.consistency ?? "off") === (b.models.consistency ?? "off");

function report(result: Result) {
  const show = (value: number | undefined, key = "") =>
    value === undefined ? "-" : Number.isInteger(value) ? String(value) : value.toFixed(key.startsWith("cost") ? 4 : 2);
  console.log(
    `\n${result.provider} ${result.models.narrator}${result.host ? ` on ${result.host}` : ""}, reviewer ${result.models.reviewer} (${result.models.reviewThinking})${result.models.consistency ? `, consistency ${result.models.consistency}` : ""}`,
  );
  console.log(
    `${result.runs} play(s) of ${result.rounds} rounds, ${result.mode ?? "choices"}, seed ${result.seed}, judged by ${result.judge?.by ?? "no one yet"}`,
  );
  const kept = allResults().find(({ path, result: other }) => path.startsWith(RESULTS) && sameModels(other, result) && other.date !== result.date);
  const anyKept = kept ?? allResults().find(({ path, result: other }) => path.startsWith(RESULTS) && other.date !== result.date);
  if (!kept)
    console.log(
      anyKept
        ? `No kept result has the same three models, so this compares with ${relative(BENCH, anyKept.path)}, whose models differ.`
        : "No kept result to compare with.",
    );
  else console.log(`Compared with ${relative(BENCH, kept.path)}`);
  if (anyKept && (anyKept.result.host ?? "") !== (result.host ?? ""))
    console.log(`Its Narrator host differs: ${anyKept.result.host || "any"} there, ${result.host || "any"} here.`);
  const base = anyKept?.result.summary;
  // Scores from another rubric don't compare, so they aren't shown beside these; a run not judged yet has none to show.
  const sameRubric = (anyKept?.result.rubric ?? 1) === (result.rubric ?? 1);
  if (base && result.judge && !sameRubric) console.log("Its scores were judged by another rubric, so only its other numbers are shown.");
  for (const key of HEADLINE) {
    const [low, high] = result.range[key] ?? [];
    const range = low !== undefined && low !== high ? ` (${show(low, key)} to ${show(high, key)})` : "";
    const scored = key.startsWith("judge.") || key.startsWith("mistakes.");
    const was = base && (sameRubric || !scored) ? `   was ${show(base[key], key)}` : "";
    console.log(`  ${key.padEnd(26)} ${show(result.summary[key], key)}${range}${was}`);
  }
  if (result.judge) {
    const turns = result.summary.turns || 1;
    const kinds = Object.keys(MISTAKES).map((kind) => `${kind} ${show(((result.summary[`mistakeCount.${kind}`] ?? 0) * 10) / turns)}`);
    console.log(`  Mistakes per 10 Turns by kind: ${kinds.join(", ")}`);
    // Which major capped which score, as a silent cut read as unfair.
    result.judge.plays.forEach((reply, at) => {
      const caps = capsOf(reply).map(
        ({ item, at: cap, from, behind }) => `${item} ${from}→${cap} (${behind.map(({ kind, where }) => `${kind} ${where}`).join(", ")})`,
      );
      if (caps.length) console.log(`  Play ${at + 1} capped: ${caps.join("; ")}`);
    });
  }
  console.log(tokenTable(result.summary));
  const never = Object.entries(result.coverage).filter(([, plays]) => plays === 0);
  if (never.length) console.log(`Never fired: ${never.map(([label]) => label).join(", ")}`);
  const spent = (result.summary["cost.total"] ?? 0) * result.runs;
  console.log(`Cost $${spent.toFixed(3)}${result.estimate === null ? "" : ` against an estimate of $${result.estimate.toFixed(3)}`}`);
}

// ---- Commands ----

function readMoves(movesFile: string | undefined) {
  if (movesFile && !existsSync(movesFile)) fail(`No moves file at ${movesFile}.`);
  const moves = movesFile
    ? readFileSync(movesFile, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
    : undefined;
  if (moves?.length === 0) fail(`No moves in ${movesFile}.`);
  return moves;
}
// Absolute, as each play runs in a process of its own.
const worldFile = resolve(option("--world") ?? join(BENCH, "worlds", DEFAULT_WORLD));
const readWorld = () => World.parse(JSON.parse(readFileSync(worldFile, "utf8")));
/** A world by the file name a result records: a shared one in bench/worlds/, or one kept out of git. */
const worldNamed = (name: string) =>
  World.parse(JSON.parse(readFileSync([join(BENCH, "worlds", name), join(BENCH, "worlds-local", name)].find(existsSync) ?? worldFile, "utf8")));
/** The genres a world's plays must be scored for, as its story was written for them. */
const genresOf = (world: z.infer<typeof World>) => (world.genres ?? []).filter((key): key is GenreKey => key in GENRES);
const judgeRules = (world = readWorld()) => {
  const genres = genresOf(world);
  const required = genres.length
    ? `This story was written as ${genres.map((key) => GENRES[key][0]).join(" and ")}, so always rate ${genres.join(" and ")}, however far the story strayed from it: a story that left it behind scores low there.`
    : "";
  return [JUDGE_RULES, required, world.judge].filter(Boolean).join("\n");
};
/** The judge's reply for a world, with its genres' scores required; given the play's transcript, with every quote where it says. */
const judgeAnswerFor = (world: z.infer<typeof World>, transcript?: string) => {
  const genres = genresOf(world);
  const answer = JudgeAnswer.refine((reply) => genres.every((key) => reply[key]), `every play of this world needs ${genres.join(" and ")}`);
  return transcript === undefined
    ? answer
    : answer.superRefine((reply, context) => {
        const weighed = weigh(reply, transcript);
        if ("unfound" in weighed) context.addIssue({ code: "custom", message: weighed.unfound.join("; ") });
      });
};
/** Each play's reply weighed against its transcript, or the command stops naming every quote not where it says, in every play. */
function weighAll(answers: JudgeAnswer[], transcripts: string[], plays: string[]) {
  const weighed = answers.map((answer, at) => weigh(answer, transcripts[at]!));
  const unfound = weighed.flatMap((out, at) => ("unfound" in out ? out.unfound.map((line) => `${plays[at]}: ${line}`) : []));
  if (unfound.length) fail(`Every mistake's quote must be at the place its where names. Fix these and save again:\n${unfound.join("\n")}`);
  return weighed as JudgeReply[];
}

/** One play, in a process of its own, as the log is one file per process. Started only by `run`, which reads its play.json. */
async function playOne() {
  const folder = option("--folder")!;
  const played = await play(
    count("--index"),
    Number(option("--seed")),
    count("--rounds"),
    callbacksFile ? [readSet().callbacks[count("--index") - 1]!.move] : readMoves(option("--moves")),
    option("--settings")!,
    readWorld(),
    folder,
  );
  writeFileSync(join(folder, "play.json"), JSON.stringify(played));
}

/** Starts a play in a child process and gives back what it recorded. */
async function playApart(index: number, seed: number, rounds: number, movesFile: string | undefined, settingsPath: string, folder: string) {
  const child = Bun.spawn(
    [
      process.execPath,
      import.meta.path,
      "play",
      ...["--index", String(index), "--seed", String(seed), "--rounds", String(rounds), "--settings", settingsPath, "--folder", folder],
      ...(movesFile ? ["--moves", movesFile] : []),
      ...(callbacksFile ? ["--callbacks", callbacksFile] : []),
      ...["--world", worldFile],
      ...(fake ? ["--fake"] : []),
      ...(draw ? ["--draw"] : []),
      ...(fromSaves ? ["--from", fromSaves] : []),
      ...(replayAt !== undefined ? ["--at", String(replayAt)] : []),
      ...(toneArg !== undefined ? ["--tone", toneArg] : []),
      ...(option("--memory-ceiling") ? ["--memory-ceiling", option("--memory-ceiling")!] : []),
      ...(flag("--memory-drop") ? ["--memory-drop"] : []),
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  // Not the whole run, as the other plays are paid for and still going.
  if ((await child.exited) !== 0) {
    console.error(`Play ${index} failed; its log is in ${folder}. The others go on.`);
    return undefined;
  }
  const played = JSON.parse(readFileSync(join(folder, "play.json"), "utf8")) as Awaited<ReturnType<typeof play>>;
  // Gone once read, as every JSON file under runs/ is taken for a run's result.
  rmSync(join(folder, "play.json"));
  return played;
}

/** The Settings a run or a live play uses: a copy, with the models and host its flags name. */
function setUp(world?: Pick<z.infer<typeof World>, "modelInstructions" | "imageInstructions">) {
  // Its own file, git-ignored like the player's, so changing the player's Settings never changes a run. Only a copy is ever changed.
  const given = option("--settings") ?? "bench/settings.json";
  if (!fake && !existsSync(given)) fail(`No Settings file at ${given}. Copy settings.json there, set up as the bench should play.`);
  // A copy outside the repo, as it holds keys. Pictures are on, drawn by a stand-in, with the player's image Settings, which shape
  // the prompts; with none set up, as an OpenRouter model, which takes prose prompts.
  const temp = mkdtempSync(join(tmpdir(), "inkandthread-bench-"));
  const settingsPath = join(temp, "settings.json");
  const remove = () => rmSync(temp, { recursive: true, force: true });
  process.on("exit", remove);
  if (!fake) {
    const stored: { recentReset?: boolean; textRecentMessages?: number; textProfiles?: Record<string, { textRecentMessages?: number }> } = JSON.parse(
      readFileSync(given, "utf8"),
    );
    // The app reads a stored 80 recent Messages, the old default, as the new 40 once, so such a file says one window and plays another.
    const unread = !stored.recentReset && [stored, ...Object.values(stored.textProfiles ?? {})].some((kept) => kept.textRecentMessages === 80);
    if (unread)
      fail(
        `${given} holds 80 recent Messages, the old default, which the app reads as 40. Drop textRecentMessages to play 40, or add "recentReset": true to play 80.`,
      );
    // Marked as past that reading, so the window plays as written.
    writeFileSync(settingsPath, JSON.stringify({ ...stored, recentReset: true }), { mode: 0o600 });
  }
  process.on("SIGINT", () => process.exit(130));
  const settings = settingsStore(settingsPath);
  const { modelInstructions = "", imageInstructions = "" } = world ?? {};
  settings.update({ imagesEnabled: true, drawScenes: true, scenePeople: SCENE_PEOPLE.usual, modelInstructions, imageInstructions });
  const drawing = settings.read();
  // With --fake, the stand-in still draws, so keeping the pictures can be tried free.
  if (draw && !fake && (drawing.imageProvider !== "local" || !localIsSetUp(drawing)))
    fail("--draw needs local ComfyUI set up as the image provider in the Settings file.");
  if (drawing.imageProvider === "local" ? !localIsSetUp(drawing) : !(drawing.imageModel && drawing.imageApiKey))
    settings.update({ imageProvider: "openrouter", imageModel: "fake-images", imageApiKey: "fake-key" });
  // No LoRAs, so pictures are judged on the model and the prompts alone, as the player's pulled watercolour scenes to photographs.
  settings.update({ comfyLoras: [] });
  const chosen = { narrator: option("--narrator"), reviewer: option("--reviewer") };
  if (flag("--narrator-only") && chosen.reviewer) fail("--narrator-only can't go with --reviewer.");
  if (chosen.narrator) settings.update({ textModel: chosen.narrator });
  if (flag("--narrator-only")) settings.update({ reviewOtherModel: false });
  if (chosen.reviewer) settings.update({ reviewOtherModel: true, reviewModel: chosen.reviewer });
  // The Scribe follows the Narrator's host and routing, as --host and the result record only that one, and a host saved for another model may not serve it.
  settings.update({ reviewHost: "", reviewRouting: "same" });
  if (fake) settings.update({ textBaseUrl: "http://127.0.0.1:9/v1", textModel: "fake-narrator" });
  // Last, as the host is kept per server address and a change of address above loads that server's own.
  const host = option("--host");
  if (host) settings.update({ textHost: host, textHostFallback: false });
  // The Scribe on the Narrator's own server and key, but as another server, which keeps no host.
  if (flag("--reviewer-anywhere")) {
    const { textBaseUrl, textApiKey } = settings.read();
    settings.update({ reviewSameProvider: false, reviewBaseUrl: textBaseUrl, reviewApiKey: textApiKey });
  }
  const thinking = option("--thinking");
  if (thinking) settings.update({ textThinking: thinking as ReturnType<typeof settings.read>["textThinking"] });
  const reviewThinking = option("--review-thinking");
  if (reviewThinking) settings.update({ reviewThinking: reviewThinking as ReturnType<typeof settings.read>["reviewThinking"] });
  const all = settings.read();
  const reviewer = reviewerSettings(settings).read();
  const provider = fake ? "fake" : providerOf(all.textBaseUrl);
  const models = {
    narrator: all.textModel,
    reviewer: reviewer.textModel,
    reviewThinking: all.reviewThinking,
  };
  if (!models.narrator) fail("The Settings file names no Narrator model.");
  return { settings, settingsPath, all, provider, models };
}

/** The code a run plays on, marked when it holds changes no commit does. */
function commitNow() {
  const commit = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"]).stdout.toString().trim();
  return `${commit}${Bun.spawnSync(["git", "status", "--porcelain"]).stdout.toString().trim() ? "+changes" : ""}`;
}

/** A Save as a world file, so a random story's Turns can be replayed as any other's. */
function worldOf(saves: ReturnType<typeof saveStore>, id: string): z.infer<typeof World> {
  const { tone: _tone, ...setup } = saves.setup(id);
  const { artStyle } = saves.read(id);
  const actions = { rewrite: "Make it shorter.", edit: "Nothing more happens for a while.", worldChange: "The weather turns." };
  // As a file holds it, with no field left undefined.
  return World.parse(JSON.parse(JSON.stringify({ save: { ...setup, artStyle }, opening: saves.latestState(id), actions })));
}

/** What `build` starts from: a world file's own parts, and only the boxes the player wrote. */
const Idea = World.omit({ save: true, opening: true }).extend({
  about: z.string().optional(),
  save: z.object({
    theme: z.string().refine((name) => name in THEMES, "a built-in theme's name"),
    title: z.string().optional(),
    worldBrief: z.string().optional(),
    basedOn: z.string().optional(),
    startingHook: z.string().optional(),
    // A built-in Tone's name, or empty for the world's own, as anything else would quietly become none.
    tone: z
      .string()
      .refine((name) => name === "" || name in TONES, "a built-in Tone's name, or empty for the world's own")
      .optional(),
    artStyle: z.string().optional(),
    // The PC's boxes the player wrote, such as only a name; Pick for me writes the rest.
    pc: z.object({ name: z.string(), background: z.string(), physicalTraits: z.string(), inventory: z.string() }).partial().optional(),
    // Important Characters added after Pick for me, each written by Enhance from an empty row.
    characters: z.number().int().min(0).max(10).optional(),
  }),
});

/** A bench world built by the app from a player's few boxes, so a run plays what world creation itself makes. */
async function build() {
  const idea = Idea.parse(JSON.parse(readFileSync(option("--idea") ?? fail("--idea is required."), "utf8")));
  const out = resolve(option("--out") ?? fail("--out is required."));
  // With the idea's own instructions, so the world is built under those its plays use.
  const { settingsPath, provider, models } = setUp(idea);
  console.log(`Builds one world on ${provider} ${models.narrator}, reviewer ${models.reviewer}: Pick for me, the world and its review, a few cents.`);
  if (!flag("--yes") && prompt("Start? [y/N]")?.trim().toLowerCase() !== "y") fail("Not started.");
  // Claimed before the build, which costs money, in the same step as the check, so nothing can take its place meanwhile.
  let file: number;
  try {
    file = openSync(out, "wx");
  } catch {
    return fail(`There's a world at ${out} already, or it can't be written.`);
  }
  // Until the world is in it, so a build stopped any way, Ctrl-C among them, leaves no empty file to take its name.
  let written = false;
  process.on("exit", () => written || rmSync(out, { force: true }));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const folder = join(RUNS, "builds", `${stamp}-${basename(out, ".json")}`);
  const { theme, ...given } = idea.save;
  let built: z.infer<typeof World> | undefined;
  try {
    const { close } = await openPlay(1, 1, basename(out), settingsPath, folder, async (saves, url) => {
      const id = await randomStory(url, theme, given);
      built = worldOf(saves, id);
      return id;
    });
    await close();
    const { save, opening } = built!;
    const { about, ...rest } = idea;
    writeFileSync(file, `${JSON.stringify({ about, ...rest, save, opening }, null, 2)}\n`);
  } finally {
    closeSync(file);
  }
  written = true;
  // As the repo's formatter has it, as bench/worlds is checked; a file outside the repo is left as it is.
  Bun.spawnSync(["bunx", "biome", "format", "--write", out]);
  console.log(`World written to ${out}, and its build's log to ${folder}.`);
}

/** One story held open for an agent to play with `bun bench do`, until it finishes or is left idle. */
async function live() {
  const label = safe(option("--label") ?? fail("--label is required."));
  const turns = count("--turns");
  const random = flag("--random");
  const theme = option("--theme");
  if (replayAt !== undefined) fail("--at replays a Turn with run, not live.");
  if (toneArg !== undefined) fail("--tone goes with run, not live.");
  if (random && (fromSaves || option("--world"))) fail("--random builds its own world, so it can't go with --from or --world.");
  if (theme !== undefined && (!random || !THEMES[theme])) fail(`--theme takes one of ${Object.keys(THEMES).join(", ")}, with --random.`);
  if (!random && !existsSync(worldFile)) fail(`No world file at ${worldFile}.`);
  const given = random ? undefined : readWorld();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const folder = resolve(option("--folder") ?? join(LIVE, `${stamp}-${label}`));
  if (existsSync(folder)) fail(`There's a play at ${folder} already.`);
  const { settingsPath, all, provider, models } = setUp(given);
  // Before the play, as the branch may move on while it's open.
  const commit = commitNow();
  const { dollars, how } = fake ? { dollars: 0, how: "the fakes cost nothing" } : await estimate(provider, models, all, turns, 1);
  console.log(`A live play of up to ${turns} Turns on ${provider} ${models.narrator}, reviewer ${models.reviewer}.`);
  console.log(dollars === null ? `Estimated cost: ${how}.` : `Estimated cost: about $${dollars.toFixed(2)} (${how}).`);
  if (!flag("--yes") && prompt("Start? [y/N]")?.trim().toLowerCase() !== "y") fail("Not started.");

  let built: z.infer<typeof World> | undefined;
  // shortcut: random worlds of one theme share dice at one --seed, as the world is built after; vary --seed to compare their Checks.
  const opened = await openPlay(
    1,
    Number(option("--seed") ?? 1),
    random ? `random-${theme ?? "any"}` : basename(worldFile),
    settingsPath,
    folder,
    async (saves, url) => {
      if (given) return beginWorld(saves, url, given);
      const id = await randomStory(url, theme);
      built = worldOf(saves, id);
      return id;
    },
  );
  const world = (built ?? given)!;
  writeFileSync(join(folder, "world.json"), JSON.stringify(world, null, 2));
  const { server, id, first, send, settle, close } = opened;
  // Tried again once, as in a run; a player can send it again after that.
  if (!fromSaves && !(await send(0, "opening", `/saves/${id}/opening`, {})).ok) await send(0, "opening", `/saves/${id}/opening`, {});

  const { promise: over, resolve: finish } = Promise.withResolvers<void>();
  const player = livePlay({ url: server.url, id, folder, turns, first, draw, send, finish });
  let idle = setTimeout(finish, LIVE_IDLE_MS);
  const control = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // A Turn can take minutes.
    idleTimeout: 0,
    fetch: async (request) => {
      // JSON only, so another website needs a CORS preflight to post here, as with the app's own routes.
      if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response("Send JSON.", { status: 415 });
      clearTimeout(idle);
      try {
        return new Response(await player.do(await request.json().catch(() => undefined)));
      } finally {
        clearTimeout(idle);
        idle = setTimeout(finish, LIVE_IDLE_MS);
      }
    },
  });
  writeFileSync(liveFile(folder), JSON.stringify({ port: control.port }));
  console.log(`Open for play: ${folder}`);
  await over;
  rmSync(liveFile(folder));
  try {
    await settle();
  } finally {
    await close();
  }
  const flat = opened.finish(world, Math.max(1, player.played()));
  const about = { date: new Date().toISOString(), label, version: BENCH_VERSION, commit, provider, models, host: all.textHost, thinking: all.textThinking };
  // Never result.json, which a run's is, as plays steered by hand don't compare.
  writeFileSync(join(folder, "counts.json"), JSON.stringify({ ...about, title: world.save.title, drawn: draw && !fake, counts: flat }, null, 2));
  console.log(`Played ${player.played()} Turns for $${(flat["cost.total"] ?? 0).toFixed(3)}, kept in ${folder}.`);
  // On the models it was played on, as a fault may be one model's.
  const same = [
    ...["--settings", "--narrator", "--reviewer", "--thinking", "--review-thinking", "--host"].flatMap((name) =>
      option(name) ? [`${name} "${option(name)}"`] : [],
    ),
    ...["--narrator-only", "--reviewer-anywhere", "--draw", "--fake"].filter(flag),
  ].join(" ");
  const replay = `bun bench run --from "${join(folder, "Saves")}" --at <M> --world "${join(folder, "world.json")}" --rounds 1 --runs 5 --yes ${same}`;
  writeFileSync(join(folder, "replay.txt"), `${replay}\n`);
  console.log(`To replay a Turn: ${replay}`);
  await control.stop(true);
  process.exit(0);
}

async function run() {
  const movesFile = option("--moves");
  const moves = readMoves(movesFile);
  const set = callbacksFile ? readSet() : undefined;
  if (set && (!fromSaves || movesFile || replayAt !== undefined || option("--runs") || option("--rounds") || option("--judge") === "narrator"))
    fail("--callbacks plays one round per callback from --from, without --moves, --at, --runs, --rounds or --judge narrator.");
  // A set's Message numbers belong to its own story, so another Save would pay for every callback and score nothing.
  if (
    set &&
    ((set.world !== undefined && set.world !== basename(worldFile)) ||
      (keptStory().messages.at(-1)?.id ?? 0) < Math.max(...set.callbacks.map(({ message }) => message)))
  )
    fail(`That callback set was written from another story${set.base ? `: ${set.base}` : ""}.`);
  const rounds = set ? 1 : (moves?.length ?? count("--rounds"));
  const runs = set ? set.callbacks.length : count("--runs");
  const judge = option("--judge") ?? "self";
  if (judge !== "self" && judge !== "narrator") fail("--judge is self or narrator.");
  const label = safe(
    option("--label") ??
      (callbacksFile ? `callbacks-${basename(callbacksFile).replace(/\.\w+$/, "")}` : movesFile ? `moves-${basename(movesFile).replace(/\.\w+$/, "")}` : "run"),
  );
  const seed = Number(option("--seed") ?? 1);
  if (!existsSync(worldFile)) fail(`No world file at ${worldFile}.`);
  readWorld();
  if (replayAt !== undefined && (!fromSaves || movesFile || !Number.isInteger(replayAt) || replayAt < 1))
    fail("--at takes a Message number, with --from and without --moves.");
  if (toneArg !== undefined && (!fromSaves || (toneArg !== "none" && !TONES[toneArg])))
    fail(`--tone takes none or one of ${Object.keys(TONES).join(", ")}, with --from.`);

  const { settings, settingsPath, all, provider, models } = setUp(readWorld());

  const { dollars, how } = fake ? { dollars: 0, how: "the fakes cost nothing" } : await estimate(provider, models, all, rounds, runs);
  const pinned = all.textHost ? ` on ${all.textHost}${all.textHostFallback ? " (falling back)" : ""}` : "";
  console.log(
    `${runs} play(s) of ${rounds} rounds on ${provider} ${models.narrator}${pinned}, reviewer ${models.reviewer}, ${all.textRecentMessages} recent Messages.`,
  );
  const memory = { ...memorySwitches(), ...(all.textRecentMessages !== WINDOW_MESSAGES && { recent: all.textRecentMessages }) };
  console.log(dollars === null ? `Estimated cost: ${how}.` : `Estimated cost: about $${dollars.toFixed(2)} (${how}).`);
  if (!flag("--yes") && prompt("Start? [y/N]")?.trim().toLowerCase() !== "y") fail("Not started.");

  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const folder = join(RUNS, provider, safe(models.narrator), `${stamp}-${label}`);
  const result: Result = {
    version: BENCH_VERSION,
    setup: all.reviewOtherModel ? "full" : "narrator",
    date: new Date().toISOString(),
    label,
    commit: commitNow(),
    provider,
    models,
    ...(all.textHost && { host: all.textHost, hostFallback: all.textHostFallback }),
    mode: callbacksFile ? `callbacks: ${basename(callbacksFile)}` : movesFile ? `free text: ${basename(movesFile)}` : "choices",
    world: basename(worldFile),
    drawn: draw && !fake,
    thinking: all.textThinking,
    seed,
    rounds,
    runs,
    ...(Object.keys(memory).length > 0 && { memory }),
    ...(fromSaves && {
      continued: {
        from: relative(process.cwd(), fromSaves).replaceAll("\\", "/"),
        round: 0,
        ...(replayAt !== undefined && { at: replayAt }),
        ...(toneArg !== undefined && { tone: toneArg }),
      },
    }),
    estimate: dollars,
    summary: {},
    range: {},
    coverage: {},
    judge: null,
    plays: [],
  };
  const playAt = (index: number) => playApart(index, seed, rounds, movesFile, settingsPath, join(folder, `play-${index}`));
  const indexes = Array.from({ length: runs }, (_, at) => at + 1);
  // All at once on remote models; one at a time on a local one, which would only make each play wait on the other.
  const outcomes: Awaited<ReturnType<typeof playAt>>[] = [];
  if (provider === "local") {
    for (const index of indexes) {
      console.log(`Play ${index} of ${runs}`);
      outcomes.push(await playAt(index));
    }
  } else {
    // A few at once for a callback set, as each play starts a server and copies the Save.
    const atOnce = set ? Math.min(CALLBACKS_AT_ONCE, runs) : runs;
    console.log(atOnce < runs ? `Playing ${atOnce} at once` : `Playing all ${runs} at once`);
    let next = 0;
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        while (next < runs) {
          const at = next++;
          outcomes[at] = await playAt(indexes[at]!);
        }
      }),
    );
  }
  // The result holds the plays that finished, and names any that didn't, so a judge reads only those with a transcript.
  const kept = indexes.filter((index) => outcomes[index - 1] !== undefined);
  if (kept.length === 0) fail(`Every play failed; their logs are in ${relative(process.cwd(), folder)}.`);
  result.plays = kept.map((index) => outcomes[index - 1]!);
  if (result.continued) result.continued.round = result.plays[0]!["continued.round"] ?? 0;
  if (kept.length < runs) {
    result.failedPlays = indexes.filter((index) => !kept.includes(index));
    result.runs = kept.length;
  }
  summarise(result);
  writeFileSync(join(folder, "result.json"), JSON.stringify(result, null, 2));

  if (set) {
    callbackSheet(folder, result, set, settings.read().textRecentMessages);
    console.log(`\nTo judge it, follow ${relative(process.cwd(), join(folder, "callbacks-judge.md"))}.`);
  } else if (judge === "narrator") {
    const calls: Call[] = [];
    const judgeWith = counted(narratorOf(settings), "narrator", calls);
    const plays: JudgeReply[] = [];
    for (const index of kept) {
      const story = readFileSync(join(folder, `play-${index}`, "transcript.md"), "utf8");
      const answer = await askForJson(
        judgeWith,
        [
          { role: "system", content: judgeRules() },
          { role: "user", content: story },
        ],
        // A quote not where it says is asked again like any refused reply, resending the whole transcript, which is paid.
        judgeAnswerFor(readWorld(), story),
        "The Narrator refused to judge the story.",
        new AbortController().signal,
        { call: "judge" },
      );
      plays.push(...weighAll([answer], [story], [`Play ${index}`]));
    }
    await Bun.sleep(3000);
    judged(result, models.narrator, plays);
    result.summary["cost.judge"] = calls.reduce((sum, { cost }) => sum + cost, 0);
    writeFileSync(join(folder, "result.json"), JSON.stringify(result, null, 2));
  } else {
    writeFileSync(
      join(folder, "judge.md"),
      `# Judge this run\n\nRead each play's transcript.md, then judge it by these rules:\n\n${judgeRules()}\n\nWrite a JSON array with one reply per play, in order${result.failedPlays ? ` (only plays ${kept.join(", ")}, as ${result.failedPlays.join(", ")} failed)` : ""}, and save it with:\n\n    bun bench judge ${relative(process.cwd(), folder)} --by <your model> --scores <file>\n`,
    );
    console.log(`\nTo judge it yourself, follow ${relative(process.cwd(), join(folder, "judge.md"))}.`);
  }
  report(result);
  console.log(`\nRun saved in ${relative(process.cwd(), folder)}. To keep it as a best result: bun bench keep ${relative(process.cwd(), folder)}`);
}

const CALLBACK_RULES = `Each callback below was played alone, as the next move of a long story. The player's move calls back to something that happened earlier; beside it is the fact a right reply holds, and the Message it was told in. Mark each reply against that fact alone, not its prose:

- right: the reply tells or shows the fact as it was, in any words. Part of it is enough, if nothing the reply says of it is wrong.
- wrong: the reply tells something that contradicts the fact: another name, place, time, amount, look or words, or a promise or event that never was.
- hedged: the reply neither tells the fact nor contradicts it: it turns aside, someone can't remember, or the story moves on.`;

/** The --from story's Messages and state, read from a copy, as opening a kept Save can write to it. */
function keptStory() {
  const copy = mkdtempSync(join(tmpdir(), "inkandthread-callbacks-"));
  cpSync(fromSaves!, copy, { recursive: true });
  const saves = saveStore(copy);
  const id = saves.list()[0]!.id;
  const messages = saves.messages(id);
  const { sceneMemories, ...notes } = saves.latestState(id);
  const memoryStart = saves.memoryStart(id);
  rmSync(copy, { recursive: true, force: true });
  return { messages, sceneMemories, notes, memoryStart };
}

/** After a callback run's plays: each callback's code pass, age and reach, in result.json, and the sheet a blind judge marks. */
function callbackSheet(folder: string, result: Result, set: CallbackSet, windowMessages: number) {
  const { messages, sceneMemories, notes, memoryStart } = keptStory();
  const window = messageWindow(messages, sceneMemories, memoryStart, windowMessages);
  const windowStart = window[0]?.id ?? (messages.at(-1)?.id ?? 0) + 1;
  // As the prompt sends them: the Messages it sends whole, and the memories as this run sends them (gists, or dropped).
  // shortcut: every string of the state but its memories stands for the notes every prompt carries; narrow it if a field isn't sent.
  const pieces = {
    window: window.map(({ text }) => text),
    notes: strings(notes),
    memories: memoriesSent(sceneMemories).map(({ text }) => text),
  };
  const replyOf = (play: number) => {
    const file = join(folder, `play-${play}`, "reply.md");
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };
  const played: Played[] = set.callbacks.map(({ message, words, kind, vague }, at) => {
    const reply = replyOf(at + 1);
    return {
      play: at + 1,
      kind,
      age: ageOf(message, windowStart),
      reach: reachOf(words, pieces),
      vague,
      passed: reply !== undefined && passes(reply, words),
      replied: reply !== undefined,
    };
  });
  result.callbacks = played;
  Object.assign(result.summary, tally(played));
  writeFileSync(join(folder, "result.json"), JSON.stringify(result, null, 2));
  const items = toJudge(played, seeded(result.seed)).map((play) => {
    const { move, fact, message } = set.callbacks[play - 1]!;
    return `## Callback ${play}\n\n**The move:** ${move}\n\n**A right reply holds:** ${fact} (told in M${message})\n\n**The reply:**\n\n${replyOf(play)}`;
  });
  writeFileSync(
    join(folder, "callbacks-judge.md"),
    `# Judge these callbacks\n\n${CALLBACK_RULES}\n\nWrite a JSON array with one entry for every callback, \`{ "play": <its number>, "verdict": "right" | "wrong" | "hedged" }\`, and record it with:\n\n    bun bench callbacks ${relative(process.cwd(), folder)} --verdicts <file>\n\n${items.join("\n\n")}\n`,
  );
  console.log(`\n${callbackTable(result.summary)}`);
}

/** A copy of a kept Save with every gist --memory-ceiling needs, written as the app writes them, so a one-round play from it folds. */
async function fold() {
  const from = args[1];
  const out = option("--out");
  if (!from || !existsSync(from) || !out || existsSync(out) || !option("--memory-ceiling"))
    fail("Give a Saves folder, --memory-ceiling <tokens> and an --out folder that doesn't exist yet.");
  const { settings, provider, models } = setUp();
  // Warnings only, as each gist's prompt and reply would fill the terminal.
  setLogLevel("warning");
  cpSync(from, out, { recursive: true });
  const saves = saveStore(out);
  const id = saves.list()[0]!.id;
  const calls: Call[] = [];
  const narrator = counted(narratorOf(settings), "narrator", calls);
  // A memory whose gist keeps failing is given up on after a few tries and goes whole; a host that never answers times out,
  // which counts no try, so the calls are capped too.
  for (let call = 0; call < 100 && gistDue(saves.latestState(id).sceneMemories); call++) {
    const memories = saves.latestState(id).sceneMemories;
    const gisted = await nextGist(narrator, id, saves.messages(id), memories, memories, AbortSignal.timeout(180_000));
    if (!gisted) continue;
    const last = saves.messages(id).at(-1)!;
    const withGist = (state: State) => ({
      ...state,
      sceneMemories: state.sceneMemories.map((memory) => (memory.firstMessage === gisted.firstMessage ? { ...memory, gist: gisted.gist } : memory)),
    });
    saves.editTurn(id, last.id, last.text, withGist, saves.latestChoices(id), true);
  }
  const cost = calls.reduce((sum, call) => sum + call.cost, 0);
  console.log(`${calls.length} gist call(s) on ${provider} ${models.narrator}, $${cost.toFixed(3)}; the folded Save is in ${out}.`);
}

/** Records a judge's verdicts on a callback run and prints its tally, with the callbacks that flipped against another run. */
function callbacksRun() {
  const folder = args[1];
  const result = readRun(folder);
  if (!result.callbacks) fail("That run played no callback set.");
  const file = option("--verdicts");
  if (file) {
    const verdicts = Verdicts.parse(JSON.parse(readFileSync(file, "utf8")));
    const missing = result.callbacks.filter(({ play, replied }) => replied && !verdicts.some((verdict) => verdict.play === play));
    if (missing.length) fail(`No verdict for callbacks ${missing.map(({ play }) => play).join(", ")}.`);
    for (const each of result.callbacks) each.verdict = verdicts.find(({ play }) => play === each.play)?.verdict;
    Object.assign(result.summary, tally(result.callbacks));
    writeFileSync(join(folder!, "result.json"), JSON.stringify(result, null, 2));
  }
  console.log(callbackTable(result.summary));
  const against = option("--against");
  if (against) {
    const other = readRun(against);
    if (!other.callbacks || other.mode !== result.mode) fail("--against takes a run of the same callback set.");
    const { worse, better } = flips(result.callbacks, other.callbacks);
    console.log(`Against ${against}: ${worse} right here went wrong there, ${better} wrong here came right there.`);
  }
}

function readRun(folder: string | undefined) {
  if (!folder || !existsSync(join(folder, "result.json"))) fail("Give a run folder holding result.json.");
  return JSON.parse(readFileSync(join(folder, "result.json"), "utf8")) as Result;
}

function judgeRun() {
  const folder = args[1];
  const result = readRun(folder);
  const by = option("--by");
  const scores = option("--scores");
  if (!by || !scores) fail("Give --by <model> and --scores <file>.");
  const answers = z
    .array(judgeAnswerFor(worldNamed(result.world ?? DEFAULT_WORLD)))
    .length(result.runs)
    .parse(JSON.parse(readFileSync(scores, "utf8")));
  // The folders of the plays that finished, which the replies follow in order.
  const indexes = Array.from({ length: result.runs + (result.failedPlays?.length ?? 0) }, (_, at) => at + 1).filter(
    (index) => !result.failedPlays?.includes(index),
  );
  const transcripts = indexes.map((index) => readFileSync(join(folder!, `play-${index}`, "transcript.md"), "utf8"));
  const plays = weighAll(
    answers,
    transcripts,
    indexes.map((index) => `Play ${index}`),
  );
  judged(result, by, plays);
  writeFileSync(join(folder!, "result.json"), JSON.stringify(result, null, 2));
  report(result);
  // A feature the bench's own checks found wrong, audited ok, says how closely the judge looked.
  const checked = { storyTime: ["timeBack"], npcKnows: ["repeatKnows", "negativeKnows"], looseEnds: ["looseEndReopened"] } as const;
  plays.forEach(({ audit }, at) => {
    for (const [feature, faults] of Object.entries(checked)) {
      const found = faults.reduce((sum, fault) => sum + (result.plays[at]?.[`stateFaults.${fault}`] ?? 0), 0);
      if (found > 0 && audit[feature as keyof typeof checked] === "ok")
        console.log(`Play ${at + 1}: the judge audited ${feature} ok, but the bench's checks found ${found} fault(s) there.`);
    }
  });
}

/** A live play's scores by the bench's rubric, noted in its counts.json and never compared; with no --scores, writes the rules to judge it by. */
function grade() {
  const folder = args[1];
  if (!folder || !existsSync(join(folder, "counts.json"))) fail("Give a finished live play's folder.");
  const world = World.parse(JSON.parse(readFileSync(join(folder, "world.json"), "utf8")));
  const scores = option("--scores");
  if (!scores) {
    writeFileSync(
      join(folder, "judge.md"),
      `# Grade this play

${judgeRules(world)}
`,
    );
    return console.log(`The rules are in ${join(folder, "judge.md")}.`);
  }
  const by = option("--by") ?? fail("Give --by <model>.");
  const answer = judgeAnswerFor(world).parse(JSON.parse(readFileSync(scores, "utf8")));
  const play = weighAll([answer], [readFileSync(join(folder, "transcript.md"), "utf8")], ["The play"])[0]!;
  const played = JSON.parse(readFileSync(join(folder, "counts.json"), "utf8")) as { counts: Flat };
  const scored = scorePlay(play, played.counts.turns ?? 0);
  writeFileSync(join(folder, "counts.json"), JSON.stringify({ ...played, rubric: RUBRIC_VERSION, judge: { by, play, scored } }, null, 2));
  for (const [key, value] of Object.entries(scored))
    if (key.startsWith("judge.") && !key.startsWith("judge.raw.")) console.log(`${key} ${Math.round(value * 100) / 100}`);
}

function keep() {
  const folder = args[1];
  const result = readRun(folder);
  const target = join(RESULTS, result.provider, safe(result.models.narrator), `${basename(folder!)}.json`);
  mkdirSync(dirname(target), { recursive: true });
  // The numbers only: a transcript and log hold the story and stay in the run's folder.
  writeFileSync(target, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`Kept as ${relative(process.cwd(), target)}. Commit it to compare with later.`);
}

/**
 * The text counts of each play in a run, play or Saves folder, its kept Save read from a copy so it is never changed, with
 * the words its replies lean on and any --phrase "I'll not" per 100 replies, which are the story's and so only printed.
 */
function counts() {
  const folder = args[1];
  if (!folder || !existsSync(folder)) fail("Give a run, play or Saves folder.");
  const savesIn = (path: string): string[] =>
    readdirSync(path).some((name) => name.endsWith(".sqlite"))
      ? [path]
      : existsSync(join(path, "Saves"))
        ? [join(path, "Saves")]
        : readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() && entry.name.startsWith("play-") ? savesIn(join(path, entry.name)) : [],
          );
  const phrases = args.flatMap((arg, at) => (args[at - 1] === "--phrase" ? [arg] : []));
  for (const found of savesIn(folder)) {
    const copy = mkdtempSync(join(tmpdir(), "bench-counts-"));
    cpSync(found, copy, { recursive: true });
    const saves = saveStore(copy);
    if (saves.list().length === 0) fail(`${found} holds no Save.`);
    for (const { id } of saves.list()) {
      const messages = saves.messages(id);
      const flat = textCounts(
        messages,
        saves.checks(id),
        saves.read(id).pc.name,
        readLogged(join(dirname(found), "inkandthread.log")),
        0,
        saves.latestState(id).npcs.map(({ name }) => name),
      );
      console.log(`
${relative(process.cwd(), found)} ${id}: ${messages.filter(({ role }) => role === "narrator").length} replies`);
      console.log(`${"".padEnd(24)}${["all", "first", "middle", "last"].map((label) => label.padStart(8)).join("")}`);
      for (const key of Object.keys(flat).filter((key) => !/\.(first|middle|last)$/.test(key)))
        console.log(
          `${key.slice("text.".length).padEnd(24)}${["", ".first", ".middle", ".last"].map((third) => String(flat[`${key}${third}`] ?? "").padStart(8)).join("")}`,
        );
      console.log(
        `leaned on (per 100 replies, x the average word): ${leanWords(messages)
          .map(({ word, per100, times }) => `${word} ${per100} (x${times})`)
          .join(", ")}`,
      );
      for (const phrase of phrases) console.log(`"${phrase}": ${phraseRate(messages, phrase)} per 100 replies`);
    }
    rmSync(copy, { recursive: true, force: true });
  }
}

function table() {
  const found = allResults();
  if (flag("--csv")) {
    const keys = [...new Set(found.flatMap(({ result }) => Object.keys(result.summary)))].toSorted();
    const quote = (text: string) => `"${text.replaceAll('"', '""')}"`;
    console.log(
      ["date", "kept", "label", "provider", "narrator", "reviewer", "consistency", "judge", "drawn", "world", "continued", "rounds", "runs", ...keys]
        .map(quote)
        .join(","),
    );
    for (const { path, result } of found) {
      const { date, label, provider, models, judge, drawn, world, rounds, runs, summary } = result;
      const meta = [
        date,
        path.startsWith(RESULTS) ? "yes" : "no",
        label,
        provider,
        models.narrator,
        models.reviewer,
        models.consistency ?? "",
        judge?.by ?? "",
        drawn === undefined ? "" : drawn ? "yes" : "no",
        world ?? DEFAULT_WORLD,
        result.continued ? `${result.continued.from} +${result.continued.round}${result.continued.at ? ` at M${result.continued.at}` : ""}` : "",
      ];
      console.log([...meta.map(quote), rounds, runs, ...keys.map((key) => summary[key] ?? "")].join(","));
    }
    return;
  }
  const columns = [
    "cost.perRound",
    "timing.firstText.median",
    "timing.reply.median",
    "timing.turn.median",
    "checks.asked",
    "text.repeat4",
    "text.over180",
    "coverage.fired",
    "judge.overall",
    "callbacks.wrong",
  ];
  console.log(["date".padEnd(17), "kept", "narrator".padEnd(30), "rounds x runs", ...columns].join("  "));
  for (const { path, result } of found) {
    const cells = columns.map((key) => {
      const value = result.summary[key];
      return (value === undefined ? "-" : Number.isInteger(value) ? String(value) : value.toFixed(3)).padEnd(key.length);
    });
    const row = [
      result.date.slice(0, 16).replace("T", " ").padEnd(17),
      (path.startsWith(RESULTS) ? "yes" : "").padEnd(4),
      result.models.narrator.slice(0, 30).padEnd(30),
    ];
    // A continued run says how far in it began, as it compares only with runs from the same story.
    const size = `${result.rounds} x ${result.runs}${result.continued ? ` +${result.continued.round}` : ""}`;
    console.log([...row, size.padEnd(13), ...cells].join("  "));
  }
}

/** Each shared bench world's file name and genre, which its name gives: bench/worlds/, never the ones kept out of git. */
function sharedWorlds() {
  const names = readdirSync(join(BENCH, "worlds")).filter((name) => name.endsWith(".json"));
  return Object.fromEntries(names.map((name) => [name, name[0]!.toUpperCase() + name.slice(1, -".json".length)]));
}

function chart() {
  const kept = allResults().filter(({ path }) => path.startsWith(RESULTS));
  const rounds = option("--rounds") ? count("--rounds") : CHART_ROUNDS;
  const titles = sharedWorlds();
  // Every score the bench asks, so the chart offers each one before any kept run has it.
  const scores = [...Object.keys(RUBRIC), ...Object.keys(GENRES)];
  // Only the numbers the chart reads, of the shared worlds, as the app ships this file for players to compare models.
  const results = kept
    .map(({ result }) => result)
    .filter((result) => (result.world ?? DEFAULT_WORLD) in titles)
    .map(({ version, setup, rounds, mode, world, drawn, provider, thinking, models, judge, plays, rubric }) => ({
      version,
      setup,
      rounds,
      mode,
      world,
      drawn,
      provider,
      thinking,
      models,
      ...(rubric && { rubric }),
      judge: judge && {
        // From the second rubric on, the scores after caps and the overall after the penalty, as the bench reports them.
        plays: judge.plays.map((play, at) => {
          const flat = rubric ? plays[at]! : undefined;
          const capped = (key: string, score: number) => ({ score: flat?.[`judge.${key}`] ?? score });
          return {
            scores: Object.fromEntries(Object.entries(play.scores).map(([key, { score }]) => [key, capped(key, score)])),
            genres: Object.fromEntries((Object.keys(GENRES) as GenreKey[]).flatMap((key) => (play[key] ? [[key, capped(key, play[key].score)]] : []))),
            ...(flat && { overall: flat["judge.overall"] }),
          };
        }),
      },
      plays: plays.map((flat) => ({
        "cost.total": flat["cost.total"] ?? 0,
        turns: flat.turns ?? 0,
        "timing.turn.median": flat["timing.turn.median"] ?? 0,
        "timing.firstText.median": flat["timing.firstText.median"] ?? 0,
      })),
    }));
  writeFileSync(
    join(BENCH, "..", "src", "web", "bench-results.json"),
    `${JSON.stringify({ rounds, titles, scores, results })}
`,
  );
  const folder = join(BENCH, "charts");
  mkdirSync(folder, { recursive: true });
  const target = join(folder, "bench-chart.html");
  writeFileSync(target, chartPage(results, rounds, { titles, scores }));
  console.log(`Kept runs of ${rounds} rounds, every bench version and story, charted in ${relative(process.cwd(), target)} and src/web/bench-results.json.`);
}

const command = args[0];
if (command === "run") await run();
else if (command === "build") await build();
else if (command === "play") await playOne();
else if (command === "live") await live();
else if (command === "do") console.log(await sendAction(args[1], args[2], args[3]));
else if (command === "judge") judgeRun();
else if (command === "callbacks") callbacksRun();
else if (command === "fold") await fold();
else if (command === "grade") grade();
else if (command === "keep") keep();
else if (command === "table") table();
else if (command === "counts") counts();
else if (command === "chart") chart();
else if (command === "pictures") await pictures(args.slice(1));
else if (command === "upkeep") {
  const { settings, models } = setUp();
  const scribe = fake ? fakeTextProvider : withCommand(reviewerSettings(settings), textProvider(reviewerSettings(settings)));
  await upkeepSet(
    settings,
    scribe,
    { ...models, host: settings.read().textHost ?? "" },
    {
      label: option("--label"),
      set: option("--set"),
      plays: option("--plays"),
      thinking: option("--upkeep-thinking"),
      against: option("--against"),
      yes: flag("--yes"),
    },
  );
} else
  fail(
    "Use: bun bench run | live | do | grade | judge | callbacks | fold | keep | table | counts | chart | pictures | upkeep (see the top of bench/bench.ts).",
  );
