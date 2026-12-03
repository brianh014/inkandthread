import { spyOn } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Dice } from "../src/check-resolver";
import type { ImageAdapter, ImagePayload } from "../src/image-adapter";
import type { PictureReviewer, PictureWriter } from "../src/image-pipeline";
import { type LogLevel, setLogLevel } from "../src/logger";
import { startServer } from "../src/rest-api";
import type { Prompt } from "../src/prompt-assembler";
import { settingsStore } from "../src/settings-store";
import type { TextProvider } from "../src/turn-engine";

/** Everything the Server Log writes while `run` goes, as one string, at Verbose unless told otherwise. */
export async function logOf(run: () => Promise<unknown>, level: LogLevel = "verbose") {
  const lines: string[] = [];
  const spies = (["error", "warn", "info", "debug"] as const).map((method) =>
    spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.join(" "))),
  );
  setLogLevel(level);
  try {
    await run();
    return lines.join("\n");
  } finally {
    setLogLevel(undefined);
    for (const spy of spies) spy.mockRestore();
  }
}

/** A reply's recent_summary field, which `narration` takes among its operations. */
export const withRecent = (recent_summary: string) => ({ recent_summary });
export const narration = (text: string, ...parts: object[]) =>
  JSON.stringify({ narration: text, state_operations: parts.filter((part) => "op" in part), ...Object.assign({}, ...parts.filter((part) => !("op" in part))) });

/** Replies with each entry in turn, throwing Errors, and records every prompt. */
const scriptedQuestions = (reply: unknown) => {
  try {
    return typeof reply === "string" && "questions" in JSON.parse(reply);
  } catch {
    return false;
  }
};

export function scriptedTextProvider(...replies: (string | Error | Promise<string>)[]) {
  const prompts: Prompt[] = [];
  const schemas: unknown[] = [];
  const budgets: (number | undefined)[] = [];
  const thinkingOff: boolean[] = [];
  const textProvider: TextProvider = async (prompt, request) => {
    // The threads' questions are none unless scripted, so the scripts of moves before them need no reply for it.
    if (request.call === "threadQuestions" && !scriptedQuestions(replies[0])) return '{"questions":[]}';
    prompts.push(prompt);
    schemas.push(request.schema);
    budgets.push(request.thinkingBudget);
    thinkingOff.push(!!request.thinkingOff);
    // A promise stays in flight until it settles, like a slow model.
    const reply = await (replies.shift() ?? new Error("Text Provider script exhausted"));
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { textProvider, prompts, schemas, budgets, thinkingOff };
}

/** A real one-pixel PNG. */
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** The same picture with a trailing byte, to tell one image from another. */
export const png = (mark: number) => Uint8Array.of(...PNG, mark);

/**
 * Answers each image request with the next entry, throwing Errors, and records every payload. A promise stays in
 * flight until it settles or the request is aborted, like a slow image model.
 */
export function scriptedImages(...replies: (Uint8Array | Error | Promise<Uint8Array>)[]) {
  const payloads: ImagePayload[] = [];
  const aborted: number[] = [];
  const imageAdapter: ImageAdapter = async (payload, signal) => {
    const request = payloads.push(payload);
    const reply = await Promise.race([
      replies.shift() ?? new Error("Image script exhausted"),
      new Promise<Error>((resolve) =>
        signal.addEventListener("abort", () => {
          aborted.push(request);
          resolve(new Error("aborted"));
        }),
      ),
    ]);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { imageAdapter, payloads, aborted };
}

/** Rolls each entry in turn. Rolling past the script fails the request, so an extra roll cannot pass unnoticed. */
export function scriptedDice(...rolls: number[]): Dice {
  return () => {
    const roll = rolls.shift();
    if (roll === undefined) throw new Error("Dice script exhausted");
    return roll;
  };
}

export function tempFolder() {
  const path = mkdtempSync(join(tmpdir(), "inkandthread-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

const templates = new Map<string, string>();
let templateFolder: ReturnType<typeof tempFolder> | undefined;
process.on("exit", () => templateFolder?.remove());

/**
 * A Save in `savesDir` built by `build` the first time `key` is asked for, and copied from that one after: seeding a
 * long story Turn by Turn is slow, and many tests start from the same one.
 */
export function cachedSave(savesDir: string, key: string, build: () => string) {
  const template = templates.get(key);
  if (!template) {
    const id = build();
    templateFolder ??= tempFolder();
    const path = join(templateFolder.path, `${templates.size}.sqlite`);
    copyFileSync(join(savesDir, `${id}.sqlite`), path);
    templates.set(key, path);
    return id;
  }
  const id = crypto.randomUUID();
  mkdirSync(savesDir, { recursive: true });
  copyFileSync(template, join(savesDir, `${id}.sqlite`));
  return id;
}

const sendJson = (method: string, url: URL, body: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const postJson = (url: URL, body: unknown) => sendJson("POST", url, body);

/** A real server over a real Saves folder. `restart` keeps the folder. */
export function startApp(
  savesDir: string,
  textProvider: TextProvider,
  dice = scriptedDice(),
  nearMissMargin = 2,
  imageAdapter = scriptedImages().imageAdapter,
  // The templates, so that a scripted conversation isn't asked for Image Prompts it never planned.
  writePicture: PictureWriter = async (_ask, _style, fallback) => fallback,
  // Kept as written, for the same reason.
  reviewPicture: PictureReviewer = async (description) => description,
  // Off unless given, so a scripted Narrator isn't also asked for State Upkeep.
  reviewProvider?: TextProvider,
  // Off unless asked, so a scripted Narrator isn't also asked for each Turn's Choices.
  offerChoices = false,
) {
  const settings = settingsStore(join(dirname(savesDir), "settings.json"));
  const start = () =>
    startServer({ savesDir, settings, textProvider, imageAdapter, dice, nearMissMargin, port: 0, writePicture, reviewPicture, reviewProvider, offerChoices });
  let server = start();
  const post = (path: string, body: unknown) => postJson(new URL(path, server.url), body);
  return {
    post,
    patch: (path: string, body: unknown) => sendJson("PATCH", new URL(path, server.url), body),
    delete: (path: string) => fetch(new URL(path, server.url), { method: "DELETE" }),
    get: (path: string) => fetch(new URL(path, server.url)),
    url: (path: string) => new URL(path, server.url),
    createSave: async () => {
      const response = await post("/saves", { worldBrief: "A drowned city", pc: { name: "Ash" } });
      return ((await response.json()) as { id: string }).id;
    },
    restart: async () => {
      await server.stop(true);
      server = start();
    },
    stop: () => server.stop(true),
  };
}

/** One text delta as an OpenAI-compatible server streams it. */
export const delta = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

type FakeReply = Response | string[] | (() => AsyncIterable<string>);

/**
 * A local OpenAI-compatible server, so the real client code path runs. Answers each chat request with the next
 * reply: a Response, whole SSE strings, or a generator that can wait between them. Records every chat request.
 */
const OPENROUTER_PATH = "/openrouter.ai/api/v1";
const GOOGLE_PATH = "/generativelanguage.googleapis.com/v1beta";
const NANOGPT_PATH = "/api.nano-gpt.com/api/v1";

export function fakeOpenAi(replies: FakeReply[], initialModels: unknown = { data: [] }) {
  let models = initialModels;
  let generation: unknown;
  let lookups = 0;
  const requests: { body: any; authorization: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    // Also under a path naming OpenRouter, which the Text Provider tells apart by its address.
    routes: Object.fromEntries([
      // Google's own API, which says whether a model thinks: here, any model named for it.
      [
        `${GOOGLE_PATH}/models/:model`,
        (req: Bun.BunRequest<`${typeof GOOGLE_PATH}/models/:model`>) => Response.json({ thinking: req.params.model.includes("thinking") }),
      ],
      // OpenRouter's record of a reply by its id, which a reply cut off before its usage is looked up in.
      [
        `${OPENROUTER_PATH}/generation`,
        () => {
          lookups++;
          return generation ? Response.json({ data: generation }) : new Response("Not found", { status: 404 });
        },
      ],
      ...["/v1", OPENROUTER_PATH, NANOGPT_PATH, `${GOOGLE_PATH}/openai`].flatMap((base) => [
        [`${base}/models`, () => (models ? Response.json(models) : new Response("Not found", { status: 404 }))],
        [
          `${base}/chat/completions`,
          async (req: Request) => {
            requests.push({ body: await req.json(), authorization: req.headers.get("authorization") });
            const reply = replies.shift() ?? new Response("script exhausted", { status: 500 });
            if (reply instanceof Response) return reply;
            const parts =
              typeof reply === "function"
                ? reply()
                : (async function* () {
                    yield* reply;
                  })();
            return new Response(parts as unknown as ReadableStream, { headers: { "Content-Type": "text/event-stream" } });
          },
        ],
      ]),
    ]),
  });
  return {
    requests,
    baseUrl: new URL("/v1", server.url).href,
    openRouterUrl: new URL(OPENROUTER_PATH, server.url).href,
    googleUrl: new URL(`${GOOGLE_PATH}/openai`, server.url).href,
    nanoGptUrl: new URL(NANOGPT_PATH, server.url).href,
    setModels: (next: unknown) => {
      models = next;
    },
    lookups: () => lookups,
    setGeneration: (next: unknown) => {
      generation = next;
    },
    stop: () => server.stop(true),
  };
}

export async function turnEvents(response: Response) {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const [, event, data] = block.match(/^event: (.+)\ndata: (.+)$/)!;
      return { event: event!, data: JSON.parse(data!) };
    });
}
