import { expect, test } from "bun:test";
import { type ChartResult, charted, chartPage, type Point, points } from "../bench/chart";

const run = (narrator: string, scores: number[], cost: number, extra: Partial<ChartResult> = {}): ChartResult => ({
  version: "0.5.0.1",
  setup: "full",
  rounds: 60,
  thinking: "low",
  models: { narrator, reviewer: "y/scribe" },
  judge: { plays: scores.map((score) => ({ scores: { prose: { score }, pacing: { score } } })) },
  plays: scores.map(() => ({ "cost.total": cost * 10, turns: 10, "timing.turn.median": 30_000 })),
  ...extra,
});

test("a Narrator's runs pool their plays into one point, the best writer first", () => {
  const found = points([run("x/low", [5], 0.01), run("x/mimo", [6, 8], 0.01), run("x/mimo", [7], 0.02)]);
  expect(found.map(({ model }) => model)).toEqual(["x/mimo", "x/low"]);
  expect(found[0]).toMatchObject({ score: 7, low: 6, high: 8, plays: 3, turnMs: 30_000, setup: "Thinking low, with scribe as the Scribe" });
  expect(found[0]!.cost).toBeCloseTo(0.04 / 3);
});

test("an AI that thought though asked not to is starred, and one that didn't is not", () => {
  const found = points([
    run("x/must", [7], 0.01, { thinking: "off", thought: "low" }),
    run("x/can", [6], 0.02, { thinking: "off", thought: "off" }),
    run("x/old", [5], 0.03),
  ]);
  expect(found.map(({ mustThink }) => mustThink)).toEqual([true, undefined, undefined]);
  const page = chartPage(found, 60, ["Mystery"]);
  expect(page).toContain("<td>x/must*</td>");
  expect(page).toContain("<td>x/can</td>");
  expect(page).toContain("* Can't turn thinking off");
  expect(chartPage(found.slice(1), 60, ["Mystery"])).not.toContain("turn thinking off");
});

test("the writing score leaves out pictures, and the Choices and state the Scribe writes", () => {
  const judged = run("x/mimo", [7], 0.01);
  for (const item of ["pictures", "choices", "state"]) judged.judge!.plays[0]!.scores[item] = { score: 1 };
  expect(points([judged])[0]!.score).toBe(7);
});

test("runs that don't compare are left out", () => {
  const good = run("x/mimo", [7], 0.01, { rubric: 7 });
  const unlike: Partial<ChartResult>[] = [
    { judge: null },
    { rounds: 90 },
    { setup: "narrator" },
    { mode: "free text: moves.txt" },
    { continued: {} },
    { memory: {} },
    { version: undefined },
    { rubric: 6 },
  ];
  expect(charted([good, ...unlike.map((extra) => run("x/mimo", [9], 0.01, { rubric: 7, ...extra }))], 60)).toEqual([good]);
});

test("the version with the most Narrators is charted, the newest of equals", () => {
  const at = (version: string, ...narrators: string[]) => narrators.map((name) => run(name, [7], 0.01, { version }));
  const versions = (results: ChartResult[]) => [...new Set(charted(results, 60).map(({ version }) => version))];
  expect(versions([...at("0.5.0.12", "x/a"), ...at("0.5.0.9", "x/a", "x/b")])).toEqual(["0.5.0.9"]);
  expect(versions([...at("0.5.0.9", "x/a"), ...at("0.5.0.12", "x/a")])).toEqual(["0.5.0.12"]);
  expect(charted([], 60)).toEqual([]);
});

const point = (model: string, score: number, cost: number): Point => ({
  model,
  setup: "Thinking low",
  score,
  low: score,
  high: score,
  cost,
  turnMs: 9000,
  plays: 3,
});

test("the page escapes model names, and says so when nothing is kept", () => {
  const page = chartPage([point("x/<b>", 7, 0.01)], 60, ["Mystery"]);
  expect(page).toContain("x/&lt;b&gt;");
  expect(page).not.toContain("<b>");
  expect(page).toContain("the same story (Mystery), 60 Turns long");
  expect(chartPage([], 60, [])).toContain("No AI has been compared yet.");
});

test("an AI with no cost recorded is in the table, not drawn on the log scale", () => {
  const page = chartPage([point("x/priced", 7, 0.01), point("x/local", 6, 0)], 60, ["Mystery"]);
  expect(page.match(/class="dot"/g)).toHaveLength(1);
  expect(page).toContain("<td>x/local</td><td>6.0</td><td>6.0 to 6.0</td><td>unknown</td>");
  expect(page).not.toContain("NaN");
  expect(page).not.toContain("Infinity");
});

test("two AIs side by side don't write their names over each other", () => {
  const page = chartPage([point("x/first-model", 7, 0.01), point("x/second-model", 7, 0.0101)], 60, ["Mystery"]);
  const [a, b] = [...page.matchAll(/class="label" x="([\d.-]+)" y="([\d.-]+)"/g)].map(([, x, y]) => [Number(x), Number(y)]);
  expect(Math.abs(a![1]! - b![1]!) >= 16 || Math.abs(a![0]! - b![0]!) >= "first-model".length * 6.6).toBe(true);
});
