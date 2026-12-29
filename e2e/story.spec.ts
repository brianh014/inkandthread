import { expect, type Locator, type Page, test } from "@playwright/test";
import { join } from "node:path";
import { growStory, hideChoices, openStory, sendTurn, STORY_WINDOW, showChoicesAgain } from "./support";

const PC_INPUT = /say or do\?$/;
const IMPORTANT = "Nell Brack";

/** The left page's Story Time, newest Loose End and newest Recent Character. The fake Narrator changes each every Turn. */
const leftPage = (page: Page) => {
  const firstIn = (heading: string) => page.getByRole("heading", { name: heading }).locator("~ ul > li").first();
  return [page.getByTestId("story-time"), firstIn("Loose Ends"), firstIn("Recent Characters").getByRole("img")] as const;
};
const leftPageNow = async (page: Page) => {
  const [time, looseEnd, character] = leftPage(page);
  await expect(character).toBeVisible();
  return [await time.textContent(), await looseEnd.textContent(), await character.getAttribute("alt")] as const;
};

/** Plays one Turn with `send` and checks the story and every left page panel moved on. No `input` is a Continue. */
async function playTurn(page: Page, send: () => Promise<unknown>, input?: string) {
  const narrator = page.getByTestId("message-narrator");
  const players = page.getByTestId("message-player");
  const [narrated, played, before] = [await narrator.count(), await players.count(), await leftPageNow(page)];

  await send();

  await expect(narrator).toHaveCount(narrated + 1);
  await expect(players).toHaveCount(played + 1);
  if (input) await expect(players.last()).toHaveText(input);
  else await expect(players.last().getByRole("separator", { name: "The story continues" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: PC_INPUT })).toHaveValue("");
  const [time, looseEnd, character] = leftPage(page);
  await expect(time).not.toHaveText(before[0]!);
  await expect(looseEnd).not.toHaveText(before[1]!);
  await expect(character).not.toHaveAttribute("alt", before[2]!);
}

/** Waits for every picture still being drawn. */
const picturesDone = (page: Page) => expect(page.getByRole("status").filter({ hasText: /^Drawing/ })).toHaveCount(0, { timeout: 20_000 });

/** Each picture in `scope` is a real image the server serves, not a placeholder or a broken link. */
async function expectRealImages(page: Page, scope: Locator) {
  const images = await scope.getByRole("img").all();
  for (const image of images) {
    await image.scrollIntoViewIfNeeded();
    const src = await image.evaluate((element: HTMLImageElement) => element.currentSrc || element.src);
    const response = await page.request.get(src);
    expect(response.ok(), src).toBe(true);
    expect(response.headers()["content-type"], src).toMatch(/^image\//);
  }
  return images.length;
}

/** The items of the Journal list under `heading`, all of them, past "Show more". */
async function journalItems(page: Page, heading: string | RegExp) {
  const list = page.getByRole("heading", { name: heading }).locator("~ ul").first();
  const more = list.locator("+ button.show-more");
  while (await more.isVisible()) await more.click();
  return list.locator("> li");
}

async function journal(page: Page) {
  await page.getByRole("link", { name: "Journal" }).click();
  await expect(page.getByRole("heading", { name: "Journal", level: 1 })).toBeVisible();
  const counts = { facts: await (await journalItems(page, /knows$/)).count(), looseEnds: await (await journalItems(page, "Loose Ends")).count() };
  return counts;
}

test.afterEach(showChoicesAgain);

test("a story makes and shows everything: pictures, characters, Turns, a Question, a Chapter and the Journal", async ({ page }) => {
  test.setTimeout(90_000);
  await hideChoices(page);

  // The wizard, with an Important Character of the player's own.
  await page.goto("/#/new");
  await page.getByRole("button", { name: "Add a character" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(IMPORTANT);
  await page.getByRole("textbox", { name: "Description", exact: true }).fill("An old woman who mends nets on the quay.");
  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");
  const pc = await page.getByLabel("What is your character's name?").inputValue();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Generate the world" }).click();

  // The world's overview shows the Cover and every portrait it drew.
  await expect(page.getByRole("img", { name: "The cover of your story" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Your PC's portrait" })).toBeVisible();
  await expect(page.getByRole("img", { name: `${IMPORTANT}'s portrait` })).toBeVisible();
  await expectRealImages(page, page.locator("main"));
  await page.getByRole("button", { name: "Begin" }).click();

  // The Opening: a reply, its Scene Image, and the left page filled.
  const story = page.getByRole("region", { name: "Story" });
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
  await picturesDone(page);
  await expect(story.getByRole("img", { name: /^Scene Image/ }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recently" }).locator("+ p")).not.toBeEmpty();
  const journalBefore = await journal(page);
  await page.getByRole("link", { name: "Story" }).click();

  // Turns: typed, decided by the Narrator, and a Continue with no words.
  const input = page.getByRole("textbox", { name: PC_INPUT });
  await playTurn(page, () => input.fill("I walk to the harbour.").then(() => page.getByRole("button", { name: "Send" }).click()), "I walk to the harbour.");
  await page.getByRole("button", { name: "Decide for me" }).click();
  await expect(input).not.toHaveValue("");
  const decided = await input.inputValue();
  await playTurn(page, () => page.getByRole("button", { name: "Send" }).click(), decided);

  // Words in the box: Enhance rewrites them, Undo puts them back, and they wait while the player is elsewhere.
  const continueButton = page.getByRole("button", { name: "Continue" });
  await input.fill("I look around.");
  await expect(continueButton).toBeHidden();
  await page.getByRole("button", { name: "Enhance" }).click();
  await expect(input).not.toHaveValue("I look around.");
  // Enhanced twice, Undo still goes back to the player's own words, not the first Enhance.
  const once = await input.inputValue();
  await page.getByRole("button", { name: "Enhance" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  await expect(input).not.toHaveValue(once);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(input).toHaveValue("I look around.");
  await expect(page.getByRole("button", { name: "Undo" })).toBeHidden();
  await page.getByRole("link", { name: "Journal" }).click();
  await page.getByRole("link", { name: "Story" }).click();
  await expect(input).toHaveValue("I look around.");
  await input.fill("");
  await expect(continueButton).toBeVisible();

  // A Question is answered and changes nothing in the story.
  await page.getByRole("button", { name: "Ask the Narrator" }).click();
  await page.getByPlaceholder(/know about this place/).fill("Who keeps the lighthouse?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.locator("p.answer");
  await expect(answer).not.toHaveText(/thinking/);
  await expect(answer).not.toBeEmpty();
  await page.getByRole("button", { name: "Close" }).click();

  // Draw a picture adds a Scene Image of the scene.
  await picturesDone(page);
  const scenes = story.getByRole("img", { name: /^(Scene Image|Picture): / });
  const sceneCount = await scenes.count();
  await page.getByRole("button", { name: "Draw a picture" }).click();
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(scenes).toHaveCount(sceneCount + 1, { timeout: 20_000 });

  // Ending the Chapter: the next Turn opens Chapter II.
  await page.getByRole("button", { name: "End the chapter here" }).last().click();
  await page.getByRole("button", { name: "End the chapter", exact: true }).click();
  await playTurn(page, () => page.getByRole("button", { name: "Continue" }).click());
  await expect(story.getByRole("heading", { name: "Chapter II" })).toBeVisible();

  // Every picture and portrait in the story is real, folded ones too once opened.
  await picturesDone(page);
  const folded = story.locator("details:not([open]) > summary");
  while ((await folded.count()) > 0) await folded.first().click();
  const storyPictures = await story.locator("details > summary", { hasText: /^Picture/ }).count();
  const portraits = await story.locator("details > summary", { hasText: /^Portrait: / }).count();
  expect(portraits).toBeGreaterThan(0);
  expect(await expectRealImages(page, story)).toBe(storyPictures + portraits);
  await expectRealImages(page, page.getByRole("heading", { name: "Recent Characters" }).locator("~ ul"));

  // The Journal: the PC with a portrait and status, the story so far, and every character with a portrait and who they are.
  const after = await journal(page);
  expect(after.facts).toBe(journalBefore.facts + 3);
  expect(after.looseEnds).toBe(journalBefore.looseEnds + 3);
  const pcEntry = page.locator(".journal > .person.pc");
  await expect(pcEntry.getByRole("img", { name: pc })).toBeVisible();
  await expect(pcEntry.locator(".about")).not.toBeEmpty();
  await expect(page.getByRole("heading", { name: "Story Time" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent summary" }).locator("xpath=following::p[1]")).not.toHaveText("Nothing recent yet.");
  await expect(page.getByRole("heading", { name: "Story Summary" }).locator("xpath=following::p[1]")).not.toHaveText("Nothing to look back on yet.");
  const characters = await journalItems(page, "Characters");
  const names: string[] = [];
  for (const character of await characters.all()) {
    const portrait = character.getByRole("img");
    await expect(portrait).toBeVisible();
    names.push((await portrait.getAttribute("alt"))!);
    await expect(character.locator(".about")).not.toBeEmpty();
  }
  expect(names).toContain(IMPORTANT);
  await expectRealImages(page, page.locator(".journal"));
  // The ended Chapter has the title the Narrator gave it.
  await expect(page.getByRole("heading", { name: "Chapters" }).locator("+ ol").getByRole("button")).toHaveText(["Chapter 2 · in progress", /^Chapter 1 · \S/]);

  // The Gallery: the Cover, the PC and every character, and each Scene Image.
  await page.getByRole("link", { name: "Gallery" }).click();
  await expect(page.getByRole("img", { name: "Cover" })).toBeVisible();
  const gallery = (heading: string) => page.getByRole("heading", { name: heading }).locator("+ ul");
  const galleryNames = await gallery("Characters")
    .getByRole("img")
    .evaluateAll((images) => images.map((image) => image.getAttribute("alt")));
  expect(galleryNames.toSorted()).toEqual([pc, ...names].toSorted());
  await expect(gallery("Scenes").getByRole("img")).toHaveCount(storyPictures);
  await expectRealImages(page, page.locator("main"));
});

test("pictures landing under a reply leave its words where they are, and a story opened again shows only its latest scene", async ({ page }) => {
  await openStory(page);
  await picturesDone(page);
  await sendTurn(page, "I follow the shore.");
  await picturesDone(page);
  const story = page.getByRole("region", { name: "Story" });
  const open = story.locator("details.inline-image[open]");
  await expect(open.getByRole("img").first()).toBeVisible();
  const [area, words] = [(await story.boundingBox())!, (await page.getByTestId("message-player").last().boundingBox())!];
  expect(Math.abs(words.y - area.y)).toBeLessThan(3);

  await page.reload();
  await expect(open).toHaveCount(1);
  await expect(open.locator("summary")).toContainText("Picture:");
  await expect(page.getByTestId("message-narrator").last().locator("details.inline-image[open]")).toHaveCount(1);
});

test("a picture that finishes late shows where the player is reading, and under its own response after a refresh", async ({ page }) => {
  await openStory(page);
  await picturesDone(page);
  const narrator = page.getByRole("region", { name: "Story" }).getByTestId("message-narrator");
  const asked = (message: Locator) => message.locator("details > summary", { hasText: "Picture: The lamps on the sea wall" });

  // The page hears of no new picture asked for until let go, as if it took minutes to draw.
  let held = true;
  await page.route(/\/saves\/[^/]+\/requested-images$/, async (route) => {
    if (!held || route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), images: [], drawing: 1 } });
  });
  await page.getByRole("button", { name: "Draw a picture" }).click();
  await page.getByPlaceholder(/Describe what you want/).fill("The lamps on the sea wall");
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await sendTurn(page, "I follow the shore.");
  await sendTurn(page, "I climb toward the light.");

  held = false;
  await expect(asked(narrator.last())).toHaveCount(1, { timeout: 20_000 });
  await expect(asked(narrator.first())).toHaveCount(0);

  await page.reload();
  await expect(asked(narrator.first())).toHaveCount(1);
  await expect(asked(narrator.last())).toHaveCount(0);
});

test("the wizard asks before removing an Important Character and before regenerating the world", async ({ page }) => {
  await page.goto("/#/new");
  await page.getByRole("button", { name: "Add a character" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(IMPORTANT);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const remove = page.getByRole("button", { name: /^Remove / });
  const removeDialog = page.getByRole("dialog", { name: `Remove ${IMPORTANT}?` });

  await remove.click();
  await removeDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue(IMPORTANT);
  await remove.click();
  await removeDialog.getByRole("button", { name: "Remove" }).click();
  await expect(name).toHaveCount(0);

  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Generate the world" }).click();
  const regenerate = page.getByRole("button", { name: "Regenerate" });
  const regenerateDialog = page.getByRole("dialog", { name: "Regenerate this world?" });
  await regenerate.click();
  await regenerateDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(regenerateDialog).toHaveCount(0);
  await regenerate.click();
  await regenerateDialog.getByRole("button", { name: "Regenerate" }).click();
  // Rebuilt, and the dialog doesn't come back with the page's foot.
  await expect(page.getByRole("button", { name: "Begin" })).toBeVisible();
  await expect(regenerateDialog).toHaveCount(0);
});

test("Your Stories opens a story, and a Duplicate is a second one", async ({ page }) => {
  const { title } = await openStory(page);

  await page.goto("/#/load");
  const listed = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: `Open ${title}` }) });
  await expect(listed.first()).toBeVisible();
  const before = await listed.count();
  await page
    .getByRole("button", { name: `Duplicate ${title}` })
    .first()
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Duplicate" }).click();
  await expect(listed).toHaveCount(before + 1);

  await page
    .getByRole("link", { name: `Open ${title}` })
    .first()
    .click();
  await expect(page).toHaveURL(/#\/play\//);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
});

/** Imports a file on Your Stories and opens the Save it made, found by id, as every fake story has the same title. */
async function openImport(page: Page, file: string) {
  const ids = async () => ((await (await page.request.get("/saves")).json()) as { saves: { id: string }[] }).saves.map(({ id }) => id);
  const before = await ids();
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText(/^Imported /)).toBeVisible();
  const made = (await ids()).find((id) => !before.includes(id));
  await page.goto(`/#/play/${made}`);
}

test("Share downloads a story at its opening or from where you are now, and Import a Save brings either back to play", async ({ page }) => {
  const { title } = await openStory(page);
  const id = page.url().split("/").at(-1)!;
  await sendTurn(page, "I look around the quay.");
  /** Shares this story, found by id as every fake story has the same title, and imports what it downloads. */
  const shareAndImport = async (from: string | RegExp) => {
    await page.goto("/#/load");
    const listed = page.getByRole("listitem").filter({ has: page.locator(`a[href="#/play/${id}"]`) });
    await listed.getByRole("button", { name: `Share ${title}` }).click();
    const dialog = page.getByRole("dialog", { name: `Share ${title}?` });
    await dialog.getByRole("radio", { name: from }).check();
    const [shared] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Share" }).click()]);
    expect(shared.suggestedFilename()).toMatch(/\.zip$/);
    await expect(page.getByText(`Shared ${title}.`)).toBeVisible();
    await openImport(page, (await shared.path())!);
  };

  // At its opening, the import plays from the start.
  await shareAndImport("Cover and portraits");
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
  await expect(page.getByTestId("message-player")).toHaveCount(0);

  // From where you are now, it carries the whole story, whose Messages can't be Reverted, and play goes on after them.
  await shareAndImport(/^Where you are now/);
  await expect(page.getByTestId("message-narrator")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Revert to this Message/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Regenerate" })).toHaveCount(0);
  await sendTurn(page, "I walk on.");
  await expect(page.getByRole("button", { name: "Regenerate" })).toHaveCount(1);
});

test("Start Over opens the New Story form filled in from a Save's first step, with no pictures", async ({ page }) => {
  const { title } = await openStory(page);

  await page.goto("/#/load");
  const listed = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: `Open ${title}` }) })
    .first();
  const brief = (await listed.locator(".brief").textContent())!;
  const pcName = (await listed.locator("p.muted").first().textContent())!;
  await page
    .getByRole("button", { name: `Start Over from ${title}` })
    .first()
    .click();

  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.getByLabel("What is your story called?")).toHaveValue(title);
  await expect(page.getByLabel("Describe your world and story")).toHaveValue(brief);
  await expect(page.getByLabel("What is your character's name?")).toHaveValue(pcName);
  await expect(page.getByLabel("What is your character wearing and carrying?")).toHaveValue("");
  await expect(page.getByRole("img")).toHaveCount(0);
});

test("Duplicate from here asks first, and then opens the copy", async ({ page }) => {
  await openStory(page);
  const story = page.url();
  const duplicate = page.getByRole("button", { name: /^Duplicate from this Message/ }).first();

  await duplicate.click();
  await page.getByRole("dialog", { name: "Duplicate from this Message?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(story);

  await duplicate.click();
  await page.getByRole("dialog", { name: "Duplicate from this Message?" }).getByRole("button", { name: "Duplicate" }).click();
  await expect(page).not.toHaveURL(story);
  await expect(page).toHaveURL(/#\/play\//);
});

test("the latest response can be edited, rewritten and regenerated, and the story reverted, to the Opening or to the player's own words", async ({ page }) => {
  await openStory(page);
  const narrator = page.getByTestId("message-narrator");
  const regenerate = page.getByRole("button", { name: "Regenerate" });
  await page.getByRole("textbox", { name: PC_INPUT }).fill("I knock on the door.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(narrator).toHaveCount(2);
  await expect(regenerate).toBeVisible();

  // An Edit puts the player's own words in place of the response.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit the response" }).fill("The door creaks open.");
  await page.getByRole("button", { name: "Save the edit" }).click();
  await expect(regenerate).toBeVisible();
  await expect(narrator.last()).toHaveText("The door creaks open.");

  // A Rewrite and a Regenerate each replace it, still one response to the Turn.
  await page.getByRole("button", { name: "Rewrite", exact: true }).click();
  await page.getByRole("textbox", { name: "What should the Narrator change?" }).fill("Make it raining.");
  await page.getByRole("button", { name: "Rewrite the response" }).click();
  await expect(narrator.last()).not.toHaveText("The door creaks open.");
  await expect(regenerate).toBeVisible();
  await regenerate.click();
  await page.getByRole("dialog", { name: "Regenerate this response?" }).getByRole("button", { name: "Regenerate" }).click();
  await expect(regenerate).toBeVisible();
  await expect(narrator).toHaveCount(2);

  // A Revert to the Opening takes the Turn away.
  await page
    .getByRole("button", { name: /^Revert to this Message/ })
    .first()
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Revert", exact: true }).click();
  const player = page.getByTestId("message-player");
  await expect(narrator).toHaveCount(1);
  await expect(player).toHaveCount(0);

  // A Revert to the player's own words has the Narrator answer them again.
  for (const words of ["I knock on the door.", "I wait."]) await sendTurn(page, words);
  await expect(narrator).toHaveCount(3);

  await page.getByRole("button", { name: /^Revert to this Message: I knock/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("then the Narrator answers it again");
  await dialog.getByRole("button", { name: "Revert", exact: true }).click();

  await expect(page.getByRole("button", { name: "Regenerate" })).toBeVisible();
  await expect(player).toHaveCount(1);
  await expect(player).toContainText("I knock on the door.");
  await expect(narrator).toHaveCount(2);
});

test("on a phone, a Journal change that can't be refreshed says so on the page it was made", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStory(page);
  await journal(page);
  await page.getByRole("button", { name: "Summary & Chapters" }).click();
  await page.getByRole("button", { name: "Edit: Story Summary" }).click();
  await page.getByRole("textbox", { name: "Story Summary" }).fill("A changed summary.");
  // The change saves, but the fresh copy of the Journal doesn't come back.
  await page.route(/\/saves\/[^/]+\/journal$/, (route) => (route.request().method() === "GET" ? route.fulfill({ status: 500 }) : route.continue()));
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByText("Saved, but the Journal couldn't be refreshed.").filter({ visible: true })).toHaveCount(1);
});

test("a long story draws its newest Messages, and the up arrow shows 50 earlier at a time", async ({ page }) => {
  await openStory(page);
  await sendTurn(page, "I walk to the harbour.");
  const id = page.url().split("/").at(-1)!;
  await page.goto("/");
  // The first Message is the Opening's hidden input, so 260 draw as 259.
  growStory(join(import.meta.dirname, ".data"), id, 260);
  await page.goto(`/#/play/${id}`);
  const messages = page.locator("[data-testid^=message-]");
  const earlier = page.getByRole("button", { name: "Show earlier messages" });
  await expect(messages).toHaveCount(STORY_WINDOW);
  await earlier.click();
  await expect(messages).toHaveCount(STORY_WINDOW + 50);
  await earlier.click();
  await expect(messages).toHaveCount(259);
  await expect(earlier).toBeHidden();
  await expect(page.getByRole("region", { name: "Story" })).toBeFocused();
});
