import { type ReactNode, useEffect, useState } from "react";
import { LONG_TEXT } from "../limits";
import { editHeldWorld, getHeldSecrets, getHeldWorld, type HeldEdit, type HeldSecrets, type HeldWorld } from "./api";
import { EditIcon } from "./icons";
import { Editable, useEditing } from "./journal";

type Entry = HeldWorld["lore"][number];
type Parts = { edit: (change: HeldEdit) => Promise<unknown>; onEditing: (open: boolean) => void };

/** Each item with a key that stays its own as others come and go, though a model can write two the same. */
const keyed = <T,>(items: T[], name: (item: T) => string) =>
  items.map((item, at) => ({ item, key: `${name(item)} ${items.slice(0, at).filter((other) => name(other) === name(item)).length}` }));

/** One Lore Entry's boxes, to change it or, with no `entry`, to add one. */
function LoreForm({ entry, edit, onEditing, onClose }: Parts & { entry?: Entry; onClose: () => void }) {
  const [title, setTitle] = useState(entry?.title ?? "");
  const [content, setContent] = useState(entry?.content ?? "");
  const [keywords, setKeywords] = useState(entry?.keywords.join(", ") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEditing(true, onEditing);

  const send = async (change: HeldEdit) => {
    setBusy(true);
    setError("");
    try {
      await edit(change);
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };
  const old = entry ? { at: entry.at, title: entry.title } : null;

  return (
    <form
      className="edit-box"
      aria-label={entry ? `Edit ${entry.title}` : "New entry"}
      onSubmit={(event) => {
        event.preventDefault();
        const words = keywords
          .split(",")
          .map((word) => word.trim())
          .filter(Boolean);
        void send({ edit: "lore", old, entry: { title, content, keywords: words } });
      }}
    >
      {entry?.fixed ? (
        <h3>{title}</h3>
      ) : (
        <label>
          Name
          <input value={title} maxLength={200} autoFocus onChange={(event) => setTitle(event.target.value)} />
        </label>
      )}
      <label>
        What anyone there would know
        <textarea rows={6} value={content} maxLength={LONG_TEXT} autoFocus={entry?.fixed} onChange={(event) => setContent(event.target.value)} />
      </label>
      {!entry?.fixed && (
        <label>
          Words that bring it up
          <input value={keywords} aria-describedby="keywords-help" onChange={(event) => setKeywords(event.target.value)} />
          <span id="keywords-help" className="muted">
            The Narrator is reminded of this when the story mentions any of them. Put commas between them. Left empty, it's the name.
          </span>
        </label>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="action" disabled={busy || !title.trim() || !content.trim()}>
          Save
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {entry && !entry.fixed && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void send({ edit: "lore", old, entry: null })}>
            Remove
          </button>
        )}
      </div>
    </form>
  );
}

/** A Lore Entry by its title, which opens to what it says. */
function LoreItem({ entry, ...parts }: Parts & { entry: Entry }) {
  const [open, setOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  if (writing) return <LoreForm entry={entry} {...parts} onClose={() => setWriting(false)} />;
  return (
    <div className="editable">
      <div>
        <button type="button" className="entry-name" aria-expanded={open} onClick={() => setOpen(!open)}>
          {entry.title}
        </button>
        {open && <p>{entry.content}</p>}
      </div>
      <button type="button" className="icon" title="Edit" aria-label={`Edit: ${entry.title}`} onClick={() => setWriting(true)}>
        {EditIcon}
      </button>
    </div>
  );
}

/**
 * The generated world, for the player to change before the story begins: when it starts, `children` (the player's choices),
 * what anyone there would know, `art`, then the secrets, which aren't fetched until the player asks to see them.
 */
export function WorldParts({
  id,
  editing,
  onEditing,
  children,
  art,
}: {
  id: string;
  /** Whether any box here is open, whose words would be lost if its part of the page went. */
  editing: boolean;
  onEditing: Parts["onEditing"];
  children: ReactNode;
  art: ReactNode;
}) {
  const [world, setWorld] = useState<HeldWorld>();
  const [secrets, setSecrets] = useState<HeldSecrets>();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const readWorld = () => getHeldWorld(id).then(setWorld);
  const readSecrets = () => getHeldSecrets(id).then(setSecrets);
  const show = (read: () => Promise<unknown>) => {
    setError("");
    read().catch((failure: Error) => setError(failure.message));
  };
  useEffect(() => show(readWorld), [id]);

  // Both, as a Lore Entry renamed or removed carries its hidden part with it.
  const edit = async (change: HeldEdit) => {
    await editHeldWorld(id, change);
    await Promise.all([readWorld(), secrets && readSecrets()]);
  };
  const parts = { edit, onEditing };

  const list = (kind: "plotThread" | "worldRule", heading: string, name: string, items: string[]) => (
    <>
      <h3>{heading}</h3>
      <ul className="world-list">
        {keyed(items, (item) => item).map(({ item, key }) => (
          <li key={key}>
            <Editable
              label={name}
              text={item}
              onSave={(text) => edit({ edit: kind, old: item, new: text })}
              onRemove={() => edit({ edit: kind, old: item, new: null })}
              onEditing={onEditing}
            >
              <span>{item}</span>
            </Editable>
          </li>
        ))}
      </ul>
      <Editable label={`New ${name}`} text="" opener={`Add a ${name}`} onSave={(text) => edit({ edit: kind, old: null, new: text })} onEditing={onEditing} />
    </>
  );

  return (
    <>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {world && (
        <>
          <section className="fields wizard" aria-labelledby="world-start">
            <h2 id="world-start">When it starts</h2>
            <Editable
              label="Date"
              text={world.storyTime.date}
              onSave={(date) => edit({ edit: "storyTime", date, timeOfDay: world.storyTime.timeOfDay })}
              onEditing={onEditing}
            >
              <p>{world.storyTime.date}</p>
            </Editable>
            <Editable
              label="Time of day"
              text={world.storyTime.timeOfDay}
              onSave={(timeOfDay) => edit({ edit: "storyTime", date: world.storyTime.date, timeOfDay })}
              onEditing={onEditing}
            >
              <p>{world.storyTime.timeOfDay}</p>
            </Editable>
          </section>
        </>
      )}
      {children}
      {world && (
        <section className="fields wizard" aria-labelledby="world-lore">
          <h2 id="world-lore">People, places and customs</h2>
          <p className="muted">
            What anyone in this world would know, and what the Narrator goes by, so change anything here and the story follows it. Your words are kept as you
            write them: a name you change here stays as it was anywhere else.
          </p>
          <ul className="world-list">
            {keyed(world.lore, ({ title }) => title).map(({ item: entry, key }) => (
              <li key={key}>
                <LoreItem entry={entry} {...parts} />
              </li>
            ))}
          </ul>
          {adding ? (
            <LoreForm {...parts} onClose={() => setAdding(false)} />
          ) : (
            <div>
              <button type="button" className="quiet" onClick={() => setAdding(true)}>
                Add an entry
              </button>
            </div>
          )}
        </section>
      )}
      {art}
      {world && (
        <section className="fields wizard" aria-labelledby="world-secrets">
          <h2 id="world-secrets">Secrets</h2>
          <p className="muted">
            What the story keeps from you: its Plot Threads, the rules of the world, and what people and places hide. Reading them spoils its surprises, but you
            can change any of them.
          </p>
          <div>
            <button
              type="button"
              className="quiet"
              aria-expanded={!!secrets}
              disabled={editing}
              onClick={() => (secrets ? setSecrets(undefined) : show(readSecrets))}
            >
              {secrets ? "Hide the secrets" : "Show the secrets"}
            </button>
          </div>
          {secrets && (
            <>
              {list("plotThread", "Plot Threads", "Plot Thread", secrets.plotThreads)}
              {list("worldRule", "World rules", "world rule", secrets.worldRules)}
              <h3>Hidden lore</h3>
              <ul className="world-list">
                {keyed(secrets.hidden, ({ title }) => title).map(({ item: { at, title, text }, key }) => (
                  <li key={key}>
                    <Editable
                      label={`What's hidden about ${title}`}
                      text={text}
                      onSave={(text) => edit({ edit: "hidden", old: { at, title }, text })}
                      onRemove={text ? () => edit({ edit: "hidden", old: { at, title }, text: "" }) : undefined}
                      onEditing={onEditing}
                    >
                      <div>
                        <b>{title}</b>
                        {text ? <p>{text}</p> : <p className="muted">Nothing hidden.</p>}
                      </div>
                    </Editable>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
