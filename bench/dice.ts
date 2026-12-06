// The bench's seeded randomness, apart from bench.ts so tests can reach it.

/** A small seeded generator (mulberry32), so a play's picks and rolls repeat for the same seed. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a, 32 bits. */
const hash = (text: string) => [...text].reduce((h, char) => Math.imul(h ^ char.codePointAt(0)!, 16777619) >>> 0, 2166136261);

/**
 * A play's d20, 1 to 20, with the world mixed into its seed, so plays of different worlds at one --seed don't share one roll
 * sequence (shared luck read as a trend by thirds), while the same flags still roll the same dice. Not the Narrator, so two
 * models on one world meet the same rolls, which keeps luck out of comparing them.
 */
export function playDice(seed: number, index: number, world: string) {
  const roll = seeded(((seed * 7919 + index) >>> 0) ^ hash(world));
  return () => Math.floor(roll() * 20) + 1;
}

/** A play's Choice picks, the world mixed in as the dice do, so worlds at one --seed don't share one pattern of picks (ticket 205). */
export function playPicks(seed: number, index: number, world: string) {
  // Their own hash of the world, as at --seed 0 the plain one would give the dice's stream.
  return seeded(((seed * 1000 + index) >>> 0) ^ hash(`${world} picks`));
}
