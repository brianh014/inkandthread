import { drawingFamily, localIsSetUp, promptStyle, type PromptStyle, usableReferences, usesPortraits } from "./graph-builder";
import { artStyleFor } from "./web/art-styles";
import type { ImageAdapter, ImagePayload } from "./image-adapter";
import { errorType, log } from "./logger";
import { type ImageTarget, imageType, OPENING_SNAPSHOT, type Pictured, type Save, SaveNotFound, type SaveStore } from "./save-store";
import type { SettingsStore } from "./settings-store";
import { wholeWord } from "./lore-activation";
import { findPerson, isBody, named, type State, type StateOperation, usualLooks } from "./state-applier";
import type { PictureAsk } from "./world-creation";

export type ImagePipeline = ReturnType<typeof imagePipeline>;

type Npc = State["npcs"][number];
/** `restyled` is everyone whose looks the Turn changed, with null for the PC, whose portrait may be updated to match. */
export type Scene = {
  changed: boolean;
  moved: boolean;
  description: string;
  location: string;
  npcs: Npc[];
  /** Those of `npcs` in view, all of them when not given. */
  inView?: string[];
  wearing: string[];
  portraits: Npc[];
  restyled?: (Npc | null)[];
  /** Each person merged into another this Turn, as [name, into], whose portrait goes with them. */
  merged?: [string, string][];
};
/**
 * A `redraw` key marks what the player asked for by hand, which draws whatever the Settings now say. `npc` is whose
 * portrait it is, null for the PC, and `place` names a scene's, both for telling the player what is drawing.
 */
type Job = {
  kind: string;
  messageId: number;
  draw: (signal: AbortSignal) => Promise<void>;
  redraw?: string;
  scene?: boolean;
  npc?: string | null;
  place?: string;
};
/** `world` is what the player can read of it: the World Overview, or the World Brief before there is one. */
type Cover = { title: string; theme: string; world: string; people?: string[] };
export type ImageKind = "cover" | "portrait";
/** An image held for a world with no Save yet. */
export type EarlyImage = { prompt: string; bytes?: Uint8Array<ArrayBuffer> };
/**
 * At most one image draws per Save. Portraits and Redraws go first, so a Scene Image can use them, and all of them wait
 * their turn, as each was asked for once. Of the scenes only the newest waits, so a run of quick Turns pays for two images.
 */
type Work = { running?: Job & { controller: AbortController }; queue: Job[]; waiting?: Job; drained?: Promise<void> };
/** What one image of a moment is drawn from, with `description` as the prompt before its marks are expanded. */
type Moment = Pick<Scene, "description" | "npcs" | "inView" | "wearing">;

// Sent as the negative prompt, because a Scene Image must not show the player a Check's numbers or dice either.
// shortcut: FLUX.2's graph has no negative prompt, so its painted Art Styles still sign a corner (ticket 256); neither a closing
// "unsigned" line nor an opening crop line in its prompt stopped that on the picture bench. Try again if a new idea comes up.
const AVOID = "text, captions, letters, numbers, signatures, watermarks, dice";
// Not AVOID, as a cover shows its title.
const COVER_AVOID = "captions, author names, subtitles, taglines, labels, character names, signatures, watermarks, dice";

const castOf = ({ scene }: State) => JSON.stringify(scene.visibleCast.toSorted());

/** Compares the structured scene, never a description of it. */
export const movedScene = (before: State, after: State) => before.scene.location !== after.scene.location || castOf(before) !== castOf(after);

export const visibleNpcs = ({ scene, npcs }: State) => scene.visibleCast.flatMap((name) => npcs.filter((npc) => npc.name === name));

/**
 * Who to ask for a portrait after a Turn: only those the page shows, in view or given a spoken line (`speakers`), as someone
 * only spoken of, a painter dead two hundred years, was drawn in the story's own dress. Anyone shown who wasn't in view, or who has
 * become known, and on every move of the Scene everyone shown, so someone missed is drawn then, without paying each Turn after
 * a failure. Someone only spoken of is drawn the first Turn they appear.
 */
export function portraitsDue(before: State, after: State, speakers: string[] = []) {
  const shown = [...after.scene.visibleCast, ...speakers.filter((name) => after.pcKnown.npcs.includes(name))];
  // Someone known is due again only on coming into view, as a voice heard each Turn from behind a door was asked for every Turn.
  const cameIntoView = (name: string) => after.scene.visibleCast.includes(name) && !before.scene.visibleCast.includes(name);
  // Or given their first looks, as an Important Character added with none had no portrait to draw until then.
  const looked = (state: State, name: string) => state.npcs.some((npc) => npc.name === name && usualLooks(npc).trim());
  const firstLooks = (name: string) => before.npcs.some((npc) => npc.name === name) && !looked(before, name) && looked(after, name);
  const due = movedScene(before, after)
    ? shown
    : shown.filter((name) => (!before.pcKnown.npcs.includes(name) && after.pcKnown.npcs.includes(name)) || cameIntoView(name) || firstLooks(name));
  // Not someone named as a body, as a portrait draws them alive.
  const dead = (name: string) => isBody(after, name);
  const bodies = [...new Set(due)].filter(dead).length;
  if (bodies > 0) log.info("images", "No portrait for a body", { bodies });
  return [...new Set(due)].filter((name) => !dead(name)).flatMap((name) => after.npcs.filter((npc) => npc.name === name));
}

/** Who of `operations`' looks updates said their portrait needn't change, every update of theirs saying so. */
export function passingLooks(operations: StateOperation[]) {
  const updates = operations.flatMap((operation) => (operation.op === "update_npc" ? [operation] : []));
  return new Set(updates.filter(({ name }) => updates.every((update) => update.name !== name || update.portrait === false)).map(({ name }) => name));
}

/** Everyone whose looks a Turn changed: an NPC given new looks, and the PC, as null, when what they wear or how they look changed. */
export function restyledBy(before: State, after: State): (Npc | null)[] {
  // By their lasting looks, as wet hair, a mark or a pose redrew one every Turn. Only a change a head and shoulders frame shows, as soot to the wrists redrew a portrait that then drew it on the neck.
  // Never the dead, as a death wound recorded on someone killed redrew their portrait.
  const npcs = after.npcs.filter(
    // Never from no looks, as an Important Character added without looks has the New Story form's portrait, the player's choice.
    (person) =>
      !isBody(after, person.name) &&
      before.npcs.some((npc) => npc.name === person.name && usualLooks(npc).trim() && chestUp(usualLooks(npc)) !== chestUp(usualLooks(person))),
  );
  const pc = JSON.stringify(before.inventory.wearing) !== JSON.stringify(after.inventory.wearing) || before.pcAppearance !== after.pcAppearance;
  return [...(pc ? [null] : []), ...npcs];
}

/** The PC as they look now: the story's appearance for them once it has one, or else their own physicalTraits. */
export const pcNow = <Pc extends Save["pc"]>(pc: Pc, { pcAppearance }: Pick<State, "pcAppearance">): Pc =>
  pcAppearance.trim() ? { ...pc, physicalTraits: pcAppearance } : pc;

/**
 * `outfit` is the form's own words for what the PC wears and carries, before the Narrator has sorted them. Something is
 * always worn, as image models draw anyone they're not told is dressed without a shirt.
 */
export function pcLooks({ name, physicalTraits = "" }: Save["pc"], wearing: string[], outfit = "") {
  // A PC on the form may have no name yet, and an empty search would match between every letter.
  const unnamed = (text: string) => (name ? text.replace(wholeWord(name, "gu"), "this person") : text);
  const traits = unnamed(
    physicalTraits
      .trim()
      .replace(/\s*\n\s*/g, " ")
      .replace(/\.$/, ""),
  );
  const dressed =
    wearing.length > 0
      ? `wearing ${wearing.join(", ")}`
      : outfit.trim()
        ? `fully clothed in what this says they wear, leaving out what they only carry: ${unnamed(outfit.trim().replace(/\s*\n\s*/g, " "))}`
        : "fully clothed in everyday clothes that suit them";
  return [traits, dressed].filter(Boolean).join(", ");
}

const sameWords = (one: string, other: string) => {
  const said = (text: string) => (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((word) => !["a", "an", "the"].includes(word)).join(" ");
  return said(one) !== "" && said(one) === said(other);
};

const FEATURE = /\b(?:skin|skinned|complexion|hair|haired|beard|bearded|mo?ustached?|bald|freckles|freckled)\b/i;
// The hands, whole words only, for the scene marks cut, and with the cuffs on them for chestUp's frame.
const BARE_HANDS = String.raw`hands?|wrists?|fingers?|fingertips?|thumbs?|knuckles?|palms?|(?:finger)?nails?`;
const HANDS = String.raw`${BARE_HANDS}|cuffs?`;
// A lasting mark and the hand it's on, a few words apart at most, as a passing one such as blood is usually the moment's point,
// "one hand on a scarred table" names no mark of theirs, and "a pot of ink in her hand" is a thing they hold. Not one on the
// cuffs, as their ink drew no mark on a face in scenes, and scenes without it lost the detail (bench, PR #410).
const HAND_MARK = new RegExp(
  String.raw`(?<!\p{L}|\bof\s)(?:scars?|scarred|ink|inked|stain(?:s|ed)?|callus(?:es|ed)?|calloused|tattoo(?:s|ed)?|birthmarks?|burns?|burned|burnt)(?!\p{L})(?:[\s-]+[\p{L}'’]+){0,4}?[\s-]+(?:${BARE_HANDS})(?![\p{L}-])`,
  "iu",
);
const HAND_WORD = new RegExp(String.raw`(?<![\p{L}-])(?:${BARE_HANDS})(?![\p{L}-])`, "iu");
// What someone is doing to a thing, an "-ing" word and its object, as "flowing silver hair" or "bleeding into her sleeves" is no
// pose. shortcut: a pose with no object, such as "resting on the desk", is cut with its mark; widen if scenes lose such poses.
const POSE = /^\s+(?!during\s)\p{L}{2,}ing\s+(?:a|an|the|his|her|their|its|some|one|two)\s/iu;

/**
 * Looks without their lasting marks on the hands, as FLUX.2 Klein drew a scar on one palm on the cheek and ink on the knuckles
 * as wounds (ticket 272). The mark goes to the end of its comma item or "with" or "and" part, or to what they are doing, which keeps the words
 * before it only where they say who this is or give skin, hair or beard, as "brown skin ink-stained at the knuckles" keeps the skin.
 */
export function withoutHandMarks(looks: string) {
  // A full stop too, as looks are written as sentences, but only before a space, as in "5.5".
  return looks
    .split(/(?<=[,;]|\.(?=\s))/)
    .reduce((done, item) => {
      const [body = "", end = ""] = /^([\s\S]*?)([,;.]?)$/.exec(item)!.slice(1);
      const [first = "", ...rest] = body.split(/(?=\s+(?:with|and)\s)/);
      const kept = [first, ...rest]
        .map((part) => {
          const mark = HAND_MARK.exec(part);
          if (!mark) return part;
          const before = part.slice(0, mark.index);
          // What they're doing after it stays, as a scene's "ink-stained fingers writing a letter" lost the pose.
          const after = part.slice(mark.index + mark[0].length);
          const pose = POSE.test(after) && !HAND_WORD.test(after) ? after : "";
          return PERSON_WORD.test(before) || FEATURE.test(before)
            ? `${before
                .replace(/(?:\s+(?:who|whose|that))+\s*$/i, "")
                .replace(DANGLING, "")
                .trimEnd()}${pose}`
            : pose;
        })
        .filter((part) => part.trim() && !/^\s*(?:with|and)\s*$/i.test(part));
      if (kept[0] !== undefined && kept[0] !== first) kept[0] = kept[0].replace(/^\s+(?:with|and)\s+/, " ");
      const text = kept.join("");
      // A sentence's last item cut leaves its full stop on the item before.
      return text.trim() ? `${done}${text}${end}` : end === "." ? done.replace(/[,;]$/, ".") : done;
    }, "")
    .trim()
    .replace(/[,;]$/, "");
}

const MARK = /\[([^[\]:]+)(?::([^[\]]*))?\]/g;

/**
 * The words that name someone again, as "the stocky man" of "kneeling, a stocky man in his fifties", with the noun they go by:
 * an "a ... man" or the like opening their looks or one of its parts, so neither a pose nor someone else they hold is taken.
 */
export function shortForm(looks: string) {
  const found = [...looks.matchAll(PERSON)].find(({ index }) => /(?:^|[,;])\s*$/.test(looks.slice(0, index)));
  return found && { again: found[0].replace(/^\S+/, "the"), noun: found[1]!.toLowerCase() };
}

const FILLER = new Set(["a", "an", "the", "his", "her", "their", "of"]);

export const SHAVEN =
  /\b(?:no|without an?|without) (?:\p{L}+ )?(?:beard|mo?ustache|whiskers|goatee)\b|\b(?:beard|mo?ustache|whiskers|goatee) (?:\p{L}+ ){0,2}(?:shaved|shaven|gone)\b/giu;
const BEARD = /\b(?:bearded|beard|goatee|whiskers|stubble|stubbled)\b/i;
const BARE_CHIN = " over a bare, clean-shaven chin";
// Not one already given its chin, as an Update's edit may copy the old prompt's words.
const MOUSTACHE = new RegExp(`(?<![\\p{L}-])mo?ustache(?![\\p{L}-])(?!${BARE_CHIN})`, "iu");

/** A moustache with no beard given a bare chin, as FLUX.2 Klein drew one alone as a full beard, at fixed seeds (ticket 141). */
export const bareChin = (text: string, looks: string) =>
  BEARD.test(looks.replace(SHAVEN, "")) || BEARD.test(text.replace(SHAVEN, "")) ? text : text.replace(MOUSTACHE, (moustache) => `${moustache}${BARE_CHIN}`);

/**
 * The parts of someone's looks that give their skin, hair or beard and that `phrase` leaves out, as a fair-bearded man was drawn
 * dark-bearded from "a gaunt bearded man" though his portrait went in. Only these, as adding the whole looks nearly doubled prompts.
 */
export function missingFeatures(looks: string, phrase: string) {
  const said = (word: string) => new RegExp(`(?<![\\p{L}])${RegExp.escape(word)}`, "iu").test(phrase);
  return looks
    .split(/,|;|\s+with\s+/)
    .flatMap((part) => part.split(/\s+and\s+/))
    .map((part) => part.trim())
    .filter((part) => FEATURE.test(part) && part.split(/\s+/).some((word) => !FILLER.has(word.toLowerCase()) && !said(word)));
}

/**
 * Turns the Narrator's [Name: phrase] marks into its phrases, so no name reaches a model that might letter it into the
 * picture, and says who is pictured. The phrase is all the model reads of them, with only the skin, hair or beard of their
 * stored looks it leaves out, as the whole looks made prompts nearly twice the length the Narrator writes to.
 * `referenced` are those whose portrait reaches the model, in its order: each is pointed at their image by number, and the
 * Narrator's {likeness sentence} is kept only when there is one, so a picture with no portraits is prompted as before.
 */
export function expandMarks(text: string, npcs: Npc[], pcName: string, referenced: Pictured = [], pcAppearance = "") {
  const pictured: Pictured = [];
  const described = new Set<string | null>();
  // The looks each first went in with, to name them again by where no image does (ticket 276).
  const firstLooks = new Map<string | null, string>();
  const whoIs = (mark: string) => (named(pcName, mark.trim()) ? null : findPerson(npcs, mark.trim())?.name);
  let handMarks = 0;
  // `alone` where nothing names the person before it, so the pose left first once the mark opening it is cut has someone doing it.
  const handMarksCut = (looks: string, alone: boolean) => {
    const cut = withoutHandMarks(looks);
    if (cut === looks) return cut;
    handMarks++;
    const mark = HAND_MARK.exec(looks);
    return alone && mark?.index === 0 && POSE.test(looks.slice(mark[0].length)) ? `a person ${cut}` : cut;
  };
  const prompt = text
    // JSON in braces, as DeepSeek once put the scene's fields after the likeness sentence, isn't a likeness sentence.
    .replace(/\s*\{[^{}]*"\s*:[^{}]*(?:\}|$)/g, "")
    // The likeness sentence ends the prompt, and what DeepSeek wrote after it was stray, from "Fill in all fields." to a note on
    // the prompt's length or the reply's own fields, which were drawn.
    // shortcut: a scene sentence put after the braces is cut too; keep it if models write the likeness sentence mid-prompt.
    .replace(/(\{[^{}]*\})[\s\S]*$/, "$1")
    // An unclosed brace at the end counts too, as models sometimes leave the closing one off.
    .replace(/\s*\{([^{}]*)(?:\}|$)/g, (_, likeness: string) => (referenced.length > 0 ? ` ${likeness.trim()}` : ""))
    .replace(MARK, (_, mark: string, phrase: string | undefined, at: number, whole: string) => {
      const brief = (phrase ?? "").trim();
      const isPc = named(pcName, mark.trim());
      const npc = isPc ? undefined : findPerson(npcs, mark.trim());
      if (!isPc && !npc) return handMarksCut(brief, true) || "a person";
      const person = isPc ? null : npc!.name;
      // A described mark after a bare one keeps its words, as "the same person" there drew someone else in their place.
      const firstDescribed = !!brief && !described.has(person);
      if (brief) described.add(person);
      // By their image where there is one, as "the same person" four times over, for four people, drew strangers.
      const image = referenced.indexOf(person) + 1;
      // Not a possessive, as "image 1's arm" is the image's.
      const possessive = /^['’]s\b/.test(whole.slice(at + _.length));
      if (pictured.includes(person) && !firstDescribed) {
        if (image) return pictured.length > 1 && !possessive ? `the same person from image ${image}` : "the same person";
        // By their looks, as "the same person" for each of two people drew the act on the wrong one; their own words when given,
        // as "a woman" again drew a second woman.
        const form = shortForm(handMarksCut(brief, false) || firstLooks.get(person) || "");
        // Not when their noun is anywhere else in the prompt, marked or not, as "the man" beside another man tells no one apart.
        const others = text.replace(MARK, (other, name: string) => (whoIs(name) === person ? "" : other));
        if (!form || new RegExp(`(?<![\\p{L}])${form.noun}(?![\\p{L}])`, "iu").test(others)) return "the same person";
        // Without its own "the" where the prompt has one before the mark, as "behind the [Name]" read "behind the the ...".
        return /(?<![\p{L}])the\s+$/iu.test(whole.slice(0, at)) ? form.again.slice(4) : form.again;
      }
      const first = !pictured.includes(person);
      if (first) pictured.push(person);
      const stored = npc ? npc.appearance : pcAppearance;
      const looks = bareChin(handMarksCut([brief, ...(first ? missingFeatures(stored, brief) : [])].filter(Boolean).join(", "), !image), stored);
      if (looks && !firstLooks.has(person)) firstLooks.set(person, looks);
      if (!image) return looks || "a person";
      // A comma closes the phrase only when the sentence reads on, as in "the person from image 1, a tall woman, kneels".
      const readsOn = /^\s*[a-z]/i.test(whole.slice(at + _.length));
      return looks ? `the person from image ${image}, ${looks}${readsOn ? "," : ""}` : `the person from image ${image}`;
    });
  // A DeepSeek prompt ended with its likeness sentence some sixty times over.
  const sentences = prompt.split(/(?<=[.!?])\s+/);
  // The count only where marks were cut, so a prompt with none reads as before.
  return { prompt: sentences.filter((sentence, at) => sentences.indexOf(sentence) === at).join(" "), pictured, ...(handMarks > 0 && { handMarks }) };
}

export const LIKENESS = "The people from the images are the same people with their faces preserved, dressed and posed as written here.";

const NOT_A_NAME = new Set([
  "The",
  "A",
  "An",
  "Old",
  "Young",
  "Captain",
  "Lady",
  "Lord",
  "Sir",
  "Mr",
  "Mrs",
  "Miss",
  "Doctor",
  "Dr",
  "Father",
  "Mother",
  "Sister",
  "Brother",
  "King",
  "Queen",
  "Prince",
  "Princess",
  "Master",
]);

const marksOf = (prompt: string) => (prompt.match(/\[[^[\]]*\]/g) ?? []).length;
// Someone newly pictured by a noun alone: never "the man", who may be someone already marked, nor "a woman's voice" or "man-sized".
// Its words may be listed with commas, as "a lean, sun-browned woman" was most of the prompts left with no portrait.
const PERSON = /\b(?:a|an|another)\s+(?:[\p{L}-]+,?\s+){0,4}?(woman|girl|man|boy|figure|person)\b(?![\p{L}'’-])/giu;
const NOUN = /\b(woman|girl|man|boy|figure|person)\b(?![\p{L}'’-])/giu;
const KIND = /\b(woman|lady|female|she|girl|man|male|he|his|him|boy)\b/i;
const KINDS: Record<string, string> = { lady: "woman", female: "woman", she: "woman", male: "man", he: "man", his: "man", him: "man" };
// The kind of person looks give, by the first word that says one, as looks start with whom they are of.
const kindOf = (words: string) => {
  const word = KIND.exec(words)?.[1]?.toLowerCase();
  return word === undefined ? undefined : (KINDS[word] ?? word);
};
// A background's by the She or He most of its sentences start with, as those are the PC, while its other words name others:
// "the child of a seamstress and a man" made a woman a man (ticket 153). By its first word of a kind only where no sentence says.
const kindOfBackground = (about: string) => {
  const count = (pronoun: string) => about.match(new RegExp(`(?:^|[.!?;]\\s+)${pronoun}\\b`, "g"))?.length ?? 0;
  const [she, he] = [count("She"), count("He")];
  return she > he ? "woman" : he > she ? "man" : she === 0 ? kindOf(about) : undefined;
};

/**
 * Marks each person of `people`, those in view with a portrait the prompt left unmarked, where it pictures someone new by a noun
 * alone ("a woman inside") that is the only one of its kind in the prompt and fits only one of them, as the PC was drawn as a
 * stranger with no portrait sent (ticket 106). A figure or person only when the prompt pictures no one else and one is left.
 * Text in a mark or the likeness sentence, closed or not, is left alone. `about` is read for the kind only when the looks give none.
 * shortcut: a stranger the prompt pictures as the only one of their kind can be marked as someone in view; check the noun's place if that shows.
 */
export function markByLooks(text: string, people: { name: string; looks: string; about?: string }[]) {
  const left = people.filter(({ name }) => name.trim());
  const nouns = [...text.matchAll(NOUN)].map(([, noun]) => noun!.toLowerCase());
  const marked = /\[[^[\]]*\]/.test(text);
  return text
    .split(/(\[[^[\]]*\]|\{[^{}]*(?:\}|$))/)
    .map((part, at) =>
      at % 2 === 1
        ? part
        : part.replace(PERSON, (phrase: string, found: string) => {
            const noun = found.toLowerCase();
            const sexless = noun === "figure" || noun === "person";
            if (sexless ? marked || nouns.length > 1 || left.length !== 1 : nouns.filter((other) => other === noun).length > 1) return phrase;
            const fits = left.filter(({ looks, about = "" }) => sexless || (kindOf(looks) ?? kindOfBackground(about)) === noun);
            if (fits.length !== 1) return phrase;
            left.splice(left.indexOf(fits[0]!), 1);
            return `[${fits[0]!.name}: ${phrase}]`;
          }),
    )
    .join("");
}

/**
 * Marks each person the prompt names without a [Name: phrase] mark, as a model sometimes writes "Ash, a short man," instead:
 * unmarked, their name would reach the image model and their portrait wouldn't. Text already in a mark or the likeness
 * sentence is left alone, and so is a possessive, as "Ash's boat" doesn't put Ash in the picture.
 */
export function markNames(text: string, npcs: Npc[], pcName: string) {
  // Never an NPC whose name is only a lowercase description, such as "boatman", as marking that word alone broke the phrase it stood in.
  const description = (name: string) => /^\p{Ll}/u.test(name) && !/\p{Lu}/u.test(name);
  const names = [pcName, ...npcs.map(({ name }) => name).filter((name) => !description(name))].filter(Boolean);
  // A first or last name alone, as Narrators shorten names: the last only when no lowercase word, such as "of", joins it to a place.
  // shortcut: titles and articles are listed, so a capitalised word starting a sentence isn't taken for a person; add any that misfire.
  const parts = names
    .flatMap((name) => {
      const words = name.split(" ");
      return words.some((word) => /^\p{Ll}/u.test(word)) ? words.slice(0, 1) : [words[0]!, words.at(-1)!];
    })
    .filter((part) => /^\p{Lu}/u.test(part) && !NOT_A_NAME.has(part) && names.filter((name) => named(name, part)).length === 1);
  const candidates = [...new Set([...names, ...parts])].toSorted((a, b) => b.length - a.length);
  if (candidates.length === 0) return text;
  const pattern = new RegExp(`(?<![\\p{L}'’])(?:${candidates.map((name) => RegExp.escape(name)).join("|")})(?![\\p{L}'’])`, "gu");
  return text
    .split(/(\[[^[\]]*\]|\{[^{}]*\})/)
    .map((part, at) => (at % 2 === 1 ? part : part.replace(pattern, (name) => `[${name}]`)))
    .join("");
}

// What a head and shoulders frame can't show, as an image model squeezes the whole body in to fit a mention of feet.
// Whole words only, as "man-at-arms" names no arm, and no feet in a height, as "5.5 feet" or "six feet tall".
const BELOW_THE_FRAME = new RegExp(
  String.raw`(?<![\p{L}-])(?:${HANDS}|arms?|legs?|knees?|(?<!\d\s*)(?:feet|foot)(?!\s+tall)|barefoot|toes?|boots?|shoes?|sandals?|hose|breeches|trousers|pants|skirt|holding|carrying|clutching|gripping)(?![\p{L}-])`,
  "iu",
);
// Words that say who someone is, which a clause keeps when it goes on to name their hands.
const PERSON_WORD = /(?<![\p{L}-])(?:woman|man|girl|boy|lady|female|male|youth|lad|child|person)(?![\p{L}-])/iu;
const BAREFOOT = /(?<![\p{L}-])barefoot(?![\p{L}-])\s*/giu;
// What's left dangling where a clause is cut, as "a man in boots" is cut to "a man in", or "brown skin ashy at the knuckles" to "... at".
const DANGLING = /(?:\s+(?:in|on|at|to|of|by|across|under|over|with|and|a|an|the|his|her|their|bare|long))+\s*$/iu;

/**
 * Only the looks a head and shoulders frame shows, as a scar on a thumb or ink on the knuckles was drawn on the face (ticket 257).
 * The first clause gives their age and sex, as looks start "a boy of about fourteen", so it is cut only at what the frame can't
 * show, as "a gangly barefoot boy" lost his age, sex and red hair. A later clause naming what the frame can't show keeps only
 * its "with" or "and" phrases that give skin, hair or beard, as "deep brown skin and ink-blackened knuckles" kept the skin, while
 * "paint and plaster under her nails" kept "paint", drawn on the face.
 */
export const chestUp = (looks: string) => {
  // Each clause with the comma, semicolon or full stop that ends it, as looks are written as lists and as sentences; a full
  // stop only before a space, as in "5.5".
  const [head = "", ...rest] = looks.split(/(?<=[,;]|\.(?=\s))/);
  const shown = (clause: string, cut = false) => {
    const [body, end] = [clause.replace(/[,;.]$/, ""), /[,;.]$/.exec(clause)?.[0] ?? ""];
    if (!cut && !BELOW_THE_FRAME.test(body)) return clause;
    const [first = "", ...parts] = (cut ? body.replace(BAREFOOT, "") : body).split(/(?=\s+(?:with|and)\s)/);
    // Cut from a hand's mark where one leads to it, as "brown skin ink-stained at the knuckles" kept "ink-stained" for the face,
    // but only where the words before it still say who this is, as "a scarred old man raising his hands" names the man after it.
    const below = BELOW_THE_FRAME.exec(first);
    const mark = HAND_MARK.exec(first);
    const before = mark && first.slice(0, mark.index);
    const at = mark && before && (PERSON_WORD.test(before) || FEATURE.test(before)) ? Math.min(below?.index ?? Infinity, mark.index) : below?.index;
    // A later clause's first words only where they say who this is or give skin, hair or beard, as "a broad-shouldered woman with calloused hands".
    const kept = cut || PERSON_WORD.test(first) || FEATURE.test(first) ? (below ? first.slice(0, at!).replace(DANGLING, "").trimEnd() : first) : "";
    const others = parts.filter((part) => !BELOW_THE_FRAME.test(part) && (cut || FEATURE.test(part)));
    const text = [kept, ...others].join("");
    return text.trim() ? `${kept.trim() ? text : text.replace(/^\s*(?:with|and)\s/, " ")}${end}` : end === "." ? "." : "";
  };
  return [shown(head, true), ...rest.map((clause) => shown(clause))]
    .join("")
    .replace(/[,;]?(?:\.)+/g, ".") // a sentence's last clause left out keeps its full stop
    .replace(/^\.\s*/, "")
    .trim()
    .replace(/[,;]$/, "");
};

const portraitPrompt = (looks: string, style: PromptStyle) =>
  style === "keywords"
    ? `head and shoulders portrait, one person, plain background, ${chestUp(looks)}`
    : `A head and shoulders portrait of one person, ${chestUp(looks)}, facing the viewer against a plain neutral background in soft even light.`;

// The opening of the world and of each person only, as a whole World Overview and the player's long descriptions made a prompt of nearly a thousand words, and the image model lost the cover in it.
const COVER_WORLD_WORDS = 80;
const COVER_PERSON_WORDS = 40;
const opening = (text: string, words: number) => text.split(/\s+/).filter(Boolean).slice(0, words).join(" ");

export const coverPrompt = ({ title, theme, world, people = [] }: Cover) =>
  `The front cover of a novel: dramatic, eye-catching cover art of a charged moment that captures the story's premise, its people in dynamic poses in a vivid place from its world, with bold composition, dramatic lighting and rich detail. Letter its title as part of the artwork, in the upper third of the cover. The title is this JSON string, spelled exactly: ${JSON.stringify(title)}
The title is the only writing anywhere on the cover: no author name, subtitle, tagline, label, name or any other words.
Theme: ${theme}
The world: ${opening(world, COVER_WORLD_WORDS)}${people.length > 0 ? `\nShow these people on the cover, the first in front as its hero, each looking as described: ${people.map((looks) => `(${opening(looks, COVER_PERSON_WORDS)})`).join(" ")}` : ""}`;

const ELECTRIC_ERA =
  /\b(?:19[2-9]\d|20\d\d)s?\b(?!\s*BCE?\b)|\b(?:present|modern)[- ]day\b|\bcontemporary\b|\b(?:mid|late)[- ](?:20th|twentieth)[- ]century\b|\b(?:21st|twenty-first)[- ]century\b/i;
const BURNS =
  /\b(?:flames?|flaming|burns?|burning|fires?|fire(?:light|lit|side|place)|blaz(?:e|es|ing)|smok(?:e|es|ing)|gutter(?:s|ing)|flicker(?:s|ing)?|sconces?|brackets?|lit torch(?:es)?)\b/i;
/**
 * An Image Prompt with an electric torch called a flashlight, as an image model draws a torch burning: one its own words make
 * electric anywhere, a bare one only in an era that has them, and not where anything in the prompt burns.
 * shortcut: so a torch by a fire stays a torch; tell them apart by their own words if it shows.
 */
export function flashlights(prompt: string, era = "") {
  const cased = (found: string, word: string) => (/^\p{Lu}/u.test(found) ? word[0]!.toUpperCase() + word.slice(1) : word);
  const electric = prompt
    .replace(/\bhead[- ]?torch(es)?\b/gi, (found, many?: string) => cased(found, many ? "headlamps" : "headlamp"))
    .replace(/\b(?:(hand|pen|pocket)|electric|battery)[- ]torch(es)?\b/gi, (found, kind?: string, many?: string) =>
      cased(found, [kind?.toLowerCase(), many ? "flashlights" : "flashlight"].filter(Boolean).join(" ")),
    )
    .replace(/\btorch[- ]?beam(s)?\b/gi, (found, many?: string) => cased(found, many ? "flashlight beams" : "flashlight beam"));
  if (!ELECTRIC_ERA.test(era) || BURNS.test(electric)) return electric;
  return electric
    .replace(/\btorchlight\b(?!\s+(?:procession|parade|march))/gi, (found) => cased(found, "flashlight beam"))
    .replace(/(?<!\b(?:welding|cutting|soldering|butane|propane|gas|tiki|bamboo|olympic|blow)[- ])\btorch(es)?\b(?![- ]?lit\b)/gi, (found, many?: string) =>
      cased(found, many ? "flashlights" : "flashlight"),
    );
}

/** `text` with each of `names` taken out, as a name in an image prompt gets lettered into the picture. */
export const unnamed = (names: string[], text: string) =>
  names.filter(Boolean).reduce((words, name) => words.replace(wholeWord(name, "gu"), "someone"), text.trim());

/**
 * The PC, unless `withPc` is false, and the Important Characters the player put on it, as a cover shows them, by looks alone. `ref` is whose portrait each is drawn from: null for the PC.
 * shortcut: a character with no description is left off, and one is only as drawn as their description says, ask for looks if covers miss them.
 */
export function coverPeople(
  pc: Save["pc"],
  wearing: string[],
  characters: { name: string; description: string; ref?: string; onCover?: boolean }[],
  outfit = "",
  withPc = true,
) {
  const names = [pc.name, ...characters.map(({ name }) => name)];
  const hero = withPc ? [{ looks: pcLooks(pc, wearing, outfit), ref: null as string | null | undefined }] : [];
  const others = characters.filter(({ onCover = true }) => onCover);
  const people = [...hero, ...others.map(({ description, ref }) => ({ looks: unnamed(names, description), ref }))];
  return people.filter(({ looks }) => looks);
}

// Besides the PC, so a cover isn't crowded.
const COVER_NPCS = 3;

/** A Cover as the story stands, for the Gallery's Update and for a story that has none. */
export function storyCover(saves: SaveStore, id: string, nudge?: string): Extract<PictureAsk, { kind: "cover" }> {
  const { pc, title, theme, artStyle, importantCharacters, pcOnCover } = saves.read(id);
  const state = saves.latestState(id);
  const { inventory, npcs, scene, worldBrief, pcKnown } = state;
  const looksOf = (name: string) => {
    const npc = npcs.find((each) => each.name === name);
    return npc ? usualLooks(npc).trim() : "";
  };
  // Those the player put on the Cover, as the story shows them now if met. A Save from before kept no list, so it shows the PC and those met lately.
  const people = importantCharacters
    ? coverPeople(
        pcNow(pc, state),
        inventory.wearing,
        importantCharacters.map((character) => ({ ...character, description: looksOf(character.name) || character.description })),
        "",
        pcOnCover,
      ).map(({ looks }) => looks)
    : [
        pcLooks(pcNow(pc, state), inventory.wearing),
        ...[...new Set([...scene.visibleCast, ...saves.recentCast(id)])]
          .filter((name) => pcKnown.npcs.includes(name))
          .slice(0, COVER_NPCS)
          .map(looksOf),
      ].filter(Boolean);
  return { kind: "cover", title, theme, world: worldBrief, artStyle, era: state.era, ...(nudge && { nudge }), people };
}

/** `people` are the portraits of those it shows, the PC's first, so each looks like themselves. */
// No style_preset in any payload: each Image Prompt carries its own Art Style, as the text model writes the whole of it.
// shortcut: an image from before that has no Art Style in its prompt, so its Redraw draws without one, Update writes it in.
// Every prompt is the text model's own, which says what any portraits are for: nothing is added to it here.
const coverPayload = (prompt: string, people: ImagePayload["reference_images"]): ImagePayload => ({
  prompt,
  negative_prompt: COVER_AVOID,
  aspect_ratio: "2:3",
  reference_images: people,
  style_preset: "",
});

/** `face` is the portrait being updated, so the new one keeps that face, as its prompt says. */
const portraitPayload = (prompt: string, face: ImagePayload["reference_images"] = []): ImagePayload => ({
  prompt,
  negative_prompt: AVOID,
  aspect_ratio: "1:1",
  reference_images: face,
  style_preset: "",
});

/** The adapters' messages are written to be shown, but a failed connection is Bun's own, which has a `code`. */
export function shownFailure(error: unknown) {
  const { code, message } = error as Error & { code?: string };
  return code ? "The image model can't be reached. Make sure it's running." : message;
}

type Role = ImagePayload["reference_images"][number]["role"];
const reference = (role: Role, image: { bytes: Uint8Array; mediaType: string } | null | undefined) => (image ? [{ role, ...image }] : []);

/**
 * Decides when a Scene Image or portrait is drawn, and draws it in the background. Jobs live in memory, so stopping the
 * server loses the one in flight: its Turn stands and that scene just has no image, which is cheaper than redrawing it.
 */
/** Writes a Cover's or portrait's Image Prompt for the image model's family. `template` is a plain one, which tests draw from in place of a text model. */
export type PictureWriter = (ask: PictureAsk, style: PromptStyle, template: string, signal: AbortSignal) => Promise<string>;
/** Checks a moment's Image Prompt makes sense before it is drawn, and gives it back, changed or not. */
export type PictureReviewer = (
  description: string,
  style: PromptStyle,
  signal: AbortSignal,
  /** Those in view whose portrait can be sent and whom the prompt doesn't mark. */
  cast?: { name: string; looks: string }[],
  /** The story's words the picture is of, to tell them by. */
  moment?: string,
) => Promise<string>;

export function imagePipeline(
  saves: SaveStore,
  adapters: Record<ReturnType<SettingsStore["read"]>["imageProvider"], ImageAdapter>,
  settings: SettingsStore,
  writePicture: PictureWriter = async (_ask, _style, template) => template,
  reviewPicture: PictureReviewer = async (description) => description,
) {
  /** Waits to be called, so a held image can start drawing as soon as its prompt is written. */
  const writer = (ask: PictureAsk) => async (signal: AbortSignal) => {
    const style = promptStyle(settings.read());
    const template = ask.kind === "cover" ? coverPrompt(ask) : portraitPrompt(ask.looks, style);
    // A portrait's writer sees only the looks its frame shows, as one told of a thumb scar or inky knuckles drew them on the face.
    const looks = ask.kind === "portrait" ? { looks: chestUp(ask.looks) } : {};
    if (ask.kind === "portrait" && looks.looks !== ask.looks) {
      const words = (text = "") => text.split(/\s+/).filter(Boolean).length;
      log.info("images", "Portrait looks kept to its frame", { wordsLeftOut: words(ask.looks) - words(looks.looks) });
    }
    const styled = { ...ask, ...looks, artStyle: artStyleFor(ask.artStyle, drawingFamily(settings.read())) };
    // The Art Style first, as the text model would have put it.
    const written = await writePicture(styled, style, [styled.artStyle.trim(), template, ask.nudge?.trim()].filter(Boolean).join("\n"), signal);
    // Never a cover's, as its title is lettered from the prompt.
    return ask.kind === "cover" ? written : electricTorches(written, ask.era);
  };

  const electricTorches = (written: string, era?: string) => {
    const prompt = flashlights(written, era);
    const torches = (text: string) => text.match(/torch/gi)?.length ?? 0;
    if (prompt !== written) log.info("images", "Torches named as flashlights", { count: torches(written) - torches(prompt) });
    return prompt;
  };

  const work = new Map<string, Work>();
  // shortcut: in memory, so a restart forgets a failed Redraw, which leaves the old image anyway.
  const failures = new Map<string, string>();
  // shortcut: kept in memory like the jobs, so a restart forgets which portraits are out of date, keep it in the Save if that bites.
  const outOfDate = new Set<string>();
  /** The looks each portrait's last update was drawn from. shortcut: in memory, so a restart forgets them; store them if a portrait is left from looks taken back. */
  const drawnFrom = new Map<string, string>();
  /** Portraits whose looks changed again while they were being updated. */
  const changedSince = new Set<string>();
  // shortcut: in memory and one per Save, so a restart or a second failure loses it, and that picture was never drawn anyway.
  const requestFailures = new Map<string, { error: string; words: string }>();
  let session = 0;
  // Pictures for the New Story form, which no Save's work holds, so the app doesn't quit while one is paid for.
  let drawingEarly = 0;

  // Below, only the error's type and status go to the Server Log, as an image model's message can repeat the Image Prompt.
  const about = (id: string, { kind, messageId }: Pick<Job, "kind" | "messageId">) => ({ save: id, kind, message: messageId });
  const queued = (id: string, job: Job) => {
    log.verbose("images", "Image queued", () => about(id, job));
    return job;
  };
  const dropped = (id: string, job: Job, reason: string) => log.info("images", "Image dropped", { ...about(id, job), reason });

  const adapter: ImageAdapter = async (payload, signal) => {
    const { imageProvider, imageModel, storyInLog } = settings.read();
    if (storyInLog) {
      const { reference_images, ...asked } = payload;
      log.story("images", "Image prompt", { ...asked, references: reference_images.map(({ role }) => role) });
    }
    const started = Date.now();
    let outcome = "failed";
    try {
      const image = await adapters[imageProvider](payload, signal);
      outcome = "drawn";
      return image;
    } finally {
      if (signal.aborted) outcome = "stopped";
      log.verbose("images", "Image request", () => ({
        provider: imageProvider,
        model: imageModel,
        references: payload.reference_images.length,
        outcome,
        ms: Date.now() - started,
      }));
    }
  };

  function ready() {
    const current = settings.read();
    // An unfinished setup is silent too, as there is no image to report failing.
    const setUp = current.imageProvider === "local" ? localIsSetUp(current) : current.imageModel && current.imageApiKey;
    return current.imagesEnabled && setUp;
  }

  /**
   * The PC comes first, then the NPCs in the prompt's order, so a model that takes few references, such as Klein, drops an
   * NPC rather than the PC. A portrait of someone not in the picture can get pasted into it, so only those pictured go in.
   * No earlier Scene Image goes in, as FLUX.2 copied its people, poses and clothing into the new one whatever the prompt said.
   */
  const references = (id: string, pictured: Pictured) =>
    [...(pictured.includes(null) ? [null] : []), ...pictured.filter((name) => name !== null)].flatMap((person) =>
      reference(person === null ? "pc" : "npc", saves.portraitOf(id, person)).map((image) => ({ person, image })),
    );

  /**
   * Who of `pictured` has a portrait that reaches the image model, in the order that numbers their images and sends them.
   * Simple Local keeps a family's first few or none, in the prompt's order, as FLUX.2 Klein put image 1's face on whoever the
   * prompt described first and drew two people as one (ticket 143).
   * shortcut: OpenRouter's model limit and an advanced workflow's slots aren't known here, so all count, PC first as the API cuts the
   * last and a workflow may wire {{reference_1}} as the PC; pass the limit in, for the prompt's order there too, if two merge on them.
   */
  const referenced = (id: string, pictured: Pictured) => {
    const people = references(id, pictured);
    const current = settings.read();
    if (current.imageProvider !== "local" || current.comfyMode !== "simple") return people.map(({ person }) => person);
    const images = people.map(({ image }) => image);
    const kept = people.slice(0, usableReferences(current, images).length).map(({ person }) => person);
    return pictured.filter((person) => kept.includes(person));
  };

  const scenePayload = (id: string, prompt: string, pictured: Pictured): ImagePayload => {
    const people = references(id, pictured);
    const reference_images = referenced(id, pictured).map((person) => people.find((each) => each.person === person)!.image);
    return { prompt, negative_prompt: AVOID, aspect_ratio: "16:9", reference_images, style_preset: "" };
  };

  // `byNoun` off for a picture the player asked for, as the stranger they name may share a kind with someone in view.
  async function drawMoment(id: string, messageId: number, { description: written, npcs, inView, wearing }: Moment, signal: AbortSignal, byNoun = true) {
    const { pc } = saves.read(id);
    const pcName = pc.name;
    const style = promptStyle(settings.read());
    // Before the review, which keeps every mark.
    const marked = markNames(written, npcs, pcName);
    const { pictured: shown } = expandMarks(marked, npcs, pcName);
    const unmarked = [null, ...npcs.map(({ name }) => name).filter((name) => inView?.includes(name) ?? true)].filter((person) => !shown.includes(person));
    // Only those with a portrait to send, as a mark does nothing else, and only prose has marks.
    const portrayed =
      style === "prose"
        ? // Beside those already marked, whose portraits take the model's places first.
          referenced(id, [...shown, ...unmarked])
            .filter((person) => unmarked.includes(person))
            .map((person) =>
              person === null
                ? { name: pcName, looks: pcLooks(pcNow(pc, saves.latestState(id)), wearing) }
                : { name: person, looks: npcs.find(({ name }) => name === person)!.appearance },
            )
        : [];
    // Within the Settings' count with those marked, as the review marked all four in view of a prompt that marked none.
    // shortcut: the first in view, the PC first; pick by who the moment names if the wrong ones get the places.
    const cast = portrayed.slice(0, Math.max(0, settings.read().scenePeople - shown.length));
    const moment = cast.length > 0 ? saves.messages(id).find((message) => message.id === messageId)?.text : undefined;
    const reviewed = await reviewPicture(marked, style, signal, cast, moment);
    // Those the review left unmarked, by a noun only they fit, the PC's sex also from their background, as their looks may not say it.
    // All in view, not only the cast, as a man the count left out was the one the noun meant and the PC's face went on him (ticket 153).
    // That can mark past the Settings' count, but only someone the prompt already pictures. Only the cast where the scene doesn't say
    // who is in view, as then everyone known counts. The PC's kind from their traits alone, as "wearing his old coat" made a woman a man.
    const marks = expandMarks(reviewed, npcs, pcName).pictured;
    const left = (inView !== undefined ? portrayed : cast)
      .filter(({ name }) => !marks.includes(name === pcName ? null : name))
      .map(({ name, looks }) =>
        name === pcName ? { name, looks: pcNow(pc, saves.latestState(id)).physicalTraits ?? "", about: pc.background ?? "" } : { name, looks },
      );
    const description = byNoun ? markByLooks(reviewed, left) : reviewed;
    if (description !== reviewed)
      log.info("images", "Unmarked people marked by a noun", { left: left.length, marked: marksOf(description) - marksOf(reviewed) });
    // Twice, as who is pictured decides which portraits go in, and those decide how each mark is written.
    const { pictured } = expandMarks(description, npcs, pcName);
    const pcAppearance = pcNow(pc, saves.latestState(id)).physicalTraits ?? "";
    // Added where the Narrator wrote none, as a model that left it out had its portraits' faces and clothes go unheld.
    const portraits = referenced(id, pictured);
    const ended = description.trimEnd();
    const likeness = portraits.length === 0 || /\{(?![^{}]*"\s*:)/.test(ended) ? "" : `${/[.!?]$/.test(ended) ? "" : "."} {${LIKENESS}}`;
    const { prompt: expanded, handMarks } = expandMarks(`${ended}${likeness}`, npcs, pcName, portraits, pcAppearance);
    const prompt = electricTorches(expanded, saves.latestState(id).era);
    const bareChins = prompt.split(BARE_CHIN).length - description.split(BARE_CHIN).length;
    if (bareChins > 0) log.info("images", "Scene prompt given bare chins for the image model", { bareChins });
    if (handMarks) log.info("images", "Hand marks left out of a scene prompt's looks", { handMarks });
    const bytes = await adapter(scenePayload(id, prompt, pictured), signal);
    // Counted before storing, as the player has paid for it whether or not its Message is still there.
    session++;
    return { prompt, pictured, bytes };
  }

  async function drawScene(id: string, messageId: number, scene: Scene, signal: AbortSignal) {
    const { prompt, pictured, bytes } = await drawMoment(id, messageId, scene, signal);
    saves.addSceneImage(id, messageId, scene.location, bytes, prompt, pictured);
    log.info("images", "Image drawn", about(id, { kind: "scene", messageId }));
  }

  async function drawPortrait(id: string, messageId: number, npc: Npc | undefined, signal: AbortSignal, early?: Promise<EarlyImage>) {
    const held = await early;
    if (held?.bytes) {
      saves.addPortrait(id, messageId, null, held.bytes, held.prompt);
      return log.info("images", "Image drawn", about(id, { kind: "portrait", messageId }));
    }
    const name = npc?.name ?? null;
    const { pc: started, artStyle, theme, worldBrief } = saves.read(id);
    const state = saves.latestState(id);
    const pc = pcNow(started, state);
    const looks = npc ? usualLooks(npc) : pc.physicalTraits?.trim() && pcLooks(pc, state.inventory.wearing);
    if (!looks || saves.portraitOf(id, name)) return;
    const prompt = await writer({ kind: "portrait", looks, theme, world: worldBrief, artStyle, era: state.era })(signal);
    const bytes = await adapter(portraitPayload(prompt), signal);
    session++;
    // The New Story form's portrait may have come in while this one drew, and a person has only one.
    if (saves.portraitOf(id, name)) return log.info("images", "Portrait not kept, as one came in while it drew", about(id, { kind: "portrait", messageId }));
    saves.addPortrait(id, messageId, name, bytes, prompt);
    log.info("images", "Image drawn", about(id, { kind: "portrait", messageId }));
  }

  async function drawCover(id: string, messageId: number, signal: AbortSignal) {
    if (saves.read(id).hasCover) return;
    const prompt = await writer(storyCover(saves, id))(signal);
    // Read now, as the PC's portrait queued before this has just been drawn.
    const bytes = await adapter(coverPayload(prompt, reference("pc", saves.portraitOf(id, null))), signal);
    session++;
    if (saves.read(id).hasCover) return log.info("images", "Cover not kept, as one came in while it drew", about(id, { kind: "cover", messageId }));
    saves.setCover(id, bytes, prompt);
    log.info("images", "Image drawn", about(id, { kind: "cover", messageId }));
  }

  /** The same kind of request that made the image, so only the prompt, the Art Style and the Settings can differ. */
  function redrawPayload(id: string, { kind, ref }: ImageTarget, messageId: number, prompt: string, keepFace = false) {
    if (kind === "scene" || kind === "requested") {
      const state = saves.snapshot(id, messageId);
      // An image from before this kept no record, and was drawn from the PC and the cast, numbered PC first.
      // shortcut: one drawn on Simple Local before ticket 143 whose prompt described an NPC before the PC redraws their faces swapped; rare.
      const pictured = saves.pictured(id, { kind, ref }) ?? [null, ...visibleNpcs(state).map(({ name }) => name)];
      return scenePayload(id, prompt, pictured);
    }
    if (kind === "cover") return coverPayload(prompt, reference("pc", saves.portraitOf(id, null)));
    if (!keepFace) return portraitPayload(prompt);
    // From the original, so the face doesn't drift through copies of copies.
    const bytes = saves.original(id, ref) ?? saves.portrait(id, ref);
    const mediaType = imageType(bytes);
    const role = saves.portraits(id).find((portrait) => portrait.id === ref)?.npc === null ? "pc" : "npc";
    return portraitPayload(prompt, reference(role, mediaType && { bytes, mediaType }));
  }

  const redrawKey = (id: string, { kind, ref }: ImageTarget) => `${id}/${kind}/${ref}`;
  const requestKey = (id: string) => `${id}/requested`;

  function isRedrawing(id: string, key: string) {
    const jobs = work.get(id);
    return !!jobs && [...jobs.queue, jobs.running].some((job) => job?.redraw === key);
  }

  async function drawIfReady(job: Job, signal: AbortSignal) {
    if (job.redraw || ready()) await job.draw(signal);
  }

  async function drain(id: string, jobs: Work) {
    while (jobs.queue.length > 0 || jobs.waiting) {
      const job = jobs.queue.shift() ?? jobs.waiting!;
      if (job === jobs.waiting) jobs.waiting = undefined;
      const controller = new AbortController();
      jobs.running = { ...job, controller };
      log.verbose("images", "Image started", () => about(id, job));
      await drawIfReady(job, controller.signal).catch((error) => {
        if (error instanceof SaveNotFound) dropped(id, job, "the Save is gone");
        else if (!controller.signal.aborted) log.error("images", "Image failed", { ...about(id, job), ...errorType(error) });
      });
      log.verbose("images", "Image finished", () => about(id, job));
    }
    work.delete(id);
  }

  function enqueue(id: string, add: (jobs: Work) => void) {
    const busy = work.get(id);
    const jobs: Work = busy ?? { queue: [] };
    add(jobs);
    if (busy || (jobs.queue.length === 0 && !jobs.waiting)) return;
    work.set(id, jobs);
    jobs.drained = drain(id, jobs);
  }

  /**
   * Draws someone's portrait again as they look now, keeping their face, as the Gallery's Update does. Someone with no
   * portrait yet is left to their first. One the player uploaded is replaced too, as they turned this on.
   */
  function updatePortrait(id: string, npc: Npc | null, wearing: string[]) {
    const portrait = saves.portraits(id).find((candidate) => candidate.npc === (npc?.name ?? null));
    if (!portrait) return;
    const { pc: started, theme, worldBrief, artStyle } = saves.read(id);
    const state = saves.latestState(id);
    const pc = pcNow(started, state);
    // Chest up, as the text model moved what the frame can't show, soot on the wrists, onto the neck.
    const looks = npc ? chestUp(usualLooks(npc)) : pc.physicalTraits?.trim() && pcLooks(pc, wearing);
    if (!looks) return;
    const ask = { kind: "portrait" as const, looks, theme, world: worldBrief, artStyle, era: state.era };
    const target = { kind: "portrait" as const, ref: portrait.id };
    const key = redrawKey(id, target);
    const same = drawnFrom.get(key) === looks;
    if (isRedrawing(id, key)) {
      // Already drawing from looks since changed, such as a reply's the player has rewritten: again when the Scene next moves.
      if (same) changedSince.delete(key);
      else {
        changedSince.add(key);
        log.info("images", "Portrait update put off", about(id, { kind: "portrait", messageId: portrait.messageId }));
      }
      return;
    }
    if (same && !outOfDate.has(key)) return;
    if (pipeline.redraw(id, target, portrait.messageId, ask)) {
      drawnFrom.set(key, looks);
      log.info("images", "Portrait updated to new looks", about(id, { kind: "portrait", messageId: portrait.messageId }));
    }
  }

  // Whose portrait each Save has asked for since this server started, null for the PC: one asked for and lost with a server that
  // stopped, as the phone app's does when the phone stops it, is asked for again, but one that failed waits for the Scene to move.
  const asked = new Map<string, Set<string | null>>();
  // The Saves whose missing Cover this server has asked for, so a failed one isn't drawn again every Turn.
  const coverAsked = new Set<string>();
  const portraitJob = (id: string, messageId: number, npc?: Npc, early?: Promise<EarlyImage>): Job => {
    asked.set(id, (asked.get(id) ?? new Set()).add(npc?.name ?? null));
    return queued(id, { kind: "portrait", messageId, npc: npc?.name ?? null, draw: (signal) => drawPortrait(id, messageId, npc, signal, early) });
  };

  const pipeline = {
    /** The request a Scene Image's prompt is drawn from, so the picture bench redraws a stored one as the app would. */
    scenePayload,
    /** Whose portraits a Scene Image sends, in its images' order, so the picture bench renumbers a stored prompt to it. */
    referenced,
    ready: () => Boolean(ready()),
    /** Whether any Save, or the New Story form, has a picture drawing or waiting. */
    busy: () => work.size > 0 || drawingEarly > 0,

    /**
     * A Cover or a portrait, for a world that has no Save yet. Its prompt holds only what the player reads, as
     * nothing here knows the World Bible. Undefined when images are off, and a failure is the caller's to report.
     */
    async drawEarly(kind: ImageKind, prompt: string, signal: AbortSignal, people: { role: "pc" | "npc"; bytes: Uint8Array }[] = []) {
      if (!ready()) return undefined;
      const references = people.flatMap(({ role, bytes }) => reference(role, imageType(bytes) && { bytes, mediaType: imageType(bytes)! }));
      const payload = kind === "cover" ? coverPayload(prompt, references) : portraitPayload(prompt);
      drawingEarly++;
      try {
        const bytes = await adapter(payload, signal);
        session++;
        return bytes;
      } finally {
        drawingEarly--;
      }
    },

    writer,

    /** False when that image is already being redrawn. Jobs live in memory, so stopping the server loses this one too, and the old image stands. */
    /**
     * `prompt` is the player's own, or for an Update, what to write a new one from when the job's turn comes. An Update of a
     * portrait keeps its face, as the player wants the same person as they are now, and is written as an edit of the image
     * its face comes from when that image surely reaches the model.
     */
    redraw(id: string, target: ImageTarget, messageId: number, prompt: string | PictureAsk) {
      const keepFace = typeof prompt !== "string" && (target.kind === "portrait" || target.kind === "original");
      // OpenRouter's and Wiro's image models take the reference too; a ComfyUI workflow or an SD checkpoint may not.
      const takesFace = settings.read().imageProvider !== "local" || usesPortraits(settings.read());
      const was = keepFace && takesFace ? saves.originalPrompt(id, target.ref) : undefined;
      // The player's own prompt for a portrait that has been replaced draws from the original's face too, as nothing else holds it.
      const fromOriginal = typeof prompt === "string" && target.kind === "portrait" && takesFace && !!saves.original(id, target.ref);
      // Without the old prompt to edit, a portrait drawn from its face is told the face is all it takes from it.
      const asked = typeof prompt !== "string" && prompt.kind === "portrait" && keepFace ? { ...prompt, ...(was ? { was } : { face: true }) } : prompt;
      const write = typeof asked === "string" ? undefined : writer(asked);
      const key = redrawKey(id, target);
      if (isRedrawing(id, key)) return false;
      failures.delete(key);
      const kind = `${target.kind} redraw`;
      const shown = saves.gallery(id).find((image) => image.kind === target.kind && image.ref === target.ref);
      const what = target.kind === "portrait" || target.kind === "original" ? { npc: shown?.npc ?? null } : { place: shown?.caption || undefined };
      const draw = async (signal: AbortSignal) => {
        try {
          const written = write ? await write(signal) : (prompt as string);
          const bytes = await adapter(redrawPayload(id, target, messageId, written, keepFace || fromOriginal), signal);
          session++;
          saves.replaceImage(id, target, written, bytes);
          if (changedSince.delete(key)) outOfDate.add(key);
          else outOfDate.delete(key);
          log.info("images", "Image drawn", about(id, { kind, messageId }));
        } catch (error) {
          if (!signal.aborted && !(error instanceof SaveNotFound)) {
            failures.set(key, shownFailure(error));
            if (keepFace && target.kind === "portrait") outOfDate.add(key);
            changedSince.delete(key);
          }
          throw error;
        }
      };
      enqueue(id, (jobs) => jobs.queue.push(queued(id, { kind, messageId, draw, redraw: key, ...what })));
      return true;
    },

    redrawState(id: string, target: ImageTarget) {
      const key = redrawKey(id, target);
      return { redrawing: isRedrawing(id, key), failure: failures.get(key) ?? "" };
    },

    /**
     * An image the player asked for by hand, which joins `messageId` and waits its turn, as their one press must not be dropped.
     * `write` makes the Image Prompt, so the player needn't wait for it. A failure is held for the player, and only the step that failed
     * reaches the log, as a provider's error can repeat the prompt and the story.
     */
    drawRequested(
      id: string,
      messageId: number,
      words: string,
      moment: Omit<Moment, "description">,
      write: (signal: AbortSignal) => Promise<{ text: string; title: string }>,
    ) {
      requestFailures.delete(id);
      const draw = async (signal: AbortSignal) => {
        let step = "writing its prompt";
        try {
          const { text: description, title } = await write(signal);
          step = "drawing it";
          const { prompt, pictured, bytes } = await drawMoment(id, messageId, { ...moment, description }, signal, false);
          saves.addRequestedImage(id, messageId, words || title.trim().slice(0, 80) || "The current scene", bytes, prompt, pictured);
          log.info("images", "Image drawn", about(id, { kind: "requested", messageId }));
        } catch (error) {
          if (signal.aborted || error instanceof SaveNotFound) return;
          log.error("images", `A requested image failed ${step}.`, { ...about(id, { kind: "requested", messageId }), ...errorType(error) });
          requestFailures.set(id, { error: `The picture wasn't drawn. ${shownFailure(error).replace(/\.?$/, ".")}`, words });
        }
      };
      enqueue(id, (jobs) => jobs.queue.push(queued(id, { kind: "requested", messageId, draw, redraw: requestKey(id) })));
    },

    /** Reading a failure takes it, so it's told once. */
    takeRequestFailure(id: string) {
      const failure = requestFailures.get(id);
      requestFailures.delete(id);
      return failure;
    },

    /** Settles once the Save has no picture left to draw, for the log's follow-up times. */
    drawn: (id: string) => work.get(id)?.drained ?? Promise.resolve(),

    /** How many requested images are on the way. */
    drawing(id: string) {
      const jobs = work.get(id);
      return jobs ? [...jobs.queue, jobs.running].filter((job) => job?.redraw === requestKey(id)).length : 0;
    },

    /**
     * The PC's portrait outlives every Revert, so no Message holds it. Nothing here may delay the new Save. An `early`
     * portrait waits in the queue, so a Turn can neither draw a second nor miss it as a reference. If it came to nothing, one is drawn.
     * With `coverComing`, the form's Cover is still to land, so none is drawn for the story while it does.
     */
    saveCreated(id: string, early?: Promise<EarlyImage>, coverComing = false) {
      if (coverComing) coverAsked.add(id);
      // Not with images off, which would mark the PC as asked for, and a Turn once they're on draws them.
      if (ready() || early) enqueue(id, (jobs) => jobs.queue.push(portraitJob(id, OPENING_SNAPSHOT, undefined, early)));
    },

    /**
     * The Turn has already committed, so nothing here may throw into it. A job does nothing for someone who has a
     * portrait, so a person missed while images were off, or by a failed generation, is drawn when the Scene next moves.
     */
    sceneChanged(id: string, messageId: number, scene: Scene) {
      const { drawScenes, updatePortraits } = settings.read();
      // First, so a job for the merged name finds the portrait and draws none.
      const moved = (scene.merged ?? []).filter(([from, to]) => saves.renamePortrait(id, from, to)).length;
      if (moved > 0) log.info("images", "Portraits moved to merged names", { save: id, count: moved });
      // Nothing is asked for or marked as asked while images are off, so those missed are drawn once the player turns them on.
      const on = ready();
      enqueue(id, (jobs) => {
        if (on) {
          // Who has no portrait and was never asked for one by this server, as a queue lost when it stopped left the story faceless
          // until the Scene moved. Read before the Turn's own jobs mark theirs as asked.
          const before = asked.get(id);
          const state = saves.latestState(id);
          const missing = scene.npcs.filter(
            ({ name }) =>
              !!scene.inView?.includes(name) &&
              !before?.has(name) &&
              !scene.portraits.some((npc) => npc.name === name) &&
              !saves.portraitOf(id, name) &&
              !isBody(state, name),
          );
          const pcMissing = !scene.moved && !before?.has(null) && !saves.portraitOf(id, null);
          if (missing.length > 0 || pcMissing) log.info("images", "Missing portraits asked for", { save: id, count: missing.length + (pcMissing ? 1 : 0) });
          if (scene.moved || pcMissing) jobs.queue.push(portraitJob(id, OPENING_SNAPSHOT));
          jobs.queue.push(...[...scene.portraits, ...missing].map((npc) => portraitJob(id, messageId, npc)));
          // A story begun with images off has no Cover, drawn after the portraits, as it shows the PC's face. Only one with a title, which a Cover letters.
          const { hasCover, title } = coverAsked.has(id) ? { hasCover: true, title: "" } : saves.read(id);
          if (!hasCover && title.trim()) {
            coverAsked.add(id);
            log.info("images", "Missing cover asked for", { save: id });
            jobs.queue.push(queued(id, { kind: "cover", messageId, draw: (signal) => drawCover(id, messageId, signal) }));
          }
        }
        // A lone word, such as one object named alone, was drawn as that thing with no place or people.
        // shortcut: only a lone word in lower case, the fragment a reply sent, as tests draw from one capitalised word; count words if a real one shows.
        const fragment = /^\p{Ll}\S*$/u.test(scene.description.trim());
        // No words too, as a reply cut where it ran on never wrote its picture's prompt, and a placeholder of underscores drew a
        // motorcycle.
        const wordless = !/\p{L}/u.test(scene.description);
        // Nor the place's own name, as "the camp" alone drew a forest campsite in a desert story; in lower case, as a fragment is told.
        const placeOnly = /^\p{Ll}/u.test(scene.description.trim()) && sameWords(scene.description, scene.location);
        if (drawScenes && scene.changed && (fragment || wordless || placeOnly))
          log.info("images", "Scene picture skipped", { save: id, message: messageId, words: scene.description.match(/\p{L}+/gu)?.length ?? 0 });
        if (drawScenes && scene.changed && !wordless && !fragment && !placeOnly) {
          if (jobs.waiting) dropped(id, jobs.waiting, "a newer scene");
          jobs.waiting = queued(id, {
            kind: "scene",
            messageId,
            scene: true,
            place: scene.location || undefined,
            draw: (signal) => drawScene(id, messageId, scene, signal),
          });
        }
      });
      if (!updatePortraits) return;
      // A portrait whose update failed is tried again when the Scene moves, as missing portraits are.
      const stale = scene.moved
        ? saves
            .portraits(id)
            .filter(({ id: ref }) => outOfDate.has(redrawKey(id, { kind: "portrait", ref })))
            .flatMap(({ npc }) => (npc === null ? [null] : scene.npcs.filter(({ name }) => name === npc)))
        : [];
      pipeline.restyled(id, [...new Set([...(scene.restyled ?? []), ...stale])], scene.wearing);
    },

    /** Updates the portraits of those whose looks changed, when the player has Update portraits on. */
    restyled(id: string, people: (Npc | null)[], wearing: string[]) {
      // Only when images are on, as a Redraw draws whatever the Settings say, and nobody asked for this one.
      if (settings.read().updatePortraits && ready()) for (const person of people) updatePortrait(id, person, wearing);
    },

    /**
     * Draws again the portraits updated from looks that a Rewrite, Regenerate, Edit or Revert has taken back, those before it being
     * `before`. With `started`, the state the replaced reply began from, only of those whose looks that reply had changed, as what
     * the new one changes is its own to draw.
     */
    takenBack(id: string, before: State, started?: State) {
      const after = saves.latestState(id);
      const changed = started && new Set(restyledBy(started, before).map((person) => person?.name ?? null));
      const updated = new Set(
        saves
          .portraits(id)
          .filter(({ id: ref }) => drawnFrom.has(redrawKey(id, { kind: "portrait", ref })))
          .map(({ npc }) => npc),
      );
      const people = restyledBy(before, after).filter((person) => updated.has(person?.name ?? null) && (changed?.has(person?.name ?? null) ?? true));
      if (people.length > 0) log.info("images", "Portraits' looks taken back", { save: id, count: people.length });
      pipeline.restyled(id, people, after.inventory.wearing);
    },

    /** Whether `messageId`'s Scene Image is still on the way. */
    sceneDrawing(id: string, messageId: number) {
      const jobs = work.get(id);
      return [jobs?.waiting, jobs?.running].some((job) => job?.scene && job.messageId === messageId);
    },

    /**
     * Drops every job for a Message after `messageId`, for when those Messages or the whole Save go. Cancelling is not
     * billed, and a job that finishes regardless finds its Message gone, as Message ids are never reused.
     */
    forget(id: string, messageId: number, reason: string) {
      const jobs = work.get(id);
      if (!jobs) return;
      const gone = [...jobs.queue, jobs.waiting, jobs.running].filter((job) => job && job.messageId > messageId);
      for (const job of gone) dropped(id, job!, reason);
      jobs.queue = jobs.queue.filter((job) => job.messageId <= messageId);
      if (jobs.waiting && jobs.waiting.messageId > messageId) jobs.waiting = undefined;
      if (jobs.running && jobs.running.messageId > messageId) jobs.running.controller.abort();
    },

    /**
     * While anything is on the way, `drawing` is the kind of job drawing now, or next, `name` what it is of, and `more`
     * how many wait after it. A portrait is named only once the PC knows them, so it can't give away someone yet to come.
     * shortcut: `more` counts a portrait job for someone who already has one, which finishes at once, check first if the count misleads.
     */
    status: (id: string) => {
      const jobs = work.get(id);
      if (!jobs) return { pending: false, session };
      const all = [jobs.running, ...jobs.queue, jobs.waiting].filter((job) => job !== undefined);
      const next = all[0];
      const name =
        next?.place ??
        (next?.npc === null ? saves.read(id).pc.name : next?.npc && saves.latestState(id).pcKnown.npcs.includes(next.npc) ? next.npc : undefined);
      return { pending: true, session, drawing: next?.kind ?? "", name, more: Math.max(all.length - 1, 0) };
    },
  };
  return pipeline;
}
