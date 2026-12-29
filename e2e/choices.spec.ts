import { expect, type Page, test } from "@playwright/test";
import { newStory, openStory, showChoicesAgain } from "./support";

const PC_INPUT = /say or do\?$/;
const choiceButtons = (page: Page) => page.getByRole("group", { name: "Choices" }).getByRole("button");
const modeButton = (page: Page) => page.getByRole("button", { name: "Choices", exact: true });

test.afterEach(showChoicesAgain);

test("a new story opens with three Choices, and picking one sends it as the PC's words", async ({ page }) => {
  await newStory(page);
  await expect(choiceButtons(page)).toHaveCount(3);
  // The text box stays, as a fourth box under the Choices.
  await expect(page.getByRole("group", { name: "Choices" }).getByRole("textbox", { name: PC_INPUT })).toBeVisible();
  await expect(page.getByRole("button", { name: "Decide for me" })).toHaveCount(0);
  await expect(modeButton(page)).toHaveAttribute("aria-pressed", "true");

  const picked = (await choiceButtons(page).first().textContent())!;
  await choiceButtons(page).first().click();

  await expect(page.getByTestId("message-narrator")).toHaveCount(2);
  await expect(page.getByTestId("message-player").last()).toContainText(picked);
  await expect(choiceButtons(page)).toHaveCount(3);
});

test("on a short screen the Choices are in the story, and on a taller one under it", async ({ page }) => {
  const inStory = page.getByRole("region", { name: "Story" }).getByRole("group", { name: "Choices" });
  await page.setViewportSize({ width: 1366, height: 768 });
  await openStory(page);
  await expect(inStory).toBeVisible();

  await page.setViewportSize({ width: 1366, height: 1000 });
  await expect(inStory).toHaveCount(0);
  await expect(choiceButtons(page)).toHaveCount(3);
});

test("the Choices button hides the Choices for typing, in every story, and shows them again without writing the reply again", async ({ page }) => {
  await openStory(page);
  const textbox = page.getByRole("textbox", { name: PC_INPUT });

  await modeButton(page).click();
  await expect(modeButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(choiceButtons(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Decide for me" })).toBeVisible();
  // A Setting, not this story's: the page reloaded keeps them hidden.
  await page.reload();
  await expect(modeButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(textbox).toBeVisible();

  // Written with the reply all along, so they come back with no Regenerate.
  await modeButton(page).click();
  await expect(choiceButtons(page)).toHaveCount(3);
  await expect(textbox).toHaveAttribute("placeholder", "Or write your own…");
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
});

test("New Choices replace the three there, and the response stays as it was", async ({ page }) => {
  await openStory(page);
  const reply = await page.getByTestId("message-narrator").textContent();
  const first = await choiceButtons(page).allTextContents();

  await page.getByRole("button", { name: "New Choices" }).click();

  await expect(choiceButtons(page).first()).not.toHaveText(first[0]!);
  const next = await choiceButtons(page).allTextContents();
  expect(next).toHaveLength(3);
  expect(next.filter((choice) => first.includes(choice))).toEqual([]);
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
  await expect(page.getByTestId("message-narrator")).toHaveText(reply!);
  // Kept with the response.
  await page.reload();
  await expect(choiceButtons(page)).toHaveText(next);
});

test("the player can write their own move instead of a Choice, and on a phone the Choices sit in the story", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await openStory(page);
  const story = page.getByRole("region", { name: "Story" });
  await expect(story.getByRole("group", { name: "Choices" }).getByRole("button")).toHaveCount(3);

  await story.getByRole("textbox", { name: PC_INPUT }).fill("I wave to the ferryman.");
  await story.getByRole("textbox", { name: PC_INPUT }).press("Enter");

  await expect(page.getByTestId("message-player").last()).toContainText("I wave to the ferryman.");
  await expect(page.getByTestId("message-narrator")).toHaveCount(2);
  await expect(choiceButtons(page)).toHaveCount(3);
  await expect(story.getByRole("textbox", { name: PC_INPUT })).toHaveValue("");
});
