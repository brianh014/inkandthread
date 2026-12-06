import { expect, test } from "bun:test";
import { playDice, playPicks } from "../bench/dice";

const rolls = (dice: () => number) => Array.from({ length: 30 }, dice);

test("plays of different worlds at one seed roll different dice, and the same play rolls the same", () => {
  const adventure = rolls(playDice(1, 1, "adventure.json"));
  expect(rolls(playDice(1, 1, "adventure.json"))).toEqual(adventure);
  expect(rolls(playDice(1, 1, "mystery.json"))).not.toEqual(adventure);
  expect(rolls(playDice(2, 1, "adventure.json"))).not.toEqual(adventure);
  expect(adventure.every((roll) => Number.isInteger(roll) && roll >= 1 && roll <= 20)).toBe(true);
});

test("plays of different worlds at one seed pick different Choices, and the same play picks the same", () => {
  const adventure = rolls(playPicks(1, 1, "adventure.json"));
  expect(rolls(playPicks(1, 1, "adventure.json"))).toEqual(adventure);
  expect(rolls(playPicks(1, 1, "mystery.json"))).not.toEqual(adventure);
  expect(rolls(playPicks(1, 2, "adventure.json"))).not.toEqual(adventure);
  // Apart from the dice, even at --seed 0, so which Choice is picked never moves with how a Check rolls.
  const d20 = (pick: () => number) => () => Math.floor(pick() * 20) + 1;
  expect(rolls(d20(playPicks(0, 1, "adventure.json")))).not.toEqual(rolls(playDice(0, 1, "adventure.json")));
});
