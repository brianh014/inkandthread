import { z } from "zod";
import { errorFields, log } from "./logger";
import type { SettingsStore, TextSettings } from "./settings-store";
import {
  ContentRefused,
  ProviderBusy,
  ReplyCutOff,
  StoppedOnPurpose,
  type TextProvider,
  SettingsFault,
  SilentFromStart,
  TextProviderFailed,
  type TextUsage,
  ThinkingBudgetReached,
  ThoughtTooLong,
} from "./turn-engine";
import { GOOGLE_URL, NANOGPT_URL } from "./web/api";

// The player sees these with a retry hint after them, so none ends in a full stop.
const UNREACHABLE = "The Text Provider can't be reached, so make sure it's running and that its address in Settings is right";
const STOPPED = "The Text Provider stopped responding, so make sure it isn't stuck or still loading a model";
const TOO_LONG = "The Narrator's reply ran far too long and was stopped, so nothing was saved";
const THOUGHT_TOO_LONG = "The AI thought for too long without writing and was stopped, so nothing was saved";
const REJECTED = "The Text Provider returned an error, so look over its address, the text model and any API key in Settings";
const NO_KEY = "The Text Provider wants an API key, so add one in Settings";
const BAD_KEY = "The Text Provider wouldn't take the API key, so check it in Settings";
const WRONG_ADDRESS = "The Text Provider has nothing at that address, so check it in Settings, as most end in /v1";
// The key, payment, access or model, which no wait mends; other 4xx, such as a prompt past the model's context, are one call's.
const SETTINGS_STATUSES = [401, 402, 403, 404];
const REPEATS_PROMPT = "[it repeats the prompt]";
// Its own, as a rate limit is no fault in the player's Settings.
const BUSY = "The Text Provider is busy or limiting how often it's asked, so try again in a moment";

const LIMITS = {
  // Generous, as a local server can spend minutes loading a model before its first byte.
  silenceMs: 10 * 60 * 1000,
  // A hosted API has no model to load and streams its thinking, so this long with nothing from it is a stuck request. Real
  // replies have taken six minutes, but streamed text the whole time.
  hostedSilenceMs: 2 * 60 * 1000,
  // The list is only a nicety, so a server too busy to answer holds up a Turn or Settings this long at most.
  listMs: 15 * 1000,
};

// shortcut: a shorter echo, such as a few words of player input, passes this, drop provider text altogether if one is seen.
const ECHO_CHARS = 16;

type ProviderError = { code?: number | string; message?: string; metadata?: { error_type?: string; reasons?: string[] } };

type Chunk = {
  id?: string;
  provider?: string;
  usage?: TextUsage;
  service_tier?: string | null;
  error?: ProviderError;
  choices?: {
    // OpenRouter streams thinking as `reasoning`; llama.cpp and others as `reasoning_content`.
    delta?: { content?: string | null; refusal?: string | null; reasoning?: string | null; reasoning_content?: string | null };
    message?: { content?: string | null };
    finish_reason?: string | null;
    native_finish_reason?: string | null;
  }[];
};

// `reasons` marks a moderation error.
const isRefusal = (error?: ProviderError) => ["refusal", "content_policy_violation"].includes(error?.metadata?.error_type ?? "") || !!error?.metadata?.reasons;

async function* eventData(body: ReadableStream, onRead: () => void) {
  let pending = "";
  // Reading by hand because Safari, where the phone app runs this, can't iterate a ReadableStream.
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    const part = read.value;
    const lines = (pending + part).split("\n");
    pending = lines.pop()!;
    // Anything else is a blank line or a comment, such as OpenRouter's keep-alive, which a stuck upstream sends forever, so it
    // never counts as hearing from the model.
    for (const line of lines)
      if (line.startsWith("data:")) {
        onRead();
        yield line.slice("data:".length).trim();
      }
  }
  if (pending.startsWith("data:")) yield pending.slice("data:".length).trim();
}

const keyHeader = (key: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

// A provider's tag is its slug, then sometimes a variant, such as `deepinfra/fp8`.
const HostList = z.object({
  data: z.object({
    endpoints: z.array(
      z.object({
        provider_name: z.string(),
        tag: z.string(),
      }),
    ),
  }),
});

// `supported_parameters` and `reasoning` are OpenRouter's, and a local server may put anything there or nothing.
const ModelList = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      supported_parameters: z.array(z.string()).catch([]),
      reasoning: z.object({ supports_max_tokens: z.boolean().catch(false) }).catch({ supports_max_tokens: false }),
    }),
  ),
});

// NanoGPT's detailed listing, which says which models think under `capabilities` instead.
const CapabilityList = z.object({
  data: z.array(z.object({ id: z.string(), capabilities: z.object({ reasoning: z.boolean().catch(false) }).catch({ reasoning: false }) })),
});

const GoogleModel = z.object({ thinking: z.boolean().catch(false) });
// By host, as each provider's own address names it, so a fake server can stand in by its path.
const onHost = (provider: string) => (url: string) => url.includes(new URL(provider).host);
const isGoogle = onHost(GOOGLE_URL);
const isNanoGpt = onHost(NANOGPT_URL);

/** The answer at `url`, or undefined without a usable one. */
async function list<T>(url: string, shape: z.ZodType<T>, headers: Record<string, string>, signal: AbortSignal, listMs: number) {
  try {
    const limited = AbortSignal.any([signal, AbortSignal.timeout(listMs)]);
    const response = await fetch(url, { headers, signal: limited });
    return response.ok ? shape.parse(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

const listModels = async (url: string, headers: Record<string, string>, signal: AbortSignal, listMs: number) =>
  (await list(`${url}/models`, ModelList, headers, signal, listMs))?.data;

/** The ids of the models on the saved server, empty if it doesn't list any. */
export async function textModels(settings: TextSettings, signal: AbortSignal) {
  const { textBaseUrl, textApiKey } = settings.read();
  const models = await listModels(textBaseUrl.replace(/\/$/, ""), keyHeader(textApiKey), signal, LIMITS.listMs);
  // Google's OpenAI-compatible list names each model `models/…`, and its chat takes the bare id.
  return models?.map(({ id }) => id.replace(/^models\//, "")) ?? [];
}

// Goes into a path sent with the key, so nothing that could climb out of it.
const MODEL_ID = /^\w[\w.-]*\/\w[\w.:-]*$/;

/** Who hosts a model on the saved server, each once. Empty if it can't say. */
export async function textHosts(settings: TextSettings, model: string, signal: AbortSignal) {
  if (!MODEL_ID.test(model)) return [];
  const { textBaseUrl, textApiKey } = settings.read();
  // A variant such as `:free` shares its model's page.
  const url = `${textBaseUrl.replace(/\/$/, "")}/models/${model.split(":")[0]}/endpoints`;
  const hosts = (await list(url, HostList, keyHeader(textApiKey), signal, LIMITS.listMs))?.data.endpoints ?? [];
  const bySlug = new Map(hosts.map(({ provider_name, tag }) => [tag.split("/")[0]!, provider_name]));
  return [...bySlug].map(([slug, name]) => ({ slug, name }));
}

type Routing = Pick<ReturnType<SettingsStore["read"]>, "textRouting" | "textHost" | "textHostFallback">;

// Each host keeps its own prompt cache, so one host Turn after Turn is what makes the cache pay.
// A flex request stays on a named host with `only`, as OpenRouter tries every host's flex tier before the usual one of the host in `order`.
const routing = ({ textRouting, textHost, textHostFallback }: Routing, flex: boolean) =>
  textHost && flex
    ? { only: [textHost] }
    : textHost
      ? { order: [textHost], allow_fallbacks: textHostFallback }
      : textRouting === "default"
        ? {}
        : { sort: textRouting };

/**
 * The Scribe's provider, keeping its fault in Settings until a call succeeds or Settings are saved, so the player is told,
 * as a failed Scribe only skips its work. Global, as the Scribe's Settings are.
 */
export function watchedScribe(provider: TextProvider, settings: TextSettings) {
  let fault: { message: string; said: string; at: number } | undefined;
  // A call begun before the last clear ran on the old Settings, so its fault says nothing of the new ones.
  let clearedAt = 0;
  const clear = (why: string) => {
    clearedAt = Date.now();
    if (!fault) return;
    fault = undefined;
    log.info("text", "Scribe working again", { why });
  };
  const watched: TextProvider = async (prompt, request) => {
    const started = Date.now();
    try {
      const reply = await provider(prompt, request);
      clear("a call succeeded");
      return reply;
    } catch (error) {
      if (error instanceof SettingsFault && !fault && started >= clearedAt) {
        fault = { message: error.message, said: error.said, at: Date.now() };
        log.error("text", "Scribe failing", { model: settings.read().textModel, failure: error.message });
      }
      throw error;
    }
  };
  return { provider: watched, fault: () => fault, clear };
}

/** The one Text Provider: any OpenAI-compatible server, using the Settings at the time of each call. */
// Never None, as with thinking off a reviewer's fixes came back empty and State Upkeep invented what the reply never showed.
const LEVELS = ["low", "medium", "high"];
/** `steps` levels below `level`, and never below Low. The model's own level is taken as one that thinks too long, so it goes a step below Medium. */
export const lowerThinking = (level: string, steps: number) => LEVELS[Math.max(0, (level === "default" ? 1 : LEVELS.indexOf(level)) - steps)]!;
// Each call's lines share its number, as calls run at once (State Upkeep, pictures) can't be paired with their prompts by order.
// Led by when this server started, so a log spanning a restart never repeats one.
const RUN = Date.now().toString(36).slice(-5);
let calls = 0;

export function textProvider(
  settings: TextSettings,
  { silenceMs, hostedSilenceMs = silenceMs, listMs }: { silenceMs: number; hostedSilenceMs?: number; listMs: number } = LIMITS,
): TextProvider {
  const schemaSupport = new Map<string, boolean>();
  // Whether a model takes `reasoning`, by its provider's listing, or false after it refused one. Sent to a model that doesn't, on
  // OpenRouter it would leave a schema call, which requires every parameter, no host.
  const thinks = new Map<string, boolean>();
  // Whether OpenRouter's listing says a model takes a thinking budget in tokens, which it then gets in place of a level.
  const budgets = new Map<string, boolean>();
  // The lowest level a model took after refusing a lower one, by its index in LEVELS, so it isn't sent the refused one again.
  const lowestTaken = new Map<string, number>();
  // Models that refused thinking off, or think anyway, so a hurried try isn't sent it again until the app restarts.
  const offRefused = new Set<string>();
  // Calls in a row asked for thinking off that a model thought on all the same, by model.
  const offIgnored = new Map<string, number>();
  // Servers that refused `stream_options`, so they aren't asked again until the app restarts.
  const usageRefused = new Set<string>();
  // Kept as it's harmless, though ticket 137's tests found it doesn't send calls to one machine: DeepInfra caches whatever start a
  // request shares with an earlier one, and a hybrid model such as Kimi K3 only where an earlier request ended.
  // shortcut: one key per run, not per Save; key it by Save if players switch stories often.
  const cacheKey = crypto.randomUUID();

  async function supportsSchema(url: string, model: string, headers: Record<string, string>, signal: AbortSignal) {
    const known = schemaSupport.get(`${url} ${model}`);
    if (known !== undefined) return known;
    // Only OpenRouter's listing says which models take a schema, so any other server is tried, and a refusal turns it off as below.
    if (!url.includes("openrouter.ai")) return true;
    const models = await listModels(url, headers, signal, listMs);
    // Without an answer, JSON validation and retries still work, so ask again on the next call.
    if (!models) return false;
    const listed = models.find(({ id }) => id === model);
    const params = listed?.supported_parameters ?? [];
    const supported = params.includes("structured_outputs");
    schemaSupport.set(`${url} ${model}`, supported);
    budgets.set(`${url} ${model}`, !!listed?.reasoning.supports_max_tokens);
    if (!thinks.has(`${url} ${model}`)) thinks.set(`${url} ${model}`, params.includes("reasoning"));
    return supported;
  }

  /**
   * Whether a model's provider says it thinks, from OpenRouter's, NanoGPT's or Google's listing. Any other server, such as a
   * local one, doesn't say, so it's sent the level until it refuses one. NanoGPT and Google are asked once, as a
   * failed lookup would otherwise delay every call: without an answer, no level is sent until the app restarts. OpenRouter's
   * comes with the schema lookup, which asks again on the next call, and `listed` says this call already asked.
   */
  async function takesReasoning(url: string, model: string, apiKey: string, headers: Record<string, string>, signal: AbortSignal, listed: boolean) {
    const key = `${url} ${model}`;
    const known = thinks.get(key);
    if (known !== undefined) return known;
    let takes: boolean | undefined;
    if (url.includes("openrouter.ai")) {
      if (!listed) await supportsSchema(url, model, headers, signal);
      return thinks.get(key) ?? false;
    } else if (isGoogle(url)) {
      // Google's OpenAI-compatible list says nothing of thinking, but its own API does, and takes the key in its own header.
      const found = await list(
        `${url.replace(/\/openai$/, "")}/models/${encodeURIComponent(model)}`,
        GoogleModel,
        { "x-goog-api-key": apiKey },
        signal,
        listMs,
      );
      takes = found?.thinking;
    } else if (isNanoGpt(url)) {
      const models = (await list(`${url}/models?detailed=true`, CapabilityList, headers, signal, listMs))?.data;
      takes = models && !!models.find(({ id }) => id === model)?.capabilities.reasoning;
    } else return true;
    if (takes === undefined) log.warning("text", "Thinking level not sent", { model, reason: "the provider's model list didn't answer" });
    thinks.set(key, takes ?? false);
    return takes ?? false;
  }

  const once = async (
    prompt: Parameters<TextProvider>[0],
    {
      call,
      schema,
      picture,
      thinkingScale = 1,
      lessThinking = 0,
      thinkingBudget,
      thinkingMs,
      thinkingOff = false,
      firstByteMs,
      onText,
      onGeneration,
      onUsage,
      onCall,
      signal,
    }: Parameters<TextProvider>[1],
    mayFlex = true,
  ) => {
    const {
      textBaseUrl,
      textApiKey,
      textModel,
      textMaxTokens,
      textReplyMinutes,
      textThinking: chosenThinking,
      textThinkingTokens,
      pictureThinkingTokens,
      ...chosen
    } = settings.read();
    const ownThinking = picture ? pictureThinkingTokens : textThinkingTokens;
    const thinkingTokens = ownThinking * thinkingScale;
    if (!textModel) throw new SettingsFault("No text model is set, so choose one in Settings");
    const url = textBaseUrl.replace(/\/$/, "");
    const modelKey = `${url} ${textModel}`;
    // A model that must think refuses the player's Off, and is asked for its least instead, as its own default can be its most.
    const playerOff = chosenThinking === "off";
    const level = playerOff ? LEVELS[0]! : chosenThinking;
    // A call with a time alone asked to think not at all is sent a level at Default too, as thinking off goes only with one, and a
    // model that won't take it off then thinks at that level. Not one with a budget, which at Default is stopped by time instead.
    const lowered = lessThinking || (thinkingOff && thinkingMs && !thinkingBudget) ? lowerThinking(level, lessThinking) : level;
    let textThinking = LEVELS.includes(lowered) ? LEVELS[Math.max(LEVELS.indexOf(lowered), lowestTaken.get(modelKey) ?? 0)]! : lowered;
    const openRouter = url.includes("openrouter.ai");
    const unlisted = !openRouter && !isGoogle(url) && !isNanoGpt(url);
    // shortcut: https stands for a hosted API, as local servers run on http; a self-hosted server behind https that loads models
    // slowly gets the hosted limit too, give it a setting if a player hits that.
    const quiet = url.startsWith("https:") ? hostedSilenceMs : silenceMs;
    const headers = keyHeader(textApiKey);
    const sent = prompt.map(({ content }) => content).join("\n");
    // Some models' chat templates (Kimi's, GLM's) move every system message to the front, so one after the story that changes each
    // Turn, such as the Plot Threads, would change the front and miss the prompt cache. Sent as a user message it stays where it is.
    const story = prompt.findIndex(({ role }) => role !== "system");
    const messages = prompt.map((message, at) => (story >= 0 && at > story && message.role === "system" ? { ...message, role: "user" as const } : message));
    // A provider may echo what it was sent, and this text goes to the Server Log at Verbose, so no key and nothing of the prompt.
    const unkeyed = (text: string) => (textApiKey ? text.replaceAll(textApiKey, "[key]") : text);
    const redacted = (detail: string) => {
      const short = unkeyed(detail).slice(0, 300);
      for (let at = 0; at + ECHO_CHARS <= short.length; at++) if (sent.includes(short.slice(at, at + ECHO_CHARS))) return REPEATS_PROMPT;
      return short;
    };
    // Story in log is the one place a log holds story text, as the player chose it for debugging. Never the key, should the text hold it.
    const named = { ...(call && { call }), id: `${RUN}-${++calls}` };
    const callKey = call ? `${cacheKey}-${call}` : cacheKey;
    onCall?.(named.id);
    if (chosen.storyInLog) log.story("text", "Prompt text", { ...named, prompt: messages.map(({ role, content }) => ({ role, content: unkeyed(content) })) });
    const failure = (error: ProviderError | undefined, status: number) => {
      if (isRefusal(error)) return new ContentRefused();
      log.verbose("text", "Text Provider error", () => ({ ...named, detail: redacted(JSON.stringify({ status, error })) }));
      if (status === 429 || Number(error?.code) === 429) return new ProviderBusy(BUSY);
      // The HTTP status only, so an error mid-stream (status 200) is the provider's own, which passes, as is a 400 for one prompt.
      if (!SETTINGS_STATUSES.includes(status)) return new TextProviderFailed(REJECTED);
      const said = error?.message && redacted(error.message);
      // An address with its version was at least typed whole, so there a 404 is more likely the model.
      const unversioned = status === 404 && !/\/v\d/.test(url);
      const message = status === 401 ? (textApiKey ? BAD_KEY : NO_KEY) : unversioned ? WRONG_ADDRESS : REJECTED;
      return new SettingsFault(message, said && said !== REPEATS_PROMPT ? said : "");
    };

    // For the Server Log, so it holds how the reply went and none of its text.
    const started = Date.now();
    const seen: Record<string, unknown> = { ...named, model: textModel, thinking: textThinking, thinkingLimit: thinkingTokens };
    let reply = "";
    let thought = 0;
    let thoughtFrom: number | undefined;

    const silence = new AbortController();
    let timer: Timer | undefined;
    // A model can stream forever without falling silent, so a reply also has a time limit.
    const overrun = new AbortController();
    let deadline: Timer | undefined;
    // Until the first line, a caller's own shorter wait, as a stalled request on a slow host left Choices no time to be asked again.
    // Set once from the first ask, not again on its headers, and hosted only, as a local server may take long to read a prompt.
    // shortcut: a hosted model that thinks without streaming its thoughts for longer than this is asked again; none on the bench did.
    const firstWait = firstByteMs && (url.startsWith("https:") || openRouter) ? Math.min(quiet, firstByteMs) : undefined;
    let heard = false;
    // When the prompt was first sent, after the model lookups, which can be slow.
    let asked: number | undefined;
    const heardFrom = () => {
      if (!heard && firstWait) {
        timer ??= setTimeout(() => silence.abort(), firstWait);
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), quiet);
    };
    const streamed = () => {
      if (!heard) seen.firstLineMs = Date.now() - (asked ?? started);
      heard = true;
      heardFrom();
    };

    let withThinking = false;
    let offable = false;
    let budget: number | undefined;
    let flex = mayFlex && chosen.textFlex && (openRouter || isNanoGpt(url));
    let off = (thinkingOff || playerOff) && !offRefused.has(modelKey);
    const send = async (useSchema: boolean, askUsage: boolean) => {
      asked ??= Date.now();
      heardFrom();
      log.verbose("text", "Prompt sent", () => ({
        ...named,
        model: textModel,
        messages: prompt.length,
        chars: sent.length,
        schema: useSchema,
        ...(openRouter && { cacheKey: callKey }),
      }));
      const response = await fetch(`${url}/chat/completions`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, silence.signal, overrun.signal]),
        // Bun's own limit would otherwise end a slow first response before ours.
        timeout: false,
        body: JSON.stringify({
          model: textModel,
          messages,
          stream: true,
          // OpenRouter reports usage anyway; other servers, Google's and local ones among them, only when asked.
          ...(askUsage && { stream_options: { include_usage: true } }),
          // Room for the longer thinking, which counts toward it, but only on a hosted API with thinking on: a local server's
          // context may hold no more. shortcut: a hosted model whose output cap is under this refuses the call; cap it if one does.
          max_tokens: textMaxTokens + (withThinking && url.startsWith("https:") ? thinkingTokens - ownThinking : 0),
          // Changes nothing in the prompt, so the provider's cache still holds. Google takes only OpenAI's own field.
          ...(withThinking &&
            (isGoogle(url)
              ? { reasoning_effort: off ? "none" : textThinking }
              : unlisted
                ? // Ollama and Unsloth read the first. llama.cpp and vLLM hand the second to the model's chat template, which knows only on and off.
                  { reasoning_effort: off ? "none" : textThinking, chat_template_kwargs: { enable_thinking: !off } }
                : { reasoning: off ? { enabled: false } : budget ? { max_tokens: budget } : { effort: textThinking } })),
          ...(useSchema && { response_format: { type: "json_schema", json_schema: { name: "narrator_response", strict: true, schema } } }),
          ...(flex && { service_tier: "flex" }),
          // OpenRouter only: a strict server such as OpenAI refuses a field it does not know.
          ...(openRouter && { prompt_cache_key: callKey, provider: { ...(useSchema && { require_parameters: true }), ...routing(chosen, flex) } }),
        }),
      });
      heardFrom();
      return response;
    };

    try {
      const useSchema = schema !== undefined && (await supportsSchema(url, textModel, headers, signal));
      // At Default too for a call asked to think not at all, as DeepSeek left to itself thought 4,000 tokens and more on a few numbers.
      withThinking = (textThinking !== "default" || off) && (await takesReasoning(url, textModel, textApiKey, headers, signal, schema !== undefined));
      // Whether a try stopped by a time given alone can be asked again without thinking, which at Default is sent a level.
      offable = withThinking || (!!thinkingMs && !thinkingBudget && (await takesReasoning(url, textModel, textApiKey, headers, signal, schema !== undefined)));
      // shortcut: a refused budget goes down the level path below still sending it; drop it there if a host refuses one.
      if (withThinking && thinkingBudget && budgets.get(modelKey)) budget = seen.thinkingBudget = thinkingBudget;
      seen.schema = useSchema;
      const askUsage = !openRouter && !usageRefused.has(url);
      let response = await send(useSchema, askUsage);
      // Flex has no room, or this host or model won't take it, so the call goes at the usual tier before anything shows. First, as a
      // 400 or 404 over flex would otherwise be read below as refusing the thinking level or the schema.
      // shortcut: flex that fails after its 200 fails the call as any other does; ask again here if a provider reports it that way.
      if (flex && !response.ok && ![401, 402, 403].includes(response.status)) {
        await response.body?.cancel();
        flex = false;
        log.info("text", "Flex refused, usual tier asked", { ...named, model: textModel, status: response.status });
        response = await send(useSchema, askUsage);
      }
      if (flex) seen.flex = true;
      // Tried first, as a host or model that won't take the level would otherwise be read below as refusing the schema, which then goes for good.
      // Not from an unlisted server, handled just below, where a 404 is the address or the model.
      const refused = () => !unlisted && (response.status === 400 || response.status === 404);
      // shortcut: a server that takes only one of the two fields is sent neither; send them apart if one turns up.
      if (withThinking && unlisted && (response.status === 400 || response.status === 422)) {
        const { status } = response;
        await response.body?.cancel();
        withThinking = offable = false;
        response = await send(useSchema, askUsage);
        if (response.ok) {
          log.warning("text", "Thinking level refused", { ...named, model: textModel, thinking: off ? "off" : textThinking, status });
          thinks.set(modelKey, false);
        }
      }
      // A model that must think refuses thinking off, so it's sent its level instead, and never asked for none again.
      if (withThinking && off && refused()) {
        await response.body?.cancel();
        offRefused.add(modelKey);
        off = false;
        // Default sends no level, so nothing of thinking.
        if (textThinking === "default") withThinking = false;
        log.warning("text", "Thinking off refused", { ...named, model: textModel, status: response.status });
        response = await send(useSchema, askUsage);
      }
      if (off && withThinking) seen.thinking = "off";
      if (withThinking && refused()) {
        const status = response.status;
        const asked = textThinking;
        // Sent no level at all a model thinks at its own length, so a lowered call first tries the levels above, up to the player's own, or any at Off.
        const top = playerOff ? LEVELS.length - 1 : level === "default" ? 1 : LEVELS.indexOf(level);
        for (let at = LEVELS.indexOf(textThinking) + 1; refused() && at <= top; at++) {
          await response.body?.cancel();
          textThinking = LEVELS[at]!;
          response = await send(useSchema, askUsage);
        }
        if (refused()) {
          await response.body?.cancel();
          withThinking = false;
          response = await send(useSchema, askUsage);
          if (response.ok) {
            log.warning("text", "Thinking level refused", { ...named, model: textModel, thinking: asked, status });
            thinks.set(modelKey, false);
          }
        } else if (response.ok && textThinking !== asked) {
          lowestTaken.set(modelKey, LEVELS.indexOf(textThinking));
          log.warning("text", "Thinking level raised", { ...named, model: textModel, refused: asked, sent: textThinking, status });
        }
        seen.thinking = textThinking;
      }
      seen.thinkingSent = withThinking;
      // A tally must never fail a Turn, so a server that won't take the ask for usage is sent the prompt without it.
      if (askUsage && (response.status === 400 || response.status === 422)) {
        await response.body?.cancel();
        response = await send(useSchema, false);
        if (response.ok) {
          log.warning("text", "Usage ask refused", { ...named, model: textModel });
          usageRefused.add(url);
        }
      }
      // A listing can claim schema support that the routed provider then rejects, and that must not fail every Turn.
      if (useSchema && (response.status === 400 || response.status === 404)) {
        log.warning("text", "Schema mode rejected", { ...named, model: textModel, status: response.status });
        const detail = await response.text();
        log.verbose("text", "Schema mode rejection", () => ({ ...named, detail: redacted(detail) }));
        schemaSupport.set(`${url} ${textModel}`, false);
        seen.schema = false;
        response = await send(false, false);
      }
      seen.status = response.status;
      if (!response.ok || !response.body) {
        // Google AI Studio sends its error body wrapped in an array.
        const { error, detail } = ([await response.json().catch(() => ({}))].flat()[0] ?? {}) as { error?: ProviderError | string; detail?: string };
        // Some local servers give their reason as plain text, under either name.
        const reason = error ?? detail;
        throw failure(typeof reason === "string" ? { message: reason } : reason, response.status);
      }

      // Some servers ignore `stream` and send the whole reply as one JSON body.
      const whole = response.headers.get("content-type")?.includes("application/json");
      for await (const data of whole ? [await response.text()] : eventData(response.body, streamed)) {
        if (data === "[DONE]") break;
        // A body that came in one piece is all read before fetch sees an abort, so a caller's stop must end it here.
        signal.throwIfAborted();
        deadline ??= setTimeout(() => overrun.abort(), textReplyMinutes * 60 * 1000);
        seen.lines = ((seen.lines as number) ?? 0) + 1;
        // Enough to tell cut-off JSON from an HTML page, and it can't hold a word of the story.
        seen.last = { chars: data.length, first: data[0], final: data.at(-1) };
        const { id, provider, usage, service_tier, error, choices } = JSON.parse(data) as Chunk;
        delete seen.last;
        if (id && id !== seen.generation) onGeneration?.(id);
        if (error) throw failure(error, response.status);
        const { delta, message, finish_reason, native_finish_reason } = choices?.[0] ?? {};
        Object.assign(seen, {
          generation: id ?? seen.generation,
          provider: provider ?? seen.provider,
          usage: usage ?? seen.usage,
          tier: service_tier ?? seen.tier,
          finish: finish_reason ?? seen.finish,
          nativeFinish: native_finish_reason ?? seen.nativeFinish,
        });
        if (delta?.refusal || finish_reason === "content_filter") throw new ContentRefused();
        // A Turn retries this, as there it's mostly a model stuck in a loop. Elsewhere it fails as too long.
        if (finish_reason === "length") throw new ReplyCutOff(TOO_LONG);
        // shortcut: thinking inside <think> tags in the reply itself isn't counted, as only local servers send it that way; count it if one gets stuck.
        thought += (delta?.reasoning ?? delta?.reasoning_content ?? "").length;
        // About four characters a token, as estimateTokens counts.
        if (thought / 4 > thinkingTokens) throw new ThoughtTooLong(THOUGHT_TOO_LONG);
        if (thought > 0 && thoughtFrom === undefined) {
          thoughtFrom = Date.now();
          seen.firstThoughtMs = thoughtFrom - (asked ?? started);
        }
        // A budget the model can't take is kept here by time alone, as reviewers without one thought 12,000 characters and more
        // and never answered, and a stop by length cut fixes at 9 to 12 s that had time left to answer.
        // A time given alone is from the ask, as it is the caller's deadline for a second try, which a slow first thought eats into.
        const ms = thoughtFrom === undefined ? 0 : Date.now() - (thinkingBudget ? thoughtFrom : (asked ?? started));
        // Not a call asked to think not at all of a model that must, as it is then the last try, and the same budget stopped it
        // again on the bench: it has only its caller's time limit.
        const mustThink = thinkingOff && withThinking && !off;
        if (mustThink && thinkingBudget && !budget && thinkingMs && !reply && ms > thinkingMs && !seen.budgetWaived) {
          seen.budgetWaived = true;
          log.info("text", "Thinking budget waived", { ...named, model: textModel, budget: thinkingBudget, ms });
        }
        // Or twice that from the ask, once it thinks, as a model slow to start thought until its retry had no time left.
        const fromStart = thoughtFrom !== undefined && Date.now() - (asked ?? started) > 2 * (thinkingMs ?? 0) && ms <= (thinkingMs ?? 0);
        // A call sent thinking off sends no budget, so one that thinks anyway is stopped by time as well. One given a time alone
        // only where its next try can go without thinking, as a model that must think would think it all again and run out of time.
        // shortcut: a model that must think is known so only once it refuses thinking off, so its first stopped call is lost;
        // learn it from the model list if moves are lost that way.
        const thinksAgain = !thinkingBudget && !(offable && !offRefused.has(modelKey));
        if ((!budget || off) && thinkingMs && !reply && (ms > thinkingMs || fromStart) && !mustThink && !thinksAgain) {
          log.info("text", "Thinking budget reached", {
            ...named,
            model: textModel,
            budget: thinkingBudget,
            thoughtChars: thought,
            ms,
            ...(fromStart && { fromStart }),
          });
          throw new ThinkingBudgetReached(THOUGHT_TOO_LONG);
        }
        const text = delta?.content ?? message?.content;
        if (text) {
          reply += text;
          onText(text);
        }
      }
      signal.throwIfAborted();
      return reply;
    } catch (cause) {
      // A caller that stops a reply for its own reason gives it in the app's own words: as a string, or as a stop on purpose.
      const reason = signal.reason instanceof StoppedOnPurpose ? signal.reason.why : signal.reason;
      // A caller's own time limit, as a review's, aborts with a TimeoutError, which isn't the player leaving.
      const timedOut = reason instanceof DOMException && reason.name === "TimeoutError";
      seen.failed = signal.aborted ? (typeof reason === "string" ? reason : timedOut ? "time limit" : "the client left") : (cause as Error).name;
      const known = cause instanceof ContentRefused || cause instanceof TextProviderFailed;
      if (known || signal.aborted || cause instanceof SyntaxError) throw cause;
      if (silence.signal.aborted && !overrun.signal.aborted && !reply && !thought) throw new SilentFromStart(STOPPED, { cause });
      throw new TextProviderFailed(overrun.signal.aborted ? TOO_LONG : silence.signal.aborted ? STOPPED : UNREACHABLE, { cause });
    } finally {
      clearTimeout(timer);
      clearTimeout(deadline);
      // A model that takes thinking off and thinks all the same is treated as one that must think, as a ":thinking" model had 149
      // Choices calls and 45 hurried Upkeeps cut for it in real play, each asked again to think and be cut again. Only after a few
      // in a row, as one host of several may slip.
      if (off && withThinking && thought > IGNORED_OFF_CHARS) {
        const ignored = (offIgnored.get(modelKey) ?? 0) + 1;
        offIgnored.set(modelKey, ignored);
        if (ignored === IGNORED_OFF_CALLS) {
          offRefused.add(modelKey);
          log.warning("text", "Thinking off ignored", { ...named, model: textModel, calls: ignored });
        }
      } else if (off && reply) offIgnored.delete(modelKey);
      const logAs = seen.failed && !signal.aborted ? log.warning : log.info;
      logAs("text", "Text reply", () => ({ ...seen, chars: reply.length, thoughtChars: thought, ms: Date.now() - started }));
      // Usage comes in the last chunk, so a reply cut off, refused or stopped part-way has none, though it's billed. OpenRouter keeps it by the reply's id.
      if (seen.usage) onUsage?.(seen.usage as TextUsage);
      else if (openRouter && onUsage && typeof seen.generation === "string")
        void generationUsage(url, seen.generation, headers, named).then((found) => found && onUsage(found));
      if (chosen.storyInLog && reply) log.story("text", "Text reply text", { ...named, text: unkeyed(reply) });
    }
  };
  // Asked once more, as a hosted stream silent from its first byte twice failed a DeepSeek Turn at 125 s, and a fresh request
  // mostly isn't stuck. Never one that streamed something, which may be a model stuck mid-reply.
  const ask: TextProvider = async (prompt, request) => {
    const started = Date.now();
    let id: string | undefined;
    try {
      return await once(prompt, {
        ...request,
        onCall: (each) => {
          id = each;
          request.onCall?.(each);
        },
      });
    } catch (cause) {
      if (!(cause instanceof SilentFromStart) || request.signal.aborted) throw cause;
      const call = request.call;
      log.warning("text", "Silent reply asked again", { ...(call && { call }), id, model: settings.read().textModel, ms: Date.now() - started });
      // Without the short wait, as the caller's own limit holds the time left, and never on flex, which may have been the wait.
      return once(prompt, { ...request, firstByteMs: undefined }, false);
    }
  };
  // A stop that lets the reply finish frees the caller at once, and the rest is read for its usage alone. In 10 test calls each of
  // 4 replies cut at a Check's rating was billed its whole prompt fresh, and each of 4 like it left to finish had 99% cached.
  // shortcut: the player's Stop no longer reaches a reply left so; it ends by itself, at the reply's own limits at the latest.
  return async (prompt, request) => {
    const { signal, onText } = request;
    if (!settings.read().textBaseUrl.includes("openrouter.ai")) return ask(prompt, request);
    signal.throwIfAborted();
    const cut = new AbortController();
    let left = false;
    let unheard = 0;
    return new Promise<string>((resolve, reject) => {
      const stop = () => {
        const { reason } = signal;
        if (!(reason instanceof StoppedOnPurpose && reason.finish)) return cut.abort(reason);
        left = true;
        log.info("text", "Reply left to finish", { ...(request.call && { call: request.call }), why: reason.why });
        reject(reason);
      };
      const heard = (text: string) => {
        if (!left) onText(text);
        else {
          unheard += text.length;
          if (unheard > LEFT_CHARS) cut.abort("ran on after its stop");
        }
      };
      signal.addEventListener("abort", stop, { once: true });
      ask(prompt, { ...request, signal: cut.signal, onText: heard })
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop));
    });
  };
}

/** More thinking than a model asked for none may give, about 100 tokens, as some send a line of it, and how many calls in a row show it always thinks. */
const IGNORED_OFF_CHARS = 400;
const IGNORED_OFF_CALLS = 3;

/** The most characters read of a reply left to finish, in case it loops. In 183 finished replies of three plays the longest was 3,862. */
const LEFT_CHARS = 12_000;

type Generation = { total_cost?: number; native_tokens_prompt?: number; native_tokens_completion?: number; native_tokens_cached?: number };

/**
 * A reply's usage from OpenRouter's record of it, for one that ended before its last chunk. The record takes a moment to
 * appear, so it asks a few times. Never throws, as only Usage waits on it.
 * The fields are as OpenRouter's /generation docs give them; a 120-round bench's cut-off replies found their cost this way.
 */
async function generationUsage(url: string, id: string, headers: Record<string, string>, named: object): Promise<TextUsage | undefined> {
  let why = "";
  for (const wait of process.env.NODE_ENV === "test" ? [20, 20, 20] : [2_000, 5_000, 15_000]) {
    // Unref'd, so a lookup still waiting never holds the app (or a test run) open. A browser's timers have no unref, and need none.
    await new Promise((done) => {
      const timer: { unref?: () => void } | number = setTimeout(done, wait);
      if (typeof timer === "object") timer.unref?.();
    });
    try {
      const response = await fetch(`${url}/generation?id=${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        why = `status ${response.status}`;
        continue;
      }
      const { data } = (await response.json()) as { data?: Generation };
      if (typeof data?.total_cost !== "number") {
        why = "no cost";
        continue;
      }
      const usage = {
        prompt_tokens: data.native_tokens_prompt,
        completion_tokens: data.native_tokens_completion,
        prompt_tokens_details: { cached_tokens: data.native_tokens_cached },
        cost: data.total_cost,
      };
      // Shaped as a Text reply's usage, so a bill summed from the log counts the replies cut off too.
      log.info("text", "Reply usage found", { ...named, generation: id, usage });
      return usage;
    } catch (error) {
      why = (error as Error).name;
      log.verbose("text", "Reply usage not found yet", () => ({ ...named, generation: id, ...errorFields(error) }));
    }
  }
  // Info, as a reply cut at its first chunk may not be billed or kept at all.
  log.info("text", "Reply usage not found", { ...named, generation: id, why });
  return undefined;
}
