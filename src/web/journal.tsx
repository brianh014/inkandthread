import { OWN_TONE, toneFor, toneLabel, toneText } from "../tones";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  editJournal,
  getImages,
  renameNpc,
  getJournal,
  getRequestedImages,
  getSave,
  type Journal as JournalContent,
  type RequestedImage,
  type OpenSave,
  type SceneImageInfo,
  statusWords,
  tellNarrator,
} from "./api";
import { ContinueRule, isContinue, readable } from "./chat-style";
import { EditIcon, Quilling, RenameIcon, RewriteIcon } from "./icons";
import { Book, BookTabs } from "./menu";
import { TonePicker } from "./tone-picker";
import { IMAGE_CHECK_MS, RequestedPicture, SceneImage } from "./story-pictures";
import { Person } from "./zoom";

const FIRST_SHOWN = 5;
const MORE_SHOWN = 10;

/** A list newest first, as the latest is what play needs. `items` come oldest first, and each `children` gives an `li` with its key. */
function NewestFirst<T>({ items, className, children }: { items: T[]; className?: string; children: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(FIRST_SHOWN);
  const newest = items.toReversed();
  return (
    <>
      <ul className={className}>{newest.slice(0, shown).map(children)}</ul>
      {newest.length > shown && (
        <button type="button" className="quiet show-more" onClick={() => setShown(shown + MORE_SHOWN)}>
          Show more ({newest.length - shown} older)
        </button>
      )}
    </>
  );
}

/** Long text cut to three lines, with "more" at the end of the third to show it all and "less" after the whole. "more" appears only when the text runs past them. */
function Clamped({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const shown = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const paragraph = shown.current;
    if (!paragraph || open) return;
    const measure = () => setCut(paragraph.scrollHeight > paragraph.clientHeight);
    measure();
    // A hidden page measures nothing, so this measures again once it shows.
    const resized = new ResizeObserver(measure);
    resized.observe(paragraph);
    return () => resized.disconnect();
  }, [text, open]);
  return (
    <div className="clamped">
      <p ref={shown} className={open ? undefined : "brief clamp-3"}>
        {text}
        {open && (
          <>
            {" "}
            <button type="button" className="more-inline" aria-expanded onClick={() => setOpen(false)}>
              less
            </button>
          </>
        )}
      </p>
      {cut && !open && (
        <button type="button" className="more-inline more-over" aria-expanded={false} onClick={() => setOpen(true)}>
          more
        </button>
      )}
    </div>
  );
}

type PhonePage = "journal" | "chapters";

/** On a phone the two pages stack into one long scroll, so this shows one at a time. Hidden on wider screens, which show both. */
function PagePick({ shown, onPick }: { shown: PhonePage; onPick: (page: PhonePage) => void }) {
  return (
    <div className="page-pick" data-shown={shown}>
      {(["journal", "chapters"] as const).map((page) => (
        <button type="button" key={page} className="quiet" aria-pressed={shown === page} onClick={() => onPick(page)}>
          {page === "journal" ? "Journal" : "Summary & Chapters"}
        </button>
      ))}
    </div>
  );
}

/** Tells a page that would lose half-written words while a box of them is open. */
export function useEditing(open: boolean, onEditing?: (open: boolean) => void) {
  useEffect(() => {
    if (!open || !onEditing) return;
    onEditing(true);
    return () => onEditing(false);
  }, [open]);
}

/** Text the player can change where it stands. A failure keeps what they typed, and the server's refusal during a Turn shows here. */
/** `opener` names the button, shown as its text unless an `icon` draws it. */
export function Editable(props: {
  label: string;
  text: string;
  opener?: string;
  icon?: ReactNode;
  onSave: (text: string) => Promise<unknown>;
  onRemove?: () => Promise<unknown>;
  onEditing?: (open: boolean) => void;
  children?: ReactNode;
}) {
  const { label, text, opener, icon, onSave, onRemove, onEditing, children } = props;
  const [draft, setDraft] = useState<string>();
  useEditing(draft !== undefined, onEditing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await change();
      setDraft(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (draft === undefined) {
    return (
      <div className="editable">
        {children}
        <button
          type="button"
          className={opener && !icon ? "quiet" : "icon"}
          aria-label={`${opener ?? "Edit"}: ${label}`}
          title={opener ?? "Edit"}
          onClick={() => setDraft(text)}
        >
          {icon ?? opener ?? EditIcon}
        </button>
      </div>
    );
  }
  return (
    <form
      className="edit-box"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => onSave(draft));
      }}
    >
      <label>
        {label}
        <textarea rows={4} value={draft} autoFocus onChange={(event) => setDraft(event.target.value)} />
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="action" disabled={busy || !draft.trim()}>
          Save
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setDraft(undefined)}>
          Cancel
        </button>
        {onRemove && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void run(onRemove)}>
            Remove
          </button>
        )}
      </div>
    </form>
  );
}

/** The Tone, picked as on the New Story form, which the next reply is told in. */
function ToneEditable({ tone, onSave }: { tone: string; onSave: (text: string) => Promise<unknown> }) {
  const [pick, setPick] = useState<{ tone: string; ownTone: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = toneFor(tone);

  if (!pick) {
    return (
      <div className="editable">
        <p>{toneLabel(tone)}</p>
        <button type="button" className="icon" aria-label="Edit: Tone" title="Edit" onClick={() => setPick(shown)}>
          {EditIcon}
        </button>
      </div>
    );
  }
  return (
    <form
      className="edit-box"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          await onSave(toneText(pick.tone, pick.ownTone));
          setPick(undefined);
        } catch (failure) {
          setError((failure as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <TonePicker {...pick} onChange={setPick} />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="action" disabled={busy || (pick.tone === OWN_TONE && !pick.ownTone.trim())}>
          Save
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setPick(undefined)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Words about the world, hidden parts included, so the reply can only say that it was done or that it failed. Stays open until it's answered, as nothing else would tell the player. */
export function TellTheNarrator({ id, onDone, onClose }: { id: string; onDone: () => Promise<unknown>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => dialog.current!.showModal(), []);

  const tell = async () => {
    setBusy(true);
    setDone(false);
    setError("");
    try {
      await tellNarrator(id, text);
      setText("");
      setDone(true);
      await onDone();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} onClose={onClose} onCancel={(event) => busy && event.preventDefault()} aria-labelledby="tell-title">
      <form
        className="edit-box"
        onSubmit={(event) => {
          event.preventDefault();
          void tell();
        }}
      >
        <h2 id="tell-title">Tell Narrator what to change</h2>
        <label>
          <span className="muted">
            Nudge the story or correct a mistake, such as “the mayor is secretly a smuggler”, or bring in someone new and say when they turn up. This can change
            anything in the world, and secrets stay hidden from you.
          </span>
          <textarea
            rows={4}
            placeholder="A scarred smuggler named Vey turns up at the tavern tonight"
            value={text}
            autoFocus
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {busy && (
          <p role="status" className="waiting drawing">
            <Quilling />
            The Narrator is changing the world…
          </p>
        )}
        {done && (
          <p role="status" className="muted">
            Done. The next Turn uses it.
          </p>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="action" disabled={busy || !text.trim()}>
            Tell Narrator
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={() => dialog.current!.close()}>
            {done ? "Close" : "Cancel"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function Journal({ id }: { id: string }) {
  const [save, setSave] = useState<OpenSave>();
  const [journal, setJournal] = useState<JournalContent>();
  const [images, setImages] = useState<SceneImageInfo[]>([]);
  const [requested, setRequested] = useState<RequestedImage[]>([]);
  const [loadError, setLoadError] = useState("");
  // A change that saved but whose fresh copy didn't come back, so the page shows the old one.
  const [stale, setStale] = useState(false);
  const [telling, setTelling] = useState(false);
  const [reading, setReading] = useState<number>();
  const [phonePage, setPhonePage] = useState<PhonePage>("journal");
  const pick = <PagePick shown={phonePage} onPick={setPhonePage} />;
  // On both pages, as a phone shows one at a time and either can make a change. A wider screen shows only the left one's.
  const staleNotice = stale && (
    <p role="status" className="error stale">
      Saved, but the Journal couldn't be refreshed. Open it again to see the change.
    </p>
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let leaving = false;
    let loaded = false;
    const load = () =>
      Promise.all([getSave(id), getJournal(id), getImages(id), getRequestedImages(id)]).then(
        ([save, journal, { images, pending }, asked]) => {
          setSave(save);
          setJournal(journal);
          setImages(images);
          setRequested(asked.images);
          loaded = true;
          if (pending && !leaving) timer = setTimeout(load, IMAGE_CHECK_MS);
        },
        (failure: Error) => {
          // A failed look for a portrait mustn't take away a Journal already on the page, and is tried again.
          if (!loaded) setLoadError(failure.message);
          else if (!leaving) timer = setTimeout(load, IMAGE_CHECK_MS);
        },
      );
    load();
    return () => {
      leaving = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (loadError) {
    return (
      <Book left={<h1 className="big">Journal</h1>}>
        <p role="alert" className="error">
          {loadError}
        </p>
        <a className="quiet" href="#/">
          Main Menu
        </a>
      </Book>
    );
  }
  if (!save || !journal) return <Book left={null}>{null}</Book>;
  // Never rejects: the change before it has saved, and an error would leave its box open to save it twice.
  const reread = () =>
    Promise.all([getSave(id), getJournal(id)]).then(
      ([save, journal]) => {
        setSave(save);
        setJournal(journal);
        setStale(false);
      },
      () => setStale(true),
    );
  const edit = async (change: Parameters<typeof editJournal>[1]) => {
    await editJournal(id, change);
    await reread();
  };
  const pcPortrait = journal.portraits.find(({ npc }) => npc === null);
  const { chapters } = journal;
  const chapterName = (index: number) => `Chapter ${index + 1}${chapters[index]?.title ? ` · ${chapters[index].title}` : ""}`;
  // A Chapter holds the Messages after the one before it, up to its own last, and the open one runs on to the latest.
  const chapterLog = (index: number) => {
    const start = chapters[index - 1]?.lastMessage ?? 0;
    const end = chapters[index]?.lastMessage ?? Infinity;
    return readable(journal.fullLog).filter(({ id }) => id > start && id <= end);
  };

  return (
    <Book
      left={
        <>
          {pick}
          <div className="journal-head">
            <h1 className="big">Journal</h1>
            <button
              type="button"
              className="icon"
              title="Tell Narrator what to change"
              aria-label="Tell Narrator what to change"
              aria-haspopup="dialog"
              onClick={() => setTelling(true)}
            >
              {RewriteIcon}
            </button>
          </div>
          {telling && <TellTheNarrator id={id} onDone={reread} onClose={() => setTelling(false)} />}
          {staleNotice}
          <div className="journal">
            <p className="person pc">
              <Person id={id} name={save.pc.name} portrait={pcPortrait} who={statusWords(journal.status)} />
            </p>
            {journal.storyTime && (
              <>
                <h2>Story Time</h2>
                <Editable
                  label="Date"
                  text={journal.storyTime.date}
                  onSave={(date) => edit({ edit: "storyTime", date, timeOfDay: journal.storyTime!.timeOfDay })}
                >
                  <p>{journal.storyTime.date}</p>
                </Editable>
                <Editable
                  label="Time of day"
                  text={journal.storyTime.timeOfDay}
                  onSave={(timeOfDay) => edit({ edit: "storyTime", date: journal.storyTime!.date, timeOfDay })}
                >
                  <p>{journal.storyTime.timeOfDay}</p>
                </Editable>
              </>
            )}
            <h2>World Brief</h2>
            <Editable label="World Brief" text={save.worldBrief} onSave={(text) => edit({ edit: "worldBrief", text })}>
              <Clamped text={save.worldBrief} />
            </Editable>
            <h2>Tone</h2>
            <ToneEditable tone={save.tone} onSave={(text) => edit({ edit: "tone", text })} />
            <h2>Recent summary</h2>
            <Editable label="Recent summary" text={journal.recentSummary} onSave={(text) => edit({ edit: "recentSummary", text })}>
              {journal.recentSummary ? <p>{journal.recentSummary}</p> : <p className="muted">Nothing recent yet.</p>}
            </Editable>
            <h2>Loose Ends</h2>
            {journal.looseEnds.length > 0 ? (
              <NewestFirst items={journal.looseEnds}>
                {(looseEnd) => (
                  <li key={looseEnd}>
                    <Editable
                      label="Loose End"
                      text={looseEnd}
                      onSave={(text) => edit({ edit: "looseEnd", old: looseEnd, new: text })}
                      onRemove={() => edit({ edit: "looseEnd", old: looseEnd, new: null })}
                    >
                      <span>{looseEnd}</span>
                    </Editable>
                  </li>
                )}
              </NewestFirst>
            ) : (
              <p className="muted">Nothing left open.</p>
            )}
            <Editable label="New Loose End" text="" opener="Add a Loose End" onSave={(text) => edit({ edit: "looseEnd", old: null, new: text })} />
            <h2>What {save.pc.name} knows</h2>
            {journal.facts.length > 0 ? (
              <NewestFirst items={journal.facts}>
                {(fact) => (
                  <li key={fact}>
                    <Editable
                      label={`What ${save.pc.name} knows`}
                      text={fact}
                      onSave={(text) => edit({ edit: "fact", old: fact, new: text })}
                      onRemove={() => edit({ edit: "fact", old: fact, new: null })}
                    >
                      <span>{fact}</span>
                    </Editable>
                  </li>
                )}
              </NewestFirst>
            ) : (
              <p className="muted">Nothing certain yet.</p>
            )}
            <Editable label={`New fact ${save.pc.name} knows`} text="" opener="Add a fact" onSave={(text) => edit({ edit: "fact", old: null, new: text })} />
            <h2>Characters</h2>
            {journal.npcs.length > 0 ? (
              <NewestFirst items={journal.npcs} className="people">
                {(name) => (
                  <li key={name}>
                    <Editable label={`Who ${name} is`} text={journal.npcSummaries[name] ?? ""} onSave={(text) => edit({ edit: "npcSummary", name, text })}>
                      <span className="person">
                        <Person id={id} name={name} portrait={journal.portraits.find(({ npc }) => npc === name)} who={journal.npcSummaries[name]} />
                      </span>
                    </Editable>
                    <Editable
                      label={`Rename ${name} everywhere in the story`}
                      text={name}
                      opener="Rename"
                      icon={RenameIcon}
                      onSave={async (newName) => {
                        await renameNpc(id, name, newName.trim());
                        await reread();
                      }}
                    />
                  </li>
                )}
              </NewestFirst>
            ) : (
              <p className="muted">No one yet.</p>
            )}
            <h2>Old Memories</h2>
            {journal.sceneMemories.length > 0 ? (
              <NewestFirst items={journal.sceneMemories}>
                {({ firstMessage, text }) => (
                  <li key={firstMessage}>
                    <Editable label="Old Memory" text={text} onSave={(next) => edit({ edit: "sceneMemory", firstMessage, text: next })}>
                      <Clamped text={text} />
                    </Editable>
                  </li>
                )}
              </NewestFirst>
            ) : (
              <p className="muted">Nothing has faded yet.</p>
            )}
          </div>
        </>
      }
      tabs={<BookTabs id={id} current="Journal" />}
    >
      {pick}
      {staleNotice}
      {reading === undefined ? (
        <>
          <h2>Story Summary</h2>
          <Editable label="Story Summary" text={journal.summary} onSave={(text) => edit({ edit: "summary", text })}>
            {journal.summary ? <Clamped text={journal.summary} /> : <p className="muted">Nothing to look back on yet.</p>}
          </Editable>
          <h2>Chapters</h2>
          <ol className="chapters">
            {chapters
              .map((chapter, index) => ({ chapter, index }))
              .toReversed()
              .map(({ chapter, index }) => (
                <li key={index}>
                  <button type="button" className="chapter" onClick={() => setReading(index)}>
                    {chapterName(index)}
                    {chapter.lastMessage === null && <span className="muted"> · in progress</span>}
                  </button>
                </li>
              ))}
          </ol>
        </>
      ) : (
        <>
          <button type="button" className="quiet back" onClick={() => setReading(undefined)}>
            Back to chapters
          </button>
          {chapters[reading]?.lastMessage === null ? (
            <h2>
              {chapterName(reading)} <span className="muted">· in progress</span>
            </h2>
          ) : (
            <Editable label="Chapter title" text={chapters[reading]?.title ?? ""} onSave={(title) => edit({ edit: "chapterTitle", index: reading, title })}>
              <h2>{chapterName(reading)}</h2>
            </Editable>
          )}
          <ChapterText messages={chapterLog(reading)} id={id} images={images} requested={requested} />
        </>
      )}
    </Book>
  );
}

function ChapterText({
  id,
  messages,
  images,
  requested,
}: {
  id: string;
  messages: ReturnType<typeof readable>;
  images: SceneImageInfo[];
  requested: RequestedImage[];
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus, or a keyboard can't scroll it.
    // biome-ignore lint/a11y/useSemanticElements: a named div region is a section to assistive tech, and the styles target divs.
    <div className="full-log" tabIndex={0} role="region" aria-label="Chapter">
      {messages.length === 0 && <p className="muted">The page is blank.</p>}
      {messages.map((message) => {
        const image = images.find(({ messageId }) => messageId === message.id);
        return (
          <div key={message.id} className={`message ${message.role}`}>
            {image && <SceneImage id={id} image={image} />}
            {requested
              .filter(({ messageId }) => messageId === message.id)
              .map((image) => (
                <RequestedPicture key={image.ref} id={id} image={image} />
              ))}
            {isContinue(message) ? <ContinueRule /> : <p>{message.text}</p>}
          </div>
        );
      })}
    </div>
  );
}
