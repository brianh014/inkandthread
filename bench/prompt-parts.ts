// Tokens by part of every prompt a run sent, from its log's "Prompt text" lines (Story in log), for ticket 131.
//   bun bench/prompt-parts.ts <inkandthread.log> [more logs...]
// Each system line is split where its data starts (": [", ": {" or ': "'): the words before count as rules, "rules" in the
// cached first message and "rules (late)" after it, and the data under the words that name it, an object by its keys two deep.
// Messages other than system ones count as "messages", the last user one as "input", split by its keys too.
import { estimateTokens } from "../src/lore-activation";

type Part = Record<string, number>;
const median = (values: number[]) => (values.length ? values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]! : 0);

export function promptParts(prompt: { role: string; content: string }[]): Part {
  const parts: Part = {};
  const add = (name: string, text: string) => {
    parts[name] = (parts[name] ?? 0) + estimateTokens(text);
  };
  const addData = (name: string, text: string, depth = 2) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {}
    if (depth > 0 && parsed && typeof parsed === "object" && !Array.isArray(parsed))
      for (const [key, value] of Object.entries(parsed)) addData(`${name}.${key}`, JSON.stringify(value), depth - 1);
    else add(name, text);
  };
  prompt.forEach(({ role, content }, at) => {
    if (role !== "system") {
      if (at === prompt.length - 1 && role === "user") addData("input", content);
      else add("messages", content);
      return;
    }
    const rules = at === 0 ? "rules" : "rules (late)";
    for (const line of content.split("\n")) {
      const data = line.startsWith("Summary of the story") ? line.indexOf(": ") : line.search(/: [[{"]/);
      if (data < 0) {
        add(rules, line);
        continue;
      }
      const label = line
        .slice(0, data)
        .split(/[.!?] /)
        .at(-1)!
        .split(" ")
        .slice(-4)
        .join(" ");
      add(rules, line.slice(0, data));
      if (label.includes("schema")) add("schema", line.slice(data + 2));
      else addData(`data: ${label}`, line.slice(data + 2), 1);
    }
  });
  return parts;
}
if (import.meta.main) {
  const byCall: Record<string, Part[]> = {};
  for (const file of process.argv.slice(2)) {
    for (const line of (await Bun.file(file).text()).split("\n")) {
      if (!line.includes(" Prompt text {")) continue;
      const { call, prompt } = JSON.parse(line.slice(line.indexOf("{")));
      byCall[call] = [...(byCall[call] ?? []), promptParts(prompt)];
    }
  }
  for (const [call, all] of Object.entries(byCall).toSorted(([, a], [, b]) => b.length - a.length)) {
    const names = [...new Set(all.flatMap(Object.keys))];
    const total = median(all.map((parts) => Object.values(parts).reduce((a, b) => a + b, 0)));
    console.log(`\n${call}: ${all.length} calls, median ${total} tokens`);
    for (const name of names.toSorted((a, b) => median(all.map((p) => p[b] ?? 0)) - median(all.map((p) => p[a] ?? 0)))) {
      const values = all.map((parts) => parts[name] ?? 0);
      if (median(values) >= 20) console.log(`  ${name.padEnd(48)}${String(median(values)).padStart(7)}  max ${Math.max(...values)}`);
    }
  }
}
