import { useWakeLock } from "./phone";
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArtStylePicker, artStyleText, OWN_ART_STYLE } from "./art-style-picker";
import { roman } from "./chat-style";
import {
  beginStory,
  type Character,
  drawOnForm,
  type EnhanceField,
  enhance,
  generateWorld,
  getSettings,
  type HeldPicture,
  pickForMe,
  quickStart,
  regenerateWorld,
  resumeBuild,
  reviewWorldAgain,
  setupProblem,
  Unreachable,
  uploadHeldImage,
  WorldUnreviewed,
} from "./api";
import { toneLabel, toneText } from "../tones";
import { DecideIcon, EditIcon } from "./icons";
import { ConfirmDialog, MenuRibbon, Sheet } from "./menu";
import {
  blank,
  builtFromOf,
  characterLabel,
  choicesOf,
  type Draft,
  draftFromIdea,
  forgetBuilding,
  hasBlanks,
  isFilledIn,
  keepBuilding,
  keptBuilding,
  newRef,
  notesOf,
  npcPicture,
  redrew,
  STEPS,
  STORAGE_KEY,
  stored,
  themeForNarrator as themeToSend,
  themeOf,
} from "./wizard-draft";
import { QuickStartBox, WorldForm } from "./wizard-form";
import { Heading, LeaveWorld, PickForMe, Working } from "./wizard-frame";
import { type Naming, PictureSection } from "./wizard-pictures";
import { WorldParts } from "./wizard-world";
import { NudgeButton, TEXT_NUDGE } from "./zoom";

// A marker, told in words when shown, as a build picked up after a reload starts before Settings say whether pictures are on.
const BUILDING = "building";
const buildingText = (picturesOn: boolean | undefined) =>
  `The Narrator is building the world.${picturesOn === false ? "" : " Missing pictures are drawn as well."} This can take a few minutes.`;

/** Steps live in the hash like screens, so the browser's back button walks them. `step` is the part after `#/new/`: none, "art" or "overview". */
// Begin makes the Save and lets go of the world at once, so a Cancel would leave a story the player never reached.
const OPENING = "Opening the book…";
const REVIEWING = "The Scribe is reviewing the world.";
const FILLING = "The Narrator is writing the boxes you left blank…";

export function NewStory({ step }: { step?: string }) {
  const [draft, setDraft] = useState(stored);
  const [busy, setBusy] = useState("");
  useWakeLock(!!busy);
  const [error, setError] = useState("");
  const [setupNotice, setSetupNotice] = useState<string>();
  const [imagesReady, setImagesReady] = useState<boolean>();
  /** False with pictures off in Settings, when there's no Art step: nothing would be drawn in it. */
  const [picturesOn, setPicturesOn] = useState<boolean>();
  /** True while a picture is being asked for, so that a second press can't ask for it again. */
  const [asking, setAsking] = useState(false);
  /** Where the player asked to go back to from the world, while they confirm it. */
  const [leaving, setLeaving] = useState<string>();
  const [picking, setPicking] = useState(false);
  /** Quick Start waits for the player's yes, as it replaces what they wrote on the form. */
  const [replacing, setReplacing] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  /** How many boxes of the written world are open, as Begin would lose what is typed in them. */
  const [editing, setEditing] = useState(0);
  /** What each box held before Enhance, as replacing a box's value leaves nothing for the browser's own undo. */
  // Keyed by field, and by row as well for an Important Character's.
  const [enhanced, setEnhanced] = useState<Record<string, { was: string; now: string }>>({});
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const running = useRef<AbortController>(undefined);
  /** Where the form was scrolled to before Enhance or Pick for me, to come back to. */
  const scrolledTo = useRef<(readonly [Element, number])[]>(undefined);

  const { world, id: worldId } = draft;
  const page = step === "overview" && world ? "overview" : step === "art" && picturesOn !== false ? "art" : "form";
  const steps = STEPS.filter(({ hash }) => picturesOn !== false || hash !== "/new/art");

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {}
  }, [draft]);
  // Otherwise a world finishing later would pull the player back here from wherever they went.
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => setError(""), [step]);
  // However the player came back, the world no longer matches what they may now change.
  useEffect(() => {
    if (page !== "overview" && world) set({ world: undefined });
  }, [page]);
  useEffect(() => {
    getSettings().then(
      (settings) => {
        setSetupNotice(setupProblem(settings));
        setImagesReady(settings.imagesReady);
        setPicturesOn(settings.imagesEnabled);
      },
      () => {},
    );
  }, []);

  const theme = themeOf(draft);
  const themeForNarrator = themeToSend(draft);
  const artStyle = artStyleText(draft.artStyle, draft.ownArtStyle);

  /** A failure changes nothing here, so everything the player wrote stays on the page to retry. */
  async function run(waiting: string, work: (signal: AbortSignal) => Promise<void>) {
    if (busy) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(waiting);
    setError("");
    try {
      await work(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    }
    setBusy("");
  }

  /** For work that leaves the player on the same form: the Working screen replaces it, which loses where they had scrolled to. */
  function inPlace(work: () => Promise<void>) {
    // The book's page scrolls, or on a phone the whole window may.
    const scrollers = [document.querySelector(".sheet-scroll"), document.scrollingElement].filter((element) => element !== null);
    scrolledTo.current = scrollers.map((element) => [element, element.scrollTop] as const);
    return work();
  }
  // Once the form is back on the page, before it's painted.
  useLayoutEffect(() => {
    if (busy || !scrolledTo.current) return;
    for (const [element, top] of scrolledTo.current) element.scrollTop = top;
    scrolledTo.current = undefined;
  }, [busy]);

  const worldChoices = choicesOf(draft);
  const notes = notesOf(draft);
  const builtFrom = builtFromOf(draft);

  /** The form with its blank boxes written by the Narrator, in one call. */
  async function withBlanksWritten(form: Draft, signal: AbortSignal): Promise<Draft> {
    if (!hasBlanks(form)) return form;
    const { title, worldBrief, startingHook, pc } = form;
    const characters = form.characters
      .map(({ name, description }) => ({ name, description }))
      .filter((each) => Object.values(each).some((text) => text.trim()));
    const boxes = { title, worldBrief, basedOn: form.basedOn.trim(), ...(form.hookOn && { startingHook }), pc, characters };
    const picked = Object.entries(await pickForMe(themeToSend(form), boxes, signal));
    const isPc = ([field]: [string, unknown]) => field in blank.pc;
    return { ...form, ...Object.fromEntries(picked.filter((box) => !isPc(box))), pc: { ...pc, ...Object.fromEntries(picked.filter(isPc)) } };
  }

  const fillForm = () => inPlace(() => run("The Narrator is thinking…", async (signal) => showWritten(await withBlanksWritten(draft, signal))));

  /** Only the boxes, as a picture may have come for the form meanwhile. */
  const showWritten = ({ title, worldBrief, startingHook, pc, characters }: Draft) => set({ title, worldBrief, startingHook, pc, characters });

  /** The form as a world can be built from it: its blanks written, and each Important Character named. Kept on the page as it goes, so a failure after it costs nothing. */
  async function ready(signal: AbortSignal) {
    let form = await withBlanksWritten(draft, signal);
    // An empty row is one the player added and never used.
    form = { ...form, characters: form.characters.filter(({ name, description }) => name.trim() || description.trim()) };
    showWritten(form);
    for (const character of form.characters.filter(({ name }) => !name.trim())) {
      const name = await enhance("characterName", "", { ...choicesOf(form), pc: form.pc, character }, signal);
      form = { ...form, characters: form.characters.map((each) => (each === character ? { ...character, name } : each)) };
      showWritten(form);
    }
    return form;
  }
  const formReady = !hasBlanks(draft) && draft.characters.every(({ name }) => name.trim());

  /** The kind of story is all a world can't be written without, and only the player's own may be blank. */
  const formProblem = () => (theme ? "" : "Say what your theme is, or pick one.");

  function next() {
    const problem = formProblem();
    if (problem) return setError(problem);
    if (picturesOn === false) return generate();
    if (formReady) location.hash = "/new/art";
    else
      run(FILLING, async (signal) => {
        await ready(signal);
        location.hash = "/new/art";
      });
  }

  /** Quick Start: the form written from the player's one line and what they picked above it, then its world. */
  function startQuickly() {
    run(BUILDING, async (signal) => {
      const form = draftFromIdea(
        draft,
        await quickStart({ idea: draft.idea, theme: themeForNarrator, tone: worldChoices.tone, basedOn: worldChoices.basedOn }, signal),
      );
      setDraft(form);
      await buildFrom(form, signal);
    });
  }
  function askQuickStart() {
    const problem = formProblem();
    if (problem) return setError(problem);
    if (!draft.idea.trim()) return setError("Say what story you want to play first. A few words will do.");
    if (isFilledIn(draft)) return setReplacing(true);
    startQuickly();
  }

  function generate() {
    const problem = formProblem() || (artStyle.trim() ? "" : "Describe your art style, or pick one.");
    if (problem) return setError(problem);
    return run(BUILDING, async (signal) => buildFrom(await ready(signal), signal));
  }

  /** The world of a form with nothing left blank. */
  function buildFrom(form: Draft, signal: AbortSignal) {
    const characters = choicesOf(form).characters.map(({ name, description, ref, onCover }) => ({
      name: name.trim(),
      description: description.trim(),
      ref,
      onCover,
    }));
    const { inventory, ...pc } = form.pc;
    const artStyle = artStyleText(form.artStyle, form.ownArtStyle);
    const world = { ...choicesOf(form), ...notesOf(form), characters, artStyle, id: form.id, pc, inventory };
    return keptBuild(form, signal, (id) => generateWorld(world, id, signal));
  }

  /** The tab keeps the build until it ends, so a reload picks that one up rather than paying for another. */
  async function keptBuild(form: Draft, signal: AbortSignal, work: (id: string) => Promise<{ overview: string }>, id = newRef(24)) {
    // Every picture the world draws if it's missing, so the form looks for each once the world is written.
    const allPictures = ["portrait", ...form.characters.map(npcPicture), "cover"];
    keepBuilding(form.id, id);
    try {
      const { overview } = await work(id);
      setDraft((current) => ({ ...current, world: { overview }, unreviewed: "", drawn: redrew(current.drawn, ...allPictures) }));
      location.hash = "/new/overview";
    } catch (failure) {
      // It may still be going, and the player is told to reload.
      if (failure instanceof Unreachable) return setError(failure.message);
      forgetBuilding();
      // A cancel leaves the held world as it was. Any other failure, a world no longer held among them, leaves nothing to review.
      if (!signal.aborted) set({ unreviewed: failure instanceof WorldUnreviewed ? builtFromOf(form) : "" });
      throw failure;
    }
    forgetBuilding();
  }
  const build = (waiting: string, work: (id: string, signal: AbortSignal) => Promise<{ overview: string }>, id?: string) =>
    run(waiting, (signal) => keptBuild(draft, signal, (build) => work(build, signal), id));

  // Once, as the page opens.
  useEffect(() => {
    const kept = keptBuilding(worldId);
    if (kept) build(BUILDING, (id, signal) => resumeBuild(worldId, id, signal), kept);
  }, []);

  /** A first picture, or a Redo or upload in place of one. */
  async function hold(picture: HeldPicture, send: () => Promise<unknown>) {
    setAsking(true);
    setError("");
    try {
      await send();
      setDraft((current) => ({ ...current, drawn: redrew(current.drawn, picture) }));
    } catch (failure) {
      setError((failure as Error).message);
    }
    setAsking(false);
  }

  /** `nudge` is kept for the picture, so its next Draw or Redo asks for the same. */
  const drawFirst = (picture: HeldPicture, ask: Parameters<typeof drawOnForm>[0], nudge = draft.nudges[picture] ?? "") => {
    setDraft((current) => ({ ...current, nudges: { ...current.nudges, [picture]: nudge } }));
    return hold(picture, () => drawOnForm({ ...ask, id: worldId, nudge }));
  };

  const uploadOwn = (picture: HeldPicture, file: File) => hold(picture, () => uploadHeldImage(worldId, picture, file));

  const feedback = (
    <>
      {setupNotice && (
        <p className="notice">
          {setupNotice} The Narrator can't write the world until then. <a href="#/settings">Open Settings</a>
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {page === "overview" && editing > 0 && <p className="muted">Save or cancel your open edit before you begin.</p>}
      {draft.unreviewed === builtFrom && !busy && (
        <p className="notice">
          The world is written and waits only for the Scribe's review.{page === "overview" ? " Begin keeps the world shown here." : ""}{" "}
          <button type="button" className="quiet" onClick={() => build(REVIEWING, (id, signal) => reviewWorldAgain(worldId, id, signal))}>
            Review again
          </button>{" "}
          <a href="#/settings">Open Settings</a>
        </p>
      )}
    </>
  );

  const frame = (here: number, content: ReactNode, back: ReactNode, foot: ReactNode) => (
    <Sheet
      view={here}
      lockRail={!!busy}
      // The first step's way back to the main menu, as the ribbon the other screens outside a story have.
      tabs={here === 0 && !busy && <MenuRibbon />}
      rail={
        <nav aria-label="Steps" className="wizard-steps">
          {steps.map(({ name, hash }, index) => {
            const label = `${roman(index + 1)}. ${name}`;
            const at = steps.findIndex((each) => each.hash === STEPS[here]!.hash);
            if (index === at)
              return (
                <a key={name} href={`#${hash}`} aria-current="step">
                  {label}
                </a>
              );
            // Only back, as a later step needs the earlier ones done. Leaving the world asks first, as it discards it.
            if (index > at) return <span key={name}>{label}</span>;
            return page === "overview" ? (
              <button key={name} type="button" aria-haspopup="dialog" onClick={() => setLeaving(hash)}>
                {label}
              </button>
            ) : (
              <a key={name} href={`#${hash}`}>
                {label}
              </a>
            );
          })}
        </nav>
      }
      foot={
        !busy && (
          <>
            {feedback}
            <div className="row">
              {/* The only way out, with no index beside the page. */}
              {back}
              {foot}
            </div>
          </>
        )
      }
    >
      {busy ? (
        <Working message={busy === BUILDING ? buildingText(picturesOn) : busy} onCancel={busy === OPENING ? undefined : () => running.current?.abort()} />
      ) : (
        content
      )}
      {leaving && <LeaveWorld to={leaving} picturesOn={picturesOn} onClose={() => setLeaving(undefined)} />}
      {picking && <PickForMe onPick={fillForm} onClose={() => setPicking(false)} />}
      {replacing && (
        <ConfirmDialog title="Replace what's on this page?" confirm="Quick Start" onConfirm={startQuickly} onClose={() => setReplacing(false)}>
          <p>Quick Start writes every box below it again from your one line, so what's in them now is gone, with any pictures drawn from it.</p>
        </ConfirmDialog>
      )}
    </Sheet>
  );

  const backTo = (hash: string, label = "Back") => (
    <a className="quiet leave" href={`#${hash}`}>
      {label}
    </a>
  );

  const setCharacter = (index: number, change: Partial<Character>) =>
    setDraft((current) => ({ ...current, characters: current.characters.map((character, at) => (at === index ? { ...character, ...change } : character)) }));

  const enhanceTools = (field: EnhanceField, label: string, value: string, write: (text: string) => void, row?: { key: string; character: Character }) => {
    const key = row?.key ?? field;
    const before = enhanced[key];
    const action = value.trim() ? "Enhance" : "Write";
    // With a nudge, the Narrator changes what the player asked and keeps the rest.
    const improve = (nudge = "") =>
      inPlace(() =>
        run("The Narrator is thinking…", async (signal) => {
          const now = await enhance(field, value, { ...worldChoices, pc: draft.pc, ...(row && { character: row.character }) }, signal, nudge);
          // Enhancing the Narrator's own words again keeps the player's, so Undo still goes back to what they wrote.
          setEnhanced((current) => ({ ...current, [key]: { was: current[key]?.now === value ? current[key].was : value, now } }));
          write(now);
        }),
      );
    return (
      <div className="row">
        {before?.now === value && (
          <button type="button" className="quiet" aria-label={`Undo Enhance: ${label}`} onClick={() => write(before.was)}>
            Undo
          </button>
        )}
        <button type="button" className="icon" title={action} aria-label={`${action}: ${label}`} disabled={!!busy} onClick={() => improve()}>
          {DecideIcon}
        </button>
        {value.trim() && <NudgeButton label={`Nudge: ${label}`} disabled={!!busy} words={TEXT_NUDGE} onNudge={improve} />}
      </div>
    );
  };

  const { title, worldBrief } = draft;
  const physicalTraits = draft.pc.physicalTraits;

  /** Everyone the player put on the Cover, who each need a picture before it's drawn, as it draws them from those pictures. */
  const unpictured = [...(draft.pcOnCover ? ["portrait"] : []), ...draft.characters.filter(({ onCover }) => onCover).map(npcPicture)].filter(
    (picture) => draft.drawn[picture] === undefined,
  );

  /** `ask` is what the picture is drawn from. */
  const pictureSection = (
    picture: HeldPicture,
    legend: string,
    naming: Naming,
    missing: string,
    ask: Parameters<typeof drawOnForm>[0],
    onCover?: { on: boolean; set: (on: boolean) => void },
  ) => (
    <PictureSection
      key={picture}
      picture={picture}
      legend={legend}
      naming={naming}
      missing={missing}
      onCover={onCover}
      id={worldId}
      version={draft.drawn[picture]}
      nudge={draft.nudges[picture]}
      imagesReady={imagesReady}
      asking={asking}
      onDraw={(nudge) => drawFirst(picture, ask, nudge)}
      onUpload={(file) => uploadOwn(picture, file)}
      // The player may have gone on by the time a Redraw ends, so these go by what the draft holds then.
      onRedrawn={() => setDraft((current) => ({ ...current, drawn: redrew(current.drawn, picture) }))}
      onLost={() =>
        setDraft((current) => {
          const { [picture]: _, ...drawn } = current.drawn;
          return { ...current, drawn };
        })
      }
    />
  );

  const setting = { theme: themeForNarrator, worldBrief, artStyle };

  const pcPicture = pictureSection(
    "portrait",
    draft.pc.name.trim() || "Your Character",
    { name: "portrait", alt: "Your PC's portrait" },
    physicalTraits.trim() ? "" : "Say what your character looks like in step 1 to draw this.",
    { kind: "portrait", name: draft.pc.name, physicalTraits, inventory: draft.pc.inventory, ...setting },
    { on: draft.pcOnCover, set: (pcOnCover) => set({ pcOnCover }) },
  );

  const characterPictures = draft.characters.map((character, index) =>
    pictureSection(
      npcPicture(character),
      characterLabel(character, index),
      { name: "portrait", alt: `${characterLabel(character, index)}'s portrait` },
      character.description.trim() ? "" : "Describe them in step 1 to draw this.",
      { kind: "npc", ref: character.ref, name: character.name, pcName: draft.pc.name, description: character.description, ...setting },
      { on: !!character.onCover, set: (onCover) => setCharacter(index, { onCover }) },
    ),
  );

  const coverPicture = pictureSection(
    "cover",
    "Cover",
    { name: "Cover", alt: "The cover of your story" },
    !theme || !title.trim() || !worldBrief.trim()
      ? "Fill in the Title, theme and World Brief in step 1 to draw this."
      : unpictured.length > 0
        ? "Everyone on the Cover needs a picture first, as it draws them from those pictures. Draw or upload theirs, or take them off the Cover."
        : "",
    {
      kind: "cover",
      title,
      ...setting,
      pc: { name: draft.pc.name, physicalTraits },
      pcOnCover: draft.pcOnCover,
      characters: worldChoices.characters,
      inventory: draft.pc.inventory,
    },
  );

  if (page === "overview") {
    const regenerate = () =>
      build("The Narrator is rebuilding the world. This can take a few minutes.", (id, signal) =>
        regenerateWorld(worldId, { ...worldChoices, ...notes, artStyle }, id, signal),
      );
    const begin = () =>
      run(OPENING, async (signal) => {
        const { id } = await beginStory(worldId, artStyle, signal);
        // The story is made, so a browser that blocks storage must still open it.
        try {
          sessionStorage.removeItem(STORAGE_KEY);
        } catch {}
        location.hash = `/play/${id}`;
      });
    const edit = (to: string, label: string) => (
      <button type="button" className="icon" title="Edit" aria-label={label} aria-haspopup="dialog" onClick={() => setLeaving(to)}>
        {EditIcon}
      </button>
    );
    const shown = (term: string, text: string) =>
      text.trim() && (
        <>
          <dt>{term}</dt>
          <dd>{text}</dd>
        </>
      );
    return frame(
      2,
      <div className="fields wizard review">
        <div>
          <Heading
            step={steps.length}
            of={steps.length}
            title={draft.title}
            help={`What your PC would know. Begin the story in this world, or have the Narrator make another.${picturesOn === false ? "" : " Changing a picture keeps the world."}`}
            busy={!!busy}
          />
        </div>
        <div className="overview">
          <p>{world!.overview}</p>
        </div>
        <WorldParts id={worldId} editing={editing > 0} onEditing={(open) => setEditing((count) => count + (open ? 1 : -1))}>
          <section className="fields wizard">
            <div className="row">
              <h2>Your choices</h2>
              {edit("/new", "Edit your choices")}
            </div>
            <dl>
              {shown("Theme", theme)}
              {shown("Tone", toneLabel(toneText(draft.tone, draft.ownTone)))}
              {worldChoices.basedOn && shown("Set in", worldChoices.basedOn)}
              {shown("World Brief", draft.worldBrief)}
              {shown("Starting Hook", worldChoices.startingHook || "None. Your PC just starts in the world.")}
              {draft.ownPlots && shown("Hidden plots", "Starts with only what you wrote")}
              {shown("Your Character", draft.pc.name)}
              {shown("Background", draft.pc.background)}
              {shown("Looks", draft.pc.physicalTraits)}
              {shown("Wearing and carrying", draft.pc.inventory)}
              {draft.characters.map((character, index) => (
                <Fragment key={character.ref}>{shown(characterLabel(character, index), character.description || "No description.")}</Fragment>
              ))}
            </dl>
          </section>
          <section className="fields wizard" hidden={picturesOn === false}>
            <div className="row">
              <h2>Art</h2>
              {edit("/new/art", "Edit the art")}
            </div>
            <dl>{shown("Art Style", draft.artStyle === OWN_ART_STYLE ? draft.ownArtStyle : draft.artStyle)}</dl>
            <div className="drawn-pair">
              {coverPicture}
              {pcPicture}
              {characterPictures}
            </div>
          </section>
        </WorldParts>
      </div>,
      <button type="button" className="quiet leave" aria-haspopup="dialog" onClick={() => setLeaving(picturesOn === false ? "/new" : "/new/art")}>
        Back
      </button>,
      <>
        <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => setRebuilding(true)}>
          Regenerate
        </button>
        <button type="button" className="action" disabled={editing > 0} onClick={begin}>
          {error ? "Try again" : "Begin"}
        </button>
        {rebuilding && (
          <ConfirmDialog
            title="Regenerate this world?"
            confirm="Regenerate"
            onConfirm={() => {
              // Shut here too, as the foot goes while the Narrator works and the dialog's own close event goes with it.
              setRebuilding(false);
              regenerate();
            }}
            onClose={() => setRebuilding(false)}
          >
            <p>
              The Narrator builds the world again from your choices, which can take a few minutes. The world written now is gone for good, with any edits you
              made to it.
              {picturesOn !== false && " Your pictures stay."}
            </p>
          </ConfirmDialog>
        )}
      </>,
    );
  }

  if (page === "art") {
    return frame(
      1,
      <div className="fields wizard">
        <div>
          <Heading
            step={2}
            of={steps.length}
            title="Art"
            help="Pick how every picture in your story is drawn. You can draw the portraits and Cover now, or leave them for later."
            busy={!!busy}
          />
        </div>
        <div id="art-style" className="fields wizard">
          <ArtStylePicker
            name={draft.artStyle}
            own={draft.ownArtStyle}
            intro={
              <p className="muted">Every picture in your story is drawn in this style. You can change it during the story, and it affects new pictures only.</p>
            }
            onName={(artStyle) => set({ artStyle })}
            onOwn={(ownArtStyle) => set({ ownArtStyle })}
          />
        </div>
        <div>
          <h2>Pictures</h2>
          <p className="muted">
            A portrait of your character and each Important Character, and the Cover, which shows them. Draw or upload each now, or leave any and it's drawn
            when the world is written.
          </p>
        </div>
        <div className="drawn-pair">
          {pcPicture}
          {characterPictures}
        </div>
        <div className="drawn-pair">{coverPicture}</div>
      </div>,
      backTo("/new"),
      <button type="button" className="action" onClick={generate}>
        {error ? "Try again" : "Generate the world"}
      </button>,
    );
  }

  return frame(
    0,
    <WorldForm
      picturesOn={picturesOn}
      draft={draft}
      setDraft={setDraft}
      setCharacter={setCharacter}
      enhanceTools={enhanceTools}
      heading={
        <Heading
          step={1}
          of={steps.length}
          title="Your World and Characters"
          help="Pick the kind of story, then start from one line or set up as much as you like yourself."
          busy={!!busy}
        />
      }
      quickStart={<QuickStartBox idea={draft.idea} onIdea={(idea) => set({ idea })} onStart={askQuickStart} />}
    />,
    null,
    <>
      <button
        type="button"
        className="icon pick"
        title="Pick for me"
        aria-label="Pick for me"
        aria-haspopup="dialog"
        disabled={!theme || !hasBlanks(draft)}
        onClick={() => setPicking(true)}
      >
        {DecideIcon}
      </button>
      <button type="button" className="action" onClick={next}>
        {picturesOn === false ? (error ? "Try again" : "Generate the world") : "Next"}
      </button>
    </>,
  );
}
