import { expect, test } from "bun:test";
import { join } from "node:path";
import { assemblePrompt, withClock } from "../src/prompt-assembler";
import { saveStore } from "../src/save-store";
import { tempFolder } from "./support";
import { applyEdit, applyOperations, clockOf, hourOf, openingState, type State, type StateOperation } from "../src/state-applier";

const at = (storyTime: State["storyTime"]) => ({ ...structuredClone(openingState), storyTime });
const set = (days_passed: number, date: string | null, time_of_day: string, hours_passed: number | null = null): StateOperation => ({
  op: "set_story_time",
  days_passed,
  hours_passed,
  date,
  time_of_day,
});
const DUSK = { day: 3, date: "3rd of Lowtide", timeOfDay: "dusk" };

test("time passing within a day keeps the date and the day count", () => {
  expect(applyOperations(at(DUSK), [set(0, null, "night")]).next.storyTime).toMatchObject({ ...DUSK, timeOfDay: "night" });
});

test("days passing add to the day count, with the new date the Narrator worked out", () => {
  expect(applyOperations(at(DUSK), [set(2, "5th of Lowtide", "dawn")]).next.storyTime).toMatchObject({ day: 5, date: "5th of Lowtide", timeOfDay: "dawn" });
});

test("days passing on the same date count no days, as models gave the day count as days_passed and doubled it", () => {
  expect(applyOperations(at(DUSK), [set(3, "3rd of Lowtide", "night")]).next.storyTime).toMatchObject({ ...DUSK, timeOfDay: "night" });
});

test("a first Story Time with no date is ignored and changes nothing", () => {
  const { next, refused, ignored } = applyOperations(at(null), [set(0, null, "dawn")]);
  expect(next.storyTime).toBeNull();
  expect(refused).toEqual([]);
  expect(ignored).toEqual([{ op: "set_story_time", reason: "no date" }]);
});

test("a new day with no date, or hours past midnight, moves the day on and keeps the date until a Turn names the new one", () => {
  // Day 3 at dusk is hour 66 on the clock.
  expect(applyOperations(at(DUSK), [set(1, null, "dawn")]).next.storyTime).toMatchObject({ day: 4, date: DUSK.date, dateDue: true });
  const small = applyOperations(at({ ...DUSK, timeOfDay: "ten at night", hours: 70 }), [set(0, null, "three in the morning", 5)]).next;
  expect(small.storyTime).toMatchObject({ day: 4, date: DUSK.date, hours: 75, dateDue: true });
  expect(prompt(small.storyTime, true)).toContain("storyTime has passed midnight into a new day");
  // The date, when it comes, counts no second day.
  const dated = applyOperations(small, [set(1, "4th of Lowtide", "dawn", 3)]).next.storyTime;
  expect(dated).toEqual({ day: 4, date: "4th of Lowtide", timeOfDay: "dawn", hours: 78 });
});

test("a time of day that repeats the date keeps only the time", () => {
  const date = "Tuesday, 16th October 1894";
  expect(applyOperations(at(DUSK), [set(1, date, "mid-morning, Tuesday 16th October")]).next.storyTime?.timeOfDay).toBe("mid-morning");
  expect(applyOperations(at(DUSK), [set(1, date, "Tuesday morning")]).next.storyTime?.timeOfDay).toBe("Tuesday morning");
});

test("time moving back within the same day is ignored, as a reply that did so had started the story again", () => {
  const evening = at({ ...DUSK, timeOfDay: "early evening" });
  for (const operation of [set(0, null, "mid-morning"), set(0, "3rd of Lowtide", "late afternoon")]) {
    const { next, ignored } = applyOperations(evening, [operation]);
    expect(next.storyTime).toEqual(evening.storyTime);
    expect(ignored).toEqual([{ op: "set_story_time", reason: "earlier than now" }]);
  }
  for (const [from, to] of [
    ["late afternoon", "ten past eight at night"],
    ["night", "midnight"],
    ["dawn", "mid-morning"],
    ["morning", "afternoon"],
  ]) {
    expect(applyOperations(at({ ...DUSK, timeOfDay: from! }), [set(0, null, to!)]).next.storyTime?.timeOfDay).toBe(to!);
  }
  expect(applyOperations(evening, [set(1, "4th of Lowtide", "mid-morning")]).next.storyTime?.timeOfDay).toBe("mid-morning");
});

test("past midnight on the same date, the small hours and the next morning still count as later", () => {
  for (const [from, to] of [
    ["past midnight", "the small hours of Monday night"],
    ["past midnight", "near two of the morning"],
    ["the small hours of Monday night", "first light on Tuesday morning"],
  ]) {
    expect(applyOperations(at({ ...DUSK, timeOfDay: from! }), [set(0, null, to!)]).next.storyTime?.timeOfDay).toBe(to!);
  }
  expect(applyOperations(at({ ...DUSK, timeOfDay: "past midnight" }), [set(0, null, "late afternoon")]).ignored).toHaveLength(1);
});

test("talk under words only said again still moves the clock past their hour", () => {
  let time = { day: 1, date: "9th of Shravan", timeOfDay: "a little before ten", hours: 9.9 } as NonNullable<State["storyTime"]>;
  for (let n = 0; n < 20; n++) time = applyOperations(at(time), [set(0, null, "a little before ten", 0.0125)]).next.storyTime!;
  expect(time.hours).toBeCloseTo(10.15);
});

test("a time on the night before puts the clock back over midnight, not on to that hour of the next night", () => {
  const past = { day: 2, date: "January 1, 2026", timeOfDay: "just after midnight", hours: 24.98 };
  const back = { day: 1, date: "December 31, 2025", timeOfDay: "11 p.m.", hours: 23 };
  expect(applyOperations(at(past), [set(0, "December 31, 2025", "11 p.m.", 0)]).next.storyTime).toEqual(back);
  expect(applyEdit(at(past), { edit: "storyTime", date: "December 31, 2025", timeOfDay: "11 p.m." }).storyTime).toEqual(back);
  expect(applyEdit(at({ ...past, date: "4th of Thaw" }), { edit: "storyTime", date: "3rd of Thaw", timeOfDay: "11 p.m." }).storyTime?.hours).toBe(23);
  // Not from the evening, as a story starting its day over isn't put right by it, nor to a date further off.
  expect(applyEdit(at({ ...past, hours: 44 }), { edit: "storyTime", date: "December 31, 2025", timeOfDay: "dawn" }).storyTime?.day).toBe(2);
  expect(applyEdit(at(past), { edit: "storyTime", date: "December 25, 2025", timeOfDay: "11 p.m." }).storyTime?.day).toBe(2);
});

test("a Save from before Story Time starts counting from day 1", () => {
  expect(applyOperations(at(null), [set(0, "3rd of Lowtide", "dusk")]).next.storyTime).toMatchObject({ day: 1, date: "3rd of Lowtide", timeOfDay: "dusk" });
});

test("the player's edit changes the date and time of day, never the day count", () => {
  expect(applyEdit(at(DUSK), { edit: "storyTime", date: "9th of Lowtide", timeOfDay: "noon" }).storyTime).toEqual({
    day: 3,
    date: "9th of Lowtide",
    timeOfDay: "noon",
  });
});

test("the player's edit of the time of day moves the clock to it, and an edit of the date alone keeps the clock", () => {
  const clocked = { ...DUSK, hours: 66 };
  expect(clockOf(applyEdit(at(clocked), { edit: "storyTime", date: DUSK.date, timeOfDay: "noon" }).storyTime)).toBe(60);
  expect(applyEdit(at(clocked), { edit: "storyTime", date: "4th of Lowtide", timeOfDay: "dusk" }).storyTime?.hours).toBe(66);
});

const prompt = (storyTime: State["storyTime"], played: boolean) =>
  assemblePrompt({
    save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
    state: at(storyTime),
    messages: played
      ? [
          { id: 1, role: "player", text: "I wait." },
          { id: 2, role: "narrator", text: "Rain." },
        ]
      : [],
    modelInstructions: "",
    input: "I wait.",
    responseSchema: "{}",
    promptStyle: null,
  })
    .map(({ content }) => content)
    .join("\n");

test("the Narrator is asked to set a missing Story Time only in a story already under way", () => {
  expect(prompt(null, true)).toContain("storyTime is null, so set it now");
  expect(prompt(null, false)).not.toContain("storyTime is null");
  expect(prompt(DUSK, true)).not.toContain("storyTime is null");
  expect(prompt(DUSK, true)).toContain('"storyTime":{"day":3,"date":"3rd of Lowtide","timeOfDay":"dusk"}');
});

test("each Scene Memory opens with the Story Time its scene began at, and one from before Story Time has none", () => {
  const text = assemblePrompt({
    save: { worldBrief: "A drowned city", pc: { name: "Ash" }, startingHook: "" },
    state: {
      ...at(DUSK),
      sceneMemories: [
        { firstMessage: 1, lastMessage: 4, text: "Ash met Hesper." },
        { firstMessage: 5, lastMessage: 8, text: "Ash crossed the bay." },
      ],
    },
    messages: [],
    memoryTimes: { 5: "3rd of Lowtide, dusk" },
    modelInstructions: "",
    input: "I wait.",
    responseSchema: "{}",
    promptStyle: null,
  })
    .map(({ content }) => content)
    .join("\n");

  expect(text).toContain(JSON.stringify(["Ash met Hesper.", "3rd of Lowtide, dusk: Ash crossed the bay."]));
  expect(text).toContain("for anything earlier to the date its Scene Memory opens with");
});

test("a memory is dated from the Story Time just before its first Message, as that Message's Turn may move time on", () => {
  const folder = tempFolder();
  const saves = saveStore(join(folder.path, "Saves"));
  const id = saves.create({ worldBrief: "A drowned city", pc: { name: "Ash" } });
  const play = (storyTime: State["storyTime"]) =>
    saves.commitTurn(id, saves.latestMessageId(id), "I wait.", "Rain.", undefined, (state) => ({ ...state, storyTime }));
  play(null);
  play(DUSK);
  play({ day: 4, date: "4th of Lowtide", timeOfDay: "dawn" });

  // 4 is the reply that set dusk, and 6 the one that moved on to dawn.
  expect(saves.storyTimesAt(id, [1, 4, 5, 6])).toEqual({ 5: "3rd of Lowtide, dusk", 6: "3rd of Lowtide, dusk" });
  folder.remove();
});

test("people are asked to stay true to what they said they intend, time included", () => {
  expect(prompt(DUSK, true)).toContain("People stay true to what they have said, intend and feel");
});

test("the clock adds each reply's hours_passed, or the hours its words moved on, and never falls short of the days passed", () => {
  const clock = (state: State, operation: StateOperation) => applyOperations(state, [operation]).next.storyTime?.hours;
  // From a Save without one, its day and time of day: day 3 at dusk is 66.
  expect(clock(at(DUSK), set(0, null, "night", 2))).toBe(68);
  expect(clock(at(DUSK), set(0, null, "night"))).toBe(70);
  expect(clock(at({ ...DUSK, hours: 66 }), set(1, "4th of Lowtide", "the third bell"))).toBe(72);
  expect(clock(at({ ...DUSK, hours: 66 }), set(0, null, "the third bell", 0.5))).toBe(66.5);
  // Hours that reach the new day keep their hour, as words for late night after midnight read as 10 pm put it a day on.
  expect(clock(at({ ...DUSK, hours: 66 }), set(1, "4th of Lowtide", "deep in the night", 8))).toBe(74);
  // A first Story Time is its own hour, whatever hours_passed says.
  expect(clock(at(null), set(0, "1st of Lowtide", "9 am", 8))).toBe(9);
  // Hours over-counted on talk never put an afternoon on the next day.
  const afternoon = applyOperations(at({ ...DUSK, timeOfDay: "afternoon", hours: 63 }), [set(0, null, "late afternoon", 12)]).next.storyTime;
  expect(afternoon).toMatchObject({ day: 3, hours: 75 });
  expect(afternoon).not.toHaveProperty("dateDue");
  // Set back to a clock time the words give when far from it, so an over-count never later rolls the day on words with no hour.
  const drifted = applyOperations(at({ day: 1, date: "1st of Lowtide", timeOfDay: "7 pm", hours: 19 }), [set(0, null, "8 pm", 20)]).next;
  expect(drifted.storyTime).toMatchObject({ day: 1, hours: 20 });
  expect(applyOperations(drifted, [set(0, null, "a little later")]).next.storyTime).toMatchObject({ day: 1, hours: 20 });
  // A running total given as hours_passed moves it by the words instead.
  expect(clock(at({ ...DUSK, hours: 66 }), set(0, null, "night", 29.65))).toBe(70);
});

test("a day the hours and words don't reach is refused, keeping the date, as a ten-yard walk was given the next day", () => {
  const dawn = at({ day: 1, date: "Tuesday, 6th June", timeOfDay: "a quarter to six in the morning", hours: 5.75 });
  const walk = applyOperations(dawn, [set(1, "Wednesday, 7th June", "a quarter past six in the morning", 0.25)]).next.storyTime;
  expect(walk).toMatchObject({ day: 1, date: "Tuesday, 6th June", hours: 6 });
  // A night slept through, or a reply that gives no hours, still moves the day on.
  expect(applyOperations(dawn, [set(1, "Wednesday, 7th June", "dawn", 24)]).next.storyTime).toMatchObject({ day: 2, date: "Wednesday, 7th June" });
  expect(applyOperations(dawn, [set(1, "Wednesday, 7th June", "dawn")]).next.storyTime).toMatchObject({ day: 2, date: "Wednesday, 7th June" });
});

test("a jump of two days or more with a new date is kept, though its hours don't reach a day", () => {
  const dawn = at({ day: 11, date: "Thursday, 25th October", timeOfDay: "dawn", hours: 240 });
  const saturday = applyOperations(dawn, [set(2, "Saturday, 27th October", "late morning", 5)]).next.storyTime;
  expect(saturday).toMatchObject({ day: 13, date: "Saturday, 27th October", timeOfDay: "late morning" });
  expect(saturday!.hours).toBeGreaterThan(12 * 24 + 6);
  // Not the day count given as days passed, a date written another way, or one gone back.
  for (const [days, date] of [
    [11, "Friday, 26th October"],
    [2, "Thursday 25 October"],
    [2, "Tuesday, 23rd October"],
  ] as const)
    expect(applyOperations(dawn, [set(days, date, "late morning", 5)]).next.storyTime).toMatchObject({ day: 11, date: "Thursday, 25th October" });
});

test("a long skip is kept when its date is a day out or in another month, so the hidden plots move with it", () => {
  const thaw = at({ day: 21, date: "The 19th day of Thaw, Year 413", timeOfDay: "morning", hours: 487.25 });
  const skip = (days: number, date: string, hours = 0, from = thaw) => applyOperations(from, [set(days, date, "evening", hours)]).next.storyTime;
  // The dates' own count, where they can be told apart.
  expect(skip(3, "The 23rd day of Thaw, Year 413", 8)).toMatchObject({ day: 25, date: "The 23rd day of Thaw, Year 413" });
  const winter = skip(30, "The 19th day of Lowtide, Year 413");
  expect(winter).toMatchObject({ day: 51, date: "The 19th day of Lowtide, Year 413" });
  expect(winter!.hours).toBeGreaterThan(50 * 24);
  const monthEnd = at({ day: 2, date: "The 30th day of Thaw, Year 413", timeOfDay: "noon", hours: 36 });
  expect(skip(3, "The 2nd day of Thaw, Year 413", 0, monthEnd)).toMatchObject({ day: 5 });
  // The clock stays within the day the dates give.
  const short = skip(3, "The 21st day of Thaw, Year 413", 72)!;
  expect(short.day).toBe(23);
  expect(Math.floor(short.hours! / 24)).toBe(22);
  // The day count given as days passed, over a month's end, before the skip or after it, and dates that tell no day.
  const kept = { day: 21, date: "The 19th day of Thaw, Year 413" };
  for (const [days, date] of [
    [21, "The 1st day of Lowtide, Year 413"],
    [31, "The 29th day of Lowtide, Year 413"],
    [21, "Midsummer Day"],
    // The same month without its year, a day back.
    [2, "The 18th of Thaw"],
  ] as const)
    expect(skip(days, date)).toMatchObject(kept);
  const fourth = at({ day: 4, date: "30th of Thaw", timeOfDay: "evening", hours: 90 });
  expect(skip(4, "1st of Lowtide", 1, fourth)).toMatchObject({ day: 4 });
  // A date still due from a skip before is caught up by the days given alone.
  const due = at({ day: 13, date: "10th of Thaw", timeOfDay: "noon", hours: 300, dateDue: true });
  expect(skip(2, "15th of Thaw", 0, due)!.day).toBeLessThan(16);
});

test("a clock time past midnight with no hours given moves the day on, and one going back within the day is refused", () => {
  const late = at({ day: 1, date: "1st of Lowtide", timeOfDay: "11 pm", hours: 23 });
  expect(applyOperations(late, [set(0, null, "1 am")]).next.storyTime).toMatchObject({ day: 2, hours: 25, dateDue: true });
  const afternoon = at({ day: 1, date: "1st of Lowtide", timeOfDay: "3 pm", hours: 15 });
  const back = applyOperations(afternoon, [set(0, null, "9 am")]);
  expect(back.next.storyTime).toEqual(afternoon.storyTime);
  expect(back.ignored).toEqual([{ op: "set_story_time", reason: "earlier than now" }]);
});

test("the Narrator reads storyTime's hours as the 24-hour time they reached, as it read its own noon back as past midnight", () => {
  expect(withClock({ day: 1, date: "6th June", timeOfDay: "a quarter past twelve", hours: 12.25 })).toEqual({
    day: 1,
    date: "6th June",
    timeOfDay: "a quarter past twelve",
    clock: "12:15",
  });
  expect(withClock({ day: 3, date: "8th June", timeOfDay: "dawn", hours: 53.999 })).toMatchObject({ clock: "06:00" });
  expect(withClock(DUSK)).toEqual(DUSK);
  expect(withClock(null)).toBeNull();
});

test("a time of day in words reads as its clock hour, as a clock reading only digits started the small hours at noon", () => {
  for (const [words, hour] of [
    ["four in the morning, full dark", 4],
    ["about half past five in the morning", 5.5],
    ["a quarter to twelve in the morning", 11.75],
    ["a quarter past twelve in the morning", 0.25],
    ["going on nine in the morning, still dark", 9],
    ["five minutes to nine in the morning", 8 + 55 / 60],
    ["a quarter past eight in the evening", 20.25],
    ["eleven at night", 23],
    ["two at night", 2],
    ["twelve in the afternoon", 12],
    ["small hours, dark", 2],
    ["the third bell", undefined],
  ] as const) {
    expect(hourOf(words)).toBe(hour);
  }
});

test("a night passed is a new day though the clock already ran past midnight with its words still before it", () => {
  const before = { ...openingState, storyTime: { day: 1, date: "Monday, 15th", timeOfDay: "a few minutes to midnight", hours: 24.05 } };
  const { next } = applyOperations(before, [
    { op: "set_story_time", days_passed: 1, hours_passed: 6.4, date: "Tuesday, 16th", time_of_day: "twenty past six in the morning" },
  ]);
  expect(next.storyTime).toMatchObject({ day: 2, date: "Tuesday, 16th", timeOfDay: "twenty past six in the morning" });
});

test("a short walk after talk over-counted past midnight is no new day, however the reply dates it", () => {
  const before = { ...openingState, storyTime: { day: 1, date: "Monday, 15th", timeOfDay: "evening", hours: 24.5 } };
  const { next } = applyOperations(before, [{ op: "set_story_time", days_passed: 1, hours_passed: 0.17, date: "Tuesday, 16th", time_of_day: "evening" }]);
  expect(next.storyTime).toMatchObject({ day: 1, date: "Monday, 15th" });
});

test("words that name the morning for an afternoon never set the clock back half a day, as noon became midnight", () => {
  const at = (timeOfDay: string, hours: number) => ({
    ...openingState,
    storyTime: { day: 1, date: "6th June", timeOfDay, hours },
  });
  const move = (hours_passed: number, time_of_day: string) => ({ op: "set_story_time" as const, days_passed: 0, hours_passed, time_of_day, date: null });
  const noon = applyOperations(at("about six minutes to twelve", 11.9), [move(0.75, "about a quarter to one in the morning")]).next;
  expect(noon.storyTime?.hours).toBeCloseTo(12.65);
  // Nor are the wrong words kept, as the next reply's hours would be told by them.
  const { next } = applyOperations(noon, [{ op: "set_story_time", days_passed: 0, hours_passed: null, time_of_day: "two in the afternoon", date: null }]);
  expect(next.storyTime).toMatchObject({ timeOfDay: "two in the afternoon" });
  expect(next.storyTime!.hours).toBeLessThan(15);
  // A night whose hours were over-counted is still set back to its morning.
  const night = applyOperations(at("five in the afternoon", 17), [
    { op: "set_story_time", days_passed: 1, hours_passed: 24, time_of_day: "six in the morning", date: "7th June" },
  ]).next;
  expect(night.storyTime).toMatchObject({ day: 2, hours: 30 });
  // Words a few hours off the count still set it, as it must never drift from what the page says.
  const drifted = applyOperations(at("a while later", 17), [move(0.1, "eleven in the morning")]).next;
  expect(drifted.storyTime?.hours).toBe(11);
});

test("a night's words past midnight are the next day however far the count is short, and words before it are not", () => {
  const night = (hours: number, timeOfDay = "late night") => at({ day: 2, date: "7th of Dry Month", timeOfDay, hours });
  const after = (state: ReturnType<typeof night>, words: string, hours: number, days = 0, date: string | null = null) =>
    applyOperations(state, [set(days, date, words, hours)]).next.storyTime!;
  const past = after(night(47.79999), "just past midnight", 0.2);
  expect(past).toMatchObject({ day: 3, dateDue: true });
  expect(past.hours).toBeGreaterThanOrEqual(48);
  // And on from there, never back a day.
  expect(after({ ...night(0), storyTime: past }, "going on one in the morning", 0.5).hours).toBeGreaterThanOrEqual(48);
  expect(after(night(47), "a quarter past twelve at night", 0.5)).toMatchObject({ day: 3 });
  expect(after(night(47, "eleven at night"), "six in the morning", 7)).toMatchObject({ day: 3 });
  // The date it gives is the new day's, once.
  expect(after(night(47.8), "just past midnight", 0.2, 1, "8th of Dry Month")).toMatchObject({ day: 3, date: "8th of Dry Month" });
  expect(after(night(47.8), "just past midnight", 0.2, 1, "8th of Dry Month").dateDue).toBeUndefined();
  // Turned once, though the small hours are called late at night.
  expect(after({ ...night(0), storyTime: { day: 3, date: "8th of Dry Month", timeOfDay: "late at night", hours: 49 } }, "one in the morning", 0.5).day).toBe(3);
  // Only "night" after a late hour is no hour back.
  expect(after(night(47.6, "nearly midnight"), "late at night", 0.2)).toMatchObject({ timeOfDay: "late at night", day: 2 });
  // Still the night before.
  for (const words of ["a few minutes to midnight", "nearly midnight", "not yet midnight"])
    expect([words, after(night(47.5), words, 0.2).day]).toEqual([words, 2]);
});

test("words before noon after words past it are refused as earlier than now, and past noon to before the next one isn't", () => {
  const pastNoon = at({ day: 1, date: "1st of Lowtide", timeOfDay: "a little past the half past noon", hours: 12.75 });
  const back = applyOperations(pastNoon, [set(0, null, "a little before the noon tide", 0.1)]);
  expect(back.next.storyTime).toEqual(pastNoon.storyTime);
  expect(back.ignored).toEqual([{ op: "set_story_time", reason: "earlier than now" }]);
  expect(
    applyOperations(at({ ...pastNoon.storyTime!, timeOfDay: "nearly noon", hours: 11.75 }), [set(0, null, "just past noon", 0.5)]).next.storyTime?.timeOfDay,
  ).toBe("just past noon");
  expect(hourOf("the afternoon")).toBe(15);
});

test("a bare hour reads as the part of the day its words or the clock are in, so going back by one is refused", () => {
  expect(hourOf("dusk, past eight")).toBe(20);
  expect(hourOf("a little past six, first light")).toBe(6);
  expect(hourOf("nearly two hours past dusk")).toBe(18);
  expect(hourOf("a little past six")).toBeUndefined();
  expect(hourOf("a little past six", 17)).toBe(18);
  expect(hourOf("a quarter past five", 4)).toBeCloseTo(5.25);
  expect(hourOf("a little before nine", 20)).toBeCloseTo(20.95);
  const at = (timeOfDay: string, hours: number) => ({ ...openingState, storyTime: { day: 1, date: "6th June", timeOfDay, hours } });
  const refused = (timeOfDay: string, hours: number, next: string, passed: number) =>
    applyOperations(at(timeOfDay, hours), [set(0, null, next, passed)]).ignored.some(({ reason }) => reason === "earlier than now");
  expect(refused("a little past six", 18.2, "a little before six", 0.3)).toBe(true);
  expect(refused("a little past eleven", 23.1, "a little before eleven", 0.2)).toBe(true);
  expect(refused("a little past six", 18.2, "a little past seven", 1)).toBe(false);
  // Words a hair before what was said past, as "a little past mid-morning" then "a little before mid-morning".
  expect(refused("a little past mid-morning", 9.5, "a little before mid-morning", 0.7)).toBe(true);
  // A vague word against an hour gives an hour or so either way.
  expect(refused("afternoon", 15, "a little past two", 0.1)).toBe(false);
});

test("words well ahead of a count the reply moved little move the clock on to them, and never back", () => {
  const near = { day: 1, date: "23rd of Lowtide", timeOfDay: "near the third watch of the night", hours: 23.75 };
  const hoursAfter = (from: NonNullable<State["storyTime"]>, operation: StateOperation) => applyOperations(at(from), [operation]).next.storyTime!.hours;
  // A night passed to the window greying with 0.3 hours is the small hours of the next day, not just past midnight.
  const greying = applyOperations(at(near), [set(0, null, "before the third watch ends, the window greying", 0.3)]).next.storyTime;
  expect(greying).toMatchObject({ day: 2, date: near.date, dateDue: true });
  expect(greying!.hours).toBeCloseTo(28.5);
  const deep = { day: 2, date: "24th of Lowtide", timeOfDay: "deep in the night, before dawn", hours: 26.35 };
  expect(hoursAfter(deep, set(0, null, "near dawn, before the gate is opened", 0.1))).toBeCloseTo(28.95);
  // A bare hour is the hour itself; a broad part of the day the start of its span.
  expect(hoursAfter({ ...DUSK, timeOfDay: "afternoon", hours: 63 }, set(0, null, "a little past seven", 0.1))).toBeCloseTo(67);
  expect(hoursAfter({ ...DUSK, hours: 66 }, set(0, null, "night", 0.1))).toBeCloseTo(69);
  // Not back to vague words' hour, nor on to words left behind, nor where the words are near the count.
  expect(hoursAfter({ ...deep, timeOfDay: "past midnight" }, set(0, null, "deep in the night", 0.5))).toBeCloseTo(26.85);
  expect(hoursAfter({ ...near, timeOfDay: "evening, by the fire" }, set(0, null, "evening, by the fire", 0.1))).toBeCloseTo(23.85);
  expect(hoursAfter({ ...deep, hours: 28 }, set(0, null, "dawn", 0.1))).toBeCloseTo(28.1);
  // Nor on from hours the reply itself over-counted, with the words left at the afternoon.
  expect(hoursAfter({ ...DUSK, timeOfDay: "afternoon", hours: 63 }, set(0, null, "late afternoon", 12))).toBe(75);
});

test("a count moved on past midnight to the words rolls the day once, with the date to come", () => {
  const small = { day: 1, date: "23rd of Lowtide", timeOfDay: "the small hours", hours: 23.5 };
  expect(applyOperations(at(small), [set(0, null, "dawn", 0.2)]).next.storyTime).toMatchObject({ day: 2, hours: 29, dateDue: true });
  // A sleep given half an hour.
  const night = { ...small, timeOfDay: "night", hours: 22.5 };
  expect(applyOperations(at(night), [set(0, null, "morning", 0.5)]).next.storyTime).toMatchObject({ day: 2, hours: 32, dateDue: true });
  // With its day and date given, no second day.
  expect(applyOperations(at(night), [set(1, "24th of Lowtide", "morning", 0.5)]).next.storyTime).toMatchObject({ day: 2, date: "24th of Lowtide" });
});

test("words only naming what's to come, repeated, or going back from the evening to dawn don't move the count on", () => {
  const night = { day: 1, date: "23rd of Lowtide", timeOfDay: "night", hours: 23 };
  // Not on to dawn, nor to the next day: the night it still is.
  expect(applyOperations(at(night), [set(0, null, "night, hours before dawn", 0.1)]).next.storyTime).toEqual({
    ...night,
    timeOfDay: "night, hours before dawn",
    hours: 23.1,
  });
  expect(applyOperations(at({ ...night, hours: 21 }), [set(0, null, "night, waiting until dawn", 0.1)]).next.storyTime).toEqual({
    ...night,
    timeOfDay: "night, waiting until dawn",
    hours: 21.1,
  });
  // The part of the day the words are in, or the hour itself between it and the one to come; only the one to come where it's all.
  expect([hourOf("night, hours before dawn"), hourOf("night, hours before dawn", 2), hourOf("an hour before dawn", 23)]).toEqual([22, 2, 5.95]);
  // Past both, the nearer; and a bare hour by the part to come, from the first Story Time too.
  expect([hourOf("night, hours before dawn", 7), hourOf("night, before dawn, about five"), hourOf("evening, before night, about nine")]).toEqual([5.95, 5, 21]);
  expect([hourOf("night, long before dawn, about eleven", 22.8), hourOf("early morning, before dawn")]).toEqual([23, 5.95]);
  expect(applyOperations(at(null), [set(0, "23rd of Lowtide", "night, before dawn, about five", 0)]).next.storyTime!.hours).toBe(5);
  const before = { day: 2, date: "24th of Lowtide", timeOfDay: "deep in the night, before dawn", hours: 26.35 };
  expect(applyOperations(at(before), [set(0, null, before.timeOfDay, 0.1)]).next.storyTime!.hours).toBeCloseTo(26.45);
  expect(applyOperations(at({ ...night, timeOfDay: "evening", hours: 19 }), [set(0, null, "dawn", 0.1)]).ignored).toEqual([
    { op: "set_story_time", reason: "earlier than now" },
  ]);
  // Early morning is the start of the morning, not nine.
  expect(
    applyOperations(at({ ...before, timeOfDay: "the small hours", hours: 26 }), [set(0, null, "early morning, still dark", 0.1)]).next.storyTime!.hours,
  ).toBeCloseTo(29);
});

test("grey light is dawn only in the night, so grey at dusk or in the day is no hour and isn't refused as going back", () => {
  expect(applyOperations(at({ ...DUSK, timeOfDay: "dusk", hours: 66.5 }), [set(0, null, "the last grey light", 0.1)]).next.storyTime).toMatchObject({
    day: 3,
    hours: 66.6,
  });
  for (const words of ["overcast and grey", "a grey, wet afternoon", "grey light, rain on the shutters"]) {
    const { next, ignored } = applyOperations(at({ ...DUSK, timeOfDay: "afternoon", hours: 62 }), [set(0, null, words, 0.1)]);
    expect(ignored).toEqual([]);
    expect(next.storyTime!.hours).toBeCloseTo(62.1);
  }
});

test("the count never runs past an hour the words haven't reached, so a plan due at it doesn't fall early", () => {
  const before = { day: 1, date: "9th of Shravan", timeOfDay: "a little before ten", hours: 9.9 };
  // A reply's hours past ten under words still before it hold at the words' hour, and again for the next.
  const held = applyOperations(at(before), [set(0, null, "a little before ten", 0.3)]).next.storyTime!;
  expect(held.hours).toBeCloseTo(9.95);
  expect(applyOperations(at(held), [set(0, null, "a little before ten", 0.1)]).next.storyTime!.hours).toBeCloseTo(9.95);
  // Nearly midnight stays the day it is.
  const midnight = applyOperations(at({ ...before, timeOfDay: "nearly midnight", hours: 23.8 }), [set(0, null, "five to twelve", 0.4)]).next.storyTime!;
  expect([midnight.day, midnight.hours]).toEqual([1, expect.closeTo(23 + 55 / 60)]);
  // Parts of the day said before their hour too, and never back from where the clock already was.
  expect(applyOperations(at({ ...before, timeOfDay: "late morning", hours: 11.9 }), [set(0, null, "nearly noon", 0.3)]).next.storyTime!.hours).toBeCloseTo(
    11.95,
  );
  expect(applyOperations(at({ ...before, hours: 10.1 }), [set(0, null, "a little before ten", 0.1)]).next.storyTime!.hours).toBeCloseTo(10.1);
  // Words reaching the hour, or past it, or half an hour past it, leave the count as it is.
  expect(applyOperations(at(before), [set(0, null, "just past ten", 0.3)]).next.storyTime!.hours).toBeCloseTo(10.2);
  expect(applyOperations(at(before), [set(0, null, "about ten", 0.3)]).next.storyTime!.hours).toBeCloseTo(10.2);
  expect(applyOperations(at(before), [set(0, null, "a little before ten", 0.8)]).next.storyTime!.hours).toBeCloseTo(10.7);
  // A clock time off the hour holds too; words of what's still to come, or a new day the reply gave, don't.
  expect(applyOperations(at({ ...before, timeOfDay: "9:20 pm", hours: 21.4 }), [set(0, null, "9:30 pm", 0.8)]).next.storyTime!.hours).toBeCloseTo(21.5);
  expect(
    applyOperations(at({ ...before, timeOfDay: "night", hours: 5.5 }), [set(0, null, "night, an hour before dawn", 0.8)]).next.storyTime!.hours,
  ).toBeCloseTo(6.3);
  const nextDay = applyOperations(at({ ...before, timeOfDay: "nearly midnight", hours: 23.8 }), [set(1, "10th of Shravan", "five to twelve", 0.4)]).next
    .storyTime!;
  expect([nextDay.day, nextDay.hours]).toEqual([2, expect.closeTo(24.2)]);
});

test("grey light in the evening stays that evening, and a step with no hours counts from the clock, not the old words", () => {
  const night = { day: 1, date: "23rd of Lowtide", timeOfDay: "night", hours: 23 };
  const after = (from: NonNullable<State["storyTime"]>, words: string, passed: number | null) =>
    applyOperations(at(from), [set(0, null, words, passed)]).next.storyTime;
  expect(after({ ...night, timeOfDay: "evening", hours: 20.5 }, "grey light through the rain", 0.2)).toMatchObject({ day: 1, hours: 20.7 });
  expect(after(night, "night, hours before dawn", null)).toMatchObject({ day: 1, hours: 23 });
  expect(after(night, "late night, nearly midnight", null)).toMatchObject({ day: 1, hours: 23.5 });
  // Nor a clock past midnight under night words, nor evening words gone to the morning with a clock past eight.
  expect(after({ ...night, hours: 24.3 }, "deep night", null)).toMatchObject({ day: 1, hours: 24.3 });
  expect(applyOperations(at({ ...night, timeOfDay: "evening", hours: 20.3 }), [set(0, null, "morning", null)]).next.storyTime).toMatchObject({ day: 1 });
  // Grey light late at night is still the dawn coming.
  expect(after({ ...night, hours: 23.5 }, "the window greying", 0.3)).toMatchObject({ day: 2, hours: 28.5 });
});
