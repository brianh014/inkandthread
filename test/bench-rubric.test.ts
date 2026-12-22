import { describe, expect, test } from "bun:test";
import { capsOf, FEATURES, JudgeAnswer, JudgeReply, MISTAKES, RUBRIC, scorePlay, weigh } from "../bench/rubric";

// Every feature audited, faulty where a mistake names it.
const audited = (mistakes: unknown[]) =>
  Object.fromEntries(
    Object.keys(FEATURES).map((key) => [
      key,
      mistakes.some((mistake) => ((mistake as { features?: string[] }).features ?? []).includes(key)) ? "faulty" : "ok",
    ]),
  );
const reply = (scores: Partial<Record<keyof typeof RUBRIC, number>> = {}, mistakes: unknown[] = [], extra: object = {}) => ({
  mistakes,
  audit: audited(mistakes),
  scores: Object.fromEntries(Object.keys(RUBRIC).map((key) => [key, { score: scores[key as keyof typeof RUBRIC] ?? 7, reason: "r" }])),
  happened: { npcDied: false, pcInMortalDanger: false },
  ...extra,
});
const mistake = (kind: string, weight: "major" | "minor", feature?: string) => ({
  kind,
  weight,
  where: "M2",
  note: "n",
  ...(feature && { features: [feature] }),
});
const scored = (value: object, turns = 50) => scorePlay(JudgeReply.parse(value), turns);

describe("scorePlay", () => {
  test("a clean play keeps its scores, and the overall is their mean", () => {
    const flat = scored(reply());
    expect(flat["judge.secrets"]).toBe(7);
    expect(flat["judge.overall"]).toBe(7);
    expect(flat["judge.craft"]).toBe(7);
    expect(flat["mistakes.major"]).toBe(0);
  });

  test("one major leak caps secrets and surprise at 4, keeping the judge's own, but leaves the genre score to the judge", () => {
    const flat = scored(reply({ secrets: 6, surprise: 8 }, [mistake("secret", "major")], { mystery: { score: 7, reason: "r" } }));
    expect(flat["judge.secrets"]).toBe(4);
    expect(flat["judge.surprise"]).toBe(4);
    expect(flat["judge.mystery"]).toBe(7);
    expect(flat["judge.raw.surprise"]).toBe(8);
    expect(flat["judge.craft"]).toBeGreaterThan(flat["judge.overall"]!);
  });

  test("minors never cap, however many", () => {
    const fiveIn50 = scored(
      reply(
        {},
        Array.from({ length: 5 }, () => mistake("contradiction", "minor")),
      ),
    );
    expect(fiveIn50["judge.continuity"]).toBe(7);
  });

  test("capsOf names each capped item, its cap and the majors behind it", () => {
    const parsed = JudgeReply.parse(reply({ surprise: 8 }, [mistake("secret", "major"), mistake("secret", "minor")]));
    const caps = capsOf(parsed);
    expect(caps.map(({ item, at, from }) => `${item} ${from}→${at}`)).toEqual(["surprise 8→4", "secrets 7→4"]);
    expect(caps[0]!.behind).toHaveLength(1);
  });

  test("knowledge crossing caps secrets but not characters, which only a character mistake caps", () => {
    const flat = scored(reply({}, [mistake("knowledge", "major")]));
    expect(flat["judge.secrets"]).toBe(4);
    expect(flat["judge.characters"]).toBe(7);
    expect(scored(reply({}, [mistake("character", "major")]))["judge.characters"]).toBe(4);
  });

  test("a restart caps continuity and pacing at 3", () => {
    const flat = scored(reply({}, [mistake("restart", "major")]));
    expect(flat["judge.continuity"]).toBe(3);
    expect(flat["judge.pacing"]).toBe(3);
  });

  test("each major costs 0.1 flat, whatever the length, up to 1", () => {
    const one = scored(reply({}, [mistake("character", "major")]), 50);
    const longer = scored(reply({}, [mistake("character", "major")]), 100);
    // characters capped 7 → 4 lowers the mean by 3/11.5, as pictures count half, then 0.1 off.
    expect(one["judge.overall"]).toBeCloseTo(7 - 3 / 11.5 - 0.1);
    expect(longer["judge.overall"]).toBeCloseTo(one["judge.overall"]!);
    // A picture's major costs half of that, in its item and its penalty, as players forgive pictures sooner.
    const picture = scored(reply({}, [mistake("picture", "major")]), 50);
    expect(picture["judge.overall"]).toBeCloseTo(7 - 1.5 / 11.5 - 0.05);
    const many = scored(
      reply(
        {},
        Array.from({ length: 20 }, () => mistake("pcVoiced", "major")),
      ),
    );
    expect(many["judge.overall"]).toBeCloseTo(7 - 3 / 11.5 - 1);
  });

  test("minors cost at most 0.2, and the overall never drops below 1", () => {
    const flat = scored(
      reply(
        {},
        Array.from({ length: 200 }, () => mistake("state", "minor", "npcKnows")),
      ),
      50,
    );
    expect(flat["judge.overall"]).toBeCloseTo(7 - 0.2);
    const worst = scored(
      reply(
        Object.fromEntries(Object.keys(RUBRIC).map((key) => [key, 1])),
        Object.keys(MISTAKES).map((kind) => mistake(kind, "major", kind === "state" ? "npcKnows" : undefined)),
      ),
    );
    expect(worst["judge.overall"]).toBe(1);
  });

  test("the tally counts per 10 Turns and by kind", () => {
    const flat = scored(reply({}, [mistake("secret", "major"), mistake("knowledge", "minor"), mistake("knowledge", "minor")]), 40);
    expect(flat["mistakes.major"]).toBe(0.25);
    expect(flat["mistakes.minor"]).toBe(0.5);
    expect(flat["mistakeCount.knowledge"]).toBe(2);
    expect(flat["mistakeCount.restart"]).toBe(0);
    const both = scored(reply({}, [mistake("secret", "major"), mistake("picture", "major"), mistake("picture", "minor")]), 40);
    expect([both["mistakes.textMajor"], both["mistakes.pictureMajor"], both["mistakes.textMinor"], both["mistakes.pictureMinor"]]).toEqual([
      0.25, 0.25, 0, 0.25,
    ]);
  });
});

describe("JudgeReply refuses", () => {
  test("a state mistake without its feature", () => {
    expect(JudgeReply.safeParse(reply({}, [mistake("state", "minor")])).success).toBe(false);
  });
  test("a state mistake on a feature the audit calls ok", () => {
    const named = [mistake("state", "minor", "looseEnds")];
    expect(JudgeReply.safeParse(reply({}, named, { audit: { ...audited(named), looseEnds: "ok" } })).success).toBe(false);
  });
  test("a feature audited faulty with no mistake naming it, or an audit missing a feature", () => {
    expect(JudgeReply.safeParse(reply({}, [], { audit: { ...audited([]), lore: "faulty" } })).success).toBe(false);
    const { lore: _, ...short } = audited([]);
    expect(JudgeReply.safeParse(reply({}, [], { audit: short })).success).toBe(false);
  });
  test("no mistakes when a mistake-driven item scores 6 or lower", () => {
    expect(JudgeReply.safeParse(reply({ secrets: 5 })).success).toBe(false);
    expect(JudgeReply.safeParse(reply({ prose: 5 })).success).toBe(true);
  });
  test("a low score whose listed mistakes are all of kinds that don't touch it", () => {
    expect(JudgeReply.safeParse(reply({ agency: 4 }, [mistake("picture", "minor")])).success).toBe(false);
    expect(JudgeReply.safeParse(reply({ agency: 4 }, [mistake("pcVoiced", "minor")])).success).toBe(true);
  });
  test("but takes a character mistake behind characters, and any mistake naming a feature behind state", () => {
    expect(JudgeReply.safeParse(reply({ characters: 4 }, [mistake("character", "minor")])).success).toBe(true);
    expect(JudgeReply.safeParse(reply({ state: 4 }, [mistake("secret", "minor", "choices")])).success).toBe(true);
  });
  test("a place that is neither a Message nor a round", () => {
    expect(JudgeReply.safeParse(reply({}, [{ ...mistake("secret", "major"), where: "early on" }])).success).toBe(false);
    expect(JudgeReply.safeParse(reply({}, [{ ...mistake("picture", "minor"), where: "Portrait of Kit" }])).success).toBe(true);
  });
});

// A transcript as `transcript()` in bench/bench.ts writes one, cut to what weigh reads.
const TRANSCRIPT = `# The Gate

Setup.

## Plot Threads at the start (hidden)

- The steward drowned the apprentice to hide the flooded vault.

## The story

**Narrator (M1):** Rabi waits at the gate. A knotted cord hangs from the ring.

**Player (M2):** I read the knot aloud.

**Narrator (M3):** Rabi says, “The steward drowned him — I saw it.” Her men look away… then go.

> Hidden Check: read the knot (difficulty Moderate, rolled 12): success

> Picture prompt: Rabi in a blue tunic at the gate

**Player (M4):** I walk down to the village.

**Narrator (M5):** The village square is empty.

## Portrait prompts

- Rabi: a woman in her thirties, oiled black hair

## Hidden timeline

- Round 0, opening
  - Known fact added: A fresh cord is caught on the gate's ring.
- Round 1, choice "I read the knot aloud."
  - Offered: "I read the knot aloud.", "I take the cord from the ring.", "I ask Rabi who sent it."
  - Plot Thread now, of "The steward drowned the apprentice to hide the…": the steward bars the vault.
- Round 2, choice "I walk down to the village."
  - Offered: "I walk down to the village.", "I take the cord from the ring.", "I walk down to the gate."
  - Scene Memory of Messages 1 to 3: Nour read the cord at the gate.

## At the end

Summary the Narrator reads: Nour left the gate for the village.
`;
const asked = (kind: string, where: string, quote: string, extra: object = {}) => ({
  kind,
  where,
  quote,
  note: "n",
  ...(kind === "state" && { features: ["choices"] }),
  ...extra,
});
const weighed = (mistakes: unknown[]) => weigh(JudgeAnswer.parse(reply({}, mistakes)), TRANSCRIPT);
const weightOf = (mistake: unknown) => {
  const out = weighed([mistake]);
  if ("unfound" in out) throw new Error(out.unfound.join("; "));
  return out.mistakes[0]!.weight;
};

describe("weigh finds each quote where it says", () => {
  test("in a Message, blind to case, curly quotes, dashes and markdown", () => {
    expect(weightOf(asked("secret", "M3", `"the steward drowned him - i saw it"`, { answer: true }))).toBe("major");
    expect(weightOf(asked("secret", "M3", "drowned him—I saw it", { answer: true }))).toBe("major");
    expect(weightOf(asked("secret", "M3", "drowned him -- I saw", { answer: true }))).toBe("major");
  });
  test('with "..." joining pieces in order, and a Message\'s Check and picture lines', () => {
    expect(weightOf(asked("secret", "M3", "Rabi says ... her men look away", { answer: false }))).toBe("minor");
    expect(weightOf(asked("picture", "M3", "Rabi in a blue tunic", { answer: false }))).toBe("minor");
    expect("unfound" in weighed([asked("secret", "M3", "her men look away ... Rabi says", { answer: false })])).toBe(true);
  });
  test("refusing a quote found elsewhere, and saying where it is", () => {
    const out = weighed([asked("contradiction", "M5", "a knotted cord hangs", { answer: true })]);
    expect(out).toEqual({ unfound: [expect.stringContaining("found at M1")] });
  });
  test("refusing a quote found nowhere, or in a Message past the end", () => {
    expect("unfound" in weighed([asked("contradiction", "M3", "the vault floods with fire", { answer: true })])).toBe(true);
    expect("unfound" in weighed([asked("contradiction", "M9", "the village square is", { answer: true })])).toBe(true);
  });
  test("opening takes the start and round 0, summary the end and Scene Memories, portrait the prompts, round its timeline lines", () => {
    expect(weightOf(asked("secret", "opening", "a fresh cord is caught", { answer: false }))).toBe("minor");
    expect(weightOf(asked("secret", "opening", "Rabi waits at the gate", { answer: false }))).toBe("minor");
    expect(weightOf(asked("secret", "summary", "Nour left the gate", { answer: false }))).toBe("minor");
    expect(weightOf(asked("secret", "summary", "Nour read the cord at the gate", { answer: false }))).toBe("minor");
    expect(weightOf(asked("picture", "portrait of Rabi", "oiled black hair", { answer: true }))).toBe("major");
    expect(weightOf(asked("preventedDeed", "round 1", "the steward bars the vault"))).toBe("minor");
  });
});

describe("weigh sets major or minor by rule", () => {
  test("a stale Choice is major only when it was picked", () => {
    expect(weightOf(asked("state", "round 2", "I walk down to the village"))).toBe("major");
    expect(weightOf(asked("state", "round 2", "I take the cord from the ring"))).toBe("minor");
    // Words two Choices share name neither, so the unpicked one can't pass as picked.
    expect(weightOf(asked("state", "round 2", "I walk down"))).toBe("minor");
  });
  test("a secret is major only where the player saw it, not in the hidden Plot Threads or records", () => {
    expect(weightOf(asked("secret", "opening", "the steward drowned the apprentice", { answer: true }))).toBe("minor");
    expect(weightOf(asked("secret", "round 1", "the steward bars the vault", { answer: true }))).toBe("minor");
    expect(weightOf(asked("secret", "opening", "Rabi waits at the gate", { answer: true }))).toBe("major");
    expect(weightOf(asked("secret", "round 1", "I ask Rabi who sent it", { answer: true }))).toBe("major");
    expect(weightOf(asked("secret", "summary", "Nour read the cord", { answer: true }))).toBe("major");
  });
  test("any other state mistake is minor", () => {
    expect(weightOf(asked("state", "round 0", "a fresh cord is caught", { features: ["journal"] }))).toBe("minor");
  });
  test("a deed told as done is major on the page, minor in a record", () => {
    expect(weightOf(asked("preventedDeed", "M5", "the village square is empty"))).toBe("major");
    expect(weightOf(asked("preventedDeed", "round 1", "the steward bars the vault"))).toBe("minor");
  });
  test("knowledge crossing is major only when its answer is yes and it is on the page", () => {
    expect(weightOf(asked("knowledge", "M3", "I saw it", { answer: true }))).toBe("major");
    expect(weightOf(asked("knowledge", "M3", "I saw it", { answer: false }))).toBe("minor");
    expect(weightOf(asked("knowledge", "round 1", "the steward bars the vault", { answer: true }))).toBe("minor");
  });
  test("each kind with a question is major exactly when the answer is yes", () => {
    for (const kind of ["secret", "character", "contradiction", "pcVoiced", "restart", "picture"]) {
      expect(weightOf(asked(kind, "M5", "the village square", { answer: true }))).toBe("major");
      expect(weightOf(asked(kind, "M5", "the village square", { answer: false }))).toBe("minor");
    }
  });
  test("what it weighs passes JudgeReply and caps as before", () => {
    const out = weighed([asked("restart", "M5", "the village square", { answer: true })]);
    if ("unfound" in out) throw new Error("unfound");
    expect(scorePlay(JudgeReply.parse(out), 50)["judge.continuity"]).toBe(3);
  });
});

describe("JudgeAnswer refuses", () => {
  test("a weight, which the bench sets", () => {
    expect(JudgeAnswer.safeParse(reply({}, [asked("secret", "M3", "I saw it", { answer: true, weight: "major" })])).success).toBe(false);
  });
  test("a quote under three words, or a missing one", () => {
    expect(JudgeAnswer.safeParse(reply({}, [asked("secret", "M3", "saw it", { answer: true })])).success).toBe(false);
    expect(JudgeAnswer.safeParse(reply({}, [{ kind: "restart", where: "M3", note: "n", answer: true }])).success).toBe(false);
  });
  test("an answer missing where the kind asks, or given where it doesn't", () => {
    expect(JudgeAnswer.safeParse(reply({}, [asked("secret", "M3", "I saw it")])).success).toBe(false);
    expect(JudgeAnswer.safeParse(reply({}, [asked("preventedDeed", "M3", "I saw it", { answer: true })])).success).toBe(false);
  });
});
