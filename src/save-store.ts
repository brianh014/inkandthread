import { Database, type SQLQueryBindings } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { type Check, StoredCheck } from "./check-resolver";
import { errorFields, log } from "./logger";
import { Shown } from "./prompt-assembler";
import { playersOwn, applyEdit, openingState, type State, StateSections, WorldEdit } from "./state-applier";
import type { ReadShare, ShareFrom, SharePictures } from "./story-share";
import { toneName } from "./tones";

/**
 * The PC as the player wrote them, apart from the name. Each field is optional, as Saves from before these fields have
 * none. New PCs have no personality, but older Saves do, and this strict shape must still accept them.
 */
export const PcDetails = z
  .object({
    background: z.string(),
    physicalTraits: z.string(),
    skills: z.string(),
    personality: z.string(),
    other: z.string(),
  })
  .partial()
  // A strict shape, because these keys are spread over the PC's name when a Save is read.
  .strict();
export type PcDetails = z.infer<typeof PcDetails>;

export type Save = { worldBrief: string; pc: { name: string } & PcDetails };

/** One of the Important Characters as the New Story form had them at Begin. */
export type ImportantCharacter = { name: string; description: string; onCover: boolean };

export class SaveNotFound extends Error {}
export class MessageNotFound extends Error {}
export class StaleTurn extends Error {}
export class NoteNotFound extends Error {}
export class PortraitNotFound extends Error {}
export class EditNotFound extends Error {}
export class InvalidSave extends Error {}
export class NameTaken extends Error {}
/** A Save with no opening reply yet, so nothing to share. */
export class NotBegun extends Error {}
/** A change to a Message a shared story brought, whose state before it the share never carried. */
export class SharedHistory extends Error {}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// The shape at schema version 1, which later versions change through MIGRATIONS rather than here.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS save (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    world_brief TEXT NOT NULL,
    pc_name TEXT NOT NULL,
    -- Director's Notes changed since the latest Message. Snapshots are immutable, so these wait for the next one.
    pending_notes TEXT
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL CHECK (role IN ('player', 'narrator')),
    text TEXT NOT NULL,
    hidden_check TEXT
  );
  CREATE TABLE IF NOT EXISTS sections (
    id INTEGER PRIMARY KEY,
    content TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS snapshot_sections (
    message_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    section_id INTEGER NOT NULL REFERENCES sections (id),
    PRIMARY KEY (message_id, name)
  ) WITHOUT ROWID;
`;

// Message ids start at 1, so this Snapshot holds the state before the first Message.
export const OPENING_SNAPSHOT = 0;

/** Who a Scene Image shows, by name, with null for the PC as in the portraits table. */
const Pictured = z.array(z.string().nullable());
export type Pictured = z.infer<typeof Pictured>;

/** One image of a Save: `ref` is the Cover's row, a portrait's id, a Scene Image's Message, or a requested image's id. */
/** An "original" is the first image of the portrait with the same `ref`, kept once that portrait is replaced. */
export type ImageTarget = { kind: "cover" | "portrait" | "original" | "scene" | "requested"; ref: number };

const REDRAWABLE = {
  cover: ["cover", "id"],
  portrait: ["portraits", "id"],
  original: ["portrait_originals", "id"],
  scene: ["scene_images", "message_id"],
  requested: ["requested_images", "id"],
} as const;

type SectionRow = { name: string; id: number; content: string };

const sectionsAt = (db: Database, messageId: number) =>
  db
    .query<SectionRow, [number]>(
      `SELECT name, sections.id, content FROM snapshot_sections
       JOIN sections ON sections.id = section_id WHERE message_id = ?`,
    )
    .all(messageId);

const latestSections = (db: Database) =>
  sectionsAt(db, db.query<{ id: number }, []>("SELECT coalesce(max(message_id), 0) AS id FROM snapshot_sections").get()!.id);

const toState = (sections: SectionRow[]) => Object.fromEntries(sections.map(({ name, content }) => [name, JSON.parse(content)])) as State;

const parseEdits = (edits: string | null) => (edits ? (JSON.parse(edits) as WorldEdit[]) : []);

const pendingEdits = (db: Database) => parseEdits(db.query<{ pending_edits: string | null }, []>("SELECT pending_edits FROM save").get()!.pending_edits);

/** The latest Snapshot with any pending Director's Notes and edits applied, which is the state the next Message starts from. */
function currentState(db: Database) {
  const state = toState(latestSections(db));
  const { pending_notes } = db.query<{ pending_notes: string | null }, []>("SELECT pending_notes FROM save").get()!;
  const noted = pending_notes ? { ...state, directorsNotes: JSON.parse(pending_notes) as string[] } : state;
  return pendingEdits(db).reduce(applyEdit, noted);
}

/** A Chapter closed after the latest Message ends there, so that a Regenerate of that Message keeps the new one in it. */
const sealChapter = (state: State, latest: number): State => ({
  ...state,
  chapters: state.chapters.map((chapter) => (chapter.lastMessage === null ? { ...chapter, lastMessage: latest } : chapter)),
});

const clearPending = (db: Database) => db.run("UPDATE save SET pending_notes = NULL, pending_edits = NULL");

/** Links a section the latest Snapshot already holds rather than storing it again, and never rewrites one. */
function writeSnapshot(db: Database, messageId: number, state: State) {
  const latest = latestSections(db);
  for (const [name, value] of Object.entries(state)) {
    const content = JSON.stringify(value);
    const unchanged = latest.find((section) => section.name === name && section.content === content);
    const sectionId = unchanged?.id ?? db.query<{ id: number }, [string]>("INSERT INTO sections (content) VALUES (?) RETURNING id").get(content)!.id;
    db.run("INSERT INTO snapshot_sections (message_id, name, section_id) VALUES (?, ?, ?)", [messageId, name, sectionId]);
  }
}

const latestMessage = (db: Database) => db.query<{ id: number }, []>("SELECT coalesce(max(id), 0) AS id FROM messages").get()!.id;

function requireMessage(db: Database, messageId: number) {
  const found = db.query<{ id: number }, [number]>("SELECT id FROM messages WHERE id = ?").get(messageId);
  if (!found) throw new MessageNotFound();
}

const sharedUntil = (db: Database) => db.query<{ shared_until: number }, []>("SELECT shared_until FROM save").get()!.shared_until;

/** A shared story's Messages are its history: going back is only as far as the last of them. */
function requireNotBeforeShared(db: Database, messageId: number) {
  if (messageId < sharedUntil(db)) throw new SharedHistory();
}

function countAfter(db: Database, messageId: number) {
  requireMessage(db, messageId);
  requireNotBeforeShared(db, messageId);
  const { messages } = db.query<{ messages: number }, [number]>("SELECT count(*) AS messages FROM messages WHERE id > ?").get(messageId)!;
  const { images } = db
    .query<{ images: number }, [number]>(
      `SELECT (SELECT count(*) FROM scene_images WHERE message_id > ?1)
       + (SELECT count(*) FROM requested_images WHERE message_id > ?1) AS images`,
    )
    .get(messageId)!;
  const { portraits } = db.query<{ portraits: number }, [number]>("SELECT count(*) AS portraits FROM portraits WHERE message_id > ?").get(messageId)!;
  return { messages, images, portraits };
}

/** The player's own words for each World Change after `messageId`, in order, which a Revert makes again. */
function changesAfter(db: Database, messageId: number) {
  const stored = db.query<{ edits: string | null }, [number]>("SELECT edits FROM messages WHERE id > ? ORDER BY id").all(messageId);
  return [...stored.flatMap(({ edits }) => parseEdits(edits)), ...pendingEdits(db)].flatMap((edit) =>
    edit.edit === "world" && edit.asked && !edit.moved ? [edit.asked] : [],
  );
}

// Sweeping by what is still linked keeps every section a remaining Message shares.
const sweepSections = (db: Database) => db.run("DELETE FROM sections WHERE id NOT IN (SELECT section_id FROM snapshot_sections)");

function deleteAfter(db: Database, messageId: number) {
  db.run("DELETE FROM messages WHERE id > ?", [messageId]);
  db.run("DELETE FROM snapshot_sections WHERE message_id > ?", [messageId]);
  db.run("DELETE FROM scene_images WHERE message_id > ?", [messageId]);
  db.run("DELETE FROM requested_images WHERE message_id > ?", [messageId]);
  db.run("DELETE FROM portraits WHERE message_id > ?", [messageId]);
  db.run("DELETE FROM portrait_originals WHERE id NOT IN (SELECT id FROM portraits)");
  sweepSections(db);
  clearPending(db);
}

const STORY_TIME_BEFORE =
  "SELECT s.content FROM snapshot_sections ss JOIN sections s ON s.id = ss.section_id WHERE ss.name = 'storyTime' AND ss.message_id < ? ORDER BY ss.message_id DESC LIMIT 1";

const hasColumn = (db: Database, table: string, column: string) => db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== null;

// The only kind of change ever made to a stored Snapshot: it gets the sections it lacks, at the values they would have held
// anyway, because nothing could write to them yet. All of them share one row per section.
function addMissingSections(db: Database) {
  for (const [name, value] of Object.entries(openingState)) {
    const { id } = db.query<{ id: number }, [string]>("INSERT INTO sections (content) VALUES (?) RETURNING id").get(JSON.stringify(value))!;
    db.run(
      `INSERT OR IGNORE INTO snapshot_sections (message_id, name, section_id)
       SELECT ${OPENING_SNAPSHOT}, ?1, ?2 UNION ALL SELECT id, ?1, ?2 FROM messages`,
      [name, id],
    );
  }
  sweepSections(db);
}

/** Version 0 is an empty file or any Save from before versions existed, so this checks for each change in turn. */
function toVersion1(db: Database) {
  db.run(SCHEMA);
  if (!hasColumn(db, "messages", "hidden_check")) db.run("ALTER TABLE messages ADD COLUMN hidden_check TEXT");
  if (!hasColumn(db, "save", "pending_notes")) db.run("ALTER TABLE save ADD COLUMN pending_notes TEXT");
  addMissingSections(db);
}

/** A column rather than a Snapshot section, because a Revert must not undo a choice about future images. */
const toVersion2 = (db: Database) => db.run("ALTER TABLE save ADD COLUMN art_style TEXT NOT NULL DEFAULT ''");

/** A column for the same reason: it belongs to the Save, not to any Message. */
const toVersion3 = (db: Database) => db.run("ALTER TABLE save ADD COLUMN starting_hook TEXT NOT NULL DEFAULT ''");

/** A column for the same reason, and JSON because nothing ever queries inside it. */
const toVersion4 = (db: Database) => db.run("ALTER TABLE save ADD COLUMN pc_details TEXT NOT NULL DEFAULT '{}'");

/** Images are kept apart from Snapshots, which hold no bytes, and keyed by their Message because Message ids are never reused. */
function toVersion5(db: Database) {
  db.run("CREATE TABLE IF NOT EXISTS scene_images (message_id INTEGER PRIMARY KEY, caption TEXT NOT NULL, bytes BLOB NOT NULL)");
  addMissingSections(db);
}

/**
 * One row per person, by the Message of their first appearance or of the Turn that asked, so a Revert past it takes the portrait too, and one
 * that leaves it standing costs no second image. The PC has a null `npc` and message 0, which no Revert reaches. Ids are what the client sees, as a name is no use in a URL, and are never reused
 * so that a browser can't show a Reverted portrait for a new one.
 */
const toVersion6 = (db: Database) =>
  db.run("CREATE TABLE IF NOT EXISTS portraits (id INTEGER PRIMARY KEY AUTOINCREMENT, npc TEXT UNIQUE, message_id INTEGER NOT NULL, bytes BLOB NOT NULL)");

/** Its own table because it holds bytes, and no Message owns it, so no Revert reaches it. */
const toVersion7 = (db: Database) => db.run("CREATE TABLE IF NOT EXISTS cover (id INTEGER PRIMARY KEY CHECK (id = 1), bytes BLOB NOT NULL)");

/** Empty for a Save from before titles, whose list row shows its PC. */
const toVersion8 = (db: Database) => {
  if (!hasColumn(db, "save", "title")) db.run("ALTER TABLE save ADD COLUMN title TEXT NOT NULL DEFAULT ''");
};

/** Null for an image from before this, whose prompt was never kept. `redraws` gives a redrawn image a new address, so no browser keeps showing the old one. */
function toVersion9(db: Database) {
  for (const table of ["scene_images", "portraits", "cover"]) {
    if (hasColumn(db, table, "prompt")) continue;
    db.run(`ALTER TABLE ${table} ADD COLUMN prompt TEXT`);
    db.run(`ALTER TABLE ${table} ADD COLUMN redraws INTEGER NOT NULL DEFAULT 0`);
  }
}

/** Null for a Message from before this, whose time was never kept. */
const toVersion10 = (db: Database) => {
  if (!hasColumn(db, "messages", "created_at")) db.run("ALTER TABLE messages ADD COLUMN created_at TEXT");
};

/** Null for an image from before this, whose references went by the Scene's cast. */
const toVersion11 = (db: Database) => {
  if (!hasColumn(db, "scene_images", "pictured")) db.run("ALTER TABLE scene_images ADD COLUMN pictured TEXT");
};

/**
 * `pending_edits` are edits since the latest Message. A replacement can't store those in the player Message's Snapshot, which is older than
 * they are, so `edits` carries them on the Narrator Message for the next replacement, as `hidden_check` does its Check.
 * `world_brief` stays as the World Brief the Save began with: a Snapshot now holds it, one row shared by all, so that a Revert undoes an edit.
 */
function toVersion12(db: Database) {
  if (!hasColumn(db, "save", "pending_edits")) db.run("ALTER TABLE save ADD COLUMN pending_edits TEXT");
  if (!hasColumn(db, "messages", "edits")) db.run("ALTER TABLE messages ADD COLUMN edits TEXT");
  addMissingSections(db);
  db.run(
    `UPDATE sections SET content = (SELECT json_quote(world_brief) FROM save)
     WHERE EXISTS (SELECT 1 FROM save) AND id IN (SELECT section_id FROM snapshot_sections WHERE name = 'worldBrief')`,
  );
}

/**
 * Apart from `scene_images`, as a Message can have several and they never stand in for its Scene Image. Ids are what
 * the client sees and are never reused, as with portraits, and `caption` is the player's own words.
 */
const toVersion13 = (db: Database) =>
  db.run(
    `CREATE TABLE IF NOT EXISTS requested_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL,
      caption TEXT NOT NULL,
      bytes BLOB NOT NULL,
      prompt TEXT NOT NULL,
      pictured TEXT NOT NULL,
      redraws INTEGER NOT NULL DEFAULT 0
    )`,
  );

/** Loose Ends, which start empty, as nothing could write to them yet. */
const toVersion14 = addMissingSections;

/**
 * Scene Memories, which start empty, and where they start from. A column rather than a Snapshot section, because
 * Reverting or replacing a Turn must not lose it. It's the oldest of the latest 100 Messages, as the older ones stay with
 * the summary, and 0 in a shorter Save, where no Message has left the prompt. A number here, as an upgrade must never change.
 */
function toVersion15(db: Database) {
  addMissingSections(db);
  if (!hasColumn(db, "save", "memory_start")) db.run("ALTER TABLE save ADD COLUMN memory_start INTEGER NOT NULL DEFAULT 0");
  db.run("UPDATE save SET memory_start = coalesce((SELECT id FROM messages ORDER BY id DESC LIMIT 1 OFFSET 99), 0)");
}

/** Chapters, which start with none closed, as nothing could close one yet. */
const toVersion16 = addMissingSections;

/** Story Time, which a Save from before it has none of. */
const toVersion17 = addMissingSections;

/** The story's theme, which pictures are drawn in. Empty for a Save from before it, whose pictures go by the World Brief alone. */
const toVersion18 = (db: Database) => {
  if (!hasColumn(db, "save", "theme")) db.run("ALTER TABLE save ADD COLUMN theme TEXT NOT NULL DEFAULT ''");
};

/** A Rewrite's direction, kept on the response it made so that later Turns still follow it. */
const toVersion19 = (db: Database) => {
  if (!hasColumn(db, "messages", "direction")) db.run("ALTER TABLE messages ADD COLUMN direction TEXT");
};

/** The recent summary, empty until the next Turn writes one. */
const toVersion20 = addMissingSections;

/**
 * A portrait's first image, kept when it's first replaced, so every Update draws the face from it rather than from a copy
 * of a copy. `id` is the portrait's. A Save from before this has none, so its current portraits become the originals.
 */
const toVersion21 = (db: Database) =>
  db.run("CREATE TABLE IF NOT EXISTS portrait_originals (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL, prompt TEXT, redraws INTEGER NOT NULL DEFAULT 0)");

/** The PC's appearance as the story changes it, which starts empty, as nothing could change it yet. */
const toVersion22 = addMissingSections;

/** The Important Characters from the New Story form, and whether the PC was on the Cover. NULL in a Save from before, which has none on record. */
const toVersion23 = (db: Database) => {
  if (!hasColumn(db, "save", "important_characters")) db.run("ALTER TABLE save ADD COLUMN important_characters TEXT");
  if (!hasColumn(db, "save", "pc_on_cover")) db.run("ALTER TABLE save ADD COLUMN pc_on_cover INTEGER NOT NULL DEFAULT 1");
};

/**
 * The Play Mode, a column like the Art Style, no longer read since showing Choices became a Setting, and each Narrator
 * Message's Choices, NULL for one written without any.
 */
const toVersion24 = (db: Database) => {
  if (!hasColumn(db, "save", "play_mode")) db.run("ALTER TABLE save ADD COLUMN play_mode TEXT NOT NULL DEFAULT 'free'");
  if (!hasColumn(db, "messages", "choices")) db.run("ALTER TABLE messages ADD COLUMN choices TEXT");
};

/** A Continue was kept as the words it sent, so rewording them left old ones unrecognised. Now it is a marker. */
const toVersion25 = (db: Database) =>
  db.run("UPDATE messages SET text = '(Continue)' WHERE role = 'player' AND text IN (?, ?, '')", [
    "The player takes no action this Turn. Continue the story: the PC does nothing new, so move the scene forward on its own, then stop with the PC free to act.",
    // Saved for a few hours before Continues were a marker, as was an empty Message, which no player Message is otherwise.
    "The player takes no action this Turn. Continue the story from this moment: the PC does nothing new, so let the people and world around them carry on for one beat, without moving time on or ending what is under way, then stop with the PC free to act.",
  ]);

/** What each NPC knows, which starts empty, as nothing could record it yet. */
const toVersion26 = addMissingSections;

/** The era every picture keeps to, which starts empty, as nothing could set it yet. */
const toVersion27 = addMissingSections;

/** Each Plot Thread's plan, which starts empty, so an older now, which held both, reads as done. */
const toVersion28 = addMissingSections;

/** How many replies the summary covers, which starts at 0, so an older Save's next reply writes one. */
const toVersion29 = addMissingSections;

// npcParts, threadsQuestion and threadsDue.
const toVersion30 = addMissingSections;

/** The Tone, which starts empty, so an older Save is told as before. */
const toVersion31 = addMissingSections;

/** Who has died in play, which starts empty, as before it no death was recorded. */
const toVersion32 = addMissingSections;

/** The existing work a story is set in, from the New Story form, empty for a world of the player's own. */
const toVersion33 = (db: Database) => {
  if (!hasColumn(db, "save", "based_on")) db.run("ALTER TABLE save ADD COLUMN based_on TEXT NOT NULL DEFAULT ''");
};

/** The last Message a shared story brought, 0 for any other Save, as no Revert or replacement may reach it or before it. */
const toVersion34 = (db: Database) => {
  if (!hasColumn(db, "save", "shared_until")) db.run("ALTER TABLE save ADD COLUMN shared_until INTEGER NOT NULL DEFAULT 0");
};

/** What each Turn's prompt added to its segment, on the player's Message, so the next prompt is rebuilt the same from the Save. */
const toVersion35 = (db: Database) => {
  if (!hasColumn(db, "messages", "shown")) db.run("ALTER TABLE messages ADD COLUMN shown TEXT");
};

/** The day each dated Loose End falls on, which starts empty, so an older Save's Loose Ends have none. */
const toVersion36 = addMissingSections;

/** Who each Plot Thread gave only what they don't know of it, which starts empty, so an older Save's next move may ask them again once. */
const toVersion37 = addMissingSections;

/** One step per schema version, where step N takes a Save from version N to N + 1. New Saves take them too, so they can't drift from old ones. */
const MIGRATIONS = [
  toVersion1,
  toVersion2,
  toVersion3,
  toVersion4,
  toVersion5,
  toVersion6,
  toVersion7,
  toVersion8,
  toVersion9,
  toVersion10,
  toVersion11,
  toVersion12,
  toVersion13,
  toVersion14,
  toVersion15,
  toVersion16,
  toVersion17,
  toVersion18,
  toVersion19,
  toVersion20,
  toVersion21,
  toVersion22,
  toVersion23,
  toVersion24,
  toVersion25,
  toVersion26,
  toVersion27,
  toVersion28,
  toVersion29,
  toVersion30,
  toVersion31,
  toVersion32,
  toVersion33,
  toVersion34,
  toVersion35,
  toVersion36,
  toVersion37,
];

function schemaVersion(db: Database) {
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  if (version > MIGRATIONS.length) throw new InvalidSave("This Save was made by a newer version of Ink & Thread.");
  return version;
}

function migrate(db: Database, save?: string) {
  const version = schemaVersion(db);
  if (version === MIGRATIONS.length) return;
  // All steps or none, so a failure leaves the Save as it was.
  db.transaction(() => {
    for (const step of MIGRATIONS.slice(version)) step(db);
    db.run(`PRAGMA user_version = ${MIGRATIONS.length}`);
  })();
  // Not a brand new Save, which takes every step too.
  if (version > 0) log.info("saves", "Save upgraded", { save, from: version, to: MIGRATIONS.length });
}

const NOT_A_SAVE = "This file isn't a valid Save.";

/** Every column that can hold a name, which a rename rewrites. The PC's name is left alone, as only NPCs are renamed. */
const RENAMED: [string, string[]][] = [
  ["save", ["world_brief", "starting_hook", "title", "pc_details", "pending_notes", "pending_edits", "important_characters"]],
  ["messages", ["text", "edits", "direction", "choices"]],
  ["sections", ["content"]],
  ["scene_images", ["caption", "prompt", "pictured"]],
  ["requested_images", ["caption", "prompt", "pictured"]],
  ["portraits", ["npc", "prompt"]],
  ["portrait_originals", ["prompt"]],
  ["cover", ["prompt"]],
];

const SAVE_TABLES = ["save", "messages", "sections", "snapshot_sections", "scene_images", "requested_images", "portraits", "portrait_originals", "cover"];

/** Anything in an imported file that could act while it is migrated, so it must be refused first. */
function assertSafeToMigrate(db: Database) {
  const version = schemaVersion(db);
  const { integrity_check } = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()!;
  // Automatic indexes have no sql. A trigger, view or virtual table would run in place of the tables the app trusts.
  const stranger = db
    .query(
      `SELECT 1 FROM sqlite_schema WHERE sql IS NOT NULL AND name <> 'sqlite_sequence'
       AND (type <> 'table' OR rootpage = 0 OR name NOT IN ('${SAVE_TABLES.join("', '")}'))`,
    )
    .get();
  if (version < 0 || integrity_check !== "ok" || stranger) throw new InvalidSave(NOT_A_SAVE);
}

const jsonText = <T>(schema: z.ZodType<T>) =>
  z
    .string()
    // An issue, not a throw, so safeParse reports text that isn't JSON as failing.
    .transform((text, ctx) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Not JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);

const rowId = z.number().int().nonnegative();

// Far past any model's output at the sizes asked for, but a Save from outside can claim anything.
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
/** How many responses a Rewrite's direction lasts, counting the one it made. */
export const RESPONSES_KEEPING_DIRECTIONS = 5;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);

/** The type of an image the app can show, read from the bytes themselves. Everything else, SVG and HTML above all, is undefined. */
export function imageType(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_IMAGE_BYTES) return undefined;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  // "RIFF", a four-byte size, then "WEBP".
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return undefined;
}

/** A picture file's extension by its real format, PNG when unknown. */
export const extension = (bytes: Uint8Array) => ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" })[imageType(bytes) ?? "image/png"];

const storedImage = z.instanceof(Uint8Array).refine((bytes) => imageType(bytes) !== undefined);
const redrawable = { prompt: z.string().nullable(), redraws: z.number().int().nonnegative() };

/** The rows of a table that must have exactly the columns of `shape`, even if it has no rows to show them. */
function rowsOf<T extends z.ZodRawShape>(db: Database, table: string, shape: T) {
  const query = db.query(`SELECT * FROM ${table}`);
  if (query.columnNames.toSorted().join() !== Object.keys(shape).toSorted().join()) throw new InvalidSave(NOT_A_SAVE);
  return z.array(z.object(shape)).parse(query.all());
}

/** Checks a Save at the current version, so old files need no rules of their own. Its table definitions don't matter, as `copyRows` leaves them behind. */
function assertValidSave(db: Database) {
  const save = rowsOf(db, "save", {
    id: z.literal(1),
    world_brief: z.string().min(1),
    pc_name: z.string().min(1),
    pending_notes: jsonText(StateSections.directorsNotes).nullable(),
    pending_edits: jsonText(z.array(WorldEdit)).nullable(),
    art_style: z.string(),
    starting_hook: z.string(),
    pc_details: jsonText(PcDetails),
    title: z.string(),
    theme: z.string(),
    memory_start: rowId,
    important_characters: jsonText(z.array(z.object({ name: z.string(), description: z.string(), onCover: z.boolean() })).max(10)).nullable(),
    pc_on_cover: z.union([z.literal(0), z.literal(1)]),
    based_on: z.string(),
    shared_until: rowId,
    // No longer read, as whether Choices show is a Setting now; kept, as a Save's columns are checked.
    play_mode: z.string(),
  });
  const messages = rowsOf(db, "messages", {
    id: rowId.positive(),
    role: z.enum(["player", "narrator"]),
    text: z.string(),
    hidden_check: jsonText(StoredCheck).nullable(),
    edits: jsonText(z.array(WorldEdit)).nullable(),
    direction: z.string().nullable(),
    created_at: z.iso.datetime().nullable(),
    choices: jsonText(Choices).nullable(),
    shown: jsonText(Shown).nullable(),
  });
  const content = new Map(rowsOf(db, "sections", { id: rowId, content: z.string() }).map((section) => [section.id, section.content]));
  const links = rowsOf(db, "snapshot_sections", { message_id: rowId, name: z.string(), section_id: rowId });
  const images = rowsOf(db, "scene_images", {
    message_id: rowId,
    caption: z.string(),
    bytes: storedImage,
    pictured: jsonText(Pictured).nullable(),
    ...redrawable,
  });
  const requested = rowsOf(db, "requested_images", {
    id: rowId.positive(),
    message_id: rowId,
    caption: z.string(),
    bytes: storedImage,
    pictured: jsonText(Pictured),
    ...redrawable,
    prompt: z.string(),
  });
  const portraits = rowsOf(db, "portraits", {
    id: rowId.positive(),
    npc: z.string().nullable(),
    message_id: rowId,
    bytes: storedImage,
    ...redrawable,
  });
  rowsOf(db, "portrait_originals", { id: rowId.positive(), bytes: storedImage, ...redrawable });
  rowsOf(db, "cover", { id: z.literal(1), bytes: storedImage, ...redrawable });

  // Replacing a response needs the player Message before it. Two player Messages in a row are fine, after a Revert.
  const inOrder = messages.toSorted((a, b) => a.id - b.id);
  const answered = inOrder.every((message, index) => message.role === "player" || inOrder[index - 1]?.role === "player");

  const snapshots = new Set([OPENING_SNAPSHOT, ...messages.map(({ id }) => id)]);
  const schemas = new Map<string, z.ZodType>(Object.entries(StateSections));
  const linked = new Set<string>();
  const parsed = new Set<string>();
  for (const { message_id, name, section_id } of links) {
    const schema = schemas.get(name);
    if (!snapshots.has(message_id) || !schema) throw new InvalidSave(NOT_A_SAVE);
    linked.add(`${message_id}/${name}`);
    // Sections are shared, so most links would parse the same text again.
    if (parsed.has(`${name}/${section_id}`)) continue;
    jsonText(schema).parse(content.get(section_id));
    parsed.add(`${name}/${section_id}`);
  }
  const complete = linked.size === links.length && links.length === snapshots.size * schemas.size;
  const narrators = new Set(messages.filter(({ role }) => role === "narrator").map(({ id }) => id));
  const imagesPlaced = images.every(({ message_id }) => narrators.has(message_id));
  // Any Message, as a Revert can leave a player Message latest.
  const requestedPlaced = requested.every(({ message_id }) => message_id !== OPENING_SNAPSHOT && snapshots.has(message_id));
  const portraitsPlaced =
    new Set(portraits.map(({ npc }) => npc)).size === portraits.length &&
    // An Important Character's portrait from the New Story form is the opening's, like the PC's.
    portraits.every(({ npc, message_id }) => message_id === OPENING_SNAPSHOT || (npc !== null && narrators.has(message_id)));
  if (save.length !== 1 || !answered || !complete || !imagesPlaced || !requestedPlaced || !portraitsPlaced) throw new InvalidSave(NOT_A_SAVE);
}

/** Fills a new Save with a file's rows, so its table definitions, id sequence and spare pages stay behind. */
function copyRows(from: Database, to: Database) {
  to.transaction(() => {
    to.run("DELETE FROM snapshot_sections; DELETE FROM sections");
    for (const table of SAVE_TABLES) {
      const rows = from.query<unknown, []>(`SELECT * FROM ${table}`);
      const columns = rows.columnNames;
      const insert = to.query(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => "?")})`);
      for (const row of rows.values()) insert.run(...(row as SQLQueryBindings[]));
    }
    // The id sequence stays behind, so new ids restart here, and a window starting past them would never see them.
    to.run("UPDATE save SET memory_start = min(memory_start, (SELECT coalesce(max(id), 0) + 1 FROM messages))");
  })();
}

export type SaveStore = ReturnType<typeof saveStore>;
export type Message = { id: number; role: "player" | "narrator"; text: string };
export const Choices = z.array(z.string()).length(3);
/** A Message as a Turn returns it, with the Choices a response offers. */
export type Reply = Message & { choices?: string[] };
type ChoicesRow = Message & { choices: string | null };
const withChoices = ({ choices, ...message }: ChoicesRow): Reply => ({ ...message, ...(choices !== null && { choices: JSON.parse(choices) as string[] }) });
const choicesText = (choices?: string[]) => (choices ? JSON.stringify(choices) : null);

/** The latest Turn, if its Narrator Message is still `messageId`, so a page behind the story can't replace what it never showed. */
function latestTurn(db: Database, messageId: number, replacing = false) {
  const [narrator, player] = db
    .query<Message & { hidden_check: string | null; edits: string | null; direction: string | null }, []>(
      "SELECT id, role, text, hidden_check, edits, direction FROM messages ORDER BY id DESC LIMIT 2",
    )
    .all();
  // After a Revert to a player Message, the latest Message has no response to replace.
  if (narrator!.id !== messageId || narrator!.role !== "narrator") throw new StaleTurn();
  if (narrator!.id <= sharedUntil(db)) throw new SharedHistory();
  // Director's Notes changed since the player Message must carry across, or the replacement would undo them. So must edits.
  const { directorsNotes } = currentState(db);
  // A pending move of the world read the response, so a new one drops it, as it kept deeds of the discarded reply in a thread's now.
  // An Edit keeps it, as the response mostly stands.
  // Those an Edit already stored on the Message too, as it copies pending edits there, and a Regenerate after it kept the move.
  // Not a fold of what someone knows, which reads only its older entries, a summary of the story before it, nor the known facts'
  // drops, which land a Turn after the replies they read: never the reply.
  const read = (edit: WorldEdit) => edit.edit === "world" && edit.moved && !edit.folded && !edit.story && !edit.outdated;
  const all = [...parseEdits(narrator!.edits), ...pendingEdits(db)];
  const edits = replacing ? all.filter((edit) => !read(edit)) : all;
  const state = edits.reduce(applyEdit, { ...toState(sectionsAt(db, player!.id)), directorsNotes });
  // Only a move of the threads counts, so Lore alone, dropped as it read the response too, asks for no new move.
  const movesDropped = replacing
    ? all.filter((edit) => read(edit) && edit.edit === "world" && edit.update.plot_threads.length + Object.keys(edit.now ?? {}).length > 0).length
    : 0;
  return { narrator: narrator!, player: player!, state, edits, movesDropped };
}

// shortcut: room for a few hundred images, and import holds several copies in memory, so a longer story can export but not import until import streams.
export const MAX_IMPORT_BYTES = 512 * 1024 * 1024;

function connect(path: string) {
  const db = new Database(path, { create: true, strict: true });
  try {
    // secure_delete zeroes deleted rows, so a Reverted future cannot be read back from a shared Save file.
    // Tests skip the flush to disk, which only guards against power loss and makes up most of the suite's run time.
    const sync = process.env.NODE_ENV === "test" ? "OFF" : "FULL";
    db.run(`PRAGMA journal_mode = DELETE; PRAGMA synchronous = ${sync}; PRAGMA secure_delete = ON;`);
    migrate(db, basename(path, ".sqlite"));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function saveStore(savesDir: string) {
  mkdirSync(savesDir, { recursive: true });
  const pathOf = (id: string) => join(savesDir, `${id}.sqlite`);

  const isSaveId = (id: string) => z.uuid().safeParse(id).success;

  /** The file of a Save that exists. The id becomes a filename, so anything but a uuid must never reach the filesystem. */
  const existingPath = (id: string) => {
    if (!isSaveId(id) || !existsSync(pathOf(id))) throw new SaveNotFound();
    return pathOf(id);
  };

  const open = (id: string) => connect(existingPath(id));

  /** A new Save filled by `fill`, which is a Save only once it is whole, so a crash or a refusal leaves nothing behind. */
  const build = (fill: (db: Database) => void) => {
    const id = crypto.randomUUID();
    const unfinishedPath = `${pathOf(id)}.unfinished`;
    try {
      using db = connect(unfinishedPath);
      db.transaction(() => fill(db))();
    } catch (error) {
      // Else a hidden file holding the world stays in Saves, where nothing lists or deletes it.
      rmSync(unfinishedPath, { force: true });
      throw error;
    }
    // Renaming last means a crash can never leave a half-built file that looks like a Save.
    renameSync(unfinishedPath, pathOf(id));
    return id;
  };

  return {
    create({
      worldBrief,
      pc,
      artStyle = "",
      startingHook = "",
      title = "",
      theme = "",
      importantCharacters,
      pcOnCover = true,
      basedOn = "",
      opening,
    }: Save & {
      artStyle?: string;
      startingHook?: string;
      title?: string;
      theme?: string;
      importantCharacters?: ImportantCharacter[];
      pcOnCover?: boolean;
      basedOn?: string;
      opening?: Partial<State>;
    }) {
      const id = build((db) => {
        const { name, ...details } = pc;
        db.run(
          "INSERT INTO save (id, world_brief, pc_name, art_style, starting_hook, pc_details, title, theme, important_characters, pc_on_cover, based_on) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            worldBrief,
            name,
            artStyle,
            startingHook,
            JSON.stringify(details),
            title,
            theme,
            importantCharacters ? JSON.stringify(importantCharacters) : null,
            pcOnCover ? 1 : 0,
            basedOn,
          ],
        );
        // No Message has this Snapshot yet, and the file isn't a Save until it is built.
        for (const [name, value] of Object.entries({ ...opening, worldBrief })) {
          db.run(
            `UPDATE sections SET content = ? WHERE id =
             (SELECT section_id FROM snapshot_sections WHERE message_id = ${OPENING_SNAPSHOT} AND name = ?)`,
            [JSON.stringify(value), name],
          );
        }
      });
      log.info("saves", "Save created", { save: id, tone: toneName(opening?.tone ?? ""), basedOn: basedOn !== "" });
      return id;
    },

    /**
     * A Save for a share: its first step, its Messages from the first up to the opening reply (`start`) or the latest (`now`),
     * numbered from 1, the state after the last of them, and the pictures asked for, each by the number of its Message.
     */
    shareOf(id: string, { from, pictures }: { from: ShareFrom; pictures: SharePictures }) {
      using db = open(id);
      // A shared story begins where its share ended, as no Snapshot before that holds a true state.
      const shared = sharedUntil(db);
      const opening = from === "start" && shared === 0;
      // Now ends at the latest response, as a player Message left unanswered after a Revert can't be answered or reverted in a share.
      const end =
        from === "start" && shared > 0
          ? shared
          : db.query<{ id: number }, []>(`SELECT id FROM messages WHERE role = 'narrator' ORDER BY id ${from === "start" ? "ASC" : "DESC"} LIMIT 1`).get()?.id;
      if (end === undefined) throw new NotBegun();
      const save = db
        .query<
          {
            world_brief: string;
            title: string;
            theme: string;
            art_style: string;
            starting_hook: string;
            pc_name: string;
            pc_details: string;
            important_characters: string | null;
            pc_on_cover: number;
            based_on: string;
            memory_start: number;
          },
          []
        >(
          "SELECT world_brief, title, theme, art_style, starting_hook, pc_name, pc_details, important_characters, pc_on_cover, based_on, memory_start FROM save",
        )
        .get()!;
      const rows = db.query<ChoicesRow, [number]>("SELECT id, role, text, choices FROM messages WHERE id <= ? ORDER BY id").all(end);
      const ids = rows.map((row) => row.id);
      // A Message's new number is its place. Ids can have gaps after a Revert, so a range keeps to the Messages it still holds.
      const placeOf = (old: number) => ids.filter((kept) => kept <= old).length;
      const firstFrom = (old: number) => ids.filter((kept) => kept < old).length + 1;
      // The brief is the first step's. Now's state has any Director's Notes and edits since the latest Message.
      const { worldBrief: _, ...state } = from === "now" && end === latestMessage(db) ? currentState(db) : toState(sectionsAt(db, end));
      type Image = { bytes: Uint8Array; prompt: string | null };
      type Placed = Image & { message: number; caption: string; pictured: string | null };
      const placed = <T extends { message: number }>(images: T[]) => images.map((image) => ({ ...image, message: placeOf(image.message) }));
      return {
        title: save.title,
        theme: save.theme,
        artStyle: save.art_style,
        basedOn: save.based_on,
        worldBrief: save.world_brief,
        startingHook: save.starting_hook,
        pc: { name: save.pc_name, ...(JSON.parse(save.pc_details) as PcDetails) },
        pcOnCover: save.pc_on_cover === 1,
        importantCharacters: save.important_characters === null ? [] : (JSON.parse(save.important_characters) as ImportantCharacter[]),
        messages: rows.map((row) => {
          const { id: _id, ...message } = withChoices(row);
          return message;
        }),
        memoryStart: opening || save.memory_start === 0 ? 0 : Math.min(firstFrom(save.memory_start), ids.length),
        state: {
          ...state,
          chapters: opening
            ? []
            : state.chapters.map((chapter) => ({ ...chapter, lastMessage: chapter.lastMessage === null ? null : placeOf(chapter.lastMessage) })),
          chapterReady: !opening && state.chapterReady,
          sceneMemories: opening
            ? []
            : state.sceneMemories.map((memory) => ({ ...memory, firstMessage: firstFrom(memory.firstMessage), lastMessage: placeOf(memory.lastMessage) })),
        },
        cover: pictures === "none" ? undefined : (db.query<Image, []>("SELECT bytes, prompt FROM cover").get() ?? undefined),
        portraits:
          pictures === "none"
            ? []
            : placed(
                db
                  .query<Image & { npc: string | null; message: number }, [number]>(
                    "SELECT npc, message_id AS message, bytes, prompt FROM portraits WHERE message_id <= ? ORDER BY id",
                  )
                  .all(end),
              ),
        scenes:
          pictures === "all"
            ? placed(
                db
                  .query<Placed, [number]>(
                    "SELECT message_id AS message, caption, bytes, prompt, pictured FROM scene_images WHERE message_id <= ? ORDER BY message_id",
                  )
                  .all(end),
              )
            : [],
        requested:
          pictures === "all"
            ? placed(
                db
                  .query<Placed & { prompt: string; pictured: string }, [number]>(
                    "SELECT message_id AS message, caption, bytes, prompt, pictured FROM requested_images WHERE message_id <= ? ORDER BY id",
                  )
                  .all(end),
              )
            : [],
      };
    },

    /**
     * A new Save from a shared story, at its last Message, ready for the next move. Every Snapshot holds the shared state, as a share
     * carries no other, so the Messages it brought are history that nothing reverts or replaces (`shared_until`).
     */
    importShared({ story, cover, portraits, scenes, requested }: ReadShare) {
      const state: State = { ...openingState, ...story.state, worldBrief: story.worldBrief };
      const { name: _, ...details } = story.pc;
      const last = story.messages.length;
      // As `import` refuses: whatever the whole-Save checks or the tables catch is a share that isn't valid.
      const refused = (error: unknown) => (error instanceof InvalidSave ? error : new InvalidSave(NOT_A_SAVE));
      let id: string;
      try {
        id = buildShared();
      } catch (error) {
        throw refused(error);
      }
      function buildShared() {
        return build((db) => {
          db.run(
            "INSERT INTO save (id, world_brief, pc_name, art_style, starting_hook, pc_details, title, theme, important_characters, pc_on_cover, based_on, memory_start, shared_until) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
              story.worldBrief,
              story.pc.name,
              story.artStyle,
              story.startingHook,
              JSON.stringify(details),
              story.title,
              story.theme,
              JSON.stringify(story.importantCharacters),
              story.pcOnCover ? 1 : 0,
              story.basedOn,
              Math.min(story.memoryStart, last + 1),
              last,
            ],
          );
          for (const [name, value] of Object.entries(state)) {
            db.run(
              `UPDATE sections SET content = ? WHERE id =
             (SELECT section_id FROM snapshot_sections WHERE message_id = ${OPENING_SNAPSHOT} AND name = ?)`,
              [JSON.stringify(value), name],
            );
          }
          const insert = db.query(`INSERT INTO messages (id, role, text, choices, created_at) VALUES (?, ?, ?, ?, ${NOW})`);
          story.messages.forEach(({ role, text, choices }, index) => {
            insert.run(index + 1, role, text, choicesText(choices));
            writeSnapshot(db, index + 1, state);
          });
          if (cover) db.run("INSERT INTO cover (id, bytes, prompt) VALUES (1, ?, ?)", [cover.bytes, cover.prompt]);
          for (const { name, message, bytes, prompt } of portraits) {
            db.run("INSERT INTO portraits (npc, message_id, bytes, prompt) VALUES (?, ?, ?, ?)", [name, message, bytes, prompt]);
          }
          for (const { message, caption, bytes, prompt, pictured } of scenes) {
            db.run("INSERT INTO scene_images (message_id, caption, bytes, prompt, pictured) VALUES (?, ?, ?, ?, ?)", [
              message,
              caption,
              bytes,
              prompt,
              pictured && JSON.stringify(pictured),
            ]);
          }
          for (const { message, caption, bytes, prompt, pictured } of requested) {
            db.run("INSERT INTO requested_images (message_id, caption, bytes, prompt, pictured) VALUES (?, ?, ?, ?, ?)", [
              message,
              caption,
              bytes,
              prompt,
              JSON.stringify(pictured),
            ]);
          }
          // The same checks as any Save from outside, so a share can't hold what an imported Save couldn't.
          assertValidSave(db);
        });
      }
      log.info("saves", "Shared story imported", {
        save: id,
        messages: last,
        lore: state.worldBible.length,
        threads: state.plotThreads.length,
        portraits: portraits.length,
        scenes: scenes.length,
        requested: requested.length,
        cover: cover !== undefined,
      });
      return id;
    },

    /** Every Save, most recently played first. A file that can't be opened is still listed, so it can be deleted. */
    list() {
      const ids = readdirSync(savesDir)
        .filter((name) => name.endsWith(".sqlite"))
        .map((name) => basename(name, ".sqlite"))
        .filter(isSaveId);
      const saves = ids.map((id) => {
        try {
          const { worldBrief, pc, hasCover, coverRedraws, title } = this.read(id);
          return { id, title, worldBrief, pc: { name: pc.name }, hasCover, coverRedraws, updatedAt: statSync(pathOf(id)).mtimeMs };
        } catch (error) {
          log.error("saves", "A Save won't open", { save: id, ...errorFields(error) });
          return { id, unreadable: true as const, updatedAt: statSync(pathOf(id)).mtimeMs };
        }
      });
      return saves.toSorted((a, b) => b.updatedAt - a.updatedAt);
    },

    read(id: string): Save & {
      artStyle: string;
      startingHook: string;
      title: string;
      theme: string;
      tone: string;
      hasCover: boolean;
      coverRedraws: number;
      importantCharacters?: ImportantCharacter[];
      pcOnCover: boolean;
      sharedUntil: number;
    } {
      using db = open(id);
      const save = db
        .query<
          {
            pc_name: string;
            art_style: string;
            starting_hook: string;
            pc_details: string;
            title: string;
            theme: string;
            important_characters: string | null;
            pc_on_cover: number;
          },
          []
        >("SELECT pc_name, art_style, starting_hook, pc_details, title, theme, important_characters, pc_on_cover FROM save")
        .get()!;
      const { worldBrief, tone } = currentState(db);
      return {
        worldBrief,
        tone,
        pc: { ...(JSON.parse(save.pc_details) as PcDetails), name: save.pc_name },
        artStyle: save.art_style,
        startingHook: save.starting_hook,
        title: save.title,
        theme: save.theme,
        ...(save.important_characters !== null && { importantCharacters: JSON.parse(save.important_characters) as ImportantCharacter[] }),
        pcOnCover: save.pc_on_cover === 1,
        hasCover: db.query("SELECT 1 FROM cover").get() !== null,
        coverRedraws: db.query<{ redraws: number }, []>("SELECT redraws FROM cover").get()?.redraws ?? 0,
        sharedUntil: sharedUntil(db),
      };
    },

    cover(id: string) {
      using db = open(id);
      return db.query<{ bytes: Uint8Array<ArrayBuffer> }, []>("SELECT bytes FROM cover").get()?.bytes;
    },

    setCover(id: string, bytes: Uint8Array, prompt: string | null = null) {
      if (!imageType(bytes)) throw new Error("The image model returned something that isn't a PNG, JPEG or WebP");
      using db = open(id);
      db.run("INSERT OR REPLACE INTO cover (id, bytes, prompt) VALUES (1, ?, ?)", [bytes, prompt]);
    },

    /**
     * The New Story form's first step as the story began, with the World Brief from before any Journal edit.
     * shortcut: a Save from before the brief moved into its Snapshots may hold an edited one here, fix it only if a player notices.
     */
    setup(id: string) {
      using db = open(id);
      const save = db
        .query<
          {
            world_brief: string;
            title: string;
            theme: string;
            starting_hook: string;
            pc_name: string;
            pc_details: string;
            important_characters: string | null;
            based_on: string;
          },
          []
        >("SELECT world_brief, title, theme, starting_hook, pc_name, pc_details, important_characters, based_on FROM save")
        .get()!;
      return {
        worldBrief: save.world_brief,
        title: save.title,
        theme: save.theme,
        // As the story began, as with the World Brief.
        tone: toState(sectionsAt(db, OPENING_SNAPSHOT)).tone ?? "",
        startingHook: save.starting_hook,
        pc: { ...(JSON.parse(save.pc_details) as PcDetails), name: save.pc_name },
        importantCharacters: save.important_characters === null ? [] : (JSON.parse(save.important_characters) as ImportantCharacter[]),
        basedOn: save.based_on,
      };
    },

    setTheme(id: string, theme: string) {
      using db = open(id);
      db.run("UPDATE save SET theme = ?", [theme]);
    },

    setArtStyle(id: string, artStyle: string) {
      using db = open(id);
      db.run("UPDATE save SET art_style = ?", [artStyle]);
    },

    /** The latest Message's Choices, if it is a response that has some. */
    latestChoices(id: string) {
      using db = open(id);
      const latest = db.query<ChoicesRow, []>("SELECT id, role, text, choices FROM messages ORDER BY id DESC LIMIT 1").get();
      return latest ? withChoices(latest).choices : undefined;
    },

    messages(id: string) {
      using db = open(id);
      return db.query<Message, []>("SELECT id, role, text FROM messages ORDER BY id").all();
    },

    /** What each Turn's prompt added to its segment, by its player Message. Never sent to the page, as it holds Lore. One that won't read drops it and every one before it. */
    shown(id: string, after = 0) {
      using db = open(id);
      const rows = db.query<{ id: number; shown: string }, [number]>("SELECT id, shown FROM messages WHERE shown IS NOT NULL AND id > ?").all(after);
      const read = rows.map(({ id: messageId, shown }) => ({ messageId, parsed: jsonText(Shown).safeParse(shown) }));
      // A segment missing one Turn's addition would leave out what it said, so none up to the last that won't read is used.
      const unread = read.filter(({ parsed }) => !parsed.success).map(({ messageId }) => messageId);
      const from = Math.max(after, ...unread);
      if (unread.length > 0) log.warning("saves", "A Turn's segment addition won't read, so no segment up to it is used", { save: id, messages: unread });
      return new Map(read.flatMap(({ messageId, parsed }) => (parsed.success && messageId > from ? [[messageId, parsed.data] as const] : [])));
    },

    /** Each Narrator Message's hidden Check, for Show Checks. One that won't read is left out and logged, so the rest still show. */
    checks(id: string) {
      using db = open(id);
      return db
        .query<{ id: number; hidden_check: string }, []>("SELECT id, hidden_check FROM messages WHERE hidden_check IS NOT NULL ORDER BY id")
        .all()
        .flatMap(({ id: messageId, hidden_check }) => {
          let stored: unknown;
          try {
            stored = JSON.parse(hidden_check);
          } catch {}
          const check = StoredCheck.safeParse(stored).data;
          // Verbose, as the page asks again after every Turn and the row stays as it is.
          if (!check) log.verbose("saves", "Check unreadable", { save: id, message: messageId });
          return check ? [{ messageId, ...check }] : [];
        });
    },

    latestMessageId(id: string) {
      using db = open(id);
      return latestMessage(db);
    },

    /** The story time as it stood before a Message, or null before the Narrator first set one. */
    storyTimeBefore(id: string, messageId: number) {
      using db = open(id);
      const row = db.query<{ content: string }, [number]>(STORY_TIME_BEFORE).get(messageId);
      return row ? (JSON.parse(row.content) as State["storyTime"]) : null;
    },

    /** Each different place the PC was in after the Messages from one to another, as the story named it. */
    placesBetween(id: string, from: number, to: number) {
      using db = open(id);
      const rows = db
        .query<{ content: string }, [number, number]>(
          "SELECT DISTINCT s.content FROM snapshot_sections ss JOIN sections s ON s.id = ss.section_id WHERE ss.name = 'scene' AND ss.message_id BETWEEN ? AND ?",
        )
        .all(from, to);
      return [...new Set(rows.map(({ content }) => (JSON.parse(content) as State["scene"]).location))];
    },

    /**
     * The Story Time just before each of `messageIds`, read as the PC would, for those the story had one by then. Before,
     * as the Turn that wrote a Message may have moved time on, and a memory is dated from when its scene began.
     */
    storyTimesAt(id: string, messageIds: number[]) {
      using db = open(id);
      const before = db.query<{ content: string }, [number]>(STORY_TIME_BEFORE);
      const times: Record<number, string> = {};
      for (const messageId of messageIds) {
        const row = before.get(messageId);
        const time = row && (JSON.parse(row.content) as State["storyTime"]);
        if (time) times[messageId] = [time.date, time.timeOfDay].filter(Boolean).join(", ");
      }
      return times;
    },

    /** Every edit the player made themselves, the Messages' and those since. */
    playersEdits(id: string) {
      using db = open(id);
      const stored = db.query<{ edits: string }, []>("SELECT edits FROM messages WHERE edits IS NOT NULL ORDER BY id").all();
      return [...stored.map(({ edits }) => parseEdits(edits)), pendingEdits(db)].flatMap(playersOwn);
    },

    /** Edits since the latest Message, which the next one stores. */
    pendingEdits(id: string) {
      using db = open(id);
      return pendingEdits(db);
    },

    /** Rewrite directions on the latest responses up to `upTo`, oldest first, as they still hold for a while. */
    directions(id: string, upTo: number) {
      using db = open(id);
      return db
        .query<{ direction: string }, [number, number]>(
          `SELECT direction FROM (SELECT id, direction FROM messages WHERE role = 'narrator' AND id <= ? ORDER BY id DESC LIMIT ?)
           WHERE direction IS NOT NULL ORDER BY id`,
        )
        .all(upTo, RESPONSES_KEEPING_DIRECTIONS)
        .map(({ direction }) => direction);
    },

    /** Without the bytes, so a page can list every image cheaply. */
    sceneImages(id: string) {
      using db = open(id);
      return db
        .query<{ messageId: number; caption: string; redraws: number }, []>(
          "SELECT message_id AS messageId, caption, redraws FROM scene_images ORDER BY message_id",
        )
        .all();
    },

    /** Without the bytes, like `sceneImages`. */
    requestedImages(id: string) {
      using db = open(id);
      return db
        .query<{ ref: number; messageId: number; caption: string; redraws: number }, []>(
          "SELECT id AS ref, message_id AS messageId, caption, redraws FROM requested_images ORDER BY id",
        )
        .all();
    },

    /**
     * Every image without its bytes, in Gallery order, including those of NPCs the player must not see yet: the Cover, the PC, NPCs by name,
     * then images of moments newest first by their Message, which a Redraw leaves alone. On one Message a Scene Image is drawn before any Requested Image.
     */
    gallery(id: string) {
      using db = open(id);
      return db
        .query<ImageTarget & { npc: string | null; messageId: number; caption: string; prompt: string | null; redraws: number }, []>(
          // A subquery, so the order can put each original after its portrait.
          `SELECT * FROM (SELECT 'cover' AS kind, id AS ref, NULL AS npc, 0 AS messageId, '' AS caption, prompt, redraws, 0 AS place FROM cover
           UNION ALL SELECT 'portrait', id, npc, message_id, '', prompt, redraws, 1 + (npc IS NOT NULL) FROM portraits
           UNION ALL SELECT 'original', o.id, p.npc, p.message_id, '', o.prompt, o.redraws, 1 + (p.npc IS NOT NULL)
             FROM portrait_originals o JOIN portraits p ON p.id = o.id
           UNION ALL SELECT 'scene', message_id, NULL, message_id, caption, prompt, redraws, 3 FROM scene_images
           UNION ALL SELECT 'requested', id, NULL, message_id, caption, prompt, redraws, 3 FROM requested_images)
           ORDER BY place, CASE WHEN place = 2 THEN npc END COLLATE NOCASE, messageId DESC, kind = 'original', kind, ref DESC`,
        )
        .all();
    },

    /** Changes nothing if the image has gone, like `addSceneImage`. */
    replaceImage(id: string, { kind, ref }: ImageTarget, prompt: string | null, bytes: Uint8Array) {
      if (!imageType(bytes)) throw new Error("The image model returned something that isn't a PNG, JPEG or WebP");
      const [table, key] = REDRAWABLE[kind];
      using db = open(id);
      // Whatever replaces a portrait, its first image stays as the original.
      if (kind === "portrait")
        db.run("INSERT OR IGNORE INTO portrait_originals (id, bytes, prompt) SELECT id, bytes, prompt FROM portraits WHERE id = ?", [ref]);
      db.run(`UPDATE ${table} SET bytes = ?, prompt = ?, redraws = redraws + 1 WHERE ${key} = ?`, [bytes, prompt, ref]);
    },

    /** Only an image of a moment, as the Cover and portraits stay. Its Message and Snapshot hold no image, so they are untouched. */
    deleteImage(id: string, { kind, ref }: ImageTarget & { kind: "scene" | "requested" }) {
      const [table, key] = REDRAWABLE[kind];
      using db = open(id);
      db.run(`DELETE FROM ${table} WHERE ${key} = ?`, [ref]);
    },

    sceneImage(id: string, messageId: number) {
      using db = open(id);
      const image = db.query<{ bytes: Uint8Array<ArrayBuffer> }, [number]>("SELECT bytes FROM scene_images WHERE message_id = ?").get(messageId);
      if (!image) throw new MessageNotFound();
      return image.bytes;
    },

    requestedImage(id: string, ref: number) {
      using db = open(id);
      const image = db.query<{ bytes: Uint8Array<ArrayBuffer> }, [number]>("SELECT bytes FROM requested_images WHERE id = ?").get(ref);
      if (!image) throw new MessageNotFound();
      return image.bytes;
    },

    /** Stores nothing if the Message has gone, so a generation can't outlive a Revert or a replaced response. */
    addSceneImage(id: string, messageId: number, caption: string, bytes: Uint8Array, prompt: string | null = null, pictured: Pictured = []) {
      if (!imageType(bytes)) throw new Error("The image model returned something that isn't a PNG, JPEG or WebP");
      using db = open(id);
      db.run("INSERT INTO scene_images (message_id, caption, bytes, prompt, pictured) SELECT id, ?, ?, ?, ? FROM messages WHERE id = ?", [
        caption,
        bytes,
        prompt,
        JSON.stringify(pictured),
        messageId,
      ]);
    },

    /** Stores nothing if the Message has gone, like `addSceneImage`. */
    addRequestedImage(id: string, messageId: number, caption: string, bytes: Uint8Array, prompt: string, pictured: Pictured) {
      if (!imageType(bytes)) throw new Error("The image model returned something that isn't a PNG, JPEG or WebP");
      using db = open(id);
      db.run("INSERT INTO requested_images (message_id, caption, bytes, prompt, pictured) SELECT id, ?, ?, ?, ? FROM messages WHERE id = ?", [
        caption,
        bytes,
        prompt,
        JSON.stringify(pictured),
        messageId,
      ]);
    },

    /** Who an image of a moment shows, or null for a Scene Image from before that was kept. */
    pictured(id: string, { kind, ref }: ImageTarget & { kind: "scene" | "requested" }) {
      const [table, key] = REDRAWABLE[kind];
      using db = open(id);
      const row = db.query<{ pictured: string | null }, [number]>(`SELECT pictured FROM ${table} WHERE ${key} = ?`).get(ref);
      return row?.pictured ? (JSON.parse(row.pictured) as Pictured) : null;
    },

    /** Every portrait without its bytes, including those of NPCs the player must not see yet. */
    portraits(id: string) {
      using db = open(id);
      return db
        .query<{ id: number; npc: string | null; redraws: number; messageId: number }, []>(
          "SELECT id, npc, redraws, message_id AS messageId FROM portraits ORDER BY id",
        )
        .all();
    },

    portrait(id: string, portraitId: number) {
      using db = open(id);
      const portrait = db.query<{ bytes: Uint8Array<ArrayBuffer> }, [number]>("SELECT bytes FROM portraits WHERE id = ?").get(portraitId);
      if (!portrait) throw new PortraitNotFound();
      return portrait.bytes;
    },

    /** A portrait's first image, or undefined while the portrait has never been replaced. */
    original(id: string, portraitId: number) {
      using db = open(id);
      return db.query<{ bytes: Uint8Array<ArrayBuffer> }, [number]>("SELECT bytes FROM portrait_originals WHERE id = ?").get(portraitId)?.bytes;
    },

    /** The prompt of the image `original` returns, or of the portrait while it has none. */
    originalPrompt(id: string, portraitId: number) {
      using db = open(id);
      return (
        db
          .query<{ prompt: string | null }, [number]>(
            "SELECT CASE WHEN o.id IS NULL THEN p.prompt ELSE o.prompt END AS prompt FROM portraits p LEFT JOIN portrait_originals o ON o.id = p.id WHERE p.id = ?",
          )
          .get(portraitId)?.prompt ?? undefined
      );
    },

    /** Goes by exact name, as the state does. A null `npc` is the PC. */
    portraitOf(id: string, npc: string | null) {
      using db = open(id);
      const portrait = db.query<{ bytes: Uint8Array }, [string | null]>("SELECT bytes FROM portraits WHERE npc IS ?").get(npc);
      const mediaType = portrait && imageType(portrait.bytes);
      return mediaType ? { bytes: portrait!.bytes, mediaType } : undefined;
    },

    /**
     * Moves `from`'s portrait to `to`, the name a merge gave them, unless `to` has one, so a person named later keeps their face.
     * shortcut: a Revert or Regenerate past the merge leaves it under the new name, so the old name is drawn again; move it back if players notice.
     */
    renamePortrait(id: string, from: string, to: string) {
      using db = open(id);
      return db.run("UPDATE portraits SET npc = ?1 WHERE npc = ?2 AND NOT EXISTS (SELECT 1 FROM portraits WHERE npc = ?1)", [to, from]).changes > 0;
    },

    /** Stores nothing if the Message that asked has gone, like `addSceneImage`. An NPC's goes by their first appearance, or by that Message if they have been in no Scene. */
    addPortrait(id: string, messageId: number, npc: string | null, bytes: Uint8Array, prompt: string | null = null) {
      if (!imageType(bytes)) throw new Error("The image model returned something that isn't a PNG, JPEG or WebP");
      using db = open(id);
      // The opening's, like the PC's, as one drawn before the story outlives every Revert.
      if (npc === null || messageId === OPENING_SNAPSHOT) {
        db.run(`INSERT INTO portraits (npc, message_id, bytes, prompt) VALUES (?, ${OPENING_SNAPSHOT}, ?, ?)`, [npc, bytes, prompt]);
        return;
      }
      db.run(
        `INSERT INTO portraits (npc, message_id, bytes, prompt)
         SELECT ?1, coalesce(min(message_id), ?2), ?3, ?4 FROM snapshot_sections
         JOIN sections ON sections.id = section_id, json_each(content, '$.visibleCast') AS cast_member
         WHERE name = 'scene' AND cast_member.value = ?1 AND EXISTS (SELECT 1 FROM messages WHERE id = ?2)
         HAVING EXISTS (SELECT 1 FROM messages WHERE id = ?2)`,
        [npc, messageId, bytes, prompt],
      );
    },

    /** The first Message a Scene Memory can cover: older ones stayed with the summary when the Save upgraded. */
    memoryStart(id: string) {
      using db = open(id);
      return db.query<{ memory_start: number }, []>("SELECT memory_start FROM save").get()!.memory_start;
    },

    /** Everyone who has been in a Scene, last seen first. */
    recentCast(id: string) {
      using db = open(id);
      return db
        .query<{ npc: string }, []>(
          `SELECT cast_member.value AS npc FROM snapshot_sections
           JOIN sections ON sections.id = section_id, json_each(content, '$.visibleCast') AS cast_member
           WHERE snapshot_sections.name = 'scene' GROUP BY npc ORDER BY max(message_id) DESC`,
        )
        .all()
        .map(({ npc }) => npc);
    },

    latestState(id: string) {
      using db = open(id);
      return currentState(db);
    },

    /** The first Message whose Snapshot holds each Plot Thread question, in one read, as a move asks how long each thread has been open. */
    questionsSince(id: string) {
      using db = open(id);
      return new Map(
        db
          .query<{ question: string; since: number }, []>(
            `SELECT question.value AS question, min(message_id) AS since FROM snapshot_sections
             JOIN sections ON sections.id = section_id, json_each(content) AS question
             WHERE snapshot_sections.name = 'threadsQuestion' GROUP BY question.value`,
          )
          .all()
          .map(({ question, since }) => [question, since]),
      );
    },

    /**
     * The Story Time each of these Plot Thread nows was written at, by its words alone, so a Turn amending a truth doesn't make its now new:
     * the time before the first Message whose Snapshot holds it, which for a move's now is the clock at the move, and the opening's
     * own for one from the opening.
     * shortcut: a now a Turn wrote reads from before that Turn, so one that slept the night reads the night older, and a now whose
     * words were held before, by another thread or before a change, reads from then; store each now's hour if that misleads.
     */
    nowsSince(id: string, nows: string[]) {
      using db = open(id);
      const before = db.query<{ content: string }, [number]>(STORY_TIME_BEFORE);
      return new Map(
        db
          .query<{ now: string; since: number }, []>(
            `SELECT now.value AS now, min(message_id) AS since FROM snapshot_sections
             JOIN sections ON sections.id = section_id, json_each(content) AS now
             WHERE snapshot_sections.name = 'threadsNow' GROUP BY now.value`,
          )
          .all()
          .filter(({ now }) => nows.includes(now))
          .map(({ now, since }) => {
            const row = before.get(Math.max(since, OPENING_SNAPSHOT + 1));
            return [now, row ? (JSON.parse(row.content) as State["storyTime"]) : null];
          }),
      );
    },

    snapshot(id: string, messageId: number) {
      using db = open(id);
      const sections = sectionsAt(db, messageId);
      if (messageId === OPENING_SNAPSHOT || sections.length === 0) throw new MessageNotFound();
      return toState(sections);
    },

    revertPreview(id: string, messageId: number) {
      using db = open(id);
      return { ...countAfter(db, messageId), worldChanges: changesAfter(db, messageId).length };
    },

    revert(id: string, messageId: number) {
      using db = open(id);
      return db.transaction(() => {
        const asked = changesAfter(db, messageId);
        const deleted = { ...countAfter(db, messageId), worldChanges: asked.length };
        deleteAfter(db, messageId);
        log.info("saves", "Reverted", { save: id, message: messageId, ...deleted });
        return { ...deleted, asked };
      })();
    },

    /** Copies the whole Save, or only as far as `fromMessage`. */
    duplicate(id: string, fromMessage?: number) {
      using source = open(id);
      if (fromMessage !== undefined) {
        requireMessage(source, fromMessage);
        requireNotBeforeShared(source, fromMessage);
      }
      const copyId = crypto.randomUUID();
      const unfinishedPath = `${pathOf(copyId)}.unfinished`;
      try {
        source.run("VACUUM INTO ?", [unfinishedPath]);
        if (fromMessage !== undefined) {
          using copy = connect(unfinishedPath);
          deleteAfter(copy, fromMessage);
        }
      } catch (error) {
        rmSync(unfinishedPath, { force: true });
        throw error;
      }
      renameSync(unfinishedPath, pathOf(copyId));
      log.info("saves", "Save duplicated", { save: id, copy: copyId, fromMessage });
      return copyId;
    },

    delete(id: string) {
      const path = existingPath(id);
      // The Save goes first, because a crash's leftovers hold story text but mean nothing without it.
      for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
      log.info("saves", "Save deleted", { save: id });
    },

    /** One self-contained file, without deleted rows, whatever journal the Save last used. */
    export(id: string) {
      using source = open(id);
      const path = `${pathOf(crypto.randomUUID())}.unfinished`;
      try {
        source.run("VACUUM INTO ?", [path]);
        const bytes = readFileSync(path);
        log.info("saves", "Save exported", { save: id, bytes: bytes.byteLength });
        return bytes;
      } finally {
        rmSync(path, { force: true });
      }
    },

    /** A Save's whole journey in from outside happens in memory, so nothing reaches the Saves folder until it is valid. */
    import(bytes: Uint8Array) {
      if (bytes.byteLength > MAX_IMPORT_BYTES) throw new InvalidSave("This file is too large to be a Save.");
      const id = crypto.randomUUID();
      const unfinishedPath = `${pathOf(id)}.unfinished`;
      try {
        {
          using file = Database.deserialize(bytes, true);
          assertSafeToMigrate(file);
          using migrated = Database.deserialize(bytes);
          migrate(migrated);
          using valid = Database.deserialize(migrated.serialize(), true);
          assertValidSave(valid);
          using save = connect(unfinishedPath);
          copyRows(valid, save);
        }
        renameSync(unfinishedPath, pathOf(id));
        log.info("saves", "Save imported", { save: id, bytes: bytes.byteLength });
        return id;
      } catch (error) {
        rmSync(unfinishedPath, { force: true });
        throw error instanceof InvalidSave ? error : new InvalidSave(NOT_A_SAVE);
      }
    },

    /** `advance` runs inside the transaction, so it always sees the latest state. */
    commitTurn(
      id: string,
      basedOn: number,
      input: string,
      narration: string,
      check: Check | undefined,
      advance: (state: State) => State,
      choices?: string[],
      shown?: Shown,
    ): Reply[] {
      using db = open(id);
      const insert = db.query<ChoicesRow, [Message["role"], string, string | null, string | null, string | null, string | null]>(
        `INSERT INTO messages (role, text, hidden_check, choices, edits, shown, created_at) VALUES (?, ?, ?, ?, ?, ?, ${NOW}) RETURNING id, role, text, choices`,
      );
      return db.transaction(() => {
        // Message ids are never reused, so any Revert or other Turn since `basedOn` is caught here.
        if (latestMessage(db) !== basedOn) throw new StaleTurn();
        const state = sealChapter(currentState(db), basedOn);
        // Already in the Snapshot, so kept only for a replacement to tell the Narrator of them again.
        const { pending_edits } = db.query<{ pending_edits: string | null }, []>("SELECT pending_edits FROM save").get()!;
        const player = withChoices(insert.get("player", input, null, null, pending_edits, shown ? JSON.stringify(shown) : null)!);
        writeSnapshot(db, player.id, state);
        clearPending(db);
        const narrator = withChoices(insert.get("narrator", narration, check ? JSON.stringify(check) : null, choicesText(choices), null, null)!);
        writeSnapshot(db, narrator.id, advance(state));
        return [player, narrator];
      })();
    },

    changeNotes(id: string, change: (notes: string[]) => string[]) {
      using db = open(id);
      return db.transaction(() => {
        const notes = change(currentState(db).directorsNotes);
        db.run("UPDATE save SET pending_notes = ?", [JSON.stringify(notes)]);
        return notes;
      })();
    },

    /** Throws EditNotFound if a page behind the story, or a player who can't see it, names something the Journal doesn't show. */
    addEdit(id: string, edit: WorldEdit) {
      using db = open(id);
      db.transaction(() => {
        const { pcKnown, looseEnds, sceneMemories, chapters } = currentState(db);
        const missing =
          (edit.edit === "fact" && edit.old !== null && !pcKnown.facts.includes(edit.old)) ||
          (edit.edit === "looseEnd" && edit.old !== null && !looseEnds.includes(edit.old)) ||
          (edit.edit === "npcSummary" && !pcKnown.npcs.includes(edit.name)) ||
          (edit.edit === "sceneMemory" && !sceneMemories.some(({ firstMessage }) => firstMessage === edit.firstMessage)) ||
          (edit.edit === "chapterTitle" && edit.index >= chapters.length);
        if (missing) throw new EditNotFound();
        db.run("UPDATE save SET pending_edits = ?", [JSON.stringify([...pendingEdits(db), edit])]);
      })();
    },

    /**
     * A World Change's edits, all or none, after the latest Message is still `basedOn`. Its reply was checked against
     * the state it changes, which for a replaced response is older than the Journal's, so these skip `addEdit`'s check.
     */
    addWorldChange(id: string, basedOn: number, edits: WorldEdit[]) {
      using db = open(id);
      db.transaction(() => {
        if (latestMessage(db) !== basedOn) throw new StaleTurn();
        db.run("UPDATE save SET pending_edits = ?", [JSON.stringify([...pendingEdits(db), ...edits])]);
      })();
    },

    /** Takes back these pending edits, as for a replacement that never committed. Any already stored with a Message are gone from pending, so stay. */
    takeBackEdits(id: string, edits: WorldEdit[]) {
      const gone = new Set(edits.map((edit) => JSON.stringify(edit)));
      using db = open(id);
      db.transaction(() => {
        const kept = pendingEdits(db).filter((edit) => !gone.has(JSON.stringify(edit)));
        db.run("UPDATE save SET pending_edits = ?", [kept.length > 0 ? JSON.stringify(kept) : null]);
      })();
    },

    /**
     * Renames a known NPC in every Message, Snapshot, pending change and image of the Save, so no Revert brings the old name back.
     * Their first name alone is renamed too, as the story mostly uses it, unless someone else shares it.
     */
    rename(id: string, name: string, newName: string) {
      using db = open(id);
      db.transaction(() => {
        const { npcs, pcKnown } = currentState(db);
        if (!pcKnown.npcs.includes(name)) throw new EditNotFound();
        const pc = db.query<{ pc_name: string }, []>("SELECT pc_name FROM save").get()!.pc_name;
        const others = [pc, ...npcs.map((npc) => npc.name), ...pcKnown.npcs].filter((other) => other !== name);
        if (others.includes(newName)) throw new NameTaken();
        const first = (full: string) => full.split(/\s+/)[0]!;
        const pairs: [string, string][] = [[name, newName]];
        const [oldFirst, newFirst] = [first(name), first(newName)];
        if (oldFirst !== name && oldFirst !== newFirst && !others.some((other) => first(other) === oldFirst)) pairs.push([oldFirst, newFirst]);
        // JSON-escaped, as most columns hold JSON, and a plain name reads the same either way.
        const patterns = pairs.map(([from, to]) => {
          const escaped = JSON.stringify(from)
            .slice(1, -1)
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return [new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu"), JSON.stringify(to).slice(1, -1)] as const;
        });
        const renamed = (text: string) => patterns.reduce((result, [pattern, to]) => result.replace(pattern, () => to), text);
        for (const [table, columns] of RENAMED) {
          for (const row of db.query<Record<string, string | number | null>, []>(`SELECT rowid AS _row, ${columns} FROM ${table}`).all()) {
            for (const column of columns) {
              const text = row[column];
              if (typeof text === "string" && renamed(text) !== text) db.run(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, [renamed(text), row._row!]);
            }
          }
        }
        log.info("saves", "NPC renamed", { save: id });
      })();
    },

    /** What a new response to the latest Turn starts from: the state and story from before its Narrator Message. */
    turnToReplace(id: string, messageId: number, replacing = false) {
      using db = open(id);
      requireMessage(db, messageId);
      const { narrator, player, state, edits, movesDropped } = latestTurn(db, messageId, replacing);
      return {
        movesDropped,
        journalEdits: [...parseEdits(player.edits), ...edits],
        input: player.text,
        narration: narrator.text,
        check: narrator.hidden_check ? (JSON.parse(narrator.hidden_check) as Check) : undefined,
        state,
        messages: db.query<Message, [number]>("SELECT id, role, text FROM messages WHERE id < ? ORDER BY id").all(player.id),
        sceneImage: db.query<{ prompt: string | null }, [number]>("SELECT prompt FROM scene_images WHERE message_id = ?").get(messageId),
      };
    },

    /**
     * Swaps the latest Narrator Message for a new one with the replacement's own Check. The new Message gets a new id, so any
     * Turn or replacement in flight from the old response is caught as stale.
     */
    /** In place, so the Message keeps its id and with it its Scene Image, Requested Images and portraits. */
    /** `whole` advances the state the response left, as it stands now, for an Edit that keeps the response and adds to it. */
    editTurn(id: string, messageId: number, narration: string, advance: (state: State) => State, choices?: string[], whole = false): Reply[] {
      using db = open(id);
      return db.transaction(() => {
        const turn = latestTurn(db, messageId);
        // A World Change's sign waits for the next Turn, as the player wrote this response, so nothing was brought on in it: kept
        // pending alone, and off the Message, so a Regenerate of this response doesn't bring it on as well.
        const signs = pendingEdits(db).flatMap((edit): WorldEdit[] =>
          edit.edit === "world" && edit.sign
            ? [{ edit: "world", update: { lore_entries: [], removed_lore: [], world_rules: [], plot_threads: [] }, made: 0, sign: edit.sign }]
            : [],
        );
        const edits = turn.edits.map((edit) => (edit.edit === "world" ? { ...edit, sign: undefined } : edit));
        // Read here, inside the write, as one read before the Narrator's call lost a World Change sent meanwhile.
        const state = whole ? currentState(db) : turn.state;
        const edited = db
          .query<ChoicesRow, [string, string | null, string | null, number]>(
            "UPDATE messages SET text = ?, edits = ?, choices = ? WHERE id = ? RETURNING id, role, text, choices",
          )
          .get(narration, edits.length > 0 ? JSON.stringify(edits) : null, choicesText(choices), messageId)!;
        db.run("DELETE FROM snapshot_sections WHERE message_id = ?", [messageId]);
        writeSnapshot(db, messageId, advance(state));
        sweepSections(db);
        clearPending(db);
        if (signs.length > 0) db.run("UPDATE save SET pending_edits = ?", [JSON.stringify(signs)]);
        return [withChoices(edited)];
      })();
    },

    /**
     * New Choices for the latest response, in place, as its text and state stand. Stale once another Message follows it, or once
     * an Edit changed the `text` they were written for, as an Edit keeps the id.
     */
    setChoices(id: string, messageId: number, text: string, choices: string[]) {
      using db = open(id);
      db.transaction(() => {
        latestTurn(db, messageId);
        const now = db.query<{ text: string }, [number]>("SELECT text FROM messages WHERE id = ?").get(messageId);
        if (now?.text !== text) throw new StaleTurn();
        db.run("UPDATE messages SET choices = ? WHERE id = ?", [choicesText(choices), messageId]);
      })();
    },

    /**
     * What State Upkeep found once the Turn was saved, put into the Snapshot of the response it read. False, changing nothing, once
     * the story has moved on from that response, or the player has changed the Journal or the world, which it never saw.
     */
    amendTurn(id: string, messageId: number, text: string, advance: (state: State) => State) {
      using db = open(id);
      return db.transaction(() => {
        const now = db.query<{ id: number; text: string }, []>("SELECT id, text FROM messages ORDER BY id DESC LIMIT 1").get();
        if (now?.id !== messageId || now.text !== text) return false;
        if (pendingEdits(db).some((edit) => !(edit.edit === "world" && edit.moved))) return false;
        const state = advance(toState(sectionsAt(db, messageId)));
        db.run("DELETE FROM snapshot_sections WHERE message_id = ?", [messageId]);
        writeSnapshot(db, messageId, state);
        sweepSections(db);
        return true;
      })();
    },

    /** A Rewrite's `direction` replaces the old response's, and a Regenerate keeps it. The replacement's Check is its own, rated afresh. */
    replaceTurn(
      id: string,
      messageId: number,
      narration: string,
      check: Check | undefined,
      advance: (state: State) => State,
      direction?: string,
      choices?: string[],
      shown?: Shown,
    ): Reply[] {
      using db = open(id);
      return db.transaction(() => {
        const { narrator, player, state, edits } = latestTurn(db, messageId, true);
        deleteAfter(db, player.id);
        if (shown) db.run("UPDATE messages SET shown = ? WHERE id = ?", [JSON.stringify(shown), player.id]);
        const replacement = db
          .query<ChoicesRow, [string, string | null, string | null, string | null, string | null]>(
            `INSERT INTO messages (role, text, hidden_check, edits, direction, choices, created_at) VALUES ('narrator', ?, ?, ?, ?, ?, ${NOW}) RETURNING id, role, text, choices`,
          )
          .get(
            narration,
            check ? JSON.stringify(check) : null,
            edits.length > 0 ? JSON.stringify(edits) : null,
            direction ?? narrator.direction,
            choicesText(choices),
          )!;
        writeSnapshot(db, replacement.id, advance(state));
        return [withChoices(replacement)];
      })();
    },
  };
}
