import type { TurnEvents } from "./turn-engine";

export type LiveTurn = {
  input: string;
  /** The text so far. */
  narration: string;
  /** The latest Message when the Turn began, so anything newer is this Turn's. */
  after: number;
  /** The Message a Rewrite or Regenerate replaces. */
  replaces?: number;
  /** Why the text so far started over, if it did. */
  retry?: string;
  /** The reply's Choices, once written, which the player may pick while the Turn saves. */
  choices?: string[];
};
export type FailedTurn = { status: number; error: string; input: string; replaces?: number };

// Not an error to the player, who pressed Stop: the page puts their words back and shows nothing.
export const STOPPED_STATUS = 499;

export class TurnRunning extends Error {}
export class WorldChanging extends Error {}

/**
 * The Turns being played, which outlive the requests that started them, so a player can leave and come back.
 * shortcut: held in memory, so a restart ends them unsaved, keep them in the Save if restarts mid-Turn become common.
 */
export function liveTurns() {
  const running = new Map<string, LiveTurn>();
  const stoppers = new Map<string, AbortController>();
  const failed = new Map<string, FailedTurn>();
  const changing = new Set<string>();
  // World Changes a Revert is making again, and how many of them couldn't be, which the page shows once.
  const remaking = new Set<string>();
  const unmade = new Map<string, number>();

  function assertIdle(id: string) {
    if (running.has(id)) throw new TurnRunning();
    if (changing.has(id)) throw new WorldChanging();
  }

  return {
    assertIdle,

    /** Keeps Turns and edits out while the Narrator changes the world. It's no Turn, so a page has nothing to show. The returned function ends it. */
    hold(id: string) {
      assertIdle(id);
      changing.add(id);
      return () => changing.delete(id);
    },

    /** Only one per Save, as a second would fail at the end anyway, after the model was paid for it. */
    begin(id: string, after: number, input: string, replaces?: number) {
      assertIdle(id);
      failed.delete(id);
      const turn: LiveTurn = { input, narration: "", after, ...(replaces !== undefined && { replaces }) };
      running.set(id, turn);
      const stopper = new AbortController();
      stoppers.set(id, stopper);
      return {
        id,
        input,
        replaces,
        /** Aborted when the player presses Stop, and by nothing else, as leaving the page doesn't end a Turn. */
        signal: stopper.signal,
        heard: (...[event, data]: Parameters<TurnEvents>) => {
          if (event === "restart") {
            turn.narration = "";
            turn.retry = (data as { reason: string }).reason;
            delete turn.choices;
          } else if (event === "choices") turn.choices = (data as { choices: string[] }).choices;
          else if (event === "reply") turn.narration = (data as { text: string }).text;
          else turn.narration += (data as { text: string }).text;
        },
        /** A `failure` waits for the player, who may not have been there to see it. */
        end(failure?: FailedTurn) {
          running.delete(id);
          stoppers.delete(id);
          if (failure) failed.set(id, failure);
        },
      };
    },

    /** Marks the Save while `work`, which settles to how many it couldn't make, makes a Revert's World Changes again. */
    remake(id: string, work: Promise<number>) {
      remaking.add(id);
      void work.then((failed) => failed > 0 && unmade.set(id, (unmade.get(id) ?? 0) + failed)).finally(() => remaking.delete(id));
    },

    /** Whether any Save has a Turn or a world change under way. */
    busy: () => running.size > 0 || changing.size > 0 || remaking.size > 0,

    /** Whether there was a Turn to stop. It ends as a failure, so its page gets the player's words back. */
    stop(id: string) {
      stoppers.get(id)?.abort();
      return stoppers.has(id);
    },

    /** Reading a failure takes it, so it's told once. */
    status(id: string) {
      const turn = running.get(id);
      if (turn) return { running: turn };
      const failure = failed.get(id);
      failed.delete(id);
      return failure ? { failed: failure } : {};
    },

    /** Whether a Revert's World Changes are being made again, so a second Revert waits rather than costing them their call. */
    isRemaking: (id: string) => remaking.has(id),

    /**
     * Its own read, apart from `status`, which a Turn's page reads and throws the rest away, losing a failure to tell.
     * Reading what couldn't be made takes it, so it's told once.
     */
    remakes(id: string) {
      const left = unmade.get(id);
      unmade.delete(id);
      return { ...(remaking.has(id) && { remaking: true }), ...(left && { unmade: left }) };
    },
  };
}

export type LiveTurns = ReturnType<typeof liveTurns>;
export type BegunTurn = ReturnType<LiveTurns["begin"]>;
