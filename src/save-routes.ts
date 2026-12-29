import { z } from "zod";
import { knownPortraits } from "./gallery-routes";
import { ArtStyleRequest, imageResponse, IdParam, NoFields, parseBody, routes, type ServerContext, someWords } from "./http";
import { errorType, log } from "./logger";
import { WorldChanging } from "./live-turns";
import { InvalidSave, MAX_IMPORT_BYTES, NoteNotFound, StaleTurn } from "./save-store";
import { VisibleEdit } from "./state-applier";
import { isZip, readShare, writeShare } from "./story-share";
import { toneName } from "./tones";
import { upkeepRunning } from "./state-upkeep";
import { afterMoves, askForChapterTitle, stopMoves, TurnFailed, worldMoved } from "./turn-engine";
import { readable } from "./web/chat-style";
import { applyWorldChange } from "./world-creation";
import { NamedPc } from "./world-routes";

// How long a World Change made again after a Revert may take, as it runs on with the tab closed and must still end.
const REMAKE_MS = 5 * 60_000;

const NewSaveRequest = z.object({
  worldBrief: z.string().min(1),
  pc: NamedPc,
  artStyle: z.string().optional(),
  startingHook: z.string().optional(),
});

/** The fewest Messages the open Chapter needs before a Narrator's suggestion to end it shows. The player can end one sooner. */
export const MIN_CHAPTER_MESSAGES = 10;
const CHAPTER_TITLE_MESSAGES = 20;
const RECENT_CHARACTERS = 6;

const NoteRequest = z.object({ text: z.string().trim().min(1) });

// No quote or backslash, which every JSON column would hold escaped. One line, as a name.
const RenameRequest = z.object({
  name: z.string().min(1),
  newName: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^"\\\n\r]+$/, "A name can't have quotes, backslashes or line breaks"),
});

// shortcut: Notes are addressed by position, so a second tab can change the wrong one, give them ids if that ever matters.
function spliceNote(notes: string[], index: string, ...replacement: string[]) {
  const position = Number(index);
  if (notes[position] === undefined) throw new NoteNotFound();
  return notes.toSpliced(position, 1, ...replacement);
}

const SaveChange = z.object({ artStyle: ArtStyleRequest.shape.artStyle.optional() });

const WorldChangeRequest = z.object({ change: someWords });

const DuplicateRequest = z.object({ fromMessage: z.number().optional() });

const ShareQuery = z.object({ from: z.enum(["start", "now"]).default("start"), pictures: z.enum(["all", "cover", "none"]).default("all") });

/** A file name from a story's title, in letters a download keeps on any system. */
const shareName = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "story";

/** Saves and what they hold: opening, importing and exporting, the Journal, Chapters, edits and Reverts. */
export function saveRoutes({ options, saves, turns, images }: ServerContext) {
  /** Every Chapter, oldest first, ending with the open one, whose `lastMessage` is null. A Chapter holds the Messages after the one before it, up to its own `lastMessage`. */
  function chaptersOf(id: string) {
    const { chapters, chapterReady, sceneMemories } = saves.latestState(id);
    const latest = saves.latestMessageId(id);
    const closed = chapters.map(({ title, lastMessage }) => ({ title, lastMessage: lastMessage ?? latest }));
    const start = closed.at(-1)?.lastMessage ?? 0;
    const open = saves.messages(id).filter(({ id }) => id > start);
    return {
      chapters: [...closed, { title: "", lastMessage: null }],
      open,
      openMemories: sceneMemories.filter(({ firstMessage }) => firstMessage > start).map(({ text }) => text),
      // Below this, a suggestion would end a chapter every few Turns.
      offer: chapterReady && open.length >= MIN_CHAPTER_MESSAGES,
    };
  }

  return routes({
    "/saves": {
      GET: () => Response.json({ saves: saves.list() }),
      POST: async (req) => {
        const save = await parseBody(req, NewSaveRequest);
        const id = saves.create(save);
        images.saveCreated(id);
        return Response.json({ id }, { status: 201 });
      },
    },

    "/saves/import": {
      POST: async (req) => {
        // A type no form can send, so other websites need a CORS preflight to post here, like the JSON routes.
        if (req.headers.get("content-type") !== "application/octet-stream") {
          return Response.json({ error: "A Save must be sent as application/octet-stream" }, { status: 415 });
        }
        const bytes = new Uint8Array(await req.arrayBuffer());
        if (!isZip(bytes)) return Response.json({ id: saves.import(bytes) }, { status: 201 });
        // A shared story, which `importShared` checks again as a whole Save once it is built.
        if (bytes.byteLength > MAX_IMPORT_BYTES) throw new InvalidSave("This file is too large to be a shared story.");
        return Response.json({ id: saves.importShared(await readShare(bytes, MAX_IMPORT_BYTES)) }, { status: 201 });
      },
    },
    "/saves/:id": {
      GET: (req) => {
        // An allowlist, so a secret added to the Save can never reach the player by default.
        const { title, worldBrief, tone, pc, artStyle, startingHook, hasCover, coverRedraws, sharedUntil } = saves.read(req.params.id);
        log.info("saves", "Save opened");
        return Response.json({ title, worldBrief, tone, pc: { name: pc.name }, artStyle, startingHook, hasCover, coverRedraws, sharedUntil });
      },
      PATCH: async (req) => {
        const { artStyle } = await parseBody(req, SaveChange);
        if (artStyle !== undefined) saves.setArtStyle(req.params.id, artStyle);
        return Response.json({ artStyle });
      },
      DELETE: (req) => {
        // A running Turn would go on paying the model for a story that is gone.
        turns.stop(req.params.id);
        saves.delete(req.params.id);
        // Below 0, because the PC's portrait belongs to no Message.
        images.forget(req.params.id, -1, "the Save was deleted");
        return new Response(null, { status: 204 });
      },
    },
    "/saves/:id/cover": {
      GET: (req) => {
        const bytes = saves.cover(req.params.id);
        return bytes ? imageResponse(bytes) : Response.json({ error: "This story has no cover" }, { status: 404 });
      },
    },
    "/saves/:id/export": {
      GET: (req) =>
        new Response(saves.export(req.params.id), {
          headers: {
            "Content-Type": "application/vnd.sqlite3",
            "Content-Disposition": `attachment; filename="inkandthread-save-${req.params.id}.sqlite"`,
          },
        }),
    },
    "/saves/:id/share": {
      GET: (req) => {
        const asked = ShareQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
        const shared = saves.shareOf(req.params.id, asked);
        const bytes = writeShare(shared);
        log.info("saves", "Story shared", {
          save: req.params.id,
          ...asked,
          messages: shared.messages.length,
          portraits: shared.portraits.length,
          scenes: shared.scenes.length,
          requested: shared.requested.length,
          cover: shared.cover !== undefined,
          bytes: bytes.byteLength,
        });
        return new Response(bytes as Uint8Array<ArrayBuffer>, {
          headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${shareName(shared.title || shared.pc.name)}.zip"` },
        });
      },
    },
    "/saves/:id/journal": {
      GET: (req) => {
        // An allowlist, so the World Bible, Plot Threads and NPC appearance text can never reach the player by default.
        // shortcut: the recent summary is Narrator free text, and the rest the Scribe's or a call's sent no secrets, kept clean only by their prompts, screen them if models leak.
        const { summary, recentSummary, upkeepMissed, pcKnown, looseEnds, sceneMemories, scene, storyTime, status } = saves.latestState(req.params.id);
        // Everyone in the scene, then the last seen. The filter keeps an NPC the PC doesn't know yet hidden.
        const seen = [...new Set([...scene.visibleCast, ...saves.recentCast(req.params.id)])].filter((name) => pcKnown.npcs.includes(name));
        const fullLog = saves.messages(req.params.id);
        const lastMention = (name: string) => fullLog.findLastIndex(({ text }) => text.includes(name));
        return Response.json({
          status,
          // Without the day count, which only the Narrator uses. dateDue marks a date the clock has passed, kept until a Turn names the new one.
          storyTime: storyTime && { date: storyTime.date, timeOfDay: storyTime.timeOfDay, ...(storyTime.dateDue && { dateDue: true }) },
          summary,
          recentSummary,
          // Not while the Scribe is still writing it, which the page looks again for.
          behind: upkeepMissed > 0 && !upkeepRunning(req.params.id),
          ...(upkeepRunning(req.params.id) && { catchingUp: true }),
          facts: pcKnown.facts,
          looseEnds,
          // Allowlisted, as the gist is the Narrator's, never shown.
          sceneMemories: sceneMemories.map(({ firstMessage, lastMessage, text }) => ({ firstMessage, lastMessage, text })),
          // Least recently seen first, as the Journal shows them newest first. Anyone never in a scene's cast goes below, by their last mention.
          npcs: [...pcKnown.npcs.filter((name) => !seen.includes(name)).sort((a, b) => lastMention(a) - lastMention(b)), ...seen.toReversed()],
          npcSummaries: pcKnown.summaries ?? {},
          recentNpcs: seen.slice(0, Math.max(RECENT_CHARACTERS, scene.visibleCast.length)),
          portraits: knownPortraits(saves, req.params.id),
          fullLog,
          chapters: chaptersOf(req.params.id).chapters,
        });
      },
    },
    "/saves/:id/chapters": {
      GET: (req) => {
        const { chapters, offer } = chaptersOf(req.params.id);
        return Response.json({ chapters, offer });
      },
      /** Closes the open Chapter after the latest Message. A title the model won't give leaves it untitled, which the player can fix in the Journal. */
      POST: async (req) => {
        const { id } = req.params;
        const basedOn = saves.latestMessageId(id);
        const release = turns.hold(id);
        try {
          const { chapters, open, openMemories } = chaptersOf(id);
          if (open.length === 0) return Response.json({ error: "This chapter has no Messages yet" }, { status: 409 });
          let title = "";
          try {
            title = await askForChapterTitle(options.textProvider, openMemories, readable(open).slice(-CHAPTER_TITLE_MESSAGES), req.signal);
          } catch (error) {
            if (!(error instanceof TurnFailed)) throw error;
            log.warning("chapters", "Chapter title missed", { failure: error.failure, message: error.message });
          }
          if (saves.latestMessageId(id) !== basedOn) throw new StaleTurn();
          saves.addEdit(id, { edit: "closeChapter", title });
          log.info("chapters", "Chapter closed", { chapter: chapters.length, messages: open.length, titled: !!title });
          return Response.json({});
        } finally {
          release();
        }
      },
    },
    "/saves/:id/inventory": {
      GET: (req) => {
        // An allowlist, like the Journal and the status below.
        // shortcut: items and status are Narrator free text, kept clean only by its prompt, screen them if models leak.
        const { wearing, carrying } = saves.latestState(req.params.id).inventory;
        return Response.json({ wearing, carrying });
      },
    },
    "/saves/:id/status": {
      GET: (req) => {
        const { health, injuries, conditions } = saves.latestState(req.params.id).status;
        return Response.json({ health, injuries, conditions });
      },
    },
    // shortcut: no screen uses these since Director's Notes left the UI, kept as the user may bring them back (ticket 31).
    "/saves/:id/notes": {
      GET: (req) => Response.json({ notes: saves.latestState(req.params.id).directorsNotes }),
      POST: async (req) => {
        const { text } = await parseBody(req, NoteRequest);
        return Response.json({ notes: saves.changeNotes(req.params.id, (notes) => [...notes, text]) }, { status: 201 });
      },
    },
    "/saves/:id/notes/:index": {
      PATCH: async (req) => {
        const { text } = await parseBody(req, NoteRequest);
        return Response.json({ notes: saves.changeNotes(req.params.id, (notes) => spliceNote(notes, req.params.index, text)) });
      },
      DELETE: (req) => Response.json({ notes: saves.changeNotes(req.params.id, (notes) => spliceNote(notes, req.params.index)) }),
    },
    "/saves/:id/edits": {
      POST: async (req) => {
        const edit = await parseBody(req, VisibleEdit);
        const { id } = req.params;
        turns.assertIdle(id);
        // As a change made again after a Revert is written from the state before the edit, and would undo it.
        if (turns.isRemaking(id)) throw new WorldChanging();
        const before = edit.edit === "tone" ? saves.read(id).tone : "";
        saves.addEdit(id, edit);
        if (edit.edit === "tone") log.info("saves", "Tone changed", { save: id, from: toneName(before), to: toneName(edit.text) });
        return Response.json({});
      },
    },
    "/saves/:id/rename": {
      POST: async (req) => {
        const { name, newName } = await parseBody(req, RenameRequest);
        const { id } = req.params;
        turns.assertIdle(id);
        if (turns.isRemaking(id)) throw new WorldChanging();
        saves.rename(id, name, newName);
        return Response.json({});
      },
    },
    // Answers with nothing but whether it was done, as the reply holds the hidden world, and so can any error that quotes the provider.
    "/saves/:id/world-change": {
      POST: async (req) => {
        const { change } = await parseBody(req, WorldChangeRequest);
        const { id } = req.params;
        const release = turns.hold(id);
        try {
          await worldMoved(id, req.signal);
          await applyWorldChange(options, saves, images, id, change, req.signal);
          return Response.json({});
        } catch (error) {
          if (!(error instanceof TurnFailed)) throw error;
          (error.failure === "refused" ? log.warning : log.error)("world", "A World Change failed", { failure: error.failure, message: error.message });
          return Response.json({ error: error.message }, { status: error.failure === "refused" ? 422 : 502 });
        } finally {
          release();
        }
      },
    },
    "/saves/:id/setup": {
      // The New Story form's first step, for Start Over. An allowlist, so nothing hidden reaches the player.
      GET: (req) => {
        const { worldBrief, title, theme, tone, startingHook, pc, importantCharacters, basedOn } = saves.setup(req.params.id);
        const { name, background, physicalTraits, skills, personality, other } = pc;
        return Response.json({
          worldBrief,
          basedOn,
          title,
          theme,
          tone,
          startingHook,
          pc: { name, background, physicalTraits, skills, personality, other },
          importantCharacters: importantCharacters.map(({ name, description }) => ({ name, description })),
        });
      },
    },
    "/saves/:id/duplicate": {
      POST: async (req) => {
        const { fromMessage } = await parseBody(req, DuplicateRequest);
        return Response.json({ id: saves.duplicate(req.params.id, fromMessage) }, { status: 201 });
      },
    },

    "/saves/:id/messages": {
      // Only the latest response's Choices, as no other can be picked.
      GET: (req) => Response.json({ messages: saves.messages(req.params.id), choices: saves.latestChoices(req.params.id) }),
    },

    "/saves/:id/checks": {
      // None unless the player turned Show Checks on, so the page never learns the dice otherwise.
      GET: (req) =>
        Response.json({
          checks: options.settings.read().showChecks
            ? saves
                .checks(req.params.id)
                .map(({ messageId, action, difficulty, roll, outcome, degree }) => ({ messageId, action, difficulty, roll, outcome, degree }))
            : [],
        }),
    },

    "/saves/:id/messages/:messageId/snapshot": {
      GET: (req) => {
        // An allowlist, so a new secret section can never reach the player by default.
        const { inventory, status, pcKnown } = saves.snapshot(req.params.id, IdParam.parse(req.params.messageId));
        return Response.json({ inventory, status, pcKnown });
      },
    },

    "/saves/:id/remakes": {
      GET: (req) => Response.json(turns.remakes(req.params.id)),
    },
    "/saves/:id/messages/:messageId/revert": {
      GET: (req) => Response.json(saves.revertPreview(req.params.id, IdParam.parse(req.params.messageId))),
      POST: async (req) => {
        await parseBody(req, NoFields);
        const { id } = req.params;
        const messageId = IdParam.parse(req.params.messageId);
        // Refused before anything is deleted while a Turn or change runs, as the World Changes it would make again would be lost,
        // and while the last Revert's are made, as this one would leave them to fail after their call was paid for.
        if (turns.isRemaking(id)) throw new WorldChanging();
        if (saves.revertPreview(id, messageId).worldChanges > 0) turns.assertIdle(id);
        const before = saves.latestState(id);
        const { asked, ...deleted } = saves.revert(id, messageId);
        if (deleted.messages > 0) stopMoves(id);
        images.forget(id, messageId, "revert");
        options.usage?.reverted(id);
        // Once each, as the same words given twice made one change twice, at a minute's wait. The last time they were given, as
        // a change made, undone and made again must end up made.
        const changes = asked.filter((change, at) => asked.lastIndexOf(change) === at);
        // Once any World Changes are made again, as one may give the looks back.
        if (changes.length === 0) images.takenBack(id, before);
        else {
          // After any move of the world, which rewrites the threads a change must see, and before the next Turn, which waits
          // on them, so the Revert answers at once and the player's words go out again: a wait of a minute was refreshed away.
          // Made again from the player's words, in order, on the world the Revert went back to, each failure its own, and on
          // their own signal, as nothing else would keep them if the tab closed.
          let failed = 0;
          const made = afterMoves(id, async () => {
            for (const change of changes) {
              try {
                await applyWorldChange(options, saves, images, id, change, AbortSignal.timeout(REMAKE_MS));
              } catch (error) {
                failed += 1;
                log.warning("world", "A World Change failed again after a Revert", {
                  ...(error instanceof TurnFailed ? { failure: error.failure, message: error.message } : errorType(error)),
                });
              }
            }
            log.info("world", "World Changes made again after a Revert", { made: changes.length - failed, failed });
            images.takenBack(id, before);
          });
          turns.remake(
            id,
            made.then(() => failed),
          );
        }
        return Response.json({ ...deleted, remaking: changes.length });
      },
    },
  });
}
