import { type ReactNode, useSyncExternalStore } from "react";
import { ShuffleIcon } from "./icons";

/**
 * Whether the screen is phone-width, or short as a small laptop's window is, where the Choices go in the story: under it they
 * leave the story little room, 248 of 768 px on a 1366 by 768 screen.
 */
const SMALL = "(max-width: 760px), (max-height: 800px)";
export function useSmallScreen() {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(SMALL);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(SMALL).matches,
  );
}

/**
 * The latest response's Choices, in place of the text box, with the text box under them for the player's own words.
 * Picking one sends it at once, word for word. A response without any says so, with New Choices when it can have them.
 */
export function ChoiceButtons(props: { choices?: string[]; onChoose: (choice: string) => void; onNewChoices?: () => void; children: ReactNode }) {
  return (
    <fieldset className="choices">
      <legend className="visually-hidden">Choices</legend>
      {props.choices ? (
        props.choices.map((choice) => (
          <button key={choice} type="button" className="choice" onClick={() => props.onChoose(choice)}>
            {choice}
          </button>
        ))
      ) : (
        <div className="row no-choices">
          <p className="muted">The Narrator gave no choices this time.</p>
          {props.onNewChoices && (
            <button type="button" className="icon" title="New Choices" aria-label="New Choices" onClick={props.onNewChoices}>
              {ShuffleIcon}
            </button>
          )}
        </div>
      )}
      {props.children}
    </fieldset>
  );
}
