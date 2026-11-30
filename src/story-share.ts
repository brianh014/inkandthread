import { z } from "zod";
import { Choices, imageType, InvalidSave, PcDetails, type SaveStore } from "./save-store";
import { StateSections } from "./state-applier";

/**
 * A shared story: a .zip of `story.json` and the pictures it names, like the JSON and images other story apps share, so a
 * player can open it, change a name or a Plot Thread in any text editor, and zip it again. It holds a Save's Messages, from
 * the first up to its opening or its latest, numbered from 1, and the state after the last of them, for someone else to
 * play on from there.
 */
export const SHARE_FORMAT = "inkandthread-story";
export const SHARE_VERSION = 1;
export const STORY_FILE = "story.json";

const picture = z.string().regex(/^pictures\/[\w.-]+$/);
const messageNumber = z.number().int().nonnegative();

/** What each Snapshot section may hold, each one optional, so a share from before a section existed takes its opening value. */
const SharedState = z.object(StateSections).omit({ worldBrief: true, foldedMemories: true }).partial();

export const SharedStory = z.object({
  format: z.literal(SHARE_FORMAT),
  // shortcut: only version 1 exists; a later one that reshapes a field needs its own upgrade step here, as a Save's MIGRATIONS do.
  version: z.literal(SHARE_VERSION),
  title: z.string().default(""),
  theme: z.string().default(""),
  artStyle: z.string().default(""),
  basedOn: z.string().default(""),
  worldBrief: z.string().min(1),
  startingHook: z.string().default(""),
  pc: z
    .object({ name: z.string().min(1) })
    .extend(PcDetails.shape)
    .strict(),
  pcOnCover: z.boolean().default(true),
  importantCharacters: z
    .array(z.object({ name: z.string(), description: z.string(), onCover: z.boolean().default(true) }))
    .max(10)
    .default([]),
  // Numbered by place, from 1. Pictures, Chapters and Scene Memories name Messages by these numbers.
  messages: z
    .array(z.object({ role: z.enum(["player", "narrator"]), text: z.string(), choices: Choices.optional() }))
    .min(1)
    .max(100_000),
  /** The first Message Scene Memories may cover, as older ones stayed with the summary. */
  memoryStart: z.number().int().nonnegative().default(0),
  state: SharedState.default({}),
  pictures: z
    .object({
      cover: z.object({ file: picture, prompt: z.string().nullable().default(null) }).optional(),
      // At Message 0, the story's start, unless a Message brought them in.
      portraits: z
        .array(z.object({ name: z.string().nullable(), message: messageNumber.default(0), file: picture, prompt: z.string().nullable().default(null) }))
        .max(2000)
        .default([]),
      scenes: z
        .array(
          z.object({
            message: messageNumber,
            file: picture,
            caption: z.string().default(""),
            prompt: z.string().nullable().default(null),
            // null: the cast and the PC, as a Save from before a picture kept who was in it.
            pictured: z.array(z.string().nullable()).nullable().default(null),
          }),
        )
        .max(20_000)
        .default([]),
      requested: z
        .array(
          z.object({
            message: messageNumber,
            file: picture,
            caption: z.string().default(""),
            prompt: z.string().default(""),
            pictured: z.array(z.string().nullable()).default([]),
          }),
        )
        .max(20_000)
        .default([]),
    })
    .default({ portraits: [], scenes: [], requested: [] }),
});
export type SharedStory = z.infer<typeof SharedStory>;

export type SharePictures = "all" | "cover" | "none";
/** From the start, up to the opening reply, or now, up to the latest Message. */
export type ShareFrom = "start" | "now";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** Bun's crc32 isn't in the phone build, so the zip's own. */
export function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A .zip whose files are stored, not compressed: pictures don't shrink, and every unzip tool reads it. */
export function zipFiles(files: { name: string; data: Uint8Array }[]) {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const fileName = encoder.encode(name);
    // Version needed, UTF-8 names, stored, a fixed time and date, CRC and sizes: what a local header and the directory share.
    const shared = new Uint8Array(26);
    const view = new DataView(shared.buffer);
    view.setUint16(0, 20, true);
    view.setUint16(2, 0x0800, true);
    view.setUint16(8, ((2026 - 1980) << 9) | (1 << 5) | 1, true);
    view.setUint32(10, crc32(data), true);
    view.setUint32(14, data.length, true);
    view.setUint32(18, data.length, true);
    view.setUint16(22, fileName.length, true);
    const local = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
    parts.push(local, shared, fileName, data);
    const entry = new Uint8Array(46 + fileName.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(4, 20, true);
    entry.set(shared, 6);
    entryView.setUint32(42, offset, true);
    entry.set(fileName, 46);
    central.push(entry);
    offset += 4 + shared.length + fileName.length + data.length;
  }
  const directorySize = central.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  return concat([...parts, ...central, end]);
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function inflate(bytes: Uint8Array, size: number) {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const out = new Uint8Array(size);
  let at = 0;
  try {
    // Read in pieces and stopped past the size the zip claims, so a file that unpacks far larger can't fill memory.
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (at + chunk.value.length > size) throw new Error("larger than claimed");
      out.set(chunk.value, at);
      at += chunk.value.length;
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw new InvalidSave("A file in this zip is damaged.");
  }
  if (at !== size) throw new InvalidSave("A file in this zip is damaged.");
  return out;
}

// The most pictures story.json may name, with the cover and story.json itself.
const MAX_FILES = 2000 + 20_000 + 20_000 + 2;

export const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** The files of a .zip, by name, stored or deflated as any zip tool writes them, each checked against its CRC. */
export async function unzipFiles(bytes: Uint8Array, maxBytes: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is last, after a comment of at most 65,535 bytes.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new InvalidSave("This file isn't a zip.");
  const count = view.getUint16(end + 10, true);
  if (count > MAX_FILES) throw new InvalidSave("This zip holds too many files to be a shared story.");
  const decoder = new TextDecoder();
  const files = new Map<string, Uint8Array>();
  let total = 0;
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new InvalidSave("This zip is damaged.");
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (name.endsWith("/")) continue;
    total += size;
    if (total > maxBytes) throw new InvalidSave("This zip is too large to be a shared story.");
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new InvalidSave("This zip is damaged.");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + packed);
    if (data.length !== packed) throw new InvalidSave("This zip is damaged.");
    const file = method === 0 ? data : method === 8 ? await inflate(data, size) : undefined;
    if (!file || crc32(file) !== crc) throw new InvalidSave("A file in this zip is damaged, or packed in a way Ink & Thread can't read.");
    // Some zip tools put everything in a folder named after the zip.
    files.set(name.replace(/^[^/]+\/(?=story\.json$|pictures\/)/, ""), file);
  }
  return files;
}

const extension = (bytes: Uint8Array) => ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" })[imageType(bytes) ?? "image/png"];

const pictured = (text: string | null) => (text === null ? null : (JSON.parse(text) as (string | null)[]));

/** A share's zip of a Save, as `saves.shareOf` reads it. */
export function writeShare({ cover, portraits, scenes, requested, ...story }: ReturnType<SaveStore["shareOf"]>) {
  const files: { name: string; data: Uint8Array }[] = [];
  const add = (stem: string, bytes: Uint8Array) => {
    const name = `pictures/${stem}.${extension(bytes)}`;
    files.push({ name, data: bytes });
    return name;
  };
  const shared: z.input<typeof SharedStory> = {
    format: SHARE_FORMAT,
    version: SHARE_VERSION,
    ...story,
    pictures: {
      ...(cover && { cover: { file: add("cover", cover.bytes), prompt: cover.prompt } }),
      portraits: portraits.map(({ npc, message, bytes, prompt }, index) => ({
        name: npc,
        message,
        file: add(npc === null ? "pc" : `portrait-${index + 1}`, bytes),
        prompt,
      })),
      scenes: scenes.map((scene) => ({
        message: scene.message,
        file: add(`scene-${scene.message}`, scene.bytes),
        caption: scene.caption,
        prompt: scene.prompt,
        pictured: pictured(scene.pictured),
      })),
      requested: requested.map((image, index) => ({
        message: image.message,
        file: add(`requested-${index + 1}`, image.bytes),
        caption: image.caption,
        prompt: image.prompt,
        pictured: pictured(image.pictured) ?? [],
      })),
    },
  };
  // Indented, so it reads and edits well in a text editor.
  return zipFiles([{ name: STORY_FILE, data: new TextEncoder().encode(`${JSON.stringify(shared, null, 2)}\n`) }, ...files]);
}

/** The story and its pictures, checked, from a share's zip. A picture the JSON names must be in the zip and be an image the app shows. */
export async function readShare(bytes: Uint8Array, maxBytes: number) {
  const files = await unzipFiles(bytes, maxBytes);
  const json = files.get(STORY_FILE);
  if (!json) throw new InvalidSave(`This zip has no ${STORY_FILE}, so it isn't a shared story.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new InvalidSave(`${STORY_FILE} isn't valid JSON.`);
  }
  const result = SharedStory.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    if (issue.path[0] === "version" && typeof (parsed as { version?: unknown }).version === "number") {
      throw new InvalidSave("This story was shared from a newer version of Ink & Thread.");
    }
    throw new InvalidSave(`${STORY_FILE} has a mistake at ${issue.path.join(".") || "its top"}: ${issue.message}`);
  }
  const story = result.data;
  const image = (file: string) => {
    const data = files.get(file);
    if (!data || !imageType(data)) throw new InvalidSave(`${file} is missing, or isn't a PNG, JPEG or WebP.`);
    return data;
  };
  // Chapters and Scene Memories name Messages by place, and one past the story would stop either from working.
  const count = story.messages.length;
  if (story.state.chapters?.some(({ lastMessage }) => lastMessage !== null && lastMessage > count)) {
    throw new InvalidSave(`A Chapter in ${STORY_FILE} ends past the story's last Message.`);
  }
  if (story.state.sceneMemories?.some(({ firstMessage, lastMessage }) => firstMessage < 1 || lastMessage > count || firstMessage > lastMessage + 1)) {
    throw new InvalidSave(`A Scene Memory in ${STORY_FILE} covers Messages the story doesn't have.`);
  }
  const { cover, portraits, scenes, requested } = story.pictures;
  if (new Set(portraits.map(({ name }) => name)).size !== portraits.length) throw new InvalidSave("Two portraits in story.json are of the same person.");
  if (new Set(scenes.map(({ message }) => message)).size !== scenes.length) throw new InvalidSave("Two scene pictures in story.json are of the same Message.");
  return {
    story,
    cover: cover && { bytes: image(cover.file), prompt: cover.prompt },
    portraits: portraits.map(({ file, ...portrait }) => ({ ...portrait, bytes: image(file) })),
    scenes: scenes.map(({ file, ...scene }) => ({ ...scene, bytes: image(file) })),
    requested: requested.map(({ file, ...asked }) => ({ ...asked, bytes: image(file) })),
  };
}
export type ReadShare = Awaited<ReturnType<typeof readShare>>;
