import { expect, type Page, test } from "@playwright/test";

/** Fills the form and asks for the world, with the page unable to hear how its build goes until `hear`. */
async function generateUnheard(page: Page) {
  let heard = false;
  const builds: string[] = [];
  await page.route("**/worlds/*/builds/*", (route) => (heard || route.request().method() === "DELETE" ? route.continue() : route.abort()));
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/worlds") builds.push(request.postDataJSON().build);
  });
  await page.goto("/#/new");
  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Generate the world" }).click();
  await expect(page.getByText("The Narrator is building the world.", { exact: false })).toBeVisible();
  await expect.poll(() => builds.length).toBe(1);
  return { builds, hear: () => (heard = true) };
}

test("a page reloaded while its world is built picks up that same build, and can begin it", async ({ page }) => {
  const { builds, hear } = await generateUnheard(page);

  await page.reload();
  await expect(page.getByText("The Narrator is building the world.", { exact: false })).toBeVisible();
  hear();

  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/#\/play\//);
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
  expect(builds).toHaveLength(1);
});

test("a build cancelled is told to the server, and the form is back at once with no build to pick up", async ({ page }) => {
  await generateUnheard(page);

  const told = page.waitForRequest((request) => request.method() === "DELETE" && request.url().includes("/builds/"));
  await page.getByRole("button", { name: "Cancel" }).click();
  await told;
  await expect(page.getByRole("button", { name: "Generate the world" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Generate the world" })).toBeVisible();
});

test("with pictures off, there is no Art step: the form writes the world itself, and the world shows no art", async ({ page }) => {
  // Settings as the server gives them, with pictures turned off.
  await page.route("**/settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), imagesEnabled: false } });
  });
  await page.goto("/#/new");
  await expect(page.getByRole("navigation", { name: "Steps" })).not.toContainText("Art");
  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");

  await page.getByRole("button", { name: "Generate the world" }).click();
  await expect(page.getByRole("button", { name: "Begin" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Art", exact: true })).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Steps" })).toContainText("II. Your World");
  await expect(page.getByText("Changing a picture")).toHaveCount(0);

  // Going back promises no pictures either.
  await page.getByRole("button", { name: "Back" }).click();
  const leave = page.getByRole("dialog", { name: "Go back and discard this world?" });
  await expect(leave).toBeVisible();
  await expect(leave).not.toContainText("picture");
});

test("a world you already know and hidden plots of the player's own are optional and survive Pick for me, and the world is built with both", async ({
  page,
}) => {
  await page.goto("/#/new");
  const known = page.getByLabel("Set it in a world you already know (optional)");
  await expect(known).toHaveValue("");
  await known.fill("Middle-earth");
  const ownPlots = page.getByRole("checkbox", { name: "Start with only the hidden plots I wrote" });
  await expect(ownPlots).not.toBeChecked();
  await ownPlots.check();
  const picked = page.waitForRequest((request) => new URL(request.url()).pathname === "/worlds/pick");
  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  expect((await picked).postDataJSON().basedOn).toBe("Middle-earth");
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");
  await expect(known).toHaveValue("Middle-earth");

  await page.getByRole("button", { name: "Next" }).click();
  const built = page.waitForRequest((request) => new URL(request.url()).pathname === "/worlds" && request.method() === "POST");
  await page.getByRole("button", { name: "Generate the world" }).click();
  expect((await built).postDataJSON()).toMatchObject({ basedOn: "Middle-earth", ownPlots: true });
  await page.getByRole("button", { name: "Begin" }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/#\/play\//);
  const id = new URL(page.url()).hash.split("/").pop();
  expect((await (await page.request.get(`/saves/${id}/setup`)).json()).basedOn).toBe("Middle-earth");
});

test("Quick Start makes the whole world from one line, and asks before it replaces what is on the form", async ({ page }) => {
  await page.goto("/#/new");
  const start = page.getByRole("button", { name: "Quick Start" });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("Say what story you want to play first");

  await page.getByText("Noir", { exact: true }).click();
  await page.getByText("Wry", { exact: true }).click();
  await page.getByLabel("Set it in a world you already know").fill("Middle-earth");
  await page.getByLabel("What is your story called?").fill("My own title");
  await page.getByLabel("What story do you want to play?").fill("A diver in debt to the sea");
  await start.click();
  const replace = page.getByRole("dialog", { name: "Replace what's on this page?" });
  await replace.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("What is your story called?")).toHaveValue("My own title");

  const asked = page.waitForRequest((request) => new URL(request.url()).pathname === "/worlds/quick-start");
  await start.click();
  await replace.getByRole("button", { name: "Quick Start" }).click();
  expect((await asked).postDataJSON()).toEqual({
    idea: "A diver in debt to the sea",
    theme: expect.stringMatching(/^Noir: /),
    tone: expect.stringMatching(/^Wry: /),
    basedOn: "Middle-earth",
  });
  await page.getByRole("button", { name: "Begin" }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/#\/play\//);
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
});

test("boxes left blank are written by the Narrator on the way to the Art step, and the player's own words stay", async ({ page }) => {
  await page.goto("/#/new");
  await page.getByLabel("What is your story called?").fill("My own title");
  await page.getByRole("button", { name: "Add a character" }).click();
  await page.getByRole("textbox", { name: "Description" }).fill("My sister, a smuggler.");
  await page.getByRole("button", { name: "Next" }).click();

  await expect(page.getByRole("heading", { name: "Art", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back" }).click();
  await expect(page.getByLabel("What is your story called?")).toHaveValue("My own title");
  await expect(page.getByLabel("Describe your world and story")).not.toHaveValue("");
  await expect(page.getByLabel("What is your character's name?")).not.toHaveValue("");
  const sister = page.locator("#characters fieldset");
  await expect(sister.getByRole("textbox", { name: "Description" })).toHaveValue("My sister, a smuggler.");
  await expect(sister.getByRole("textbox", { name: "Name" })).not.toHaveValue("");
});

test("the player changes the world before the story begins, its secrets only once they ask to see them", async ({ page }) => {
  let asked = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/secrets")) asked++;
  });
  await page.goto("/#/new");
  await page.getByRole("button", { name: "Pick for me" }).click();
  await page.getByRole("dialog", { name: "Pick for me?" }).getByRole("button", { name: "Pick for me" }).click();
  await expect(page.getByLabel("What is your story called?")).not.toHaveValue("");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Generate the world" }).click();

  const begin = page.getByRole("button", { name: "Begin" });
  const secrets = page.getByRole("region", { name: "Secrets" });
  await expect(begin).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "People, places and customs" })).toBeHidden();
  expect(asked).toBe(0);
  await secrets.getByRole("button", { name: "Show the secrets" }).click();

  // A new entry, whose open box holds back Begin.
  await secrets.getByRole("button", { name: "Add an entry" }).click();
  await expect(begin).toBeDisabled();
  await expect(page.getByText("Save or cancel your open edit before you begin.")).toBeVisible();
  await secrets.getByLabel("Name", { exact: true }).fill("The Salt Court");
  await secrets.getByLabel("What anyone there would know").fill("Its judges fine the guilty.");
  await secrets.getByLabel("What it hides").fill("The judges are drowned.");
  await secrets.getByRole("button", { name: "Save", exact: true }).click();
  await secrets.getByRole("button", { name: "The Salt Court", exact: true }).click();
  await expect(secrets.getByText("Its judges fine the guilty.")).toBeVisible();
  await expect(secrets.getByText("The judges are drowned.")).toBeVisible();
  await expect(begin).toBeEnabled();
  await secrets.getByRole("button", { name: "Edit: The Salt Court" }).click();
  await expect(begin).toBeDisabled();
  await secrets.getByRole("button", { name: "Cancel" }).click();
  await expect(begin).toBeEnabled();

  await secrets.getByRole("button", { name: "Edit: Plot Thread" }).first().click();
  await secrets.getByRole("textbox", { name: "Plot Thread" }).fill("The mayor is a smuggler.");
  await secrets.getByRole("button", { name: "Save", exact: true }).click();
  await expect(secrets.getByText("The mayor is a smuggler.")).toBeVisible();

  // The world keeps its edits through a reload, and its secrets are put away again.
  await page.reload();
  await expect(secrets.getByRole("button", { name: "Show the secrets" })).toBeVisible();
  await expect(secrets.getByText("The mayor is a smuggler.")).toBeHidden();
  await secrets.getByRole("button", { name: "Show the secrets" }).click();
  await expect(secrets.getByText("The mayor is a smuggler.")).toBeVisible();
  await expect(secrets.getByRole("button", { name: "The Salt Court", exact: true })).toBeVisible();

  await begin.click();
  await expect(page).toHaveURL(/#\/play\//);
  await expect(page.getByTestId("message-narrator")).toHaveCount(1);
});
