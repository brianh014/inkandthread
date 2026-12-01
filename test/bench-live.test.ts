import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FEATURES, GENRES, RUBRIC } from "../bench/rubric";

const bench = join(import.meta.dir, "..", "bench", "bench.ts");
// Given, as a child gets the environment the test run started with, not the fast fakes `setup.ts` set.
const env = process.env;

/** A live play on the fakes, in a process of its own as an agent's is, and `act` to play one action of it. */
async function livePlay(...flags: string[]) {
  const temp = mkdtempSync(join(tmpdir(), "inkandthread-live-"));
  const folder = join(temp, "play");
  const server = Bun.spawn([process.execPath, bench, "live", "--fake", "--yes", "--label", "test", "--turns", "2", "--folder", folder, ...flags], {
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  while (!existsSync(join(folder, "live.json")) && server.exitCode === null) await Bun.sleep(50);
  // Through `bun bench do`, as an agent plays.
  const run = async (words: string, ...tool: string[]) => {
    const sent = Bun.spawn([process.execPath, bench, "do", folder, ...tool], { stdin: new Blob([words]), stdout: "pipe", env });
    return (await new Response(sent.stdout).text()).trim();
  };
  // Straight to the play, which is what that sends, as a process for each is slow.
  const act = async (text: string, tool: string, arg = "", note = "") => {
    const { port } = JSON.parse(readFileSync(join(folder, "live.json"), "utf8"));
    const headers = { "Content-Type": "application/json" };
    return (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers, body: JSON.stringify({ tool, arg, text, note }) })).text();
  };
  const file = (name: string) => readFileSync(join(folder, name), "utf8");
  return { server, folder, run, act, file, remove: () => rmSync(temp, { recursive: true, force: true }) };
}

test("a live play is steered an action at a time, shows nothing hidden, stops at its Turns and is kept", async () => {
  const { server, folder, run, act, file, remove } = await livePlay();
  const seen = [await act("", "look")];
  expect(seen[0]).toMatch(/Story \(M2\)[\s\S]*Choices:[\s\S]*Turns left: 2\./);
  // A post any website could send, with no preflight, is refused.
  const { port } = JSON.parse(file("live.json"));
  expect((await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: '{"tool":"look"}' })).status).toBe(415);
  // A Turn with no note is never sent, as the notes are half of what a play is for.
  expect(await act('I say "wait".', "move")).toContain("Add a note");
  // With stdin left open, as a shell may leave it; started beside the move, as each process is slow to start.
  const help = Bun.spawn([process.execPath, bench, "do", folder, "help"], { stdin: "pipe", stdout: "pipe", env });
  seen.push(await run('I say "wait".\n---\nInterested. I expect a knock.', "move"));
  expect(seen.at(-1)).toContain("Turns left: 1.");
  expect(await new Response(help.stdout).text()).toContain("Turns (each needs a note)");
  expect(await act("", "choose", "9", "Why not.")).toContain("no such Choice");
  seen.push(await act("Shorter.", "rewrite"));
  seen.push(await act("Who was that?", "ask"));
  seen.push(await act("", "choose", "1", "Bored."));
  expect(await act("", "continue", "", "More.")).toContain("used up");
  // Never to the player's own words, which would be left unanswered.
  expect(await act("", "revert", "M3")).toContain("one of the story's own");
  seen.push(await act("", "revert", "M2"));
  for (const look of ["story", "journal", "inventory", "setup"]) seen.push(await act("", look));
  const { plotThreads, worldBible } = JSON.parse(file("world.json")).opening;
  for (const hidden of [...plotThreads, ...worldBible.map(({ content }: { content: string }) => content)]) expect(seen.join("\n")).not.toContain(hidden);

  expect(await run("It gripped me.\n---\nI'd play on.", "finish")).toContain("Finished");
  await server.exited;
  expect(server.exitCode).toBe(0);
  expect(file("verdict.md")).toContain("I'd play on.");
  expect(file("notes.md")).toContain("Interested. I expect a knock.");
  expect(file("transcript.md")).toContain("Offered: ");
  expect(file("transcript.md")).toContain('Round 1, move "I say "wait"."');
  expect(JSON.parse(file("counts.json")).counts["actions.rewrite"]).toBe(1);
  const closed = run("", "look");

  // Graded by the bench's rubric in its own counts, with the major mistake's cap.
  const item = { score: 7, reason: "r" };
  const scores = {
    mistakes: [{ kind: "restart", weight: "major", where: "M2", note: "n" }],
    audit: Object.fromEntries(Object.keys(FEATURES).map((key) => [key, "ok"])),
    scores: Object.fromEntries(Object.keys(RUBRIC).map((key) => [key, item])),
    happened: { npcDied: false, pcInMortalDanger: false },
    ...Object.fromEntries(Object.keys(GENRES).map((key) => [key, item])),
  };
  writeFileSync(join(folder, "scores.json"), JSON.stringify(scores));
  const grade = async (...flags: string[]) => {
    const graded = Bun.spawn([process.execPath, bench, "grade", folder, ...flags], { stdout: "pipe", env });
    return new Response(graded.stdout).text();
  };
  // Side by side, as each writes a file of its own.
  const [, graded] = await Promise.all([grade(), grade("--by", "a-judge", "--scores", join(folder, "scores.json"))]);
  expect(await closed).toContain("No play is open");
  expect(file("judge.md")).toContain("score each item from 1 to 10");
  expect(graded).toContain("judge.pacing 3");
  expect(JSON.parse(file("counts.json"))).toMatchObject({ judge: { by: "a-judge", scored: { "judge.raw.pacing": 7 } } });
  remove();
}, 60_000);

test("a live play of a random story keeps the world the app built, so its Turns can be replayed", async () => {
  const { server, act, file, remove } = await livePlay("--random", "--theme", "Mystery");
  await act("Fine.", "finish");
  await server.exited;
  const { save, opening } = JSON.parse(file("world.json"));
  expect(save.theme).toStartWith("Mystery: ");
  expect(save.pc.name).toBeTruthy();
  expect(opening.plotThreads.length).toBeGreaterThan(0);
  expect(opening.worldBible.length).toBeGreaterThan(0);
  remove();
}, 60_000);
