import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { WORKFLOW_EXAMPLE } from "../comfy-workflow";
import { SCENE_PEOPLE } from "../limits";
import { chosenModels, familyDefaults, switchFamily } from "../graph-builder";
import { ArtStylePicker, artStyleText, readArtStyle } from "./art-style-picker";
import {
  commandText,
  commandWords,
  askTextTest,
  type ComfyModels,
  downloadInPage,
  drawComfyTest,
  getComfyModels,
  getSave,
  getSettings,
  getTextHosts,
  getImageModels,
  GOOGLE_URL,
  NANOGPT_URL,
  getTextModels,
  OPENROUTER_URL,
  saveArtStyle,
  saveSettings,
  type Settings,
  type TextHost,
  type TextTest,
} from "./api";
import { ChoicesIcon } from "./icons";
import { BookTabs, MenuRibbon, Sheet } from "./menu";
import { UpdatesSection } from "./new-version";
import { ReadingSamples } from "./reading-samples";
import { NarratorTable, UsageSection } from "./usage";

const SECTIONS = ["Text", "Images", "Reading", "Advanced"];

const LOG_LEVELS = [
  ["error", "Error"],
  ["warning", "Warning"],
  ["info", "Info"],
  ["verbose", "Verbose"],
] as const;
const RESOLUTIONS = [
  ["0.5k", "0.5K (512 × 512 portrait, 688 × 384 scene)"],
  ["1k", "1K (1024 × 1024 portrait, 1360 × 768 scene)"],
  ["1.5k", "1.5K (1536 × 1536 portrait, 2048 × 1152 scene)"],
  ["2k", "2K (2048 × 2048 portrait, 2736 × 1536 scene)"],
] as const;
const THIS_STORY = "This story";
/** Not settings, so outside the form and its Save. */
const UPDATES = "Updates";
const USAGE = "Usage";
const OUTSIDE_FORM = [THIS_STORY, USAGE, UPDATES];

export const applyLook = ({ fontSize, theme }: Settings) => {
  document.documentElement.dataset.fontSize = fontSize;
  document.documentElement.dataset.theme = theme;
};

function useSubmit(save: () => Promise<string>) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      setNotice(await save());
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  }

  const feedback = (
    <>
      <p role="status">{notice}</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
  return { busy, submit, feedback };
}

function ArtStyle({ id }: { id: string }) {
  const [artStyle, setArtStyle] = useState<ReturnType<typeof readArtStyle>>();
  const [loadError, setLoadError] = useState("");
  const { busy, submit, feedback } = useSubmit(async () => {
    await saveArtStyle(id, artStyleText(artStyle!.name, artStyle!.own));
    return "Art Style saved.";
  });

  useEffect(() => {
    getSave(id).then(
      (save) => setArtStyle(readArtStyle(save.artStyle)),
      (failure: Error) => setLoadError(failure.message),
    );
  }, [id]);

  if (loadError)
    return (
      <p role="alert" className="error">
        {loadError}
      </p>
    );
  if (artStyle === undefined) return null;
  return (
    <form className="fields" onSubmit={submit}>
      <ArtStylePicker
        name={artStyle.name}
        own={artStyle.own}
        onName={(name) => setArtStyle({ ...artStyle, name })}
        onOwn={(own) => setArtStyle({ ...artStyle, own })}
      />
      <p className="muted">This Save only. Changing it affects new images, not existing ones.</p>
      {feedback}
      <button type="submit" className="action" aria-disabled={busy}>
        Save Art Style
      </button>
    </form>
  );
}

function ModelSelect({ label, value, list, onChange }: { label: string; value: string; list: string[]; onChange: (value: string) => void }) {
  return (
    <Picker
      label={label}
      empty="Choose a model"
      value={value}
      // A saved model that's gone stays as it is, with a notice, until the player changes it.
      choices={[...new Set([value, ...list])].filter(Boolean).map((model) => ({ value: model, label: model }))}
      onChange={onChange}
    />
  );
}

// The named text providers, by the address each is reached at.
export const TEXT_PROVIDERS = { openrouter: OPENROUTER_URL, google: GOOGLE_URL, nanogpt: NANOGPT_URL };

// Not a model id, as those always hold a letter.
const TYPE_OWN = "\u0000type";

/**
 * A provider's models to choose from, and a way to type one the list leaves out, such as a Wiro model past its first 500. With
 * no list, or one typed, it's a text box. Give it a `key` per provider, so a switch shows the new one's list.
 */
export function ModelField({ label, value, list, onChange }: { label: string; value: string; list?: string[]; onChange: (value: string) => void }) {
  const [typing, setTyping] = useState(false);
  if (!list?.length || typing) {
    return (
      <div className="typed-model">
        <label>
          {label}
          <input value={value} onChange={(e) => onChange(e.target.value)} />
        </label>
        {!!list?.length && (
          <button
            type="button"
            className="icon"
            title="Choose from the list"
            aria-label={`Choose the ${label.toLowerCase()} from the list`}
            onClick={() => setTyping(false)}
          >
            {ChoicesIcon}
          </button>
        )}
      </div>
    );
  }
  return (
    <Picker
      label={label}
      empty="Choose a model"
      value={value}
      // A typed model the list leaves out stays as it is until the player changes it.
      choices={[
        ...[...new Set([value, ...list])].filter(Boolean).map((model) => ({ value: model, label: model })),
        { value: TYPE_OWN, label: "Type a model name…" },
      ]}
      onChange={(chosen) => (chosen === TYPE_OWN ? setTyping(true) : onChange(chosen))}
    />
  );
}

/** Whether `text` holds every word searched for, in any order, so "mimo pro" finds "xiaomi/mimo-v2.6-pro". */
export function matches(text: string, search: string) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => text.toLowerCase().includes(word));
}

/** A dropdown drawn in the page rather than the browser's own, so it looks like the book and opens the same everywhere. Long lists get a search box. */
export function Picker<T extends string>({
  label,
  empty,
  value,
  choices,
  onChange,
}: {
  label: string;
  empty?: string;
  value: T;
  choices: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const searchable = choices.length > 8;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const picker = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const found = choices.filter((choice) => matches(choice.label, search));

  useEffect(() => {
    if (!open) return;
    const away = ({ target }: PointerEvent) => !picker.current?.contains(target as Node) && setOpen(false);
    // Tabbing away closes it too. A press on an option of a searchable list moves focus nowhere, and must not close it before the click.
    const left = ({ relatedTarget }: FocusEvent) => relatedTarget && !picker.current?.contains(relatedTarget as Node) && setOpen(false);
    const at = picker.current;
    document.addEventListener("pointerdown", away);
    at?.addEventListener("focusout", left);
    return () => {
      document.removeEventListener("pointerdown", away);
      at?.removeEventListener("focusout", left);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  // React's autoFocus only reaches form controls, so a list with no search box is focused here.
  useEffect(() => {
    if (open && !searchable) list.current?.focus();
  }, [open, searchable]);

  const choose = (chosen: T) => {
    onChange(chosen);
    setOpen(false);
    button.current?.focus();
  };

  function keys(event: KeyboardEvent<HTMLElement>) {
    const moves: Record<string, () => void> = {
      ArrowDown: () => setActive(Math.min(active + 1, found.length - 1)),
      ArrowUp: () => setActive(Math.max(active - 1, 0)),
      // Enter would save the form, and Escape would close Settings.
      Enter: () => found[active] && choose(found[active].value),
      Escape: () => {
        setOpen(false);
        button.current?.focus();
      },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
  }

  return (
    <div className="picker" ref={picker}>
      <span id={`${id}-label`}>{label}</span>
      <button
        type="button"
        ref={button}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => {
          setSearch("");
          setActive(
            Math.max(
              choices.findIndex((choice) => choice.value === value),
              0,
            ),
          );
          setOpen(!open);
        }}
      >
        <span id={`${id}-value`}>{choices.find((choice) => choice.value === value)?.label ?? (value || empty)}</span>
      </button>
      {open && (
        <div className="picker-panel">
          {searchable && (
            <input
              autoFocus
              role="combobox"
              aria-label={`Search ${label}`}
              aria-expanded
              aria-controls={`${id}-list`}
              aria-activedescendant={found[active] && `${id}-${active}`}
              autoComplete="off"
              placeholder={`Search ${choices.length} options`}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
              onKeyDown={keys}
            />
          )}
          {/* With no search box, the list itself takes focus and the arrow keys. */}
          <ul
            id={`${id}-list`}
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the ARIA listbox pattern, moved through by aria-activedescendant.
            role="listbox"
            aria-labelledby={`${id}-label`}
            ref={list}
            {...(!searchable && {
              tabIndex: -1,
              "aria-activedescendant": found[active] && `${id}-${active}`,
              onKeyDown: keys,
            })}
          >
            {found.map((choice, at) => (
              // biome-ignore lint/a11y/useFocusableInteractive: an option of the listbox above, reached by its arrow keys, not by focus of its own.
              // biome-ignore lint/a11y/useKeyWithClickEvents: as above, the keys are handled on the search box or the list.
              <li
                key={choice.value}
                id={`${id}-${at}`}
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of the ARIA listbox above.
                role="option"
                aria-selected={choice.value === value}
                data-active={at === active || undefined}
                onClick={() => choose(choice.value)}
              >
                {choice.label}
              </li>
            ))}
            {found.length === 0 && <li className="muted">Nothing matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function WorkflowGuide() {
  return (
    <details className="workflow-guide">
      <summary>Placeholders and an example</summary>
      <p>
        Build the workflow in ComfyUI, use Export (API), and paste that file here. Then put these in its input values. A placeholder can be a whole value or sit
        inside longer text. Any you leave out are simply not used, but <code>{"{{prompt}}"}</code> is required.
      </p>
      <dl>
        <dt>
          <code>{"{{prompt}}"}</code>
        </dt>
        <dd>What the image shows. Art Style isn't included, so add it too if you want it.</dd>
        <dt>
          <code>{"{{negative_prompt}}"}</code>
        </dt>
        <dd>What to avoid.</dd>
        <dt>
          <code>{"{{art_style}}"}</code>
        </dt>
        <dd>This Save's Art Style.</dd>
        <dt>
          <code>{"{{aspect_ratio}}"}</code>, <code>{"{{width}}"}</code>, <code>{"{{height}}"}</code>
        </dt>
        <dd>The shape, such as 16:9, and a size at the Resolution below, in multiples of 16. For SD 1.5, type your own size instead.</dd>
        <dt>
          <code>{"{{seed}}"}</code>
        </dt>
        <dd>A new random number for each image.</dd>
        <dt>
          <code>{"{{npc_1}}"}</code>, <code>{"{{npc_2}}"}</code> and on
        </dt>
        <dd>
          Portraits of visible NPCs, for a <code>LoadImage</code> node. Number 1 is the first visible NPC who has a portrait, not a set person, and the slot
          changes as the cast does.
        </dd>
        <dt>
          <code>{"{{pc}}"}</code>
        </dt>
        <dd>The PC's portrait.</dd>
        <dt>
          <code>{"{{reference_1}}"}</code>, <code>{"{{reference_2}}"}</code> and on
        </dt>
        <dd>Every reference in order of priority: the PC, then NPCs.</dd>
        <dt>
          <code>{"{{has_npc_1}}"}</code>, <code>{"{{has_reference_1}}"}</code> and so on
        </dt>
        <dd>1 if that reference exists for this image, otherwise 0. Use one as an IPAdapter weight to turn its slot off.</dd>
      </dl>
      <p>
        Portraits and first Scenes have no references, so a slot with no image gets a small grey one and the workflow still runs. Give each slot a{" "}
        <code>has_</code> switch, or the grey will show. An img2img workflow can't turn off that way, so it starts those images from grey. References beyond
        your slots aren't sent.
      </p>
      <p>
        Ink & Thread keeps one image: a <code>SaveImage</code> if there is one, otherwise a <code>PreviewImage</code>, from the highest numbered node of that
        kind. An id like 12:3 from a subgraph counts as higher than any plain number. <code>SaveImage</code> also leaves a copy in ComfyUI's output folder.
      </p>
      <p>Your workflow brings its own models and LoRAs, so the LoRA list and trigger words here aren't used.</p>
      <pre>{WORKFLOW_EXAMPLE}</pre>
    </details>
  );
}

/** Tries the saved Settings without playing. `run` takes the prompt, and `children` shows what it returned. */
export function TestBox<T>({
  title,
  hint,
  working,
  run,
  children,
}: {
  title: string;
  hint: string;
  working: string;
  run: (prompt: string, signal: AbortSignal) => Promise<T>;
  children: (result: T, prompt: string) => ReactNode;
}) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ value: T }>();
  const [error, setError] = useState("");
  const job = useRef<AbortController>(null);

  // Leaving Settings stops the job, so it doesn't hold up the GPU or run up a bill for something nobody will see.
  useEffect(() => () => job.current?.abort(), []);

  async function start() {
    if (busy || !prompt.trim()) return;
    job.current = new AbortController();
    const { signal } = job.current;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult({ value: await run(prompt, signal) });
    } catch (failure) {
      if (!signal.aborted) setError((failure as Error).message);
    }
    setBusy(false);
  }

  return (
    <fieldset className="settings-test">
      <legend>{title}</legend>
      <label>
        Prompt
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <button type="button" className="action" aria-disabled={busy || !prompt.trim()} onClick={start}>
        {busy ? working : "Test"}
      </button>
      <p className="muted">{hint}</p>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {result && children(result.value, prompt)}
    </fieldset>
  );
}

function ComfyResult({ drawn, alt }: { drawn: Awaited<ReturnType<typeof drawComfyTest>>; alt: string }) {
  const [size, setSize] = useState("");
  useEffect(() => () => URL.revokeObjectURL(drawn.url), [drawn]);

  return (
    <>
      <img src={drawn.url} alt={alt} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setSize(`${naturalWidth} × ${naturalHeight}, `)} />
      <dl className="test-stats">
        <dt>Time</dt>
        <dd>{drawn.seconds.toFixed(1)}s</dd>
        <dt>Size</dt>
        <dd>
          {size}
          {(drawn.fileSize / 1e6).toFixed(1)} MB
        </dd>
        {drawn.model && (
          <>
            <dt>Model</dt>
            <dd>{drawn.model}</dd>
            <dt>Steps</dt>
            <dd>{drawn.steps}</dd>
            <dt>Seed</dt>
            <dd>{drawn.seed}</dd>
          </>
        )}
      </dl>
    </>
  );
}

export function TextResult({ reply, seconds, firstSeconds, tokens, model }: TextTest) {
  // A server that sends the reply whole gives no writing time to measure.
  const writing = seconds - firstSeconds;
  return (
    <>
      {reply ? <p className="test-reply">{reply}</p> : <p className="notice">The model sent an empty reply.</p>}
      <dl className="test-stats">
        <dt>Time</dt>
        <dd>{seconds.toFixed(1)}s</dd>
        <dt>First word</dt>
        <dd>{firstSeconds.toFixed(1)}s</dd>
        <dt>Length</dt>
        <dd>About {tokens} tokens</dd>
        {writing >= 0.1 && (
          <>
            <dt>Speed</dt>
            <dd>About {Math.round(tokens / writing)} tokens/s</dd>
          </>
        )}
        <dt>Model</dt>
        <dd>{model}</dd>
      </dl>
    </>
  );
}

export function ComfySettings({ draft, saved, set }: { draft: Settings; saved: Settings; set: (change: Partial<Settings>) => void }) {
  const [models, setModels] = useState<ComfyModels>();
  const [refreshes, setRefreshes] = useState(0);
  const addLora = useRef<HTMLButtonElement>(null);
  // A key per LoRA row that stays with it when one above is removed, as the same file may be listed twice.
  const loraKeys = useRef<number[]>([]);
  const nextLoraKey = useRef(0);
  const { comfySdBase, imageResolution } = draft;
  const tooBig =
    comfySdBase === "sd15" && imageResolution !== "0.5k"
      ? "SD 1.5 models are trained for small images, so this resolution may double faces and figures. 0.5K suits them best."
      : comfySdBase === "sdxl" && (imageResolution === "1.5k" || imageResolution === "2k")
        ? "SDXL models are trained for about 1K, so larger sizes may repeat subjects. 1K suits them best."
        : "";

  useEffect(() => {
    setModels(undefined);
    let current = true;
    const none = {
      reachable: false,
      hasFlux2: false,
      hasQwen21: false,
      checkpoints: [],
      diffusionModels: [],
      textEncoders: [],
      vaes: [],
      loras: [],
      samplers: [],
      schedulers: [],
    };
    getComfyModels().then(
      (list) => current && setModels(list),
      () => current && setModels(none),
    );
    return () => {
      current = false;
    };
  }, [saved, refreshes]);

  const addressSaved = draft.comfyUrl === saved.comfyUrl;
  const advanced = draft.comfyMode === "advanced";
  const flux2 = draft.comfyFamily === "flux2";
  const qwen21 = draft.comfyFamily === "qwen21";
  const loras = models?.loras ?? [];
  loraKeys.current.length = Math.min(loraKeys.current.length, draft.comfyLoras.length);
  while (loraKeys.current.length < draft.comfyLoras.length) loraKeys.current.push(nextLoraKey.current++);
  const setLora = (index: number, change: Partial<Settings["comfyLoras"][number]>) =>
    set({ comfyLoras: draft.comfyLoras.map((lora, i) => (i === index ? { ...lora, ...change } : lora)) });

  const installed = models ? [...models.checkpoints, ...models.diffusionModels, ...models.textEncoders, ...models.vaes, ...loras] : [];
  const chosen = advanced ? [] : [...chosenModels(draft), ...draft.comfyLoras.map(({ name }) => name)];
  const missing = models?.reachable ? chosen.filter((name) => name && !installed.includes(name)) : [];

  return (
    <>
      <label>
        ComfyUI address
        <input type="url" required placeholder="http://127.0.0.1:8188" value={draft.comfyUrl} onChange={(e) => set({ comfyUrl: e.target.value })} />
      </label>
      <Picker
        label="ComfyUI mode"
        value={draft.comfyMode}
        choices={[
          { value: "simple", label: "Simple Mode" },
          { value: "advanced", label: "Advanced workflow" },
        ]}
        onChange={(comfyMode) => set({ comfyMode })}
      />
      <label className="toggle">
        <input type="checkbox" checked={draft.comfyFreeMemory} onChange={(e) => set({ comfyFreeMemory: e.target.checked })} />
        Free GPU memory after each picture
      </label>
      <p className="muted">
        Frees the GPU for other programs, such as a local text model or a game. ComfyUI then loads its model again for each picture, which takes a few seconds
        more.
      </p>
      {advanced ? (
        <>
          <label>
            Workflow JSON (API format)
            <textarea className="workflow" rows={12} spellCheck={false} value={draft.comfyWorkflow} onChange={(e) => set({ comfyWorkflow: e.target.value })} />
          </label>
          {saved.workflowProblem && <p className="notice">The last image failed. {saved.workflowProblem}</p>}
          <WorkflowGuide />
        </>
      ) : (
        <>
          <Picker
            label="Model family"
            value={draft.comfyFamily}
            choices={[
              { value: "sd", label: "SD 1.5/SDXL (faces change between pictures)" },
              { value: "flux2", label: "FLUX.2" },
              { value: "qwen21", label: "Qwen Image 2.1" },
            ]}
            onChange={(family) => {
              // A new list of LoRAs, so new rows, or a strength box would keep the last family's value.
              loraKeys.current = [];
              set(switchFamily(draft, family));
            }}
          />
          {flux2 || qwen21 ? (
            <>
              <ModelSelect
                label="Diffusion model"
                value={draft.comfyDiffusionModel}
                list={models?.diffusionModels ?? []}
                onChange={(comfyDiffusionModel) => set({ comfyDiffusionModel })}
              />
              <ModelSelect
                label="Text encoder"
                value={draft.comfyTextEncoder}
                list={models?.textEncoders ?? []}
                onChange={(comfyTextEncoder) => set({ comfyTextEncoder })}
              />
              <ModelSelect label="VAE" value={draft.comfyVae} list={models?.vaes ?? []} onChange={(comfyVae) => set({ comfyVae })} />
            </>
          ) : (
            <>
              <ModelSelect
                label="Checkpoint"
                value={draft.comfyCheckpoint}
                list={models?.checkpoints ?? []}
                onChange={(comfyCheckpoint) => set({ comfyCheckpoint })}
              />
              <Picker
                label="Checkpoint type"
                value={draft.comfySdBase}
                choices={[
                  { value: "sdxl", label: "SDXL" },
                  { value: "sd15", label: "SD 1.5" },
                ]}
                onChange={(comfySdBase) => set({ comfySdBase })}
              />
              {tooBig && <p className="notice">{tooBig}</p>}
              <p className="muted">
                SD 1.5 and SDXL draw from words alone. They can't use portraits or edit an image, so faces change from picture to picture, and Update draws a
                new face. FLUX.2 and Qwen Image 2.1 keep faces the same.
              </p>
            </>
          )}
          <label className="toggle">
            <input
              type="checkbox"
              checked={draft.comfyDefaults}
              onChange={(e) => {
                // Turning it off starts from the defaults, so the player tweaks what the model was using.
                const own = familyDefaults(draft);
                const filled = { comfySteps: own.steps, comfyCfg: own.cfg, comfySampler: own.sampler, comfyScheduler: own.scheduler };
                set(e.target.checked ? { comfyDefaults: true } : { comfyDefaults: false, ...filled });
              }}
            />
            Use model defaults for steps, CFG, sampler and scheduler
          </label>
          {!draft.comfyDefaults && (
            <>
              <label>
                Steps
                <input
                  type="number"
                  required
                  min={1}
                  max={150}
                  value={draft.comfySteps ?? ""}
                  onChange={(e) => set({ comfySteps: Number.isNaN(e.target.valueAsNumber) ? null : e.target.valueAsNumber })}
                />
              </label>
              {!flux2 && (
                <label>
                  CFG
                  <input
                    type="number"
                    required
                    min={0}
                    max={30}
                    step="any"
                    value={draft.comfyCfg ?? ""}
                    onChange={(e) => set({ comfyCfg: Number.isNaN(e.target.valueAsNumber) ? null : e.target.valueAsNumber })}
                  />
                </label>
              )}
              <ModelSelect label="Sampler" value={draft.comfySampler} list={models?.samplers ?? []} onChange={(comfySampler) => set({ comfySampler })} />
              <Picker
                label="Scheduler"
                value={draft.comfyScheduler}
                choices={[
                  ...(flux2 || qwen21 ? [{ value: "", label: flux2 ? "FLUX.2's own (default)" : "Qwen Turbo's own (default)" }] : []),
                  ...[...new Set([draft.comfyScheduler, ...(models?.schedulers ?? [])])]
                    .filter(Boolean)
                    .map((scheduler) => ({ value: scheduler, label: scheduler })),
                ]}
                onChange={(comfyScheduler) => set({ comfyScheduler })}
              />
              <p className="muted">
                Distilled models, such as Turbo or Lightning, need the settings their page gives.
                {qwen21 && " Qwen Turbo's own scheduler is for 8 steps, and other counts use simple. The base model wants about 25 steps."}
              </p>
            </>
          )}
          <fieldset>
            <legend>LoRAs</legend>
            {draft.comfyLoras.map((lora, index) => (
              <div className="lora" key={loraKeys.current[index]}>
                <ModelSelect label={`LoRA ${index + 1}`} value={lora.name} list={loras} onChange={(name) => setLora(index, { name })} />
                <label>
                  Strength
                  {/* Uncontrolled, so the box can be empty while the player types. Keyed by the name too, so a changed file resets the box. */}
                  <input
                    key={lora.name}
                    aria-label={`LoRA ${index + 1} strength`}
                    type="number"
                    required
                    step="0.05"
                    min="-100"
                    max="100"
                    defaultValue={lora.strength}
                    onChange={(e) => {
                      if (!Number.isNaN(e.target.valueAsNumber)) setLora(index, { strength: e.target.valueAsNumber });
                    }}
                  />
                </label>
                <label>
                  Trigger words (optional)
                  <input
                    aria-label={`LoRA ${index + 1} trigger words (optional)`}
                    value={lora.triggerWords}
                    onChange={(e) => setLora(index, { triggerWords: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  className="quiet"
                  aria-label={`Remove LoRA ${index + 1}`}
                  onClick={() => {
                    loraKeys.current.splice(index, 1);
                    set({ comfyLoras: draft.comfyLoras.filter((_, i) => i !== index) });
                    // This button may be about to go, which would drop keyboard focus to the top of the page.
                    addLora.current?.focus();
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              ref={addLora}
              type="button"
              className="quiet"
              aria-disabled={loras.length === 0}
              onClick={() => {
                if (loras.length > 0) {
                  set({ comfyLoras: [...draft.comfyLoras, { name: loras[0]!, strength: 1, triggerWords: "" }] });
                }
              }}
            >
              Add LoRA
            </button>
          </fieldset>
        </>
      )}
      <button
        type="button"
        className="quiet"
        aria-disabled={!models || !addressSaved}
        onClick={() => {
          if (models && addressSaved) setRefreshes(refreshes + 1);
        }}
      >
        {advanced ? "Test connection" : "Refresh lists"}
      </button>
      <p role="status" className="muted">
        {!addressSaved
          ? "Save the address to list this server's models."
          : !models
            ? "Asking ComfyUI what's installed."
            : models.reachable
              ? !advanced && models.loras.length === 0 && "No LoRAs installed."
              : "ComfyUI can't be reached at this address. Make sure it's running, then refresh."}
      </p>
      {addressSaved && missing.length > 0 && (
        <p className="notice">Not installed in ComfyUI: {missing.join(", ")}. Choose another or add the file, then refresh.</p>
      )}
      {addressSaved && !advanced && flux2 && models?.reachable && !models.hasFlux2 && (
        <p className="notice">This ComfyUI doesn't have FLUX.2's nodes yet. Update it to use this family.</p>
      )}
      {addressSaved && !advanced && qwen21 && models?.reachable && !models.hasQwen21 && (
        <p className="notice">This ComfyUI doesn't have Qwen Image 2.1's nodes yet. Update it to 0.37 or later to use this family.</p>
      )}
      <p className="muted">
        {advanced
          ? "Your workflow decides which references it uses, and which models and LoRAs."
          : qwen21
            ? "Uses the PC's and pictured NPCs' portraits as references, up to 10."
            : flux2
              ? "Uses visible NPCs' portraits, the previous Scene Image and the PC's portrait as references, up to 10. Set up for FLUX.2 Dev and Klein 9B, so other Klein models may need an Advanced workflow."
              : "Uses the previous Scene Image as a reference. NPC references need FLUX.2 or an Advanced workflow."}
      </p>
      <TestBox title="Test image" hint="Uses your saved Settings. The image isn't kept." working="Drawing…" run={drawComfyTest}>
        {(drawn, prompt) => <ComfyResult drawn={drawn} alt={`Test image: ${prompt}`} />}
      </TestBox>
    </>
  );
}

/** The phone app's log, which stays on the device, for the player to send with a bug report. */
function SaveLog() {
  const [failed, setFailed] = useState("");
  return (
    <p className="muted">
      <a
        href="/phone/log"
        download="inkandthread.log"
        onClick={(event) => void downloadInPage(event, "/phone/log", "The log wouldn't save. Try again.").catch((error: Error) => setFailed(error.message))}
      >
        Save the log
      </a>{" "}
      to send it with a bug report. It stays on this device otherwise.
      {failed && <span role="alert"> {failed}</span>}
    </p>
  );
}

type TextChoice = keyof typeof TEXT_PROVIDERS | "local";
// An address that is one of the named providers picks it, and any other is a local or OpenAI-compatible server.
export const textChoiceOf = (url: string) => (Object.entries(TEXT_PROVIDERS).find(([, at]) => at === url)?.[0] ?? "local") as TextChoice;
export const TEXT_CHOICES = [
  { value: "openrouter", label: "OpenRouter" },
  { value: "nanogpt", label: "NanoGPT" },
  { value: "google", label: "Google AI Studio" },
  { value: "local", label: "Local / OpenAI server" },
] as const;

/** The Narrator's providers: the servers, and Command only for a page on this computer, as it runs a program there. */
/** The text providers this app can reach: in the phone app, the hosted ones only. */
export const textChoices = ({ hostedOnly }: Pick<Settings, "hostedOnly">) => TEXT_CHOICES.filter(({ value }) => !hostedOnly || value !== "local");

/** The image providers this app can reach: in the phone app, no ComfyUI, and no Wiro, which refuses calls from web pages. */
export const imageChoices = <T extends { value: string }>({ hostedOnly }: Pick<Settings, "hostedOnly">, choices: readonly T[]) =>
  choices.filter(({ value }) => !hostedOnly || (value !== "local" && value !== "wiro"));

export const narratorChoices = ({ commandHere, hostedOnly }: Pick<Settings, "commandHere" | "hostedOnly">) => [
  ...textChoices({ hostedOnly }),
  ...(commandHere ? [{ value: "command" as const, label: "Command" }] : []),
];

/** The command as the player types it, or undefined while the Narrator is on a server. */
export const commandLineOf = ({ textCommand }: Pick<Settings, "textCommand">) => (textCommand.length > 0 ? commandText(textCommand) : undefined);

/** The Narrator's command as the player types it, kept in step with the draft's `textCommand`. `line` is undefined while on a server. */
export function useCommandLine(initial: Settings, set: (change: Partial<Settings>) => void) {
  const [line, setLine] = useState(commandLineOf(initial));
  return {
    line,
    /** For the provider list: Command starts an empty line, and a server ends it, which the caller then switches to. */
    pick: (provider: string) => setLine(provider === "command" ? "" : undefined),
    type: (next: string) => {
      setLine(next);
      set({ textCommand: commandWords(next) });
    },
    reset: (to: Settings) => setLine(commandLineOf(to)),
  };
}

/** A command set on the computer Ink & Thread runs on, seen from another one, which may not change it. */
export const LockedCommand = ({ line }: { line: string }) => (
  <>
    <p>
      The AI is a command: <code>{line}</code>. Only the computer Ink & Thread runs on can change it.
    </p>
    <CommandNote />
  </>
);

// The Reader's Guide gives the whole of it.
const CommandNote = () => (
  <p className="muted">The provider's terms and limits apply, and Usage counts calls only. See the Reader's Guide → Choosing your AI.</p>
);

/** The box for the Narrator's command, as one line, with what it does and what a player takes on with it. */
export const CommandField = ({ line, onLine }: { line: string; onLine: (line: string) => void }) => (
  <>
    <label>
      Command
      <input required spellCheck={false} placeholder="claude -p --output-format text" value={line} onChange={(e) => onLine(e.target.value)} />
    </label>
    <p className="muted">A program that reads the prompt and prints only the reply. Only this computer can change it.</p>
    <CommandNote />
  </>
);

/** Whether a provider sells some models at a flex price. */
const sellsFlex = (choice: TextChoice) => choice === "openrouter" || choice === "nanogpt";

function FlexToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="toggle">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
      <p className="muted">
        A lower price for running on spare capacity, so replies can take longer to start. When there's no room, or the model has no flex price, the usual price
        is paid.
      </p>
    </>
  );
}

/** The Scribe: keeps the story's record after every reply and reviews the world and World Changes. The Narrator's model, or another one, on any provider. */
export function ReviewSettings({
  draft,
  saved,
  set,
  narratorModels,
  reviewKey,
  setReviewKey,
}: {
  draft: Settings;
  saved: Settings;
  set: (change: Partial<Settings>) => void;
  narratorModels?: string[];
  reviewKey: string;
  setReviewKey: (key: string) => void;
}) {
  const own = draft.reviewOtherModel && !draft.reviewSameProvider;
  const choice = textChoiceOf(draft.reviewBaseUrl);
  // A list is only ever the saved server's, so only while the form shows the server that was saved.
  const ownSaved = saved.reviewOtherModel && !saved.reviewSameProvider && saved.reviewBaseUrl === draft.reviewBaseUrl;
  const [ownModels, setOwnModels] = useState<string[]>();

  useEffect(() => {
    setOwnModels(undefined);
    if (!ownSaved) return;
    let current = true;
    const show = (list: string[]) => current && setOwnModels(list);
    getTextModels("review").then(show, () => show([]));
    return () => {
      current = false;
    };
  }, [ownSaved, saved]);

  const models = own ? (ownSaved ? ownModels : undefined) : draft.textBaseUrl === saved.textBaseUrl ? narratorModels : undefined;
  const onOpenRouter = (own ? choice : textChoiceOf(draft.textBaseUrl)) === "openrouter" && (own || saved.textCommand.length === 0);
  const [hosts, setHosts] = useState<TextHost[]>([]);
  const hostsListed = draft.reviewOtherModel && onOpenRouter && !!models?.includes(draft.reviewModel);

  useEffect(() => {
    setHosts([]);
    if (!hostsListed) return;
    let current = true;
    // Its own server's hosts only once that server is saved, as the route reads the saved one.
    getTextHosts(draft.reviewModel, own ? "review" : undefined).then(
      (list) => current && setHosts(list),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [hostsListed, own, draft.reviewModel]);

  return (
    <fieldset>
      <legend>Scribe</legend>
      <p className="muted">
        After every reply, the Scribe keeps the story's record straight: where you are, who's there, what you wear and carry, what people learn, and the time,
        and every few replies it writes the Story Summary. It also reviews a new world, and any change to it, for contradictions and plot holes. Before a reply,
        it judges how long it should be from what your move calls for.
      </p>
      <label className="toggle">
        <input type="checkbox" checked={draft.reviewOtherModel} onChange={(e) => set({ reviewOtherModel: e.target.checked })} />
        Use another model as the Scribe
      </label>
      <p className="muted">
        Off, the Narrator's model is the Scribe, which works well with a low-cost one. With a more expensive Narrator, use a cheaper model here to save money,
        as it keeps the record about as well. We recommend Low thinking and a fast provider, as work that takes too long is skipped.{" "}
        <a href="#/guide/models">How the AIs compare</a> shows what each costs.
      </p>
      {draft.reviewOtherModel && (
        <>
          <label className="toggle">
            <input type="checkbox" checked={draft.reviewSameProvider} onChange={(e) => set({ reviewSameProvider: e.target.checked, reviewHost: "" })} />
            Same provider as the Narrator
          </label>
          {own && (
            <>
              <Picker
                label="Scribe provider"
                value={choice}
                choices={textChoices(saved)}
                onChange={(provider) => {
                  setReviewKey("");
                  set({
                    reviewBaseUrl: provider === "local" ? "http://localhost:1234/v1" : TEXT_PROVIDERS[provider],
                    reviewModel: "",
                    reviewHost: "",
                    reviewFlex: false,
                  });
                }}
              />
              {choice === "local" && (
                <label>
                  Scribe server address
                  <input
                    type="url"
                    required
                    placeholder="http://localhost:1234/v1"
                    value={draft.reviewBaseUrl}
                    onChange={(e) => set({ reviewBaseUrl: e.target.value })}
                  />
                </label>
              )}
              <label>
                Scribe API key
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={saved.hasReviewApiKey && ownSaved ? "Saved. Type a new key to replace it." : "None saved"}
                  value={reviewKey}
                  onChange={(e) => setReviewKey(e.target.value)}
                />
              </label>
            </>
          )}
          {!own && saved.textCommand.length > 0 ? (
            <p className="muted">The Scribe runs on the Narrator's command, which has no model to choose.</p>
          ) : (
            <>
              <ModelField
                key={own ? draft.reviewBaseUrl : draft.textBaseUrl}
                label="Scribe model"
                value={draft.reviewModel}
                list={models}
                // Hosts differ by model, so the old one may not offer a new one.
                onChange={(reviewModel) => set({ reviewModel, reviewHost: reviewModel === draft.reviewModel ? draft.reviewHost : "" })}
              />
              {own && !ownSaved && <p className="muted">Save to choose from this provider's models.</p>}
              {!draft.reviewModel.trim() && <p className="notice">Choose a model for the Scribe.</p>}
              {onOpenRouter && (
                <Picker
                  label="Scribe's OpenRouter provider"
                  value={draft.reviewHost}
                  choices={[
                    { value: "", label: own || !draft.textHost ? "Any, using the routing below" : "The Narrator's" },
                    // A saved one stays as it is while its model's hosts load, or if they no longer include it.
                    ...(draft.reviewHost && !hosts.some(({ slug }) => slug === draft.reviewHost) ? [{ value: draft.reviewHost, label: draft.reviewHost }] : []),
                    ...hosts.map(({ slug, name }) => ({ value: slug, label: name })),
                  ]}
                  onChange={(reviewHost) => set({ reviewHost })}
                />
              )}
              {onOpenRouter && draft.reviewHost && (
                <label className="toggle">
                  <input type="checkbox" checked={draft.reviewHostFallback} onChange={(e) => set({ reviewHostFallback: e.target.checked })} />
                  If this provider is down, let OpenRouter use another
                </label>
              )}
              {/* On the Narrator's server a pinned Narrator provider holds for the Scribe too, leaving nothing to route. */}
              {onOpenRouter && !draft.reviewHost && (own || !draft.textHost) && (
                <Picker
                  label="Scribe's routing"
                  value={draft.reviewRouting}
                  choices={[
                    { value: "same", label: "The Narrator's" },
                    { value: "default", label: "Balanced, OpenRouter's choice" },
                    { value: "price", label: "Cheapest" },
                    { value: "throughput", label: "Fastest writing" },
                    { value: "latency", label: "Quickest to start" },
                  ]}
                  onChange={(reviewRouting) => set({ reviewRouting })}
                />
              )}
              {sellsFlex(own ? choice : textChoiceOf(draft.textBaseUrl)) && (
                <FlexToggle label="Use flex prices for the Scribe" checked={draft.reviewFlex} onChange={(reviewFlex) => set({ reviewFlex })} />
              )}
            </>
          )}
        </>
      )}
      <Picker
        label="Scribe thinking"
        value={draft.reviewThinking}
        choices={[
          { value: "same", label: "Same as the Narrator" },
          { value: "default", label: "The model's own" },
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
        ]}
        onChange={(reviewThinking) => set({ reviewThinking })}
      />
      <p className="muted">On High, some models think past Longest thinking, and the Scribe's work is then skipped.</p>
    </fieldset>
  );
}

function InstallSettings({
  initial,
  section,
  onSection,
  frame,
}: {
  initial: Settings;
  section: string;
  onSection: (section: string) => void;
  frame: (content: ReactNode, foot?: ReactNode) => ReactNode;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  // Only ever what the player types now, because the server never sends a stored key.
  const [textKey, setTextKey] = useState("");
  const [imageKey, setImageKey] = useState("");
  const [reviewKey, setReviewKey] = useState("");
  const set = (change: Partial<Settings>) => setDraft({ ...draft, ...change });
  const command = useCommandLine(initial, set);

  const textChoice = textChoiceOf(draft.textBaseUrl);
  const local = textChoice === "local";
  const addressSaved = draft.textBaseUrl === saved.textBaseUrl;
  // Not all servers list their models, so those keep the text box.
  const [models, setModels] = useState<string[]>();

  useEffect(() => {
    setModels(undefined);
    let current = true;
    const show = (list: string[]) => current && setModels(list);
    getTextModels().then(show, () => show([]));
    return () => {
      current = false;
    };
  }, [saved]);

  // A provider that doesn't answer keeps the text box.
  const [imageModels, setImageModels] = useState<string[]>();

  useEffect(() => {
    setImageModels(undefined);
    if (draft.imageProvider === "local") return;
    let current = true;
    const show = (list: string[]) => current && setImageModels(list);
    getImageModels(draft.imageProvider).then(show, () => show([]));
    return () => {
      current = false;
    };
  }, [draft.imageProvider, saved]);

  const [hosts, setHosts] = useState<TextHost[]>([]);
  const hostsListed = textChoice === "openrouter" && addressSaved && !!models?.includes(draft.textModel);

  useEffect(() => {
    setHosts([]);
    if (!hostsListed) return;
    let current = true;
    getTextHosts(draft.textModel).then(
      (list) => current && setHosts(list),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [hostsListed, draft.textModel]);

  // Hosts differ by model, so the old one may not offer a new one.
  const chooseModel = (textModel: string) => set({ textModel, textHost: textModel === draft.textModel ? draft.textHost : "" });

  // A server or provider switched to brings back its own settings, and one never used starts with no model, as each names them its own way.
  const switchText = (provider: keyof typeof TEXT_PROVIDERS | "local") => {
    // Local brings back the last local server used, if any.
    const local = Object.keys(saved.textProfiles).findLast((at) => !Object.values(TEXT_PROVIDERS).includes(at)) ?? "";
    const textBaseUrl = provider === "local" ? local : TEXT_PROVIDERS[provider];
    // A key typed for the old provider must never be saved for the new one.
    setTextKey("");
    // A reviewer on the Narrator's provider names its model the old provider's way, so it is chosen again.
    set({
      textBaseUrl,
      textCommand: [],
      ...(saved.textProfiles[textBaseUrl] ?? { textModel: "", textHost: "", textFlex: false }),
      ...(draft.reviewSameProvider && { reviewModel: "", reviewHost: "" }),
    });
  };
  const needsKey = saved.hasTextApiKey && draft.textBaseUrl !== saved.textBaseUrl && !saved.textKeysFor.includes(draft.textBaseUrl) && !textKey.trim();
  const keyHint = (stored: boolean) => (stored ? "Saved. Type a new key to replace it." : "None saved");

  const { busy, submit, feedback } = useSubmit(async () => {
    const {
      hasTextApiKey,
      hasImageApiKey,
      hasReviewApiKey,
      textKeysFor,
      imageKeysFor,
      textProfiles,
      imageProfiles,
      workflowProblem,
      commandHere,
      tipsSeen,
      ...change
    } = draft;
    // Only what changed here, so a setting changed elsewhere since this screen opened, such as Choices in play, isn't put back.
    const changed = Object.fromEntries(
      Object.entries(change).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof typeof saved])),
    );
    const next = await saveSettings({
      ...changed,
      ...(textKey.trim() && { textApiKey: textKey.trim() }),
      // Likewise hidden unless the reviewer has its own provider.
      ...(draft.reviewOtherModel && !draft.reviewSameProvider && reviewKey.trim() && { reviewApiKey: reviewKey.trim() }),
      // Its field is hidden for Local, and a key the player can't see must not be stored.
      ...(draft.imageProvider !== "local" && imageKey.trim() && { imageApiKey: imageKey.trim() }),
    });
    setSaved(next);
    setDraft(next);
    setTextKey("");
    setImageKey("");
    setReviewKey("");
    applyLook(next);
    // Most local servers need no key, so only an online provider is asked for one.
    const online = Object.values(TEXT_PROVIDERS).includes(next.textBaseUrl);
    return online && saved.hasTextApiKey && !next.hasTextApiKey ? "Saved. This server has no text API key yet, so enter one for it." : "Saved.";
  });

  return frame(
    <form
      id="settings-form"
      className="fields settings"
      hidden={OUTSIDE_FORM.includes(section)}
      onSubmit={submit}
      // A required box in a hidden section stops Save with nothing to show for it, so go there. In time for the browser to point at the box.
      onInvalidCapture={(event) => {
        const box = (event.target as HTMLElement).closest<HTMLElement>("[data-section]");
        if (box) flushSync(() => onSection(box.dataset.section!));
      }}
    >
      <div data-section="Text" className="fields" hidden={section !== "Text"}>
        <h2>Text</h2>
        {command.line !== undefined && !saved.commandHere ? (
          <LockedCommand line={command.line} />
        ) : (
          <>
            <Picker
              label="Text provider"
              value={command.line !== undefined ? "command" : textChoice}
              choices={narratorChoices(saved)}
              onChange={(provider) => {
                command.pick(provider);
                // A server switched to turns the command off.
                if (provider !== "command") switchText(provider);
              }}
            />
            {command.line !== undefined ? (
              <CommandField line={command.line} onLine={command.type} />
            ) : (
              <>
                {local && (
                  <label>
                    Server address
                    <input
                      type="url"
                      required
                      placeholder="http://localhost:1234/v1"
                      value={draft.textBaseUrl}
                      onChange={(e) => set({ textBaseUrl: e.target.value })}
                    />
                  </label>
                )}
                {/* Right under the provider, as the key is what lets its models be listed. */}
                <label>
                  {local ? "Text API key (most local servers need none)" : "Text API key"}
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={keyHint(saved.textKeysFor.includes(draft.textBaseUrl))}
                    value={textKey}
                    onChange={(e) => setTextKey(e.target.value)}
                  />
                </label>
                {needsKey && (
                  <p className="notice">
                    A key only goes to the server it was entered for, so this server needs its own. Enter it above. The old server's key is kept for when you
                    switch back.
                  </p>
                )}
                <ModelField
                  key={draft.textBaseUrl}
                  label="Text model"
                  value={draft.textModel}
                  list={addressSaved ? models : undefined}
                  onChange={chooseModel}
                />
                <p className="muted">
                  <a href="#/guide/models">How the AIs compare</a> shows how well each writes and what a Turn costs.
                </p>
                {local && !addressSaved && <p className="muted">Save the address to choose from this server's models.</p>}
                {textChoice === "google" && (
                  <p className="muted">
                    {!addressSaved && "Save your key to choose from Google's models. "}
                    Its free key needs only a Google account, but on the free tier Google may use what you send, your story among it, to improve its products.
                  </p>
                )}
                {addressSaved && models?.length === 0 && <p className="muted">No models listed. Make sure the server is running, or type the model's name.</p>}
                <Picker
                  label="Thinking"
                  value={draft.textThinking}
                  choices={[
                    { value: "off", label: "Off" },
                    { value: "default", label: "The model's own" },
                    { value: "low", label: "Low" },
                    { value: "medium", label: "Medium" },
                    { value: "high", label: "High" },
                  ]}
                  onChange={(textThinking) => set({ textThinking })}
                />
                <p className="muted">
                  How long a model that thinks before it writes may think. We recommend Off or Low. Higher thinking takes longer and can cost more, and the
                  models we tried told no better a story for it, but yours may differ. The Scribe and State Upkeep still think, at Low when this is Off, as they
                  keep the record worse without it. A model that doesn't take it is sent nothing. On High, some models think past Longest thinking, and the
                  reply is then stopped and asked again, which can fail every try. Use Medium, or raise Longest thinking.
                  {local && " Many local models only turn thinking on or off, so for them Low, Medium and High are all on."}
                </p>
                {textChoice === "openrouter" && (
                  <>
                    <Picker
                      label="Provider"
                      value={draft.textHost}
                      choices={[
                        { value: "", label: "Any, using the routing below" },
                        // A saved one stays as it is while its model's hosts load, or if they no longer include it.
                        ...(draft.textHost && !hosts.some(({ slug }) => slug === draft.textHost) ? [{ value: draft.textHost, label: draft.textHost }] : []),
                        ...hosts.map(({ slug, name }) => ({ value: slug, label: name })),
                      ]}
                      onChange={(textHost) => set({ textHost })}
                    />
                    {draft.textHost ? (
                      <label className="toggle">
                        <input type="checkbox" checked={draft.textHostFallback} onChange={(e) => set({ textHostFallback: e.target.checked })} />
                        If this provider is down, let OpenRouter use another
                      </label>
                    ) : (
                      <Picker
                        label="Routing"
                        value={draft.textRouting}
                        choices={[
                          { value: "default", label: "Balanced, OpenRouter's choice" },
                          { value: "price", label: "Cheapest" },
                          { value: "throughput", label: "Fastest writing" },
                          { value: "latency", label: "Quickest to start" },
                        ]}
                        onChange={(textRouting) => set({ textRouting })}
                      />
                    )}
                    <p className="muted">Staying on one provider keeps its prompt cache, which can cut the cost of a Turn.</p>
                  </>
                )}
                {sellsFlex(textChoice) && <FlexToggle label="Use flex prices" checked={draft.textFlex} onChange={(textFlex) => set({ textFlex })} />}
              </>
            )}
          </>
        )}
        <label>
          Extra Narrator Instructions
          <textarea rows={5} value={draft.modelInstructions} onChange={(e) => set({ modelInstructions: e.target.value })} />
        </label>
        <p className="muted">Your own guidance to the Narrator, for every Save.</p>
        <ReviewSettings draft={draft} saved={saved} set={set} narratorModels={models} reviewKey={reviewKey} setReviewKey={setReviewKey} />
        <label>
          Longest reply, in tokens
          <input
            type="number"
            required
            min={1000}
            max={200000}
            step={1000}
            value={draft.textMaxTokens}
            onChange={(e) => set({ textMaxTokens: e.target.valueAsNumber })}
          />
        </label>
        <label>
          Longest reply, in minutes
          <input type="number" required min={1} max={60} value={draft.textReplyMinutes} onChange={(e) => set({ textReplyMinutes: e.target.valueAsNumber })} />
        </label>
        <p className="muted">
          A reply that runs past either limit is stopped and nothing is saved, so a stuck model can't run up your bill. Reasoning counts toward the tokens, and
          the minutes start once the reply begins.
        </p>
        <label>
          Longest thinking, in tokens
          <input
            type="number"
            required
            min={1000}
            max={200000}
            step={1000}
            value={draft.textThinkingTokens}
            onChange={(e) => set({ textThinkingTokens: e.target.valueAsNumber })}
          />
        </label>
        <label>
          Longest thinking for a picture's prompt, in tokens
          <input
            type="number"
            required
            min={1000}
            max={200000}
            step={1000}
            value={draft.pictureThinkingTokens}
            onChange={(e) => set({ pictureThinkingTokens: e.target.valueAsNumber })}
          />
        </label>
        <p className="muted">A model that thinks past this is stopped and asked again, so one stuck thinking doesn't take minutes and write nothing.</p>
        <label>
          Recent Messages sent to the Narrator
          <input
            type="number"
            required
            min={40}
            max={400}
            step={10}
            value={draft.textRecentMessages}
            onChange={(e) => set({ textRecentMessages: e.target.valueAsNumber })}
          />
        </label>
        <p className="muted">
          Sent in full on every Turn. Older Messages reach the Narrator as Old Memories. More remembers detail better but makes each Turn cost more, and fewer
          saves money; 40 is the lowest. A lower number catches up one Old Memory a Turn.
        </p>
        <label>
          Longest Question answer, in words
          <input
            type="number"
            required
            min={80}
            max={1000}
            step={10}
            value={draft.answerRejectWords}
            onChange={(e) => set({ answerRejectWords: e.target.valueAsNumber })}
          />
        </label>
        <p className="muted">
          The Narrator is asked for about 60 words and at most 80. An answer over this limit is thrown out and asked for again, up to three tries.
        </p>
        <TestBox
          title="Test text"
          hint="Sends this prompt to your saved model, with the saved Extra Narrator Instructions above. A paid provider may charge for each test."
          working="Asking…"
          run={askTextTest}
        >
          {(result) => <TextResult {...result} />}
        </TestBox>
      </div>

      <div data-section="Images" className="fields" hidden={section !== "Images"}>
        <h2>Images</h2>
        <label className="toggle">
          <input type="checkbox" checked={draft.imagesEnabled} onChange={(e) => set({ imagesEnabled: e.target.checked })} />
          Create new images
        </label>
        <p className="muted">Images you already have stay on show either way.</p>
        <label className="toggle">
          <input type="checkbox" checked={draft.openNewImages} onChange={(e) => set({ openNewImages: e.target.checked })} />
          Open new pictures in the story
        </label>
        <p className="muted">
          Pictures that arrive while you play open by themselves, and the latest scene when you come back to a story. The rest start folded.
        </p>
        <label className="toggle">
          <input type="checkbox" checked={draft.drawScenes} onChange={(e) => set({ drawScenes: e.target.checked })} />
          Draw scene pictures
        </label>
        <p className="muted">A picture of the scene as the story moves. Off, only the pictures you ask for and portraits are drawn.</p>
        <label>
          Most people in a picture
          <input
            type="number"
            required
            min={SCENE_PEOPLE.least}
            max={SCENE_PEOPLE.most}
            step={1}
            value={draft.scenePeople}
            onChange={(e) => set({ scenePeople: e.target.valueAsNumber })}
          />
        </label>
        <p className="muted">
          For scene pictures and the ones you ask for, unless your request names more. Anyone else is left out of view. Image models often merge or leave out
          people in a crowded picture, so more than two goes wrong more often.
        </p>
        <label className="toggle">
          <input type="checkbox" checked={draft.updatePortraits} onChange={(e) => set({ updatePortraits: e.target.checked })} />
          Update portraits as the story goes
        </label>
        <p className="muted">
          When the story changes how someone looks in a way that lasts, or what your character wears, their portrait is drawn again, keeping their face. Each
          one is a new picture, which may cost money, and it replaces a portrait you uploaded.
        </p>
        <label>
          Extra Image Instructions
          <textarea
            rows={4}
            placeholder="Keep faces in soft light; favour wide shots."
            value={draft.imageInstructions}
            onChange={(e) => set({ imageInstructions: e.target.value })}
          />
        </label>
        <p className="muted">Your own guidance for every picture's prompt, for every Save. Extra Narrator Instructions don't reach pictures.</p>
        <Picker
          label="Image provider"
          value={draft.imageProvider}
          choices={imageChoices(saved, [
            { value: "openrouter", label: "OpenRouter" },
            { value: "wiro", label: "Wiro" },
            { value: "google", label: "Google AI Studio" },
            { value: "nanogpt", label: "NanoGPT" },
            { value: "local", label: "Local (ComfyUI)" },
          ] as const)}
          onChange={(imageProvider) => {
            setImageKey("");
            set({ imageProvider, ...(saved.imageProfiles[imageProvider] ?? { imageModel: "" }) });
          }}
        />
        {draft.imageProvider !== "local" && (
          <label>
            Image API key
            <input
              type="password"
              autoComplete="new-password"
              placeholder={keyHint(saved.imageKeysFor.includes(draft.imageProvider))}
              value={imageKey}
              onChange={(e) => setImageKey(e.target.value)}
            />
          </label>
        )}
        <Picker
          label="Resolution"
          value={draft.imageResolution}
          choices={RESOLUTIONS.map(([value, label]) => ({ value, label }))}
          onChange={(imageResolution) => set({ imageResolution })}
        />
        {draft.imageProvider !== "local" ? (
          <>
            <p className="muted">
              {{ openrouter: "OpenRouter", wiro: "Wiro", google: "Google", nanogpt: "NanoGPT" }[draft.imageProvider]} uses the nearest size your model offers,
              so the image may not match exactly. Larger sizes can cost more, and some models have no size choice, so this changes nothing for them.
              {draft.imageProvider === "wiro" && " Set your Wiro project to API key only, not signatures."}
              {draft.imageProvider === "google" &&
                " Pictures aren't on Google's free tier, so its key needs billing turned on. Save your key to choose a model."}
            </p>
            <ModelField
              key={draft.imageProvider}
              label="Image model"
              value={draft.imageModel}
              list={imageModels}
              onChange={(imageModel) => set({ imageModel })}
            />
          </>
        ) : (
          <ComfySettings draft={draft} saved={saved} set={set} />
        )}
      </div>

      <div data-section="Reading" className="fields" hidden={section !== "Reading"}>
        <h2>Reading</h2>
        <ReadingSamples value={draft} onChange={set} />
        <label className="toggle">
          <input type="checkbox" checked={draft.showChecks} onChange={(e) => set({ showChecks: e.target.checked })} />
          Show Checks
        </label>
        <p className="muted">
          A line under a reply where the Narrator rolled to decide how something went, with how hard it was, the roll and the result. Off, the dice stay hidden.
        </p>
        <label className="toggle">
          <input type="checkbox" checked={draft.showChoices} onChange={(e) => set({ showChoices: e.target.checked })} />
          Show Choices
        </label>
        <p className="muted">
          Three things your PC might do, over the text box after each reply, with the box under them for your own words. Off, you type every move. The Choices
          button by the text box turns them on and off too.
        </p>
      </div>

      <div data-section="Advanced" className="fields usage" hidden={section !== "Advanced"}>
        <h2>Advanced</h2>
        <Picker
          label="Log Level"
          value={draft.logLevel ?? ""}
          choices={[
            { value: "", label: `Default (${LOG_LEVELS.find(([value]) => value === draft.defaultLogLevel)?.[1]})` },
            ...LOG_LEVELS.map(([value, label]) => ({ value, label })),
          ]}
          onChange={(level) => set({ logLevel: level || null })}
        />
        <p className="muted">
          How much the app writes to its Server Log, from Error, only what failed, to Verbose, every step. It changes as soon as you save, and the log never
          holds story text unless Story in log is on.
        </p>
        <label className="toggle">
          <input type="checkbox" checked={draft.storyInLog} onChange={(e) => set({ storyInLog: e.target.checked })} />
          Story in log
        </label>
        <p className="muted">
          Also writes everything sent to the AI and every reply, picture prompts too, story text included, to the Server Log. Only needed for advanced
          debugging, so leave it off otherwise.
        </p>
        {saved.hostedOnly && <SaveLog />}
        {section === "Advanced" && <NarratorTable />}
      </div>
    </form>,
    !OUTSIDE_FORM.includes(section) && (
      <>
        {feedback}
        <div className="row">
          <button type="submit" form="settings-form" className="action" aria-disabled={busy}>
            Save settings
          </button>
        </div>
      </>
    ),
  );
}

export function SettingsScreen({ id }: { id?: string }) {
  const [settings, setSettings] = useState<Settings>();
  const [loadError, setLoadError] = useState("");
  const [section, setSection] = useState(SECTIONS[0]!);

  useEffect(() => {
    getSettings().then(setSettings, (failure: Error) => setLoadError(failure.message));
  }, []);

  const frame = (content: ReactNode, foot?: ReactNode) => (
    <Sheet
      view={section}
      foot={foot}
      tabs={id ? <BookTabs id={id} current="Settings" /> : <MenuRibbon />}
      rail={
        <>
          <h1 className="big">Settings</h1>
          <nav aria-label="Settings sections">
            {[...(id ? [THIS_STORY] : []), ...SECTIONS.filter((name) => name !== "Advanced"), USAGE, UPDATES, "Advanced"].map((name) => (
              <button key={name} type="button" aria-current={name === section || undefined} onClick={() => setSection(name)}>
                {name}
              </button>
            ))}
            {/* A screen of its own, not a section, so it leaves Settings. */}
            <button type="button" onClick={() => (location.hash = "#/setup")}>
              Guided setup
            </button>
          </nav>
          {!id && <p className="muted so-far">Open a story to change its Art Style.</p>}
        </>
      }
    >
      {loadError && (
        <p role="alert" className="error">
          {loadError}
        </p>
      )}
      {/* Stays mounted, so an unsaved edit survives a look at another section. */}
      {id && (
        <div hidden={section !== THIS_STORY}>
          <ArtStyle key={id} id={id} />
        </div>
      )}
      {section === USAGE && <UsageSection />}
      {section === UPDATES && <UpdatesSection />}
      {content}
    </Sheet>
  );

  return settings ? <InstallSettings initial={settings} section={section} onSection={setSection} frame={frame} /> : frame(null);
}
