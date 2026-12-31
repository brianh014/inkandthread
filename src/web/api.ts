import type { comfyModels } from "../comfyui";
import type { textHosts } from "../text-provider";
import type { ImageKind } from "../image-pipeline";
import type { FailedTurn, LiveTurn } from "../live-turns";
import type { LogLevel } from "../logger";
// A Message as the story screen has it: the latest response carries its Choices, if it has any.
import type { ImageTarget, Reply as Message, Save, SaveStore } from "../save-store";
import type { ImageProfile, SettingsChange, TextProfile } from "../settings-store";
import type { State, VisibleEdit } from "../state-applier";
import type { Character, EnhanceField, PcDraft, QuickStart, WorldChoices, WorldField, WorldPc } from "../world-creation";
import type { HeldEdit, HeldSecrets, HeldWorld } from "../world-routes";
import type { NarratorRow, UsagePeriod, UsageStore } from "../usage-store";

export type { Character, EnhanceField, ImageKind, Message, PcDraft, QuickStart, Save, WorldChoices, WorldField };
export type ListedSave = ReturnType<SaveStore["list"]>[number];
export type OpenSave = ReturnType<SaveStore["read"]>;
export type Status = State["status"];
export type Settings = Omit<Required<SettingsChange>, "textApiKey" | "imageApiKey" | "reviewApiKey"> & {
  defaultLogLevel: LogLevel;
  hasTextApiKey: boolean;
  hasReviewApiKey: boolean;
  hasImageApiKey: boolean;
  /** Each text server's and image provider's own settings, for switching to, without their keys. */
  textProfiles: Record<string, Omit<TextProfile, "textApiKey">>;
  imageProfiles: Record<string, Omit<ImageProfile, "imageApiKey">>;
  /** The text server addresses and image providers that have a key saved. */
  textKeysFor: string[];
  imageKeysFor: string[];
  imagesReady: boolean;
  workflowProblem: string;
  /** Only the downloaded app, which has no window to close. A server keeps running for everyone. */
  canQuit: boolean;
  /** The page is on the computer Ink & Thread runs on, so it may change the command. */
  commandHere: boolean;
  /** Only hosted services can be reached, as in the phone app: no local server or command, ComfyUI or Wiro. */
  hostedOnly: boolean;
};
export type TextHost = Awaited<ReturnType<typeof textHosts>>[number];
export type Journal = {
  status: Status;
  storyTime: { date: string; timeOfDay: string; dateDue?: boolean } | null;
  summary: string;
  recentSummary: string;
  /** The Scribe missed the latest reply, so the Journal doesn't hold it yet. */
  behind: boolean;
  /** The Scribe is still writing the latest reply down, though its Turn is saved. */
  catchingUp?: boolean;
  facts: string[];
  looseEnds: string[];
  sceneMemories: State["sceneMemories"];
  npcs: string[];
  npcSummaries: Record<string, string>;
  recentNpcs: string[];
  portraits: Portrait[];
  fullLog: Message[];
  chapters: Chapter[];
};
/** The open Chapter is last, with a null `lastMessage`. */
export type Chapter = { title: string; lastMessage: number | null };
/** A null `npc` is the PC. */
export type Portrait = ReturnType<SaveStore["portraits"]>[number];
export type SceneImageInfo = ReturnType<SaveStore["sceneImages"]>[number];
/**
 * `drawing` is the kind of picture drawing now, `name` what it is of when the player may know, and `more` how many wait
 * after it, all only while `pending`.
 */
export type SceneImages = { images: SceneImageInfo[]; pending: boolean; session: number; drawing?: string; name?: string; more?: number };
export type RequestedImage = ReturnType<SaveStore["requestedImages"]>[number];
/** `drawing` counts those still on the way. */
export type RequestedImages = { images: RequestedImage[]; drawing: number };
export type GalleryImage = ImageTarget & { label: string; prompt: string | null; redraws: number; redrawing: boolean; failure: string };
export type Gallery = { images: GalleryImage[]; pending: boolean; canRedraw: boolean };
export type HeldImage = { prompt: string; hasImage: boolean; failure: string; canRedraw: boolean };
export type TurnResult = { messages: Message[] } | { error: string; input: string };
export type TurnStatus = { running?: LiveTurn; failed?: FailedTurn };
/** Hears the text so far, why it started over if it did, and the reply's Choices once written, before the Turn saves. */
export type Show = (narration: string, retry?: string, choices?: string[]) => void;

const jsonBody = (body: object): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const messageOf = (response: Response, { error }: { error?: string }) =>
  // The page updates on a refresh but the server doesn't, so an older server won't have a newer route.
  error === "Not found" ? "The running app is older than this page. Restart Ink & Thread, then try again." : (error ?? `Request failed (${response.status})`);

async function errorMessage(response: Response) {
  return messageOf(response, await response.json().catch(() => ({})));
}

/** A new world was written but the Scribe couldn't review it, so the server holds it for `reviewWorldAgain`. */
export class WorldUnreviewed extends Error {}

async function request<T>(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; failure?: string };
    throw new (body.failure === "unreviewed" ? WorldUnreviewed : Error)(messageOf(response, body));
  }
  return (await response.json()) as T;
}

/** The phone app's page, whose server is in it behind a service worker; the desktop's page never has one (ADR 0006). */
export const inPageServer = () => !!navigator.serviceWorker?.controller;

/**
 * A download link that works in the phone app too: there the server is in the page (ADR 0006), and a download link skips
 * the service worker that reaches it, so the file is fetched and handed over instead. On the desktop the link downloads
 * by itself, and this does nothing.
 */
export async function downloadInPage(event: { preventDefault(): void }, href: string, failed: string) {
  if (!inPageServer()) return;
  event.preventDefault();
  await downloadFile(href, failed);
}

/** Fetches a download and hands it over, so a refusal shows in the page with `failed`, or the server's own words if none, rather than as a broken download. */
export async function downloadFile(href: string, failed?: string) {
  const response = await fetch(href);
  if (!response.ok) throw new Error(failed ?? (await errorMessage(response)));
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? href.split("/").pop()!;
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await response.blob()), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Tells the Server Log what only the page can see. Numbers and a Save's id only, as the route takes nothing else, and a failed report is nobody's problem. */
export function reportEvent(event: string, fields: Record<string, number | string> = {}) {
  void fetch("/log", { ...jsonBody({ event, ...fields }), keepalive: true }).catch(() => {});
}

export const listSaves = () => request<{ saves: ListedSave[] }>("/saves").then(({ saves }) => saves);

export const getSave = (id: string) => request<OpenSave>(`/saves/${id}`);
/** A Save's first step of the New Story form, as the story began, for Start Over. */
export type SaveSetup = Pick<OpenSave, "worldBrief" | "title" | "theme" | "tone" | "startingHook"> & {
  basedOn?: string;
  pc: OpenSave["pc"];
  importantCharacters: Pick<Character, "name" | "description">[];
};
export const saveSetup = (id: string) => request<SaveSetup>(`/saves/${id}/setup`);

export const saveArtStyle = (id: string, artStyle: string) => request<{ artStyle: string }>(`/saves/${id}`, { ...jsonBody({ artStyle }), method: "PATCH" });

export async function deleteSave(id: string) {
  const response = await fetch(`/saves/${id}`, { method: "DELETE" });
  if (!response.ok) throw new Error(await errorMessage(response));
}

export const importSave = (file: File) =>
  request<{ id: string }>("/saves/import", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });

export const OPENROUTER_URL = "https://openrouter.ai/api/v1";
// Google AI Studio's OpenAI-compatible address, so the Narrator reaches Gemini the way it reaches any other server.
export const GOOGLE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
// NanoGPT's direct API host, which allows longer requests than its website's.
export const NANOGPT_URL = "https://api.nano-gpt.com/api/v1";

export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

export const getSettings = () => request<Settings>("/settings");

export const quitApp = () => fetch("/quit", { method: "POST" });

/** Ends the first-time tips, or with `again` shows them on the next story opened. Kept alive, as leaving the page ends them too. */
export const endTips = (how: "finished" | "skipped" | "played" | "left" | "again") =>
  fetch("/settings/tips", { ...jsonBody({ how }), keepalive: true }).then((response) => {
    if (!response.ok) throw new Error("The tips couldn't be saved.");
  });

/** This copy's version, and a newer release if there is one. `installable` when this copy can replace itself with it. */
export type UpdateStatus = { version: string; failed: boolean; latest?: { version: string; url: string; notes: string }; installable: boolean };

export type Usage = ReturnType<UsageStore["summary"]>;
export const getUsage = (by: UsagePeriod) => request<Usage>(`/settings/usage?by=${by}`);
export type NarratorStory = NarratorRow & { title: string };
export const getNarratorUsage = () => request<{ stories: NarratorStory[] }>("/settings/usage/narrator");

/** Why the Scribe's AI is failing, when it's a fault in Settings, or null. `said` is the provider's own words. */
export const getScribeFault = () => request<{ fault: { message: string; said: string; at: number } | null }>("/settings/scribe");

/** `fresh` asks GitHub now, rather than within the last few hours. */
export const getUpdate = (fresh = false) => request<UpdateStatus>(fresh ? "/update?fresh=1" : "/update");

/** Answers once the new version is in place, and the server then restarts as it. */
export const installUpdate = () => request<{ version: string }>("/update", jsonBody({}));

/** A closed app answers nothing, which is no one's problem. */
export const stillHere = () => void fetch("/alive", { method: "POST" }).catch(() => {});

/** Fired with the saved Settings, so what is already on screen can follow a change, such as a new image family. */
export const SETTINGS_SAVED = "inkandthread-settings-saved";

/** `imageKeyFromText` draws with the Narrator's saved key, on the same service. */
export const saveSettings = async (change: SettingsChange & { imageKeyFromText?: boolean }) => {
  const saved = await request<Settings>("/settings", { ...jsonBody(change), method: "PATCH" });
  globalThis.dispatchEvent?.(new CustomEvent(SETTINGS_SAVED, { detail: saved }));
  return saved;
};

export type ComfyModels = Awaited<ReturnType<typeof comfyModels>>;
export const getComfyModels = () => request<ComfyModels>("/settings/comfy-models");

export type TextTest = { reply: string; seconds: number; firstSeconds: number; tokens: number; model: string };
export const askTextTest = (prompt: string, signal: AbortSignal) => request<TextTest>("/settings/text-test", { ...jsonBody({ prompt }), signal });

/** `model`, `steps` and `seed` are left out for an Advanced workflow, which decides those itself. */
export type ComfyTestStats = { seconds: number; model?: string; steps?: number; seed?: number };

/** Resolves to an object URL of the drawn image, its file size and how it was drawn. */
export async function drawComfyTest(prompt: string, signal: AbortSignal) {
  const response = await fetch("/settings/comfy-test", { ...jsonBody({ prompt }), signal });
  if (!response.ok) throw new Error(await errorMessage(response));
  const blob = await response.blob();
  const stats = JSON.parse(decodeURIComponent(response.headers.get("X-Draw-Stats") ?? "")) as ComfyTestStats;
  return { url: URL.createObjectURL(blob), fileSize: blob.size, ...stats };
}

export const getImageModels = (provider: "openrouter" | "wiro" | "google" | "nanogpt") =>
  request<{ models: string[] }>(`/settings/image-models?provider=${provider}`).then(({ models }) => models);
/** The saved text server's models, or with `review`, the saved Scribe server's. */
export const getTextModels = (whose?: "review") =>
  request<{ models: string[] }>(`/settings/text-models${whose ? `?for=${whose}` : ""}`).then(({ models }) => models);
/** Who hosts `model` on the saved text server, or with `review`, on the saved Scribe server. */
export const getTextHosts = (model: string, whose?: "review") =>
  request<{ hosts: TextHost[] }>(`/settings/text-hosts?model=${encodeURIComponent(model)}${whose ? `&for=${whose}` : ""}`).then(({ hosts }) => hosts);

/** A command line as words, split at spaces, with double quotes keeping an argument's spaces. shortcut: no escaped quotes, add them if a player needs one. */
export const commandWords = (line: string) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare!).filter(Boolean);

/** Words as a command line, quoting those with spaces, as commandWords reads it back. */
export const commandText = (words: string[]) => words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(" ");

/** What stops the Narrator replying, if anything. */
export function setupProblem({
  textBaseUrl,
  textModel,
  hasTextApiKey,
  textCommand,
}: Pick<Settings, "textBaseUrl" | "textModel" | "hasTextApiKey" | "textCommand">) {
  // A command has no model or key of Ink & Thread's, and a broken one fails its first call with what to fix.
  if (textCommand.length > 0) return;
  if (!textModel) return "No text model is set.";
  // Every named provider needs a key; most local or other OpenAI-compatible servers need none.
  if (!hasTextApiKey && [OPENROUTER_URL, GOOGLE_URL, NANOGPT_URL].includes(textBaseUrl)) return "No API key is set.";
}

/** A Narrator Message's Check, only with Show Checks on. */
export type MessageCheck = ReturnType<SaveStore["checks"]>[number];
export const getChecks = (id: string) => request<{ checks: MessageCheck[] }>(`/saves/${id}/checks`).then(({ checks }) => checks);

export const getMessages = (id: string) =>
  request<{ messages: Message[]; choices?: string[] }>(`/saves/${id}/messages`).then(({ messages, choices }) =>
    choices ? messages.with(-1, { ...messages.at(-1)!, choices }) : messages,
  );

export const getJournal = (id: string) => request<Journal>(`/saves/${id}/journal`);

export const getImages = (id: string) => request<SceneImages>(`/saves/${id}/images`);

export const imageUrl = (id: string, { messageId, redraws }: Pick<SceneImageInfo, "messageId" | "redraws">) =>
  `/saves/${id}/messages/${messageId}/image?v=${redraws}`;

export const requestedImageUrl = (id: string, { ref, redraws }: Pick<RequestedImage, "ref" | "redraws">) =>
  `/saves/${id}/requested-images/${ref}/image?v=${redraws}`;

/** What a story is called. A Save from before titles has only its PC to tell it apart. */
/** What Your Stories calls a Save file that won't open. */
export const UNREADABLE_SAVE = "Unreadable Save";
export const storyName = ({ title, pc }: { title: string; pc: { name: string } }) => title || pc.name;

export const coverUrl = (id: string, redraws: number) => `/saves/${id}/cover?v=${redraws}`;

/** Answers only once the image is done. The version makes a redrawn image a new address. */
/** A picture on the New Story form: "cover", "portrait" for the PC's, or "npcs/<ref>" for an Important Character's. */
export type HeldPicture = string;

export const heldImageUrl = (id: string, picture: HeldPicture, version: number) => `/worlds/${id}/${picture}?v=${version}`;

/** The player's own picture file, in place of a drawn one. */
const upload = (path: string, file: Blob) => request<object>(path, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: file });

export const uploadHeldImage = (id: string, picture: HeldPicture, file: Blob) => upload(`/worlds/${id}/${picture}`, file);

export const uploadGalleryImage = (id: string, { kind, ref }: GalleryImage, file: Blob) => upload(`/saves/${id}/gallery/${kind}/${ref}`, file);

export const getRequestedImages = (id: string) => request<RequestedImages>(`/saves/${id}/requested-images`);

/** Answers at once, as the picture is written and drawn in the background. */
export const requestImage = (id: string, words: string) => request<object>(`/saves/${id}/requested-images`, jsonBody({ words }));

/** Why the last requested image wasn't drawn, if it wasn't. Reading a failure takes it. */
export const takeImageFailure = (id: string) =>
  request<{ failure?: { error: string; words: string } }>(`/saves/${id}/requested-images/failure`).then(({ failure }) => failure);

export const getGallery = (id: string) => request<Gallery>(`/saves/${id}/gallery`);

export const galleryUrl = (id: string, { kind, ref, redraws }: GalleryImage) => {
  if (kind === "cover") return coverUrl(id, redraws);
  if (kind === "requested") return requestedImageUrl(id, { ref, redraws });
  if (kind === "original") return `/saves/${id}/portraits/${ref}/original?v=${redraws}`;
  return kind === "portrait" ? portraitUrl(id, { id: ref, redraws }) : imageUrl(id, { messageId: ref, redraws });
};

export const redrawImage = (id: string, { kind, ref }: GalleryImage, prompt: string) =>
  request<object>(`/saves/${id}/gallery/redraw`, jsonBody({ kind, ref, prompt }));

/** A Cover or portrait drawn again from a new Image Prompt, written from the story as it is now. */
export const updateImage = (id: string, { kind, ref }: GalleryImage, nudge = "") =>
  request<object>(`/saves/${id}/gallery/update`, jsonBody({ kind, ref, nudge }));

export const deleteImage = (id: string, { kind, ref }: GalleryImage) => request<object>(`/saves/${id}/gallery/delete`, jsonBody({ kind, ref }));

/** Answers only once the image is done. */
export const getHeldImage = (id: string, picture: HeldPicture, signal: AbortSignal) => request<HeldImage>(`/worlds/${id}/${picture}/details`, { signal });

export const redrawHeldImage = (id: string, picture: HeldPicture, prompt: string) => request<object>(`/worlds/${id}/${picture}`, jsonBody({ prompt }));

/** Starts drawing on the form and answers at once. `id` is the one this form's images are held under, if it has one yet. */
export const drawOnForm = (
  ask: { id?: string; artStyle: string; nudge?: string } & (
    | {
        kind: "cover";
        title: string;
        theme: string;
        worldBrief: string;
        pc: { name: string; physicalTraits: string };
        pcOnCover: boolean;
        characters: Character[];
        inventory: string;
      }
    | { kind: "portrait"; name: string; physicalTraits: string; inventory: string; theme: string; worldBrief: string }
    | { kind: "npc"; ref: string; name: string; pcName: string; description: string; theme: string; worldBrief: string }
  ),
) => request<{ id: string }>("/worlds/draw", jsonBody(ask));

export const decideForMe = (id: string, draft: string, signal?: AbortSignal) =>
  request<{ text: string }>(`/saves/${id}/decide`, { ...jsonBody({ draft }), signal }).then(({ text }) => text);

/** The Narrator's answer to a Question, which nothing keeps. */
export const askNarrator = (id: string, question: string, signal?: AbortSignal) =>
  request<{ text: string }>(`/saves/${id}/questions`, { ...jsonBody({ question }), signal }).then(({ text }) => text);

export const portraitUrl = (id: string, { id: portraitId, redraws }: Pick<Portrait, "id" | "redraws">) => `/saves/${id}/portraits/${portraitId}?v=${redraws}`;

export const statusWords = ({ health, injuries, conditions }: Status) => [health, ...injuries, ...conditions].join(", ");

/** The app couldn't be reached, which says nothing of what it was doing: that may still be going. */
export class Unreachable extends Error {}

// A request this slow to answer at once has been lost without failing, as a phone's can be while it sleeps.
const LOST_MS = 30_000;

/**
 * A world build, which goes on without this page: `begin` asks for it, and the page then asks how it went until it's done,
 * through a lost connection. `begin` is safe to send again, as the server knows `build`, the build's own id. A cancel stops
 * it on the server too.
 */
async function awaitBuild(id: string, build: string, begin: ((signal: AbortSignal) => Promise<unknown>) | undefined, cancel?: AbortSignal) {
  const path = `/worlds/${id}/builds/${build}`;
  const soon = () => AbortSignal.any([AbortSignal.timeout(LOST_MS), ...(cancel ? [cancel] : [])]);
  let wake = () => {};
  const stop = () => {
    void fetch(path, { method: "DELETE", keepalive: true }).catch(() => {});
    wake();
  };
  cancel?.addEventListener("abort", stop, { once: true });
  let asked = !begin;
  try {
    for (let misses = 0; misses < turnPolling.tries; ) {
      try {
        if (!asked) await begin!(soon());
        asked = true;
        const { overview } = await request<{ overview?: string }>(path, { signal: soon() });
        if (overview !== undefined) return { overview };
        misses = 0;
      } catch (failure) {
        // An answer from the server is the build's own failure. Only a connection lost is waited out.
        const lost = failure instanceof TypeError || (failure as Error).name === "TimeoutError";
        if (cancel?.aborted || !lost) throw failure;
        misses++;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, turnPolling.everyMs);
      });
      cancel?.throwIfAborted();
    }
  } finally {
    // The screen's own leaving aborts it too, and by then a finished build has nothing to stop.
    cancel?.removeEventListener("abort", stop);
  }
  reportEvent("polling-gave-up", { misses: turnPolling.tries });
  throw new Unreachable("Ink & Thread can't be reached. Make sure it's still running, then reload this page.");
}

/** `id` is the one this form's images are held under, and `build` a new one for each build. */
export const generateWorld = (world: WorldChoices & WorldPc & { id: string }, build: string, cancel?: AbortSignal) =>
  awaitBuild(world.id, build, (signal) => request("/worlds", { ...jsonBody({ ...world, build }), signal }), cancel);

export const regenerateWorld = (id: string, choices: WorldChoices, build: string, cancel?: AbortSignal) =>
  awaitBuild(id, build, (signal) => request(`/worlds/${id}/regenerate`, { ...jsonBody({ ...choices, build }), signal }), cancel);

/** Runs only the review of a world held after its review failed, as a build like the others. */
export const reviewWorldAgain = (id: string, build: string, cancel?: AbortSignal) =>
  awaitBuild(id, build, (signal) => request(`/worlds/${id}/review`, { ...jsonBody({ build }), signal }), cancel);

/** Picks up a build this page no longer holds, after a reload. */
export function resumeBuild(id: string, build: string, cancel: AbortSignal) {
  reportEvent("world-build-picked-up");
  return awaitBuild(id, build, undefined, cancel);
}

export type { HeldEdit, HeldSecrets, HeldWorld };

/** What anyone in the world held under `id` would know. */
export const getHeldWorld = (id: string) => request<HeldWorld>(`/worlds/${id}`);

/** What the story would keep from the player. Asked for only when they want to see it. */
export const getHeldSecrets = (id: string) => request<HeldSecrets>(`/worlds/${id}/secrets`);

export const editHeldWorld = (id: string, edit: HeldEdit) => request<object>(`/worlds/${id}/edits`, jsonBody(edit));

/** Makes the Save from the world held under `id`, with its images. */
export const beginStory = (id: string, artStyle: string, signal?: AbortSignal) =>
  request<{ id: string }>(`/worlds/${id}/begin`, { ...jsonBody({ artStyle }), signal });

/** Writes the empty boxes of the form. Leave out a box that shouldn't be written. */
export const pickForMe = (
  theme: string,
  form: Partial<Record<WorldField, string>> & { pc: PcDraft; basedOn?: string; characters?: Character[] },
  signal?: AbortSignal,
) => request<Partial<Record<WorldField, string> & PcDraft>>("/worlds/pick", { ...jsonBody({ theme, ...form }), signal });

/** Quick Start: every box of the form below it, written from the player's one line and what they picked above it. */
export const quickStart = (choices: { idea: string; theme: string; tone: string; basedOn: string }, signal?: AbortSignal) =>
  request<QuickStart>("/worlds/quick-start", { ...jsonBody(choices), signal });

export const enhance = (
  field: EnhanceField,
  text: string,
  choices: Omit<WorldChoices, "artStyle"> & { pc?: PcDraft; character?: Character },
  signal?: AbortSignal,
  nudge = "",
) => request<{ text: string }>("/enhance", { ...jsonBody({ ...choices, field, text, nudge }), signal }).then(({ text }) => text);

export const editJournal = (id: string, edit: VisibleEdit) => request<object>(`/saves/${id}/edits`, jsonBody(edit));

/** Renames an NPC everywhere in the story, Messages and images included. */
export const renameNpc = (id: string, name: string, newName: string) => request<object>(`/saves/${id}/rename`, jsonBody({ name, newName }));

export const getChapters = (id: string) => request<{ chapters: Chapter[]; offer: boolean }>(`/saves/${id}/chapters`);

export const closeChapter = (id: string) => request<object>(`/saves/${id}/chapters`, { method: "POST" });

/** Answers only that it was done, as what changed is hidden from the player. */
export const tellNarrator = (id: string, change: string) => request<object>(`/saves/${id}/world-change`, jsonBody({ change }));

export const previewRevert = (id: string, messageId: number) =>
  request<{ messages: number; images: number; portraits: number; worldChanges: number }>(`/saves/${id}/messages/${messageId}/revert`);

/** `remaking` counts the World Changes after it being made again, which the next Turn waits for. */
export const revert = (id: string, messageId: number) => request<{ remaking: number }>(`/saves/${id}/messages/${messageId}/revert`, jsonBody({}));

export const duplicateSave = (id: string) => request<{ id: string }>(`/saves/${id}/duplicate`, jsonBody({}));

export const duplicateFrom = (id: string, fromMessage: number) => request<{ id: string }>(`/saves/${id}/duplicate`, jsonBody({ fromMessage }));

/** Each event of a Turn's stream, which the server always writes as one `event` line and one JSON `data` line. */
async function* turnEvents(body: ReadableStream) {
  // Reading by hand because Safari can't iterate a ReadableStream, and the decoder stream joins split characters.
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    const blocks = (pending + part.value).split("\n\n");
    pending = blocks.pop()!;
    for (const block of blocks) {
      const [event, data] = block.split("\n");
      yield { event: event!.slice("event: ".length), data: JSON.parse(data!.slice("data: ".length)) };
    }
  }
}

/**
 * Plays one Turn, passing all the narration so far to `show` each time it changes. `after` is the latest Message
 * before this Turn, because a dropped stream may still have committed.
 */
export const playTurn = (id: string, input: string, after: number, show: Show, signal: AbortSignal) =>
  streamTurn(id, "turns", { input }, input, after, "Send it again to retry.", show, signal);

/** The story's first Message. A failure hands back no input, as the player wrote nothing. */
export const playOpening = (id: string, show: Show, signal: AbortSignal) => streamTurn(id, "opening", {}, "", 0, "Try again.", show, signal);

/** Rewrite, with feedback, or Regenerate. A replacement commits under a new id, so `messageId` works as `after` does. */
export const replaceResponse = (id: string, messageId: number, feedback: string, show: Show, signal: AbortSignal) =>
  streamTurn(id, `messages/${messageId}/${feedback ? "rewrite" : "regenerate"}`, feedback ? { feedback } : {}, feedback, messageId, "Try again.", show, signal);

/** New Choices for the latest response: null when no three new ones came, and the ones there stay. */
export const newChoices = (id: string, messageId: number, signal?: AbortSignal) =>
  request<{ choices: string[] | null }>(`/saves/${id}/messages/${messageId}/choices`, { ...jsonBody({}), signal }).then(({ choices }) => choices);

/** An Edit: the player's own words for the latest response, which keeps its id. Nothing streams, as the words are the player's. */
export const editResponse = (id: string, messageId: number, text: string, signal: AbortSignal) =>
  streamTurn(id, `messages/${messageId}/edit`, { text }, text, messageId, "Try again.", () => {}, signal);

/** Ends the running Turn. Its page hears it end with the player's words given back, and no error. */
/** A 404 means the Turn had already ended, which is what the player wanted. */
export async function stopTurn(id: string) {
  const response = await fetch(`/saves/${id}/turn`, { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error(await errorMessage(response));
}

/** The state of a Turn on the server, which goes on without this page. Reading a failure takes it. */
export const getTurn = (id: string) => request<TurnStatus>(`/saves/${id}/turn`);

/** `remaking` while a Revert makes World Changes again, and `unmade` how many it couldn't, told once. */
export const getRemakes = (id: string, signal: AbortSignal) => request<{ remaking?: boolean; unmade?: number }>(`/saves/${id}/remakes`, { signal });

// About as long as a phone takes to find its network again after being woken. An object so that tests can shorten it.
export const turnPolling = { everyMs: 1000, tries: 30 };

const withHint = (error: string, status: number, retryHint: string) => (status === 502 ? `${error}. ${retryHint}` : error);

const retryHintFor = ({ input, replaces }: { input: string; replaces?: number }) =>
  input && replaces === undefined ? "Send it again to retry." : "Try again.";

/** What to tell the player about a Turn that failed while they were away. */
export const failureMessage = ({ error, status, input, replaces }: FailedTurn) => withHint(error, status, retryHintFor({ input, replaces }));

/** Follows a Turn from the server until it ends, for a page that lost its stream or never had one. */
async function awaitTurn(id: string, input: string, after: number, retryHint: string, show: Show): Promise<TurnResult> {
  reportEvent("polling-fallback", { save: id, after });
  for (let misses = 0; misses < turnPolling.tries; ) {
    try {
      const { running, failed } = await getTurn(id);
      if (failed) return { error: withHint(failed.error, failed.status, retryHint), input: failed.input };
      if (!running) {
        // An Edit keeps its Message's id, so it shows as done by its words standing at `after`.
        const messages = (await getMessages(id)).filter((message) => message.id > after || (message.id === after && message.text === input.trim()));
        if (messages.length > 0) return { messages };
        return { error: `The connection dropped and this wasn't saved. ${retryHint}`, input };
      }
      misses = 0;
      show(running.narration, running.retry, running.choices);
    } catch {
      misses++;
    }
    await new Promise((resolve) => setTimeout(resolve, turnPolling.everyMs));
  }
  reportEvent("polling-gave-up", { save: id, after, misses: turnPolling.tries });
  return { error: "Ink & Thread can't be reached. Make sure it's still running, then reload this page.", input };
}

/** Picks up a Turn this page didn't start or no longer holds, such as after a reload. */
export function resumeTurn(id: string, turn: LiveTurn, show: Show) {
  reportEvent("turn-resumed", { save: id, after: turn.after });
  return awaitTurn(id, turn.input, turn.after, retryHintFor(turn), show);
}

async function streamTurn(
  id: string,
  resource: string,
  body: object,
  input: string,
  after: number,
  retryHint: string,
  show: Show,
  signal: AbortSignal,
): Promise<TurnResult> {
  // A phone can kill a stream while it sleeps without ever failing it, so a page coming back asks the server instead.
  const stale = new AbortController();
  const onReturn = () => {
    if (document.visibilityState === "visible") stale.abort();
  };
  globalThis.document?.addEventListener("visibilitychange", onReturn);
  try {
    const response = await fetch(`/saves/${id}/${resource}`, {
      ...jsonBody(body),
      signal: AbortSignal.any([signal, stale.signal]),
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    });
    if (!response.ok) return { error: await errorMessage(response), input };
    let narration = "";
    let retry: string | undefined;
    for await (const { event, data } of turnEvents(response.body!)) {
      if (event === "narration") {
        narration += data.text;
        show(narration, retry);
      }
      // The final reply, shown in place of the streamed one, with nothing said.
      if (event === "reply") {
        narration = data.text;
        show(narration, retry);
      }
      if (event === "restart") {
        retry = data.reason;
        narration = "";
        show(narration, retry);
        reportEvent("narration-restarted", { save: id, after });
      }
      if (event === "choices") show(narration, retry, data.choices);
      if (event === "done") return { messages: data.messages };
      if (event === "error") {
        // Heard here, so the server needn't keep it for the player's return.
        getTurn(id).catch(() => {});
        return { error: withHint(data.error, data.status, retryHint), input };
      }
    }
  } catch {
    // Fall through: a failed read is the same dropped connection as a stream that just stops.
  } finally {
    globalThis.document?.removeEventListener("visibilitychange", onReturn);
  }
  // `returned` tells a page that came back to the window from a stream that really broke.
  reportEvent("stream-lost", { save: id, after, returned: stale.signal.aborted ? 1 : 0 });
  return awaitTurn(id, input, after, retryHint, show);
}
