import { useEffect, useState } from "react";
import { getScribeFault } from "./api";

const ASK_EVERY_MS = 60_000;

type Fault = NonNullable<Awaited<ReturnType<typeof getScribeFault>>["fault"]>;

/**
 * Tells the player the Scribe's AI keeps failing for a fault in Settings, as the story goes on without its record. Asked again
 * after every Turn, and every minute for the Scribe's work that follows one. Dismissed, it stays away until the next fault.
 * With no fault, a quiet line says when it only missed the latest reply (`behind`), which passes on its own.
 */
export function ScribeNotice({ id, newest, behind }: { id: string; newest?: number; behind: boolean }) {
  const [fault, setFault] = useState<Fault>();
  const [dismissed, setDismissed] = useState<number>();

  useEffect(() => {
    void newest;
    // Only the server's memory, so asking often is cheap.
    const ask = () =>
      getScribeFault().then(
        ({ fault }) => setFault(fault ?? undefined),
        () => {},
      );
    ask();
    const timer = setInterval(ask, ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [newest]);

  if (!fault && behind)
    return (
      <p role="status" className="muted">
        The Scribe missed this reply, so the Journal is a little behind. It will catch up with your next move.
      </p>
    );
  if (!fault || fault.at === dismissed) return null;
  return (
    <aside className="notice dismissable" aria-label="Scribe failing">
      <p>
        The Scribe's AI isn't working, so the Journal, Story Summary and lore aren't being kept. {fault.message}
        {fault.said && <> (it said "{fault.said.replace(/\.$/, "")}")</>}. <a href={`#/settings/${id}`}>Open Settings</a>
      </p>
      <button type="button" className="quiet" title="Not now" aria-label="Dismiss the Scribe's failure" onClick={() => setDismissed(fault.at)}>
        ×
      </button>
    </aside>
  );
}
