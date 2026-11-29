import { backedUp } from "./phone";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import {
  coverUrl,
  deleteSave,
  downloadFile,
  downloadInPage,
  duplicateSave,
  importSave,
  type ListedSave,
  listSaves,
  saveSetup,
  storyName,
  UNREADABLE_SAVE,
} from "./api";
import { DeleteIcon, DuplicateIcon, ExportIcon, ShareIcon, StartOverIcon } from "./icons";
import { ConfirmDialog, DeleteDialog, MenuRibbon, Sheet } from "./menu";
import { draftFrom, STEPS, STORAGE_KEY } from "./wizard-draft";
import { Zoomable } from "./zoom";

const lastChanged = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function LoadStory() {
  const [saves, setSaves] = useState<ListedSave[]>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<ListedSave>();
  const [duplicating, setDuplicating] = useState<{ id: string; name: string }>();
  const [sharing, setSharing] = useState<{ id: string; name: string }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    listSaves().then(setSaves, (failure: Error) => setError(failure.message));
  }, []);

  async function attempt(action: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
      return;
    }
    setNotice(done);
    setBusy(false);
    refresh();
  }

  // Apart from the action, as a list that fails to load doesn't undo an Import, and the player shouldn't import it twice.
  const refresh = () => listSaves().then(setSaves, (failure: Error) => setError(failure.message));

  // Replaces any story the New Story form held, as the player has chosen to begin this one instead.
  const startOver = (id: string) => {
    setError("");
    saveSetup(id).then(
      (setup) => {
        try {
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draftFrom(setup)));
        } catch {
          // Blocked storage: the form opens blank rather than not at all.
        }
        location.hash = STEPS[0]!.hash;
      },
      (failure: Error) => setError(failure.message),
    );
  };

  function importChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared so that choosing the same file again still fires a change.
    event.target.value = "";
    if (file) attempt(() => importSave(file), `Imported ${file.name}.`);
  }

  return (
    <Sheet
      rail={
        <>
          <h1 className="big" ref={heading} tabIndex={-1}>
            Your Stories
          </h1>
          <p className="muted so-far">Pick up a story, branch it, share it, or carry it to another machine.</p>
        </>
      }
      tabs={<MenuRibbon />}
      foot={
        <>
          <div role="status">{notice && <p className="notice">{notice}</p>}</div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="row">
            <button type="button" className="action" aria-disabled={busy} onClick={() => busy || fileInput.current!.click()}>
              Import a Save
            </button>
            <input ref={fileInput} type="file" accept=".sqlite,.zip" hidden onChange={importChosen} />
          </div>
        </>
      }
    >
      {saves?.length === 0 && (
        <p className="muted">
          No Saves yet. <a href="#/new">Start a New Story</a>.
        </p>
      )}
      <ul className="saves">
        {saves?.map((save) => {
          const name = "unreadable" in save ? UNREADABLE_SAVE : storyName(save);
          return (
            <li key={save.id} className={"hasCover" in save && save.hasCover ? "with-cover" : undefined}>
              {"hasCover" in save && save.hasCover && <Zoomable lazy src={coverUrl(save.id, save.coverRedraws)} alt={`Cover of ${name}`} />}
              <p className="title">{name}</p>
              {"title" in save && save.title && <p className="muted">{save.pc.name}</p>}
              {"unreadable" in save ? (
                <p className="muted">This file can't be opened. A newer version of Ink & Thread may have made it.</p>
              ) : (
                <p className="brief">{save.worldBrief}</p>
              )}
              <p className="muted">Last changed {lastChanged.format(save.updatedAt)}</p>
              <div className="row">
                {!("unreadable" in save) && (
                  <a className="action" href={`#/play/${save.id}`} aria-label={`Open ${name}`}>
                    Open
                  </a>
                )}
                {/* Its own group, so on a phone the tools take a line under Open. */}
                <div className="save-tools">
                  {!("unreadable" in save) && (
                    <>
                      <button
                        type="button"
                        className="icon"
                        title="Duplicate"
                        aria-label={`Duplicate ${name}`}
                        aria-haspopup="dialog"
                        aria-disabled={busy}
                        onClick={() => busy || setDuplicating({ id: save.id, name })}
                      >
                        {DuplicateIcon}
                      </button>
                      <button
                        type="button"
                        className="icon"
                        title="Start Over"
                        aria-label={`Start Over from ${name}`}
                        aria-disabled={busy}
                        onClick={() => busy || startOver(save.id)}
                      >
                        {StartOverIcon}
                      </button>
                      <button
                        type="button"
                        className="icon"
                        title="Share"
                        aria-label={`Share ${name}`}
                        aria-haspopup="dialog"
                        aria-disabled={busy}
                        onClick={() => busy || setSharing({ id: save.id, name })}
                      >
                        {ShareIcon}
                      </button>
                      <a
                        className="icon"
                        title="Export"
                        href={`/saves/${save.id}/export`}
                        download
                        aria-label={`Export ${name}`}
                        onClick={(event) => {
                          backedUp();
                          void downloadInPage(event, `/saves/${save.id}/export`, "This story wouldn't export. Try again.").catch((failed: Error) =>
                            setError(failed.message),
                          );
                        }}
                      >
                        {ExportIcon}
                      </a>
                    </>
                  )}
                  <button type="button" className="icon" title="Delete" aria-label={`Delete ${name}`} aria-haspopup="dialog" onClick={() => setDeleting(save)}>
                    {DeleteIcon}
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {duplicating && (
        <ConfirmDialog
          title={`Duplicate ${duplicating.name}?`}
          confirm="Duplicate"
          onConfirm={() => attempt(() => duplicateSave(duplicating.id), `Duplicated ${duplicating.name}.`)}
          onClose={() => setDuplicating(undefined)}
        >
          <p>This makes a full copy of the Save, so you can take the story another way and keep the original as it is.</p>
        </ConfirmDialog>
      )}
      {sharing && (
        <ShareDialog
          name={sharing.name}
          onShare={({ from, pictures }) =>
            attempt(() => downloadFile(`/saves/${sharing.id}/share?from=${from}&pictures=${pictures}`), `Shared ${sharing.name}.`)
          }
          onClose={() => setSharing(undefined)}
        />
      )}
      {deleting && (
        <DeleteDialog
          name={"unreadable" in deleting ? "this unreadable Save" : storyName(deleting)}
          warning="This permanently deletes the whole Save. It can't be undone."
          onDelete={() => deleteSave(deleting.id)}
          onClose={() => setDeleting(undefined)}
          onDeleted={(name) => {
            // The button that opened the dialog went with the Save, and focus must not fall back to the page.
            heading.current!.focus();
            // Not through `attempt`, which would drop it while a Duplicate or Import is busy.
            setError("");
            setNotice(`Deleted ${name}.`);
            refresh();
          }}
        />
      )}
    </Sheet>
  );
}

const SHARED_FROM = [
  ["start", "The beginning, for them to play from the opening"],
  ["now", "Where you are now, with the whole story so far"],
] as const;
const SHARED_PICTURES = [
  ["all", "All of them"],
  ["cover", "Cover and portraits"],
  ["none", "None"],
] as const;
type Shared = { from: (typeof SHARED_FROM)[number][0]; pictures: (typeof SHARED_PICTURES)[number][0] };

/** One choice of a Share, as radio buttons. */
function ShareChoice<K extends keyof Shared>(props: {
  legend: string;
  name: K;
  options: readonly (readonly [Shared[K], string])[];
  shared: Shared;
  set: (shared: Shared) => void;
}) {
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      {props.options.map(([value, label]) => (
        <label key={value} className="toggle">
          <input
            type="radio"
            name={`shared-${props.name}`}
            checked={props.shared[props.name] === value}
            onChange={() => props.set({ ...props.shared, [props.name]: value })}
          />{" "}
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/** Shares a story for someone else to play on, from its opening or from where the player is now. */
function ShareDialog(props: { name: string; onShare: (shared: Shared) => void; onClose: () => void }) {
  const [shared, setShared] = useState<Shared>({ from: "start", pictures: "all" });
  return (
    <ConfirmDialog title={`Share ${props.name}?`} confirm="Share" onConfirm={() => props.onShare(shared)} onClose={props.onClose}>
      <p>This saves the story for someone else to play on in their own Ink & Thread.</p>
      <ShareChoice legend="Share from" name="from" options={SHARED_FROM} shared={shared} set={setShared} />
      <ShareChoice legend="Pictures" name="pictures" options={SHARED_PICTURES} shared={shared} set={setShared} />
      <p className="muted">
        It's a zip of story.json and its pictures, which you can open and change. Anyone who opens it can read the world's secrets. They play it with Import a
        Save, and can't Revert or redo what came in it.
      </p>
    </ConfirmDialog>
  );
}
