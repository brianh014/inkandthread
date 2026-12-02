import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
