// What code can tell wrong in a play's state without a judge, counted over its steps, as the one measure free of judge noise.
import { KEEP_KNOWS } from "../src/knowledge-folds";
import { alike, dayPart, MAX_NPC_KNOWS, type State } from "../src/state-applier";

/** Steps that tell new story; a Rewrite, Regenerate or Edit replaces a reply, so its time and Loose Ends may rightly go back. */
const TURNS = new Set(["opening", "choice", "move", "continue", "continue (no Choices)"]);
/**
 * Counts over a play's steps, plus `ignored`, the reasons of the operations the app ignored ("npc_learns: already there"), as
 * an exact repeat or a fact of only what someone doesn't know is turned away before it is stored, yet the model still wrote it.
 */
export function stateFaults(steps: { action: string; before: State; after: State }[], ignored: string[] = []) {
  const faults = {
    timeBack: 0,
    repeatKnows: ignored.filter((reason) => reason === "npc_learns: already there").length,
    negativeKnows: ignored.filter((reason) => reason === "npc_learns: only what they don't know").length,
    looseEndReopened: 0,
  };
  const resolved = new Set<string>();
  for (const { action, before, after } of steps) {
    const turn = TURNS.has(action);
    const [was, now] = [before.storyTime, after.storyTime];
    if (turn && was && now) {
      const [wasPart, nowPart] = [dayPart(was.timeOfDay), dayPart(now.timeOfDay)];
      // By the clock where both have it, as "a quarter to one" after "half past midnight" read as going back by its words.
      const back =
        was.hours !== undefined && now.hours !== undefined
          ? now.hours < was.hours
          : now.day < was.day || (now.day === was.day && wasPart !== undefined && nowPart !== undefined && nowPart < wasPart);
      if (back) faults.timeBack++;
    }
    for (const [name, known] of Object.entries(after.npcKnows)) {
      const earlier = before.npcKnows[name] ?? [];
      known.forEach((fact, at) => {
        if (earlier.includes(fact)) return;
        if (known.some((other, otherAt) => otherAt !== at && alike(other, fact) && (otherAt < at || earlier.includes(other)))) faults.repeatKnows++;
      });
    }
    if (turn) for (const end of after.looseEnds) if (!before.looseEnds.includes(end) && resolved.has(end)) faults.looseEndReopened++;
    for (const end of before.looseEnds) if (!after.looseEnds.includes(end)) resolved.add(end);
  }
  const flat: Record<string, number> = Object.fromEntries(Object.entries(faults).map(([key, value]) => [`stateFaults.${key}`, value]));
  flat["stateFaults.total"] = Object.values(faults).reduce((a, b) => a + b, 0);
  return flat;
}

/** For the judge's timeline, what someone came to know or lost between two states. Story text, so it stays in the run's transcript. */
export function knowsChanges(name: string, was: string[], now: string[]) {
  const lines = now.filter((item) => !was.includes(item)).map((text) => `${name} now knows: ${text}`);
  // Shown too, as a judge took a fact a Regenerate dropped for one it kept.
  // A full list that dropped its oldest for a new one is the cap making room, as judges read "no longer knows" as knowledge wiped.
  const room = was.length >= MAX_NPC_KNOWS && now.length >= MAX_NPC_KNOWS;
  // A fold puts its summary first, where the entries it stands for were, and keeps the KEEP_KNOWS newest after it, so neither a
  // short list whose one entry a Regenerate replaced nor a list a Regenerate replaced whole is one.
  // shortcut: a merge of two long lists, or a Regenerate undoing a fold, also puts a new entry before old ones, so its drops read
  // as folded; read the Save's folded World Change if that misleads a judge.
  const folded = was.length > 0 && now.length > KEEP_KNOWS && !was.includes(now[0]!) && now.slice(1).some((fact) => was.includes(fact));
  for (const text of was.filter((item) => !now.includes(item)))
    lines.push(`${name} ${folded ? "has folded into a summary" : room ? "has dropped, for room" : "no longer knows"}: ${text}`);
  return lines;
}
