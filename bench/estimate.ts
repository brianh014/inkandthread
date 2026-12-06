import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** What a past run's result gives an estimate. */
export type PastRun = { rounds: number; mode?: string; continued?: { from: string }; summary: Record<string, number> };

/**
 * The past run, newest first in `own`, whose rounds a new run's will cost most like, and what it is. A run from the kept Save
 * `from` borrows from runs from that Save, then from other kept Saves, as a round played on from a long Save writes two to
 * three times a fresh story's round, with the play's one-off work in it (ticket 197); a fresh run from fresh runs. A callback
 * run, which asks only for the reply, borrows only from callback runs, and other runs never from those. Of the same length
 * first in each, as prompts grow through a story.
 */
export function pastRunFor<Run extends PastRun>(own: Run[], rounds: number, from: string | undefined, callbacks: boolean) {
  const callback = ({ mode }: PastRun) => mode?.startsWith("callbacks") ?? false;
  // A result's `from` is relative to where its bench ran, this checkout or a worktree beside it, so some never match.
  const ofThisSave = ({ continued }: PastRun) => continued !== undefined && resolve(continued.from) === from;
  const plays = own.filter((past) => !callback(past));
  const fresh = plays.filter(({ continued }) => !continued);
  const continued = plays.filter(({ continued }) => continued);
  const replays = ", though a round from a long Save costs two to four times a fresh story's";
  const pools: [Run[], string, string?][] = callbacks
    ? [
        [own.filter((past) => callback(past) && ofThisSave(past)), "callback run from this Save"],
        [own.filter(callback), "callback run"],
      ]
    : from
      ? [
          [continued.filter(ofThisSave), "run from this Save"],
          [continued, "run from another kept Save"],
          [fresh, "fresh run", replays],
        ]
      : [
          [fresh, "run"],
          [continued, "run from a kept Save", `${replays}, so it is high`],
        ];
  for (const [pool, what, note = ""] of pools) {
    const run = pool.find((past) => past.rounds === rounds) ?? pool[0];
    const length =
      run?.rounds === rounds
        ? " of this length"
        : `, of ${run?.rounds} rounds${(run?.rounds ?? 0) < rounds ? ", and a longer run's growing prompts cost more" : ""}`;
    if (run) return { run, what: `${what}${length}${note}` };
  }
  return undefined;
}

/**
 * The result files of the runs kept beside the one a kept Save came from (`<kept>/<run>/play-N/Saves`), such as
 * bench-baselines, as a fix's fresh worktree has no runs of its own and replays are kept there.
 */
// shortcut: one level only, so runs grouped in a subfolder of the kept folder are missed; walk deeper if those are borrowed from.
export function keptBeside(saves: string) {
  const kept = dirname(dirname(dirname(saves)));
  if (!existsSync(join(saves, "..", "..", "result.json"))) return [];
  return readdirSync(kept, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() && existsSync(join(kept, entry.name, "result.json")) ? [join(kept, entry.name, "result.json")] : [],
  );
}
