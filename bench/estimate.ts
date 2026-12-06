import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** What a past run's result gives an estimate. */
export type PastRun = { rounds: number; mode?: string; continued?: object; summary: Record<string, number> };

/**
 * The past run, newest first in `own`, whose rounds a new run's will cost most like, and what it is. A --from run borrows from
 * --from runs first, as a round played on from a long Save writes two to three times a fresh story's round, with the play's
 * one-off work in it (ticket 197), and a fresh run from fresh runs. A callback run, which asks only for the reply, borrows from
 * callback runs first, and other runs never from those. Of the same length first in each, as prompts grow through a story.
 */
export function pastRunFor<Run extends PastRun>(own: Run[], rounds: number, fromSave: boolean, callbacks: boolean) {
  const callback = ({ mode }: PastRun) => mode?.startsWith("callbacks") ?? false;
  const plays = own.filter((past) => !callback(past));
  const fresh = plays.filter(({ continued }) => !continued);
  const continued = plays.filter(({ continued }) => continued);
  const pools: [Run[], string, string?][] = fromSave
    ? [
        [callbacks ? own.filter(callback) : [], "callback run"],
        [continued, "run from a kept Save"],
        [fresh, "fresh run", ", though a round from a long Save costs two to four times a fresh story's"],
      ]
    : [
        [fresh, "run"],
        [continued, "run from a kept Save"],
      ];
  for (const [pool, what, note = ""] of pools) {
    const run = pool.find((past) => past.rounds === rounds) ?? pool[0];
    if (run) return { run, what: `${what}${run.rounds === rounds ? " of this length" : `, of ${run.rounds} rounds`}${note}` };
  }
  return undefined;
}

/**
 * The result files of the runs kept beside the one a kept Save came from (`<kept>/<run>/play-N/Saves`), such as
 * bench-baselines, as a fix's fresh worktree has no runs of its own and replays are kept there.
 */
export function keptBeside(saves: string) {
  const kept = dirname(dirname(dirname(saves)));
  if (!existsSync(join(saves, "..", "..", "result.json"))) return [];
  return readdirSync(kept, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() && existsSync(join(kept, entry.name, "result.json")) ? [join(kept, entry.name, "result.json")] : [],
  );
}
