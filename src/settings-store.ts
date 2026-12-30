import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { SCENE_PEOPLE } from "./limits";
import { LOG_LEVELS, log } from "./logger";

const Lora = z.object({ name: z.string().min(1), strength: z.number().min(-100).max(100), triggerWords: z.string() });
const Family = z.enum(["sd", "flux2", "qwen21"]);
const Steps = z.number().int().min(1).max(150).nullable();
const Cfg = z.number().min(0).max(30).nullable();
// What the player last chose for a family, so switching back brings it all back.
const FamilyPicks = z.object({
  comfyDiffusionModel: z.string(),
  comfyTextEncoder: z.string(),
  comfyVae: z.string(),
  comfyLoras: z.array(Lora),
  comfySteps: Steps,
  comfyCfg: Cfg,
  // Missing from picks kept before the defaults toggle, so they are optional here.
  comfyDefaults: z.boolean().optional(),
  comfySampler: z.string().optional(),
  comfyScheduler: z.string().optional(),
});
const PicksByFamily = z.partialRecord(Family, FamilyPicks);

/** The image providers reached online, each with its own Image Adapter and model list. */
export const OnlineImageProvider = z.enum(["openrouter", "wiro", "google", "nanogpt"]);
export type OnlineImageProvider = z.infer<typeof OnlineImageProvider>;

export const SettingsUpdate = z
  .object({
    textBaseUrl: z.url({ protocol: /^https?$/ }),
    textApiKey: z.string(),
    textModel: z.string(),
    // A program and its arguments, run with no shell, in place of the text server; empty uses the server. It runs a program on this
    // computer, so only a request from this computer may change it (see `fromThisComputer`).
    textCommand: z.array(z.string().min(1)).max(100),
    // OpenRouter only. A named host wins over the routing, which then has nothing left to choose.
    textRouting: z.enum(["price", "throughput", "latency", "default"]),
    textHost: z.string(),
    textHostFallback: z.boolean(),
    // OpenRouter and NanoGPT only: asks for the flex tier, cheaper spare capacity that is slower and may be full.
    textFlex: z.boolean(),
    modelInstructions: z.string(),
    // Reach only image prompts, as Model Instructions reach only story text.
    imageInstructions: z.string(),
    // Limits on one reply, so a model that never stops can't hang a Turn or run up a bill. The provider stops billing at the token limit.
    textMaxTokens: z.number().int().min(1000).max(200_000),
    // Counted from the first byte, as loading a model can take minutes.
    textReplyMinutes: z.number().positive().max(60),
    // OpenRouter's reasoning effort, which it passes to models that take one. Default sends none, leaving the model's own. Off is
    // the Narrator's alone, as some models write better unthinking; the Scribe never gets it.
    textThinking: z.enum(["off", "default", "low", "medium", "high"]),
    // Streamed thinking past these stops the reply, as a stuck model can think until the token limit and write nothing. Picture prompts think longer.
    textThinkingTokens: z.number().int().min(1000).max(200_000),
    pictureThinkingTokens: z.number().int().min(1000).max(200_000),
    // A second look at the world and World Changes. Off, it runs on the Narrator's model; on, on this one, so a different model can catch the first's slips.
    reviewOtherModel: z.boolean(),
    reviewModel: z.string(),
    // The Scribe's OpenRouter provider. Blank follows the Narrator's on its server, and lets OpenRouter route on its own.
    reviewHost: z.string(),
    reviewHostFallback: z.boolean(),
    // The Scribe's OpenRouter routing when no provider is pinned for it. Same follows the Narrator's Routing.
    reviewRouting: z.enum(["same", "price", "throughput", "latency", "default"]),
    // The Scribe's own flex, once it runs on another model.
    reviewFlex: z.boolean(),
    reviewSameProvider: z.boolean(),
    reviewBaseUrl: z.url({ protocol: /^https?$/ }),
    reviewApiKey: z.string(),
    // Its own, so reviews can think harder than Turns. Same follows the Narrator's Thinking.
    // shortcut: "off" is for the bench's --review-thinking only and the Settings don't offer it, as #381 found a Scribe without
    // thinking misses fixes; offer it there only if a bench shows otherwise.
    reviewThinking: z.enum(["same", "off", "default", "low", "medium", "high"]),
    // Recent Messages sent in full each Turn. Older ones reach the Narrator as Scene Memories, written in batches of 20, so it can't go below two batches.
    textRecentMessages: z.number().int().min(40).max(400),
    // A Question's answer over this many words is retried. Not below the 80 the prompt asks for.
    answerRejectWords: z.number().int().min(80).max(1000),
    imageProvider: z.enum([...OnlineImageProvider.options, "local"]),
    imageModel: z.string(),
    imageApiKey: z.string(),
    imagesEnabled: z.boolean(),
    // Only pictures drawn this session open; a load or refresh shows every picture folded but the latest scene.
    openNewImages: z.boolean(),
    // On, a Narrator Message that had a Check shows a die with its difficulty, roll and result.
    showChecks: z.boolean(),
    // On, the latest reply's Choices show over the text box. Written every Turn either way, so turning them on finds them there.
    showChoices: z.boolean(),
    // Off, a Turn draws no Scene Image of its own. Pictures the player asks for, and portraits, still come.
    drawScenes: z.boolean(),
    // The most people a scene picture shows, as the image model merges or drops people in a crowded frame.
    scenePeople: z.number().int().min(SCENE_PEOPLE.least).max(SCENE_PEOPLE.most),
    // On, a portrait is drawn again, keeping its face, whenever a Turn changes how that person looks.
    updatePortraits: z.boolean(),
    // By the 1K, 1.5K and 2K that image providers use, each the area of a square that wide. Settings from before name a video size or megapixels.
    imageResolution: z.preprocess(
      (value) => ({ "480p": "0.5k", "720p": "1k", "1080p": "1.5k", "4k": "2k", "0.5mp": "0.5k", "1mp": "1k", "2mp": "1.5k" })[value as string] ?? value,
      z.enum(["0.5k", "1k", "1.5k", "2k"]),
    ),
    comfyUrl: z.url({ protocol: /^https?$/ }),
    comfyFamily: Family,
    // A checkpoint file doesn't say which it is, and Settings warns when the resolution is too big for it.
    comfySdBase: z.enum(["sdxl", "sd15"]),
    comfyCheckpoint: z.string(),
    comfyDiffusionModel: z.string(),
    comfyTextEncoder: z.string(),
    comfyVae: z.string(),
    comfyLoras: z.array(Lora),
    // Null draws with the family's own default, so a family switch doesn't keep the old family's number.
    comfySteps: Steps,
    // FLUX.2 runs without CFG, so it ignores this.
    comfyCfg: Cfg,
    // On, the family's own steps, CFG, sampler and schedule are used, and the player's are kept but ignored.
    comfyDefaults: z.boolean(),
    comfySampler: z.string(),
    // Empty is the family's own schedule: Flux2Scheduler for FLUX.2, the Turbo sigmas for Qwen Image 2.1, karras for SD.
    comfyScheduler: z.string(),
    // The picks above are the current family's, and these are the others', kept for when the player switches back.
    comfyFamilyPicks: PicksByFamily,
    comfyMode: z.enum(["simple", "advanced"]),
    // Kept as the player's text and checked when saved, because a bad one here must not stop every read of Settings.
    comfyWorkflow: z.string(),
    // Unloads ComfyUI's models after each picture, so other programs on the same GPU, such as a local text model, get its memory.
    comfyFreeMemory: z.boolean(),
    chatStyle: z.enum(["script", "prose", "bubbles", "stage"]),
    fontSize: z.enum(["small", "medium", "large"]),
    theme: z.enum(["system", "light", "dark"]),
    // Null clears it. Left out of `defaults`, or the first save of anything would pin this build's default for good.
    logLevel: z.enum(LOG_LEVELS).nullable(),
    // Writes every prompt and reply, story text included, to the Server Log, for debugging only.
    storyInLog: z.boolean(),
    // The first-time tips on the story screen have been shown. Not on the Settings screen: the tips and the Reader's Guide set it.
    tipsSeen: z.boolean(),
  })
  .partial();

export type SettingsChange = z.infer<typeof SettingsUpdate>;

// What belongs to a text server or an image provider, put away on a switch so switching back finds it all again.
const TextProfile = SettingsUpdate.pick({
  textApiKey: true,
  textModel: true,
  textRouting: true,
  textHost: true,
  textHostFallback: true,
  textFlex: true,
  textMaxTokens: true,
  textReplyMinutes: true,
  textThinking: true,
  textThinkingTokens: true,
  pictureThinkingTokens: true,
  textRecentMessages: true,
});
const ImageProfile = SettingsUpdate.pick({ imageApiKey: true, imageModel: true, imageResolution: true });
const TEXT_TIED = Object.keys(TextProfile.shape) as (keyof typeof TextProfile.shape)[];
const IMAGE_TIED = Object.keys(ImageProfile.shape) as (keyof typeof ImageProfile.shape)[];
// By text server address and by image provider. Kept out of SettingsUpdate, so no request can set one, and one that won't read is
// dropped rather than breaking every request.
const PutAway = z.object({
  textProfiles: z.record(z.string(), TextProfile.catch({})).catch({}),
  imageProfiles: z.record(z.string(), ImageProfile.catch({})).catch({}),
  // Set once a stored 80 recent Messages, the old default every saved file held, has been read as the new one (ticket 173).
  recentReset: z.boolean().optional().catch(undefined),
});
export type TextProfile = z.infer<typeof TextProfile>;
export type ImageProfile = z.infer<typeof ImageProfile>;

const tied = <T extends object>(from: T, fields: (keyof T)[]) => Object.fromEntries(fields.map((field) => [field, from[field]]));

const without = <T>(profiles: Record<string, T>, at: string) => Object.fromEntries(Object.entries(profiles).filter(([key]) => key !== at));

/** Each field of `fields` the change leaves out taken from `own`, the profile of the server or provider switched to. */
const restored = (change: object, own: object, fields: string[]) =>
  Object.fromEntries(fields.filter((field) => !(field in change) && field in own).map((field) => [field, own[field as keyof typeof own]]));

const defaults = {
  textBaseUrl: "https://openrouter.ai/api/v1",
  textApiKey: "",
  textModel: "",
  textCommand: [] as string[],
  // Balanced, as OpenRouter weighs price against uptime itself; the cheapest host is often the slowest or least reliable.
  textRouting: "default",
  textHost: "",
  textHostFallback: true,
  textFlex: false,
  modelInstructions: "",
  imageInstructions: "",
  // Over twice the longest real reply, reasoning included, so only a runaway reaches it.
  textMaxTokens: 16_000,
  // The slowest real reply so far took five.
  textReplyMinutes: 8,
  // Off, as on the bench thinking made the story slower and more expensive and no better; the Scribe still thinks, at Low then.
  textThinking: "off",
  // Above the longest thinking of a kept reply in play: about 7,000 on a Turn and 13,000 on a picture prompt.
  textThinkingTokens: 10_000,
  pictureThinkingTokens: 14_000,
  reviewOtherModel: false,
  reviewModel: "",
  reviewHost: "",
  reviewHostFallback: true,
  reviewRouting: "same",
  reviewFlex: false,
  reviewSameProvider: true,
  reviewBaseUrl: "https://openrouter.ai/api/v1",
  reviewApiKey: "",
  reviewThinking: "same",
  textRecentMessages: 40,
  answerRejectWords: 120,
  imageProvider: "openrouter",
  imageModel: "",
  imageApiKey: "",
  imagesEnabled: true,
  openNewImages: true,
  showChecks: false,
  showChoices: true,
  drawScenes: true,
  scenePeople: SCENE_PEOPLE.usual,
  updatePortraits: false,
  comfyUrl: "http://127.0.0.1:8188",
  comfyFamily: "sd",
  comfySdBase: "sdxl",
  imageResolution: "1k",
  comfyCheckpoint: "",
  comfyDiffusionModel: "",
  comfyTextEncoder: "",
  comfyVae: "",
  comfyLoras: [] as z.infer<typeof Lora>[],
  comfySteps: null,
  comfyCfg: null,
  comfyDefaults: true,
  comfySampler: "",
  comfyScheduler: "",
  comfyFamilyPicks: {} as z.infer<typeof PicksByFamily>,
  comfyMode: "simple",
  comfyWorkflow: "",
  comfyFreeMemory: false,
  chatStyle: "prose",
  fontSize: "medium",
  theme: "system",
  storyInLog: false,
  tipsSeen: false,
} satisfies SettingsChange;

export type SettingsStore = ReturnType<typeof settingsStore>;
/** What a Text Provider reads its settings from. */
export type TextSettings = Pick<SettingsStore, "read">;

/**
 * The settings a review is sent with: the Narrator's, with the review's Thinking, and the reviewer's own model, and its own
 * server and key, when the player chose them.
 */
export const reviewerSettings = (settings: TextSettings): TextSettings => ({
  read: () => {
    const all = settings.read();
    // Low, not off, for a Narrator set to Off, as with thinking off a reviewer's fixes came back empty and State Upkeep invented
    // what the reply never showed.
    const same = all.textThinking === "off" ? "low" : all.textThinking;
    const textThinking = all.reviewThinking === "same" ? same : all.reviewThinking;
    // A review reads the whole world, so it may think as long as the longer limit allows, or Review thinking would be cut off.
    const thinking = { textThinking, textThinkingTokens: Math.max(all.textThinkingTokens, all.pictureThinkingTokens) };
    if (!all.reviewOtherModel) return { ...all, ...thinking };
    // Its own server is a text server, never the Narrator's command.
    const server = all.reviewSameProvider ? {} : { textBaseUrl: all.reviewBaseUrl, textApiKey: all.reviewApiKey, textCommand: [] };
    // On the Narrator's server the reviewer keeps the player's host unless it has its own, as a host pinned for privacy must hold
    // for every call; with fallback on, a host that doesn't offer the reviewer's model routes it elsewhere. The Narrator's host
    // names nothing on another server.
    const textHost = all.reviewHost || (all.reviewSameProvider ? all.textHost : "");
    const textHostFallback = all.reviewHost ? all.reviewHostFallback : all.textHostFallback;
    const textRouting = all.reviewRouting === "same" ? all.textRouting : all.reviewRouting;
    return { ...all, ...server, ...thinking, textModel: all.reviewModel, textHost, textHostFallback, textRouting, textFlex: all.reviewFlex };
  },
});

/** Whether text calls run the player's command rather than reach a server. */
export const usesCommand = ({ textCommand }: { textCommand: string[] }) => textCommand.length > 0;

/**
 * How many times a hosted model's time limits a call on this server gets: three on a local one, whose one graphics card shares its
 * speed among the calls sent at once. A Qwen4 35B on an RTX 3080 sized a move in 2 s alone but ran past 5 s on 5 of 12 beside others.
 * shortcut: http stands for a local server, as in the Text Provider, so one behind https gets the hosted limits; and one pace for
 * every card, measure it from the server's own replies if a slower one still runs out.
 */
export const patience = (settings: TextSettings) => {
  const all = settings.read();
  return !usesCommand(all) && all.textBaseUrl.startsWith("http:") ? 3 : 1;
};

/** What a text call runs on, for logs and Usage: the command's program, or the chosen model. */
export const modelName = (settings: { textCommand: string[]; textModel: string }) =>
  usesCommand(settings) ? basename(settings.textCommand[0]!) : settings.textModel;

/** The command as another computer may see it: the program's name alone, as its arguments may hold a key. */
export const commandSeenFrom = (here: boolean, textCommand: string[]) => (here || !usesCommand({ textCommand }) ? textCommand : [basename(textCommand[0]!)]);

/** Per-install settings, including API keys. They live in one file outside the Saves folder, so no Save can carry them. */
export function settingsStore(path: string) {
  const warned = new Set<string>();
  // Field by field, so one bad value falls back to its default instead of breaking every request. A file that isn't
  // JSON still throws, as reading it as empty would let the next save wipe the keys.
  const parse = (raw: unknown) => {
    const fields = z.record(z.string(), z.unknown()).parse(raw);
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      // A field this build doesn't know, from an older one, is dropped quietly, as before. Own keys only, or "constructor" would match.
      if (!Object.hasOwn(SettingsUpdate.shape, key)) continue;
      const result = SettingsUpdate.shape[key as keyof typeof SettingsUpdate.shape].safeParse(value);
      if (result.success) kept[key] = result.data;
      else if (!warned.has(key)) {
        warned.add(key);
        log.warning("settings", "A setting won't read, so its default is used", { field: key });
      }
    }
    // A key must only ever reach the server it was entered for, and that server is no longer known.
    if ("textBaseUrl" in fields && !("textBaseUrl" in kept)) delete kept.textApiKey;
    if ("reviewBaseUrl" in fields && !("reviewBaseUrl" in kept)) delete kept.reviewApiKey;
    // Likewise a provider this build doesn't know, from a newer one, say, which would read as OpenRouter and get the other's key.
    if ("imageProvider" in fields && !("imageProvider" in kept)) delete kept.imageApiKey;
    return { ...(kept as SettingsChange), ...PutAway.parse(fields) };
  };

  const read = () => {
    const stored = parse(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});
    // Settings from before the toggle keep a number the player typed by starting with the toggle off.
    const typed = stored.comfySteps != null || stored.comfyCfg != null;
    // The Stage box is no longer offered (its code is kept), so a stored pick of it reads as Prose.
    if (stored.chatStyle === "stage") stored.chatStyle = "prose";
    // Every file saved before the default fell to 40 holds 80, so 80 reads as unset once; one typed after stays.
    if (!stored.recentReset) {
      if (stored.textRecentMessages === 80) delete stored.textRecentMessages;
      for (const profile of Object.values(stored.textProfiles)) if (profile.textRecentMessages === 80) delete profile.textRecentMessages;
      stored.recentReset = true;
    }
    const all = { ...defaults, comfyDefaults: !typed, ...stored };
    // What is in use is filed too, which a file from before the profiles has only as the settings in use.
    return {
      ...all,
      textProfiles: { ...all.textProfiles, [all.textBaseUrl]: tied(all, TEXT_TIED) as TextProfile },
      imageProfiles: { ...all.imageProfiles, [all.imageProvider]: tied(all, IMAGE_TIED) as ImageProfile },
    };
  };

  return {
    read,

    update(change: SettingsChange) {
      const current = read();
      const next = { ...current, ...change };
      // A switch puts the old server's settings away and takes out the new one's. One never used starts with no key, as a key must only
      // ever reach the server it was entered for, and no model, as each names its models its own way. The rest carries over.
      if (next.textBaseUrl !== current.textBaseUrl) {
        // Over the blanks, so a profile that lost its key, say one that wouldn't read, still never hands on the old server's.
        const own = { textApiKey: "", textModel: "", textHost: "", ...current.textProfiles[next.textBaseUrl] };
        Object.assign(next, restored(change, own, TEXT_TIED));
      }
      // shortcut: the reviewer keeps one server and key, not a profile per server, so a switch drops its key, file them by address if players switch often.
      if (next.reviewBaseUrl !== current.reviewBaseUrl && !("reviewApiKey" in change)) next.reviewApiKey = "";
      if (next.imageProvider !== current.imageProvider) {
        const own = { imageApiKey: "", imageModel: "", ...current.imageProfiles[next.imageProvider] };
        Object.assign(next, restored(change, own, IMAGE_TIED));
      }
      // Filed last, so the newest is the one used last, which is how Settings finds the last local server.
      next.textProfiles = { ...without(current.textProfiles, next.textBaseUrl), [next.textBaseUrl]: tied(next, TEXT_TIED) as TextProfile };
      next.imageProfiles = { ...without(current.imageProfiles, next.imageProvider), [next.imageProvider]: tied(next, IMAGE_TIED) as ImageProfile };
      if (next.logLevel === null) delete next.logLevel;
      // shortcut: mode does nothing on Windows, so the key has the folder's permissions there, tighten it if Settings ever hold more than local secrets.
      writeFileSync(`${path}.unfinished`, JSON.stringify(next, null, 2), { mode: 0o600 });
      renameSync(`${path}.unfinished`, path);
    },
  };
}
