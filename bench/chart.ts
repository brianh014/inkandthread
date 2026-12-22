// `bun bench chart`: how well each AI writes as the Narrator against what a Turn costs, for players choosing one. One dot an AI,
// from the kept runs that compare: one length, one bench version, played with a Scribe. A self-contained page with no script.

/** The parts of a bench result the chart reads (bench.ts's `Result`). */
export type ChartResult = {
  version?: string | number;
  setup?: "narrator" | "full";
  rounds: number;
  mode?: string;
  world?: string;
  thinking: string;
  /** The level the Narrator's replies went at, which for an AI that must think isn't the Off it was asked for. */
  thought?: string;
  models: { narrator: string; reviewer: string };
  judge: { plays: { scores: Record<string, { score: number }> }[] } | null;
  plays: Record<string, number>[];
  /** The rubric it was judged by; absent before the second. */
  rubric?: number;
  /** Set on a run played on from a kept story, never set beside one from a story's start. */
  continued?: object;
  /** Set on a run with the bench's memory switches, which change what the Narrator is sent. */
  memory?: object;
};

/** One AI on the chart; bench-results.json holds these, so the app ships only what the page shows. */
export type Point = {
  /** The Narrator's full model id. */
  model: string;
  /** What it was played with, which tells apart two dots of one model. */
  setup: string;
  /** The writing score, the mean over every play, and its lowest and highest play. */
  score: number;
  low: number;
  high: number;
  /** Dollars per Turn, the Scribe's calls among them. */
  cost: number;
  turnMs: number;
  plays: number;
  /** Asked to play with thinking off, which it can't turn off. */
  mustThink?: boolean;
};

/** What the Narrator writes. Left out: pictures, and the Choices and the state's record, which are the Scribe's. */
const WRITING = ["surprise", "threads", "characters", "continuity", "pacing", "prose", "secrets", "agency", "stakes"];

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const short = (model: string) => model.split("/").pop() || model;

// Compares each dotted part as a number, so 0.5.0.12 is newer than 0.5.0.9.
const newer = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;

/** The runs that compare: judged, with a Scribe, `rounds` long, of the one version with the most Narrators (the newest of equals), by its newest rubric. */
export function charted<R extends ChartResult>(results: R[], rounds: number): R[] {
  const like = results.filter(
    (r) => r.judge && r.setup === "full" && r.version !== undefined && r.rounds === rounds && !r.continued && !r.memory && (r.mode ?? "choices") === "choices",
  );
  const narrators = new Map<string, Set<string>>();
  for (const { version, models } of like) narrators.set(String(version), (narrators.get(String(version)) ?? new Set()).add(models.narrator));
  const [version] = [...narrators].reduce<[string, number]>(
    (best, [at, { size }]) => (size > best[1] || (size === best[1] && newer(at, best[0])) ? [at, size] : best),
    ["", 0],
  );
  const same = like.filter((r) => String(r.version) === version);
  const rubric = Math.max(0, ...same.map((r) => r.rubric ?? 1));
  return same.filter((r) => (r.rubric ?? 1) === rubric);
}

/**
 * One point per Narrator and what it was played with, best writer first; its runs pool their plays.
 * shortcut: every story's plays are pooled too, so chart Narrators only once they have played the same stories.
 */
export function points(runs: ChartResult[]): Point[] {
  const groups = new Map<string, { model: string; setup: string; mustThink: boolean; plays: { score: number; cost: number; turnMs: number }[] }>();
  for (const { models, thinking, thought = thinking, judge, plays } of runs) {
    const setup = `Thinking ${thinking}, with ${short(models.reviewer)} as the Scribe`;
    const key = `${models.narrator}|${setup}`;
    const group = groups.get(key) ?? { model: models.narrator, setup, mustThink: thinking === "off" && thought !== "off", plays: [] };
    groups.set(key, group);
    plays.forEach((flat, at) => {
      const scores = judge?.plays[at]?.scores ?? {};
      const writing = WRITING.flatMap((item) => (scores[item] ? [scores[item].score] : []));
      if (writing.length)
        group.plays.push({ score: mean(writing), cost: (flat["cost.total"] ?? 0) / Math.max(1, flat.turns ?? 0), turnMs: flat["timing.turn.median"] ?? 0 });
    });
  }
  return [...groups.values()]
    .filter(({ plays }) => plays.length)
    .map(({ model, setup, mustThink, plays }) => ({
      model,
      setup,
      ...(mustThink && { mustThink }),
      score: mean(plays.map((p) => p.score)),
      low: Math.min(...plays.map((p) => p.score)),
      high: Math.max(...plays.map((p) => p.score)),
      cost: mean(plays.map((p) => p.cost)),
      turnMs: mean(plays.map((p) => p.turnMs)),
      plays: plays.length,
    }))
    .toSorted((a, b) => b.score - a.score);
}

// ---- The page ----

const W = 760;
const H = 440;
const M = { top: 20, right: 30, bottom: 50, left: 56 };

const html = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const seconds = (ms: number) => `${(ms / 1000).toFixed(0)}s`;
const MUST_THINK = "* Can't turn thinking off, so it was asked to think as little as it can.";
const starred = (name: string, { mustThink }: Point) => (mustThink ? `${name}*` : name);
const cents = (cost: number) => `${Number((cost * 100).toPrecision(2))}¢`;

type Box = { left: number; right: number; top: number; bottom: number };
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Each dot's name beside it, or above or below, wherever it covers no other dot or name. */
function labels(dots: { x: number; y: number; name: string }[]) {
  const taken: Box[] = dots.map(({ x, y }) => ({ left: x - 9, right: x + 9, top: y - 9, bottom: y + 9 }));
  return dots.map(({ x, y, name }) => {
    const wide = name.length * 6.6;
    const at = (left: number, middle: number): Box => ({ left, right: left + wide, top: middle - 8, bottom: middle + 8 });
    const places = [0, -18, 18, -34, 34].flatMap((down) => [at(x + 14, y + down), at(x - 14 - wide, y + down)]);
    const inside = places.filter(({ left, right, top, bottom }) => left >= M.left && right <= W && top >= 0 && bottom <= H - M.bottom);
    const place = inside.find((box) => !taken.some((other) => overlap(box, other))) ?? inside[0] ?? places[0]!;
    taken.push(place);
    return `<text class="label" x="${place.left}" y="${place.top + 12}">${html(name)}</text>`;
  });
}

function chart(all: Point[]) {
  const costs = all.map((p) => p.cost);
  const x0 = Math.min(...costs) / 1.6;
  const x1 = Math.max(...costs) * 1.6;
  const y0 = Math.max(0, Math.floor(Math.min(...all.map((p) => p.low))));
  const y1 = Math.min(10, Math.ceil(Math.max(...all.map((p) => p.high))));
  // Costs lie many times apart, so each step across multiplies.
  const x = (cost: number) => M.left + ((Math.log10(cost) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0))) * (W - M.left - M.right);
  const y = (score: number) => H - M.bottom - ((score - y0) / Math.max(1, y1 - y0)) * (H - M.top - M.bottom);
  const xTicks: number[] = [];
  for (let decade = 10 ** Math.floor(Math.log10(x0)); decade < x1; decade *= 10)
    for (const step of [1, 2, 5]) if (decade * step >= x0 && decade * step <= x1) xTicks.push(decade * step);
  const yTicks = Array.from({ length: y1 - y0 + 1 }, (_, at) => y0 + at);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="How well each AI writes against what a Turn costs; the table below has the same numbers">
${xTicks.map((tick) => `<line class="grid" x1="${x(tick)}" x2="${x(tick)}" y1="${M.top}" y2="${H - M.bottom}"/><text class="tick" x="${x(tick)}" y="${H - M.bottom + 18}" text-anchor="middle">${cents(tick)}</text>`).join("\n")}
${yTicks.map((tick) => `<line class="grid" x1="${M.left}" x2="${W - M.right}" y1="${y(tick)}" y2="${y(tick)}"/><text class="tick" x="${M.left - 8}" y="${y(tick) + 4}" text-anchor="end">${tick}</text>`).join("\n")}
<text class="axis" x="${(M.left + W - M.right) / 2}" y="${H - 10}" text-anchor="middle">Cost of a Turn</text>
<text class="axis" transform="translate(16 ${(M.top + H - M.bottom) / 2}) rotate(-90)" text-anchor="middle">Writing, out of 10</text>
${all
  .map((p) => {
    const tip = `${p.model}\nWriting ${p.score.toFixed(1)} (${p.low.toFixed(1)} to ${p.high.toFixed(1)} over ${p.plays} plays)\n${cents(p.cost)} and ${seconds(p.turnMs)} a Turn\n${p.setup}${p.mustThink ? `\n${MUST_THINK}` : ""}`;
    return `<g><title>${html(tip)}</title><line class="range" x1="${x(p.cost)}" x2="${x(p.cost)}" y1="${y(p.low)}" y2="${y(p.high)}"/><circle class="dot" cx="${x(p.cost)}" cy="${y(p.score)}" r="7"/><circle class="hit" cx="${x(p.cost)}" cy="${y(p.score)}" r="14"/></g>`;
  })
  .join("\n")}
${labels(all.map((p) => ({ x: x(p.cost), y: y(p.score), name: starred(short(p.model), p) }))).join("\n")}
</svg>`;
}

/** The chart and its table as one page. `stories` names the stories played, such as by genre. */
export function chartPage(all: Point[], rounds: number, stories: string[]) {
  // A log scale can't place a cost of 0, as on a local model or a provider whose prices the bench can't look up.
  const priced = all.filter((p) => p.cost > 0);
  const rows = all.map(
    (p) =>
      `<tr><td>${html(starred(p.model, p))}</td><td>${p.score.toFixed(1)}</td><td>${p.low.toFixed(1)} to ${p.high.toFixed(1)}</td><td>${p.cost > 0 ? cents(p.cost) : "unknown"}</td><td>${seconds(p.turnMs)}</td></tr>`,
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>How well each AI writes</title>
<style>
:root { color-scheme: light; --surface: #fcfcfb; --ink: #0b0b0b; --ink-2: #52514e; --grid: #e4e3df; --dot: #104281; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark; --surface: #1a1a19; --ink: #f0efec; --ink-2: #c3c2b7; --grid: #34342f; --dot: #86b6ef; } }
:root[data-theme="dark"] { color-scheme: dark; --surface: #1a1a19; --ink: #f0efec; --ink-2: #c3c2b7; --grid: #34342f; --dot: #86b6ef; }
body { margin: 0 auto; max-width: 820px; padding: 24px 16px; background: var(--surface); color: var(--ink); font: 14px/1.5 system-ui, sans-serif; }
h1 { font-size: 20px; margin: 0 48px 4px 0; } p { color: var(--ink-2); margin: 0 0 8px; }
svg { width: 100%; height: auto; display: block; }
.grid { stroke: var(--grid); stroke-width: 1; } .tick { fill: var(--ink-2); font-size: 12px; } .label { fill: var(--ink); font-size: 12px; } .axis { fill: var(--ink-2); font-size: 13px; }
.range { stroke: var(--ink-2); stroke-width: 2; stroke-linecap: round; opacity: .35; }
.dot { fill: var(--dot); stroke: var(--surface); stroke-width: 2; } .hit { fill: transparent; }
table { border-collapse: collapse; width: 100%; font-size: 13px; margin: 8px 0; } th, td { text-align: left; padding: 4px 8px 4px 0; border-bottom: 1px solid var(--grid); } td:first-child { overflow-wrap: anywhere; }
</style></head><body>
<h1>How well each AI writes</h1>
${
  all.length
    ? `<p>Each AI told ${html(stories.length === 1 ? `the same story (${stories[0]})` : `the same stories (${stories.join(", ")})`)}, ${rounds} Turns long. Higher writes better, further left costs less.</p>
${priced.length ? chart(priced) : ""}
<table><thead><tr><th>AI</th><th>Writing</th><th>Worst to best play</th><th>Cost a Turn</th><th>Time a Turn</th></tr></thead><tbody>${rows.join("")}</tbody></table>
<p>${html([...new Set(all.map((p) => p.setup))].join("; "))}.${all.some((p) => p.mustThink) ? ` ${html(MUST_THINK)}` : ""}</p>`
    : "<p>No AI has been compared yet.</p>"
}
</body></html>
`;
}
