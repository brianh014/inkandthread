import { useWakeLock } from "./phone";
import { type FormEvent, Fragment, type ReactNode, type Ref, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  stopTurn,
  decideForMe,
  duplicateFrom,
  failureMessage,
  getChecks,
  getMessages,
  newChoices,
  getTurn,
  resumeTurn,
  type TurnStatus,
  getChapters,
  getSave,
  type OpenSave,
  getSettings,
  type Message,
  type MessageCheck,
  playOpening,
  playTurn,
  type Chapter,
  portraitUrl,
  getRemakes,
  turnPolling,
  previewRevert,
  replaceResponse,
  editResponse,
  revert,
  saveSettings,
  setupProblem,
  reportEvent,
} from "./api";
import {
  type Beat,
  BeatLine,
  type ChatStyle,
  chapterOpenings,
  isContinue,
  messageBeats,
  openingBeat,
  readable,
  type StageBeat,
  stageBeats,
  type TurnInProgress,
} from "./chat-style";
import { CONTINUE } from "../prompt-assembler";
import {
  AskIcon,
  StopIcon,
  ChoicesIcon,
  ShuffleIcon,
  ContinueIcon,
  DecideIcon,
  DownIcon,
  DrawIcon,
  UpIcon,
  Painting,
  Quilling,
  RewriteIcon,
  SendIcon,
} from "./icons";
import { TellTheNarrator } from "./journal";
import { ChoiceButtons, useSmallScreen } from "./play-choices";
import { CheckResult, type MessageActions, MessageControls } from "./message-controls";
import { Book, BookTabs, ConfirmDialog, Fold, leftFolded, MoreBelow, rememberLeftFolded } from "./menu";
import { ChapterEnd, FeedbackForm, PictureForm, QuestionForm, sendOnEnter } from "./play-asks";
import { ScribeNotice } from "./scribe-notice";
import { InlineImages, RequestedRows, SceneImage, useStoryPictures } from "./story-pictures";
import { useStoryTips } from "./story-tips";
import { StoryRecap } from "./story-recap";
import { firstMove, type RunningTurn, runningTurn, startTurn, takeMissedFailure } from "./turns";

const WRITING = "The Narrator is writing…";
const SQUIGGLE = "M4 15q5-4 10 0t10 0 10 0 10 0 10 0 10 0 10 0";

/**
 * A quill writing a squiggle, left to right, then sliding straight back, while the Narrator writes. The words stay for
 * screen readers. The pen's path adds the line back, so the squiggle ends 52.3% along it (in styles.css): measure
 * again if the squiggle changes.
 */
const Writing = () => (
  <p className="quill-writing">
    <svg viewBox="0 0 80 24" aria-hidden="true">
      <path className="ink" d={SQUIGGLE} pathLength={1} />
      <g className="pen" style={{ offsetPath: `path("${SQUIGGLE}L4 15")` }}>
        <path d="M20 3c-7 1-12 6-14 14M20 3c0 6-3 10-9 11M4 21l2-4" transform="translate(-4 -21)" />
      </g>
    </svg>
    <span className="visually-hidden">{WRITING}</span>
  </p>
);

/**
 * A new Turn snaps the player's words to the top of the story, and the response streams in below them, held there to
 * read at the player's pace. Blank room under the text lets a short Turn reach the top, and shrinks as text takes its
 * place, so nothing moves. The story's reversed layout means a scrollTop of 0 is the bottom.
 */
function useTurnScroll(story: RefObject<HTMLDivElement | null>, turn: unknown, latestId: number | undefined, inlineCount: number, folded: boolean) {
  const [more, setMore] = useState(false);
  const room = useRef<HTMLDivElement>(null);
  const following = useRef(false);
  const held = useRef(0);
  const inTurn = useRef(false);
  const startedOn = useRef(latestId);
  // The response the blank room belongs to, which stays for images that land under it after the Turn.
  const heldOn = useRef<number | undefined>(undefined);
  // Where the words sit in the story's view, to put them back as a Turn ends or a picture lands under them.
  const wordsAt = useRef(0);

  const checkMore = () => setMore(!!room.current && -story.current!.scrollTop > 8);

  // Only a move this code didn't make is the player's: a tap, or a wheel with nowhere to go, leaves the hold alone.
  function onScroll() {
    if (Math.abs(story.current!.scrollTop - held.current) > 2) following.current = false;
    if (inTurn.current || latestId === heldOn.current) wordsAt.current = wordsTop(story.current!);
    checkMore();
  }

  // The Opening has no player words, and starts at the top.
  const wordsIn = (area: HTMLElement) => [...area.querySelectorAll(".message.player")].at(-1) ?? area.querySelector(".message.narrator")!;

  const wordsTop = (area: HTMLElement) => wordsIn(area).getBoundingClientRect().top - area.getBoundingClientRect().top;

  /** Sizes the room to what the text leaves, so a change below the words takes room from it instead of moving them. */
  function fitRoom(area: HTMLElement) {
    const anchor = wordsIn(area);
    const textHeight = room.current!.getBoundingClientRect().top - anchor.getBoundingClientRect().top;
    room.current!.style.height = `${Math.max(0, area.clientHeight - textHeight)}px`;
    return anchor;
  }

  useLayoutEffect(() => {
    const area = story.current;
    const wasInTurn = inTurn.current;
    if (turn && !wasInTurn) {
      following.current = true;
      startedOn.current = latestId;
    }
    inTurn.current = !!turn;
    if (area && room.current) {
      const finished = wasInTurn && !turn && latestId !== startedOn.current;
      if (finished) heldOn.current = latestId;
      // The room stays once a response ends, but a Revert leaves it nothing to hold.
      if (turn || latestId === heldOn.current) {
        const anchor = fitRoom(area);
        const fromAnchor = area.firstElementChild!.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top;
        if (following.current) {
          area.scrollTop = -Math.max(0, fromAnchor - area.clientHeight);
          held.current = area.scrollTop;
        } else if (finished) {
          // The browser's scroll anchor can sit in the streamed text, and would ride it down as that text is replaced.
          area.scrollTop += wordsTop(area) - wordsAt.current;
        }
        if (turn || finished) wordsAt.current = wordsTop(area);
        else refit();
      } else {
        room.current.style.height = "0";
      }
    }
    if (!turn) following.current = false;
    checkMore();
  }, [turn, latestId, inlineCount, folded]);

  /** After a picture changed height: the room gives way to it, and past that the reversed layout would hold the bottom still, not the words being read. */
  function refit() {
    const area = story.current;
    if (!area || !room.current || inTurn.current || latestId !== heldOn.current) return;
    fitRoom(area);
    area.scrollTop += wordsTop(area) - wordsAt.current;
    checkMore();
  }

  // A line over the box, such as the one that says a picture is drawing, takes its height from the story, so from the room first.
  const onResize = useRef(() => {});
  onResize.current = () => {
    const area = story.current;
    if (!area || !room.current || inTurn.current || latestId !== heldOn.current) return;
    fitRoom(area);
    wordsAt.current = wordsTop(area);
  };
  const opened = latestId !== undefined;
  useEffect(() => {
    if (!opened || !story.current) return;
    const watcher = new ResizeObserver(() => onResize.current());
    watcher.observe(story.current);
    return () => watcher.disconnect();
  }, [opened, story]);

  return { more, room, onScroll, refit };
}

// A long story draws only its newest Messages, as drawing them all slowed opening it. The up arrow adds more at a time.
const STORY_WINDOW = 200;
const EARLIER = 50;

const draftKey = (id: string) => `novelforge-draft-${id}`;

/** The chat bar's unsent words, kept for this tab so leaving the Story page doesn't lose them. Blocked storage only forgets them. */
function storedDraft(id: string) {
  try {
    return sessionStorage.getItem(draftKey(id)) ?? "";
  } catch {
    return "";
  }
}

const sentKey = (id: string) => `inkandthread-sent-${id}`;
type Sent = { input: string; basedOn: number };

/**
 * The move a Turn was sent with, kept until the Turn ends, and across a relaunch: a phone can stop the app part way through
 * a Turn (ADR 0006), and a desktop server can stop, and then nothing of the move would be saved. Blocked storage only forgets it.
 */
function keepSent(id: string, sent?: Sent) {
  try {
    if (sent) localStorage.setItem(sentKey(id), JSON.stringify(sent));
    else localStorage.removeItem(sentKey(id));
  } catch {}
}

function sentMove(id: string): Sent | undefined {
  try {
    return JSON.parse(localStorage.getItem(sentKey(id)) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

function storeDraft(id: string, draft: string) {
  try {
    if (draft) sessionStorage.setItem(draftKey(id), draft);
    else sessionStorage.removeItem(draftKey(id));
  } catch {}
}

export function Play({ id }: { id: string }) {
  const [save, setSave] = useState<OpenSave>();
  const [folded, setFolded] = useState(leftFolded);
  const [messages, setMessages] = useState<Message[]>([]);
  const [imagesReady, setImagesReady] = useState(false);
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState("");
  const [setupNotice, setSetupNotice] = useState<string>();
  const [chatStyle, setChatStyle] = useState<ChatStyle>("prose");
  const [openNewImages, setOpenNewImages] = useState(true);
  const [showChecks, setShowChecks] = useState(false);
  // Seen until Settings say otherwise, so the tips never flash up on a page that can't read them.
  const [tipsSeen, setTipsSeen] = useState(true);
  const [checks, setChecks] = useState(new Map<number, MessageCheck>());
  // Unset until the player moves, so that each new response opens on its first beat.
  const [chosenBeat, setChosenBeat] = useState<number>();
  const smallScreen = useSmallScreen();
  const [shown, setShown] = useState(STORY_WINDOW);
  // The box keeps its own words, and the page hears only whether there are any: a re-render per key lagged in a long story.
  const [hasWords, setHasWords] = useState(() => !!storedDraft(id).trim());
  const draftNow = () => inputBox.current?.value ?? "";
  const keepDraft = (draft: string) => {
    storeDraft(id, draft);
    setHasWords(!!draft.trim());
    if (enhanced && draft !== enhanced.now) setEnhanced(undefined);
  };
  const setDraft = (draft: string) => {
    // Before the story has loaded there is no box yet, and it starts from the kept draft.
    if (inputBox.current) inputBox.current.value = draft;
    keepDraft(draft);
  };
  const [turn, setTurn] = useState<TurnInProgress>();
  // The screen stays on while the Narrator writes, in the phone app, as a locked phone pauses the Turn.
  useWakeLock(!!turn);
  const [deciding, setDeciding] = useState(false);
  const [questioning, setQuestioning] = useState(false);
  const [telling, setTelling] = useState(false);
  const askButton = useRef<HTMLButtonElement>(null);
  /** The player's words before an Enhance, which Undo puts back while the box still holds the Enhanced text. */
  const [enhanced, setEnhanced] = useState<{ was: string; now: string }>();
  // The response being rewritten, by id, so the box goes if the story moves on from it.
  const [rewriting, setRewriting] = useState<number>();
  // Whether that box holds the response's own words for an Edit, rather than feedback for a Rewrite.
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reverting, setReverting] = useState<Message>();
  // World Changes a Revert couldn't make again, apart from a Turn's error, which the words it sends again would clear.
  const [unmadeChanges, setUnmadeChanges] = useState(0);
  const [remaking, setRemaking] = useState(false);
  // Asks after a Revert's World Changes until they're made, then tells of any that couldn't be. Its own read, as the Turn's
  // status is read elsewhere too, which would take a failure meant for this.
  const remakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(remakeTimer.current), []);
  function watchRemakes() {
    setRemaking(true);
    clearTimeout(remakeTimer.current);
    let misses = 0;
    const { signal } = leaving.current;
    // Nothing once the page is left, as what it read would be told to no one.
    const look = () =>
      getRemakes(id, signal).then(
        ({ remaking: still, unmade }) => {
          if (signal.aborted) return;
          misses = 0;
          if (unmade) setUnmadeChanges((count) => count + unmade);
          if (still) remakeTimer.current = setTimeout(look, REMAKE_POLL_MS);
          else setRemaking(false);
        },
        () => {
          if (signal.aborted) return;
          if (++misses < turnPolling.tries) remakeTimer.current = setTimeout(look, REMAKE_POLL_MS);
          else setRemaking(false);
        },
      );
    remakeTimer.current = setTimeout(look, REMAKE_POLL_MS);
  }
  const [duplicatingFrom, setDuplicatingFrom] = useState<Message>();
  const [regenerating, setRegenerating] = useState(false);
  // A Setting, for every story: the Choices are written every Turn, so this only shows or hides them.
  const [choosing, setChoosing] = useState(true);
  // New Choices being written for the latest response.
  const [shuffling, setShuffling] = useState(false);
  // A move made once the reply's Choices came, which is sent when its Turn saves, as State Upkeep may still be running.
  // shortcut: in this page alone, so a reload while it waits loses it; keep it with keepSent if players lose moves so.
  const [held, setHeld] = useState<string>();
  const heldMove = useRef<string>(undefined);
  // Whether a Turn this page shows hasn't finished, read at click time, as the render's `turn` can lag the Turn's end by a frame.
  const following = useRef(false);
  // The Messages as the last Turn left them, for a move made before the page has rendered them.
  const settled = useRef<Message[]>(undefined);
  const hold = (move: string | undefined) => {
    heldMove.current = move;
    setHeld(move);
  };
  /** Takes a held move back: into the box, unless it was Continue or the box has words of the player's own. */
  const giveHeldBack = (why: string) => {
    const move = heldMove.current;
    if (move === undefined) return;
    hold(undefined);
    if (move !== CONTINUE && !draftNow().trim()) setDraft(move);
    reportEvent("held-move-given-back", { save: id, why });
  };
  // A Turn with its Choices only waits to save, so the player may make the next move, once.
  const busy = (!!turn && !turn.choices) || held !== undefined;
  // Once rendered, the state's Messages are the latest, and anything since, such as a Revert, changed them.
  useEffect(() => {
    settled.current = undefined;
  }, [messages]);
  // A reply written again takes its Choices with it, so a move made on the old one goes back.
  useEffect(() => {
    if (turn && !turn.choices) giveHeldBack("restart");
  }, [turn]);
  /** With a Revert to the Message before one of the player's: their words, to edit and send again from there. */
  const [replaying, setReplaying] = useState<string>();
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterOffer, setChapterOffer] = useState(false);
  const [endingChapter, setEndingChapter] = useState(false);
  const inputBox = useRef<HTMLTextAreaElement>(null);
  const story = useRef<HTMLDivElement>(null);
  const pictures = useStoryPictures(id, messages, (failure) => {
    setError(failure.error);
    setWords((typed) => typed || failure.words);
    setAsking(true);
  });
  const { more, room, onScroll, refit } = useTurnScroll(story, turn, messages.at(-1)?.id, pictures.count, folded);
  // A move, or a tool's form over the box, ends the tips.
  const playing = !!turn || asking || questioning || telling || rewriting !== undefined;
  const tips = useStoryTips({
    seen: tipsSeen,
    // Only once a response is in, and nothing else stands over the screen.
    idle:
      messages.some(({ role }) => role === "narrator") &&
      !turn &&
      !error &&
      !setupNotice &&
      !chapterOffer &&
      !endingChapter &&
      !deciding &&
      !regenerating &&
      !reverting &&
      !duplicatingFrom &&
      !playing,
    playing,
    box: inputBox,
  });
  const rewriteButton = useRef<HTMLButtonElement>(null);
  const drawButton = useRef<HTMLButtonElement>(null);
  const leaving = useRef(new AbortController());
  const unwatchTurn = useRef(() => {});
  const duplicating = useRef(false);
  const drawing = useRef(false);

  const newest = messages.at(-1)?.id;
  // Asked again as the newest Message changes, as a Turn may have rolled one. Only the latest answer counts.
  useEffect(() => {
    if (!showChecks || newest === undefined) return setChecks(new Map());
    let stale = false;
    getChecks(id).then(
      (list) => stale || setChecks(new Map(list.map((check) => [check.messageId, check]))),
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [id, showChecks, newest]);

  useEffect(() => {
    // Taken now, as it may finish while the page loads, and its Messages must not be missed.
    const inProgress = runningTurn(id);
    const missed = takeMissedFailure(id);
    // Without Settings the story still reads, in Prose.
    const reading = getSettings().catch(() => undefined);
    const live: Promise<TurnStatus> = inProgress ? Promise.resolve({}) : getTurn(id).catch(() => ({}));
    const sent = sentMove(id);
    Promise.all([getSave(id), getMessages(id), reading, live]).then(
      ([save, messages, settings, { running, failed }]) => {
        if (settings) {
          setSetupNotice(setupProblem(settings));
          setChatStyle(settings.chatStyle);
          setImagesReady(settings.imagesReady);
          setOpenNewImages(settings.openNewImages);
          setShowChecks(settings.showChecks);
          setChoosing(settings.showChoices);
          setTipsSeen(settings.tipsSeen);
        }
        setSave(save);
        setMessages(messages);
        const { signal } = leaving.current;
        if (signal.aborted) return;
        getRemakes(id, signal).then(
          ({ remaking: remakingNow, unmade }) => {
            if (signal.aborted) return;
            if (unmade) setUnmadeChanges(unmade);
            if (remakingNow) watchRemakes();
          },
          () => {},
        );
        const failure = missed ?? (failed && { ...failed, error: failureMessage(failed) });
        if (failure) {
          setError(failure.error);
          giveBack(failure.input, failure.replaces);
        }
        const replaces = messages.find((message) => message.id === running?.replaces);
        const resumed = running && startTurn(id, { input: running.input, narration: running.narration, replaces }, (show) => resumeTurn(id, running, show));
        // A move sent, with no Turn left running and nothing written since, was lost when the app stopped: back in the box, never resent.
        if (sent && !inProgress && !resumed) {
          keepSent(id);
          if (!failure && (messages.at(-1)?.id ?? 0) === sent.basedOn) {
            setError("Ink & Thread stopped before your move was written, so it wasn't sent. It's back in the box to send again.");
            giveBack(sent.input);
            reportEvent("move-given-back", { save: id, after: sent.basedOn });
          }
        }
        const move = firstMove({
          running: !!(inProgress || resumed),
          failure: !!failure,
          // Without a working Narrator this would only fail, and the page already says what to fix.
          unopened: messages.length === 0 && !!settings && !setupProblem(settings),
        });
        if (move === "follow") follow(inProgress ?? resumed!);
        else if (move === "open") openStory();
      },
      (failure: Error) => setLoadError(failure.message),
    );
    checkChapter();
    return () => {
      leaving.current.abort();
      unwatchTurn.current();
    };
  }, [id]);

  function checkChapter() {
    getChapters(id).then(
      ({ chapters, offer }) => {
        setChapters(chapters);
        setChapterOffer(offer);
      },
      () => {},
    );
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const draft = draftNow();
    // Not while New Choices come, as the Turn would replace the response they are written for.
    if (busy || deciding || shuffling || !draft.trim()) return;
    setDraft("");
    move(draft);
  }

  function continueStory() {
    if (busy || deciding || shuffling || hasWords) return;
    move(CONTINUE);
  }

  function choose(choice: string) {
    // Not while New Choices may replace the one picked.
    if (busy || shuffling) return;
    // The Choices go with the Turn, and focus must not fall back to the page.
    story.current!.focus();
    move(choice);
  }

  /** Plays a move, or holds it while the Turn before it saves. */
  function move(input: string) {
    if (!following.current) return playInput(input, settled.current ?? messages);
    hold(input);
    reportEvent("move-held", { save: id });
  }

  function switchChoices() {
    if (turn) return;
    showChoices(!choosing);
  }

  /** New Choices for the response, in place of those there, or for one that has none. The response's text stays. */
  async function shuffleChoices(response: Message) {
    if (turn || shuffling) return;
    setShuffling(true);
    try {
      const choices = await newChoices(id, response.id, leaving.current.signal);
      // Only onto the same response, as a Choice picked meanwhile has moved the story on.
      if (choices) setMessages((now) => (now.at(-1)?.id === response.id ? now.with(-1, { ...now.at(-1)!, choices }) : now));
      else setError("No new Choices this time, so the ones there stay.");
    } catch (failure) {
      if (!leaving.current.signal.aborted) setError((failure as Error).message);
    } finally {
      setShuffling(false);
    }
  }

  async function showChoices(next: boolean) {
    try {
      await saveSettings({ showChoices: next });
      setChoosing(next);
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    }
  }

  function openStory() {
    run({ input: "", narration: "" }, [], (show, signal) => playOpening(id, show, signal));
  }

  async function decide() {
    if (turn || deciding) return;
    setDeciding(true);
    try {
      const draft = draftNow();
      const was = draft.trim();
      // Enhancing the Narrator's own words again keeps the player's, so Undo still goes back to what they wrote.
      const own = enhanced?.now === draft ? enhanced.was : draft;
      const now = await decideForMe(id, was, leaving.current.signal);
      // After setDraft, which drops an earlier Enhance's Undo.
      setDraft(now);
      setEnhanced(was ? { was: own, now } : undefined);
      inputBox.current?.focus();
    } catch (failure) {
      if (!leaving.current.signal.aborted) setError((failure as Error).message);
    }
    setDeciding(false);
  }

  function replace(input: string) {
    // The control that asked for this goes with the response, and focus must not fall back to the page.
    story.current!.focus();
    playInput(input, messages.slice(0, -1), messages.at(-1));
  }

  function sendFeedback(event: FormEvent) {
    event.preventDefault();
    const replaces = messages.at(-1);
    if (!feedback.trim() || !replaces) return;
    if (!editing) return replace(feedback);
    story.current!.focus();
    // The edited words show while the Narrator catches the state up with them.
    run({ input: feedback, narration: feedback, replaces, edit: true }, messages.slice(0, -1), (_show, signal) =>
      editResponse(id, replaces.id, feedback, signal),
    );
  }

  function startRewrite(message: Message) {
    if (rewriting === message.id && !editing) return;
    setRewriting(message.id);
    setEditing(false);
    setFeedback("");
    setAsking(false);
  }

  function startEdit(message: Message) {
    if (rewriting === message.id && editing) return;
    setRewriting(message.id);
    setEditing(true);
    setFeedback(message.text);
    setAsking(false);
  }

  function cancelRewrite() {
    setRewriting(undefined);
    setEditing(false);
    setFeedback("");
    // Back in a Stage box can have taken the button away.
    (rewriteButton.current ?? story.current)?.focus();
  }

  function toggleAsking() {
    if (!drawable) return;
    setAsking(!asking);
    setRewriting(undefined);
    setQuestioning(false);
  }

  function toggleQuestioning() {
    if (!askable) return;
    setQuestioning(!questioning);
    setAsking(false);
    setRewriting(undefined);
  }

  function closeQuestion() {
    setQuestioning(false);
    askButton.current?.focus();
  }

  function cancelAsking() {
    setAsking(false);
    setWords("");
    drawButton.current?.focus();
  }

  async function duplicateHere(message: Message) {
    if (duplicating.current) return;
    duplicating.current = true;
    try {
      location.hash = `/play/${(await duplicateFrom(id, message.id)).id}`;
    } catch (failure) {
      setError((failure as Error).message);
    }
    duplicating.current = false;
  }

  /** A failed Turn's text goes back where it was written, as feedback must never be sent as the PC's words. */
  function giveBack(input: string, replaces?: number, edit = false) {
    // A failed Continue leaves the box empty, so the Continue button is back to press again.
    if (replaces === undefined) setDraft(input);
    else if (input) {
      setRewriting(replaces);
      setEditing(edit);
      setFeedback(input);
    }
  }

  // `before` is passed in because the load effect runs this before `messages` is set.
  function playInput(input: string, before: Message[], replaces?: Message) {
    if (!replaces) keepSent(id, { input, basedOn: before.at(-1)?.id ?? 0 });
    return run({ input, narration: "", replaces }, before, (show, signal) =>
      replaces ? replaceResponse(id, replaces.id, input, show, signal) : playTurn(id, input, before.at(-1)?.id ?? 0, show, signal),
    );
  }

  function run(started: TurnInProgress, before: Message[], play: Parameters<typeof startTurn>[2]) {
    setError("");
    setAnnouncement("");
    setRewriting(undefined);
    // Any Turn closes the question, and its answer with it, as both were about the story before it.
    setQuestioning(false);
    setChosenBeat(undefined);
    follow(startTurn(id, started, play), before);
  }

  /** Shows a running Turn, which goes on without this screen. With no `before`, it was started on an earlier visit. */
  async function follow(running: RunningTurn, before?: Message[]) {
    following.current = true;
    unwatchTurn.current = running.watch(setTurn);
    const result = await running.finished;
    keepSent(id);
    if (leaving.current.signal.aborted) return;
    unwatchTurn.current();
    const { replaces, narration, edit } = running.turn;
    let next: (() => void) | undefined;
    if ("messages" in result) {
      const latest = before ? [...before, ...result.messages] : await getMessages(id).catch(() => result.messages);
      settled.current = latest;
      setTurn(undefined);
      setFeedback("");
      setMessages(latest);
      // Streamed text was already read out by the live region, and the Message list isn't live.
      if (!narration) setAnnouncement(result.messages.at(-1)!.text);
      // Read only now, after the last wait, so a move made at any point before goes with it.
      following.current = false;
      const waiting = heldMove.current;
      hold(undefined);
      if (waiting !== undefined) {
        reportEvent("held-move-sent", { save: id });
        next = () => playInput(waiting, latest);
      }
    } else {
      following.current = false;
      setTurn(undefined);
      // A move made on a reply that never saved goes, as the Turn's own move comes back to be sent again.
      if (heldMove.current !== undefined) reportEvent("held-move-dropped", { save: id });
      hold(undefined);
      giveBack(result.input, replaces?.id, edit);
      setError(result.error);
      // A stale Turn means the story moved on without this page.
      getMessages(id).then(setMessages, () => {});
    }
    checkChapter();
    // The left page moves on with the Turn, not once its pictures are drawn.
    pictures.rereadJournal();
    pictures.check();
    next?.();
  }

  // Before the story opens there's no Message for a picture to join.
  const drawable = imagesReady && !turn && messages.length > 0;
  const askable = !turn && messages.length > 0;

  if (loadError) {
    return (
      <Book left={<h1 className="big">Ink & Thread</h1>}>
        <p role="alert" className="error">
          {loadError}
        </p>
        <a className="quiet" href="#/">
          Main Menu
        </a>
      </Book>
    );
  }
  if (!save) return <Book left={null}>{null}</Book>;
  const pc = save.pc.name;
  const { journal, images, requested } = pictures;
  const portraits = journal?.portraits ?? [];
  const portraitOf = (name?: string | null) => portraits.find(({ npc }) => npc === name);
  const latest = messages.at(-1);
  // Not a Message a shared story brought, which nothing replaces.
  const lastResponse = !turn && latest?.role === "narrator" && latest.id > save.sharedUntil ? latest : undefined;
  const replaceable = shuffling ? undefined : lastResponse;
  const scene = images.images.at(-1);
  const told = readable(turn?.replaces ? messages.slice(0, -1) : messages);
  const staged = chatStyle === "stage" && (told.length > 0 || !!turn);
  const sceneImage = (image = scene) => image && <SceneImage id={id} image={image} />;
  const inline = { id, pictures, openNew: openNewImages, refit };
  const requestedRows = (message: Message) => <RequestedRows {...inline} message={message} />;

  const line = (beat: Beat, key: number) => {
    const portrait = portraitOf(beat.speaker);
    return <BeatLine key={key} beat={beat} style={chatStyle} pc={pc} face={portrait && portraitUrl(id, portrait)} />;
  };

  const before = (message: Message) => messages[messages.indexOf(message) - 1];

  const opening = chapterOpenings(chapters, told);
  const unshown = Math.max(0, told.length - shown);

  // Outside the form when the Choices sit in the story, so it names its form.
  const typing = (
    <label className={choosing ? "own-choice" : undefined}>
      <span className="visually-hidden">What does {pc} say or do?</span>
      <textarea
        ref={inputBox}
        form="compose"
        rows={1}
        placeholder={deciding ? "The Narrator is deciding…" : choosing ? "Or write your own…" : `What does ${pc} say or do?`}
        defaultValue={storedDraft(id)}
        // While deciding, the reply would overwrite anything typed.
        readOnly={busy || deciding}
        onChange={(e) => keepDraft(e.target.value)}
        onKeyDown={sendOnEnter}
      />
    </label>
  );
  // Nothing to pick while a Turn writes the next ones, or before the story opens.
  const choiceBlock = choosing && !busy && latest && (
    <ChoiceButtons
      choices={turn ? turn.choices : latest.role === "narrator" ? latest.choices : undefined}
      onChoose={choose}
      onNewChoices={replaceable && (() => shuffleChoices(replaceable))}
    >
      {typing}
    </ChoiceButtons>
  );
  // A small screen's bottom bar would leave the story no room under three Choices. The stage shows one beat, so it keeps them below.
  const inlineChoices = smallScreen && !staged;

  const actions: MessageActions = {
    replay: (message) => {
      setReplaying(message.text);
      setReverting(before(message));
    },
    revert: setReverting,
    duplicate: setDuplicatingFrom,
    toggleChapterEnd: () => setEndingChapter(!endingChapter),
    rewrite: startRewrite,
    edit: startEdit,
    regenerate: () => setRegenerating(true),
  };
  // An empty row while a Turn runs keeps the tools' room, so the story doesn't shift when they come back.
  const controls = (message: Message) => {
    const check = checks.get(message.id);
    return (
      <>
        {check && <CheckResult check={check} />}
        {turn ? (
          <div className="row actions" />
        ) : (
          <MessageControls
            message={message}
            latest={message === latest}
            replaceable={message === replaceable}
            replayable={!!before(message)}
            sharedUntil={save?.sharedUntil ?? 0}
            open={{ rewrite: rewriting === message.id, edit: rewriting === message.id && editing, chapterEnd: endingChapter }}
            rewriteButton={rewriteButton}
            actions={actions}
          />
        )}
      </>
    );
  };

  return (
    <Book
      narrowLeft
      leftFolded={folded}
      left={
        <>
          <button
            type="button"
            className="icon left-toggle"
            title={folded ? "Open the left page" : "Fold the left page away"}
            aria-label="Left page"
            aria-expanded={!folded}
            onClick={() => {
              setFolded(!folded);
              rememberLeftFolded(!folded);
            }}
          >
            {DownIcon}
          </button>
          <Fold>
            <StoryRecap id={id} save={save} journal={journal} portraitOf={portraitOf} />
          </Fold>
        </>
      }
      tabs={<BookTabs id={id} current="Story" />}
    >
      {staged ? (
        <StageBox
          story={story}
          beats={stageBeats(told, turn)}
          chosen={chosenBeat}
          onChoose={setChosenBeat}
          line={line}
          controls={controls}
          rows={requestedRows}
          waiting={!!turn && !(turn.edit && turn.narration)}
          retry={turn?.retry}
        >
          {/* Back should show what that moment looked like, not the newest image. */}
          {(message) => sceneImage(message && images.images.findLast(({ messageId }) => messageId <= message.id))}
        </StageBox>
      ) : (
        <div className="story-view">
          {/* biome-ignore lint/a11y/useSemanticElements: a named div region is a section to assistive tech, and the styles target divs. */}
          <div
            ref={story}
            className={`story chat-${chatStyle}`}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus, or a keyboard can't scroll it.
            tabIndex={0}
            role="region"
            aria-label="Story"
            // Until the Turn is saved, though its Choices may already be there to pick.
            aria-busy={!!turn}
            onScroll={onScroll}
          >
            <div>
              {messages.length === 0 && !turn && (
                <>
                  <p className="muted">{save.startingHook || "The page is blank."}</p>
                  <button type="button" className="quiet" onClick={openStory}>
                    Have the Narrator open the story
                  </button>
                </>
              )}
              {unshown > 0 && (
                <button
                  type="button"
                  className="icon earlier"
                  title={`Show ${plural(Math.min(EARLIER, unshown), "earlier message")}`}
                  aria-label="Show earlier messages"
                  onClick={() => {
                    // The last batch takes the button away, and focus with it.
                    if (unshown <= EARLIER) story.current!.focus();
                    setShown(shown + EARLIER);
                  }}
                >
                  {UpIcon}
                </button>
              )}
              {told.slice(unshown).map((message) => {
                const chapter = opening.heads.get(message.id);
                return (
                  <Fragment key={message.id}>
                    {chapter && (
                      <div className="chapter-head">
                        <h2>Chapter {chapter.numeral}</h2>
                        {chapter.title && <p>{chapter.title}</p>}
                      </div>
                    )}
                    <div className={`message ${message.role}${opening.opens.has(message.id) ? " opens" : ""}`} data-testid={`message-${message.role}`}>
                      {messageBeats(message).map(line)}
                      {controls(message)}
                      <InlineImages {...inline} message={message} pc={pc} />
                    </div>
                  </Fragment>
                );
              })}
              {turn && opening.next.head && (
                <div className="chapter-head">
                  <h2>Chapter {opening.next.head.numeral}</h2>
                  {opening.next.head.title && <p>{opening.next.head.title}</p>}
                </div>
              )}
              {turn?.input && !turn.replaces && (
                <div className="message player">
                  {messageBeats({ role: "player", text: turn.input }).map(line)}
                  <div className="row actions" />
                </div>
              )}
              {/* Mounted before any text arrives, or screen readers would not announce it. */}
              <div aria-live="polite" className={`message narrator${turn && opening.next.opens ? " opens" : ""}`}>
                {turn?.retry && <p className="notice">{turn.retry}</p>}
                {turn?.narration && messageBeats({ role: "narrator", text: turn.narration }).map(line)}
                {/* Until the Turn is done, as the text can pause while the Narrator writes the rest of its reply. An Edit has its own. */}
                {turn && !(turn.edit && turn.narration) && <Writing />}
              </div>
              {inlineChoices && choiceBlock}
              <div ref={room} aria-hidden="true" />
            </div>
          </div>
          {more && (
            // The story's reversed layout puts its newest text at 0.
            <MoreBelow onClick={() => story.current!.scrollTo({ top: 0 })} />
          )}
        </div>
      )}
      <div className="visually-hidden" aria-live="polite">
        {staged && turn ? turn.narration ? messageBeats({ role: "narrator", text: turn.narration }).map(line) : WRITING : <p>{announcement}</p>}
      </div>
      {setupNotice && (
        <p className="notice">
          {setupNotice} The Narrator can't reply until then. <a href={`#/settings/${id}`}>Open Settings</a>
        </p>
      )}
      <ScribeNotice id={id} newest={newest} behind={!turn && !!journal?.behind} />
      {error && (
        <div role="alert" className="error dismissable">
          <p>{error}</p>
          <button type="button" className="quiet" aria-label="Dismiss this error" onClick={() => setError("")}>
            ×
          </button>
        </div>
      )}
      {remaking && (
        <p role="status" className="waiting">
          Making what you told the Narrator to change again…
        </p>
      )}
      {unmadeChanges > 0 && (
        <div role="alert" className="error dismissable">
          <p>
            {unmadeChanges === 1 ? "A change you told the Narrator" : `${unmadeChanges} changes you told the Narrator`} after that Message couldn't be made
            again on the story as it now stands. Tell the Narrator again from the Journal.
          </p>
          <button type="button" className="quiet" aria-label="Dismiss this notice" onClick={() => setUnmadeChanges(0)}>
            ×
          </button>
        </div>
      )}
      <ChapterEnd
        id={id}
        asked={endingChapter}
        offered={chapterOffer}
        turnRunning={!!turn}
        onCancel={() => setEndingChapter(false)}
        onDismissOffer={() => setChapterOffer(false)}
        onEnded={() => {
          checkChapter();
          setEndingChapter(false);
          setChapterOffer(false);
          setAnnouncement("Chapter ended. The next Turn starts a new one.");
        }}
        onError={setError}
      />
      {/* An Edit shows its words at once, so this is all that says the Narrator is still at work. */}
      {turn?.edit && (
        <p role="status" className="waiting drawing">
          <Quilling />
          The Narrator is updating the story…
        </p>
      )}
      {/* Pending covers every picture on the way, Scene Images and portraits too, and only requested ones are counted. */}
      {(images.pending || requested.drawing > 0) && (
        <p role="status" className="waiting drawing">
          {Painting}Drawing{" "}
          {images.name ? `${images.name}${images.drawing?.endsWith("redraw") ? " again" : ""}` : (DRAWING[images.drawing ?? ""] ?? "a picture")}
          {(images.more ?? 0) > 0 && `, then ${plural(images.more!, "more picture")}`}…
        </p>
      )}
      {replaceable && rewriting === replaceable.id && (
        <FeedbackForm editing={editing} feedback={feedback} onFeedback={setFeedback} onSubmit={sendFeedback} onCancel={cancelRewrite} />
      )}
      {asking && drawable && (
        <PictureForm
          id={id}
          drawing={drawing}
          words={words}
          onWords={setWords}
          onDrawn={() => {
            cancelAsking();
            pictures.check();
          }}
          onCancel={cancelAsking}
          onError={setError}
        />
      )}
      {questioning && askable && <QuestionForm id={id} pc={pc} signal={leaving.current.signal} onClose={closeQuestion} onError={setError} />}
      <form id="compose" className="compose" onSubmit={send}>
        {choosing ? !inlineChoices && choiceBlock : typing}
        <div className="compose-actions">
          <button
            ref={drawButton}
            type="button"
            className="icon"
            title={drawable ? "Draw a picture" : `Draw a picture: ${imagesReady ? "wait for the story" : "images are off in Settings"}`}
            aria-label="Draw a picture"
            aria-expanded={asking && drawable}
            aria-disabled={!drawable}
            onClick={toggleAsking}
          >
            {DrawIcon}
          </button>
          <button
            ref={askButton}
            type="button"
            className="icon"
            title={askable ? "Ask the Narrator" : "Ask the Narrator: wait for the story"}
            aria-label="Ask the Narrator"
            aria-expanded={questioning && askable}
            aria-disabled={!askable}
            onClick={toggleQuestioning}
          >
            {AskIcon}
          </button>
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
          <button
            type="button"
            className="icon"
            title={choosing ? "Choices: switch to typing your own" : "Choices: pick from three after each response"}
            aria-label="Choices"
            aria-pressed={choosing}
            aria-disabled={!!turn}
            onClick={switchChoices}
          >
            {ChoicesIcon}
          </button>
          {/* Kept while New Choices come, as one that vanished shifted the toolbar and lost focus. */}
          {choosing && lastResponse?.choices && (
            <button
              type="button"
              className="icon"
              title="New Choices: three others for this response"
              aria-label="New Choices"
              aria-disabled={shuffling}
              onClick={() => shuffleChoices(lastResponse)}
            >
              {ShuffleIcon}
            </button>
          )}
          {shuffling && (
            <span role="status" className="waiting drawing">
              <Quilling />
              New Choices…
            </span>
          )}
          {!choosing && (
            <>
              <button
                type="button"
                className="icon"
                title={hasWords ? "Enhance what you wrote" : "Decide for me"}
                aria-label={hasWords ? "Enhance" : "Decide for me"}
                aria-disabled={!!turn || deciding}
                onClick={decide}
              >
                {DecideIcon}
              </button>
              {enhanced && (
                <button type="button" className="quiet" onClick={() => setDraft(enhanced.was)}>
                  Undo
                </button>
              )}
              {deciding && hasWords && (
                <span role="status" className="waiting drawing">
                  <Quilling />
                  Enhancing…
                </span>
              )}
            </>
          )}
          {!hasWords && (
            <button
              type="button"
              className="icon continue"
              title="Continue: the Narrator moves the story on"
              aria-label="Continue"
              aria-disabled={busy || deciding || shuffling}
              onClick={continueStory}
            >
              {ContinueIcon}
            </button>
          )}
          {held !== undefined && (
            <span role="status" className="waiting drawing">
              <Quilling />
              Sending once the story is saved…
            </span>
          )}
          {/* Not for the Opening, as a page with no Messages has nothing to start it again. Send is back once the Choices come. */}
          {held !== undefined ? (
            // The reply is shown and saving, so this takes back only the move waiting on it.
            <button type="button" className="icon send" title="Take back your move" aria-label="Take back your move" onClick={() => giveHeldBack("taken back")}>
              {StopIcon}
            </button>
          ) : busy && turn && messages.length > 0 ? (
            <button
              type="button"
              className="icon send"
              title="Stop the Narrator"
              aria-label="Stop"
              onClick={() => stopTurn(id).catch((failure: Error) => setError(failure.message))}
            >
              {StopIcon}
            </button>
          ) : (
            (!choosing || hasWords) && (
              // aria-disabled, because a disabled button would drop keyboard focus at every Send.
              <button type="submit" className="icon send" title="Send" aria-label="Send" aria-disabled={busy || deciding || shuffling || !hasWords}>
                {SendIcon}
              </button>
            )
          )}
        </div>
      </form>
      {tips}
      {/* Outside the chat form, as the dialog holds a form of its own. */}
      {telling && <TellTheNarrator id={id} onDone={pictures.rereadJournal} onClose={() => setTelling(false)} />}
      {duplicatingFrom && (
        <ConfirmDialog
          title="Duplicate from this Message?"
          confirm="Duplicate"
          onConfirm={() => duplicateHere(duplicatingFrom)}
          onClose={() => setDuplicatingFrom(undefined)}
        >
          <blockquote>{duplicatingFrom.text}</blockquote>
          <p>A new Save starts with the story up to here, and opens. This story stays as it is.</p>
        </ConfirmDialog>
      )}
      {regenerating && (
        <ConfirmDialog title="Regenerate this response?" confirm="Regenerate" onConfirm={() => replace("")} onClose={() => setRegenerating(false)}>
          <p>The Narrator writes this response again from the start, and the one there now is gone for good.</p>
          <p className="muted">To keep it and change only part, use Rewrite or Edit instead.</p>
        </ConfirmDialog>
      )}
      {reverting && (
        <RevertDialog
          id={id}
          message={reverting}
          before={before(reverting)}
          replay={replaying}
          onClose={() => {
            setReverting(undefined);
            setReplaying(undefined);
          }}
          onReverted={(to, input, remakes) => {
            if (remakes > 0) watchRemakes();
            const kept = messages.filter((message) => message.id <= to);
            setMessages(kept);
            setChosenBeat(undefined);
            checkChapter();
            pictures.rereadJournal();
            pictures.check();
            // The button that opened the dialog goes with the Messages, and focus must not fall back to the page.
            (inputBox.current ?? story.current)?.focus();
            if (input) playInput(input, kept);
            else {
              // Only the latest response's Choices come with the Messages, so the one reverted to needs its own.
              getMessages(id).then(setMessages, () => {});
            }
          }}
        />
      )}
    </Book>
  );
}

/** One beat shows at a time. The rest stay in the DOM, visually hidden, so that a screen reader can reach them all. */
function StageBox(props: {
  story: Ref<HTMLDivElement>;
  beats: StageBeat[];
  chosen: number | undefined;
  onChoose: (beat: number) => void;
  line: (beat: Beat, key: number) => ReactNode;
  controls: (message: Message) => ReactNode;
  rows: (message: Message) => ReactNode;
  waiting: boolean;
  retry?: string;
  children: (message?: Message) => ReactNode;
}) {
  const { beats, chosen, onChoose, waiting } = props;
  const last = beats.length - 1;
  const at = Math.min(chosen ?? openingBeat(beats), last);
  const current = beats[at]!;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a named div region is a section to assistive tech, and the styles target divs.
    <div ref={props.story} className="stage" tabIndex={-1} role="region" aria-label="Story">
      {props.children(current.message)}
      <div className="stage-box">
        {beats.map(({ beat, message }, index) =>
          index === at ? (
            // Focusable, because a long beat has to scroll by keyboard. Beats have no ids, and stay in place, so their position is their key.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            // biome-ignore lint/a11y/noNoninteractiveTabindex: see above
            <div key={index} className={beat.player ? "beat player" : "beat"} tabIndex={0}>
              {props.line(beat, index)}
            </div>
          ) : (
            // A Turn in progress is read out by the live region, so it mustn't be reached twice.
            // biome-ignore lint/suspicious/noArrayIndexKey: beats have no ids, and stay in place, so their position is their key.
            <div key={index} className="visually-hidden" aria-hidden={!message}>
              {props.line(beat, index)}
            </div>
          ),
        )}
        {props.retry && <p className="notice">{props.retry}</p>}
        {waiting && <Writing />}
        {current.message && props.rows(current.message)}
        <div className="row stage-foot">
          <span className="muted">
            Beat {current.number} of {current.of}
          </span>
          <button type="button" className="quiet" aria-disabled={at === 0} onClick={() => at > 0 && onChoose(at - 1)}>
            Back
          </button>
          <button type="button" className="action" aria-disabled={at === last} onClick={() => at < last && onChoose(at + 1)}>
            Next
          </button>
        </div>
        {current.message && props.controls(current.message)}
      </div>
    </div>
  );
}

/** What the story says is being drawn, by the kind of job drawing it. */
const DRAWING: Record<string, string> = {
  scene: "the scene",
  portrait: "a character",
  requested: "the picture you asked for",
  "scene redraw": "a scene again",
  "requested redraw": "a picture again",
  "portrait redraw": "a character again",
  "cover redraw": "the Cover again",
};

// How often the page asks whether a Revert's World Changes are made yet.
const REMAKE_POLL_MS = 3000;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * With `replay`, the Revert goes to `message`, just before the player's words, and sends them again as edited. A Revert to
 * the player's own words goes to `before` and sends them again unchanged, as a Turn can't answer words already there.
 */
function RevertDialog(props: {
  id: string;
  message: Message;
  before?: Message;
  replay?: string;
  onClose: () => void;
  onReverted: (to: number, input: string | undefined, remaking: number) => void;
}) {
  const { id, message, replay } = props;
  const resend = replay === undefined && message.role === "player" ? props.before : undefined;
  const [input, setInput] = useState(replay ?? "");
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<{ messages: number; images: number; portraits: number; worldChanges: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current!.showModal();
    previewRevert(id, message.id).then(setPreview, (failure: Error) => setError(failure.message));
  }, [id, message.id]);

  async function attempt(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  const confirmRevert = () =>
    attempt(async () => {
      const to = (resend ?? message).id;
      const { remaking } = await revert(id, to);
      // Gone if the player pressed Escape while this was in flight, and the Revert happened all the same.
      dialog.current?.close();
      // At once, words to send again included, as the World Changes it makes again run on while the next Turn waits for them.
      props.onReverted(to, replay === undefined ? resend && message.text : input.trim(), remaking);
    });

  const duplicate = () =>
    attempt(async () => {
      location.hash = `/play/${(await duplicateFrom(id, message.id)).id}`;
    });

  return (
    <dialog ref={dialog} onClose={props.onClose} aria-labelledby="revert-title">
      {replay === undefined ? (
        <>
          <h2 id="revert-title">Revert to this Message?</h2>
          <blockquote>{isContinue(message) ? "Continue" : message.text}</blockquote>
        </>
      ) : (
        <>
          <h2 id="revert-title">Edit and replay from here?</h2>
          <textarea aria-label="Your words" rows={4} value={input} onChange={(event) => setInput(event.target.value)} />
        </>
      )}
      {preview && replay !== undefined && (
        <p>
          Sending permanently deletes {preview.messages === 1 ? "this Message" : `this Message and the ${plural(preview.messages - 1, "Message")} after it`}
          {preview.images > 0 && ` and ${plural(preview.images, "image")}`}
          {preview.portraits > 0 && ` and ${plural(preview.portraits, "portrait")}`}, then the Narrator answers your new words.
        </p>
      )}
      {preview && replay === undefined && (
        <p>
          This permanently deletes the {plural(preview.messages, "Message")} after it
          {preview.images > 0 && ` and ${plural(preview.images, "image")}`}
          {preview.portraits > 0 && ` and ${plural(preview.portraits, "portrait")}`}
          {resend ? ", then the Narrator answers it again." : "."}
        </p>
      )}
      {preview && preview.worldChanges > 0 && (
        <p>
          {preview.worldChanges === 1 ? "The World Change" : `The ${preview.worldChanges} World Changes`} you made after it{" "}
          {preview.worldChanges === 1 ? "is" : "are"} made again on the story as it then stands, while the story goes on.
        </p>
      )}
      {replay === undefined && <p className="muted">“Duplicate from here” keeps this story and carries on in a new Save instead.</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {/* Cancel comes first because a modal focuses its first control, and that must not be the deleting one. */}
      <div className="row">
        <button type="button" className="quiet" onClick={() => dialog.current!.close()}>
          Cancel
        </button>
        {replay === undefined && (
          <button type="button" className="quiet" disabled={busy || !preview} onClick={duplicate}>
            Duplicate from here
          </button>
        )}
        <button type="button" className="action" disabled={busy || !preview || (replay !== undefined && !input.trim())} onClick={confirmRevert}>
          {replay === undefined ? "Revert" : "Send"}
        </button>
      </div>
    </dialog>
  );
}
