/** The most any multiline box on the New Story form may hold, which the form, the server and the Narrator's writing all keep to. */
export const LONG_TEXT = 4000;

export const countWords = (words: string) => words.split(/\s+/).filter(Boolean).length;
// A model is asked for a word limit but refused only half over it, as a limit is guidance and a few words over shouldn't fail a
// whole call: at a quarter, most refused World Moves On rewrites were within half.
export const withinLimit = (words: string, limit: number) => countWords(words) <= Math.ceil(limit * 1.5);

/** The most people a scene picture shows: two by default, as pictures with three or more merged or dropped someone about four times as often. */
export const SCENE_PEOPLE = { least: 1, most: 4, usual: 2 } as const;

/** How many times a Turn's thinking limit a call that writes a whole world gets, as it writes several Turns' worth. */
export const WORLD_THINKING = 3;
/**
 * And World Moves On, which thought past a Turn's limit in 7 of about 30 moves and lost them, at 33 to 40 seconds. Not three
 * times, as that thinking would run past MOVE_LIMIT's 120 seconds, which the next Turn waits on.
 */
export const MOVE_THINKING = 2;
