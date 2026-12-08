import { z } from "zod";
import type { Dice } from "./check-resolver";
import { InvalidWorkflow } from "./comfy-workflow";
import type { ImageAdapter, ImageModelList } from "./image-adapter";
import type { ImagePipeline, PictureReviewer, PictureWriter } from "./image-pipeline";
import { LONG_TEXT } from "./limits";
import type { liveTurns } from "./live-turns";
import { TurnRunning, WorldChanging } from "./live-turns";
import { errorFields, log, withLogContext } from "./logger";
import {
  EditNotFound,
  imageType,
  InvalidSave,
  MessageNotFound,
  NameTaken,
  NoteNotFound,
  NotBegun,
  SharedHistory,
  PortraitNotFound,
  type SaveStore,
  SaveNotFound,
  StaleTurn,
} from "./save-store";
import type { OnlineImageProvider, SettingsStore } from "./settings-store";
import type { watchedScribe } from "./text-provider";
import { type TextProvider, TurnFailed } from "./turn-engine";
import type { UsageStore } from "./usage-store";
import type { worldBuilds } from "./world-builds";

/** An update that couldn't be made, in words to show the player. Here, not in the updater, which only the desktop runs. */
export class UpdateFailed extends Error {}

/** What every route module shares: the request checks, the error answers, and the server's parts. */

export type ServerOptions = {
  savesDir: string;
  textProvider: TextProvider;
  /** Reviews the world and World Changes, sent with the reviewer's settings. Without one, as in tests with a scripted Narrator, nothing is reviewed. */
  reviewProvider?: TextProvider;
  /** Whether the world moves on at natural pauses (`moveWorldOn`): on in the app and the bench, off in tests, whose scripted Narrator would answer it. */
  moveWorld?: boolean;
  /** Whether each Turn writes Choices: on in the app and the bench, off in tests, whose scripted Narrator would answer them. */
  offerChoices?: boolean;
  /**
   * One adapter for every online provider, as tests and --fake use, or one per provider. A list must name them all, so a provider
   * added later can't fall back to another's adapter and send it that provider's key.
   */
  imageAdapter: ImageAdapter | Record<OnlineImageProvider, ImageAdapter>;
  /** In place of ComfyUI, for the bench, which keeps the player's image Settings, and so their prompts, but draws nothing real. */
  localImages?: ImageAdapter;
  /** For the Image model dropdown. Without it, Settings lists none and keeps the text box. */
  imageModels?: ImageModelList;
  /** Loopback unless the caller opens the app to the network, which has no accounts to protect it. */
  hostname?: string;
  /** Every request comes from the player's own device, as in the phone build, where the page and its server share one browser. */
  ownDevice?: boolean;
  /** Only hosted AI services, as in the phone app (ticket 01 of .scratch/phone-app): no local server or command, ComfyUI or Wiro. */
  hostedOnly?: boolean;
  dice: Dice;
  nearMissMargin: number;
  settings: SettingsStore;
  port: number;
  /** How a Cover's or portrait's prompt is written. By default the text model writes it. */
  writePicture?: PictureWriter;
  /** In tests, as the real one asks the text model. */
  reviewPicture?: PictureReviewer;
  /**
   * The downloaded app, which the Menu's Quit ends, as does `idleMs` with no page open, since closing the browser
   * leaves nothing else to. A server can't be quit from a page.
   */
  quittable?: { idleMs: number };
  /** Where the newest release is asked for. GitHub's by default; tests serve their own. */
  latestRelease?: string;
  /** Usage, kept for the whole install. Tests get one in memory. */
  usage?: UsageStore;
};

/** The one of each a server runs on, which every area's routes share. */
export type ServerContext = {
  options: ServerOptions;
  saves: SaveStore;
  turns: ReturnType<typeof liveTurns>;
  images: ImagePipeline;
  builds: ReturnType<typeof worldBuilds>;
  /** Whether the Scribe's AI is failing for a fault in Settings. None without a Scribe. */
  scribe?: ReturnType<typeof watchedScribe>;
};

/** A table of routes outside `Bun.serve`, typed the same, so each handler still knows its path's params. */
export const routes = <Route extends string>(table: Bun.Serve.Routes<undefined, Route>) => table;

/** A multiline box of the New Story form, which holds at most this much. */
export const longText = z.string().trim().max(LONG_TEXT);

export const someWords = z.string().trim().min(1);
/** The player's own few words for one picture's new prompt, such as "smiling". */
export const Nudge = z.string().trim().max(200).default("");

export const NoFields = z.object({});
/** A Message, picture or portrait id from a route's path. One that isn't an id finds nothing, so the route says 404. */
export const IdParam = z.coerce.number().int().nonnegative().catch(-1);

export const PromptRequest = z.object({ prompt: z.string().trim().min(1) });

export const ArtStyleRequest = z.object({ artStyle: z.string().max(LONG_TEXT) });

export class WorldNotFound extends Error {}

export class UploadRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** A picture the player chose themselves. Sent as a type no form can send, so other websites need a CORS preflight, like an import. */
export async function uploaded(req: Request) {
  if (req.headers.get("content-type") !== "application/octet-stream") throw new UploadRefused("A picture must be sent as application/octet-stream", 415);
  // Refused before reading, as the server takes bodies up to an import's size.
  // shortcut: a chunked body has no length and is still read whole, up to the import limit; stream it if server mode needs it.
  if (Number(req.headers.get("content-length")) > MAX_UPLOAD_BYTES) throw new UploadRefused("That picture is over 10 MB.", 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new UploadRefused("That picture is over 10 MB.", 413);
  if (!imageType(bytes)) throw new UploadRefused("That picture isn't a PNG, JPEG or WebP.", 415);
  return bytes;
}

export const IMAGES_OFF = "Images are turned off or not set up in Settings.";

// Requiring JSON also stops other websites posting here, since a cross-site JSON POST needs a CORS preflight.
export async function parseBody<T>(req: Request, schema: z.ZodType<T>) {
  const isJson = req.headers.get("content-type")?.startsWith("application/json");
  return schema.parse(isJson ? await req.json().catch(() => undefined) : undefined);
}

export function errorResponse(error: unknown) {
  if (error instanceof z.ZodError) return Response.json({ error: z.prettifyError(error) }, { status: 400 });
  if (error instanceof InvalidSave || error instanceof InvalidWorkflow) {
    if (error instanceof InvalidSave) log.error("saves", "A Save was refused", errorFields(error));
    return Response.json({ error: error.message }, { status: 422 });
  }
  if (error instanceof SaveNotFound) return Response.json({ error: "Save not found" }, { status: 404 });
  if (error instanceof MessageNotFound) return Response.json({ error: "Message not found" }, { status: 404 });
  if (error instanceof UploadRefused) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof PortraitNotFound) return Response.json({ error: "Portrait not found" }, { status: 404 });
  if (error instanceof NoteNotFound) return Response.json({ error: "Note not found" }, { status: 404 });
  if (error instanceof EditNotFound) return Response.json({ error: "That's no longer in the Journal" }, { status: 404 });
  if (error instanceof NameTaken) return Response.json({ error: "Someone already has that name" }, { status: 409 });
  if (error instanceof SharedHistory) {
    return Response.json({ error: "This part came in a shared story, so it can't be changed. Play on from the latest Message." }, { status: 409 });
  }
  if (error instanceof NotBegun) return Response.json({ error: "This story hasn't begun yet, so there's nothing to share." }, { status: 409 });
  if (error instanceof WorldNotFound) {
    return Response.json({ error: "This world is no longer held. Go back to your choices and generate it again." }, { status: 404 });
  }
  if (error instanceof UpdateFailed) return Response.json({ error: error.message }, { status: 502 });
  if (error instanceof StaleTurn) return Response.json({ error: "The story changed during this Turn" }, { status: 409 });
  if (error instanceof TurnRunning) return Response.json({ error: "A Turn is still running for this story" }, { status: 409 });
  if (error instanceof WorldChanging) return Response.json({ error: "The Narrator is still changing the world" }, { status: 409 });
  if (error instanceof TurnFailed) {
    const { message, failure, input } = error;
    // Not the error itself, as its `input` is the story, and not its cause, as a provider's can echo the prompt.
    // A world held for review is logged where it failed, and may be asked about again on each poll.
    if (failure === "retryable") log.error("turn", "A Turn failed", { failure, message });
    else if (failure === "refused") log.warning("turn", "A Turn failed", { failure, message });
    return Response.json({ error: message, failure, input }, { status: failure === "refused" ? 422 : 502 });
  }
  log.error("http", "A request failed", errorFields(error));
  return Response.json({ error: "Internal server error" }, { status: 500 });
}

// The type comes from the bytes, and a file put in the Saves folder by hand is never checked, so nothing here can run as a page.
export const imageResponse = (bytes: Uint8Array<ArrayBuffer>) =>
  new Response(bytes, {
    headers: { "Content-Type": imageType(bytes) ?? "application/octet-stream", "X-Content-Type-Options": "nosniff" },
  });

/** POSTs that aren't the player doing anything: the page's heartbeat every 30s, and page events, which log their own line. */
const NOT_ACTIONS = new Set(["/alive", "/log"]);

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
export const isLoopback = (hostname: string) => LOOPBACK_HOST.test(hostname) || hostname === "::1";

/**
 * A request from a browser on this computer, at one of its own names. The address alone isn't enough on a server open to the
 * network, as a page rebinding its domain to it is sent from this computer too, but under its own name.
 */
export const fromThisComputer = (req: Request, server: Bun.Server<undefined>) =>
  LOOPBACK_HOST.test(req.headers.get("host") ?? "") && isLoopback((server.requestIP(req)?.address ?? "").replace(/^::ffff:/, ""));

/**
 * Every route, logged by its pattern as a real path holds ids and could hold anything. Each line a request causes,
 * however long after, names its route and any Save, so a Save id needn't be passed down to everything that logs.
 * `loopback`: only this computer's own names may reach the routes, so a page rebinding its domain to 127.0.0.1 can't read the Saves or spend the keys.
 */
export function logged<Route extends string>(routes: Bun.Serve.Routes<undefined, Route>, loopback: boolean) {
  type Handler = (req: Bun.BunRequest, server: Bun.Server<undefined>) => Response | Promise<Response>;
  const wrap = (route: string, method: string, handler: Handler) => (req: Bun.BunRequest, server: Bun.Server<undefined>) => {
    const { id } = req.params as { id?: string };
    // Not `/worlds/:id`, whose id is a story's before it has a Save, which then gets another.
    const save = route.startsWith("/saves/") && z.uuid().safeParse(id).success ? id : undefined;
    return withLogContext({ route, save }, async () => {
      // shortcut: a server open to the network takes any Host, so rebinding can still reach it there; check against a configured name if that matters.
      if (loopback && !LOOPBACK_HOST.test(req.headers.get("host") ?? "")) return Response.json({ error: "Not found" }, { status: 404 });
      const started = performance.now();
      const response = await Promise.resolve()
        .then(() => handler(req, server))
        .catch(errorResponse);
      // Anything but a read is an action, logged by default so none goes unrecorded; reads, and the page's own pings, are only for tracing.
      const action = method !== "GET" && !NOT_ACTIONS.has(route);
      // The route and Save again, as a host without AsyncLocalStorage, such as the phone build, has no log context.
      (action ? log.info : log.verbose)("http", action ? "Action" : "Request", () => ({
        route,
        ...(save && { save }),
        method,
        status: response.status,
        ms: Math.round(performance.now() - started),
      }));
      return response;
    });
  };
  const entries = Object.entries(routes).map(([route, methods]) => [
    route,
    // The page itself is a bundle, which has no methods to wrap.
    route === "/" ? methods : Object.fromEntries(Object.entries(methods as object).map(([method, handler]) => [method, wrap(route, method, handler as never)])),
  ]);
  return Object.fromEntries(entries) as typeof routes;
}
