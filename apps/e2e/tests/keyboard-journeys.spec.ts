import { expect, test } from "@playwright/test";
import { type A11yAuditServer, newAuditContext, startA11yAuditServer } from "./a11y-fixtures";
import { expectFullKeyboardTraversal, expectVisibleFocus, tabTo } from "./keyboard-audit";

const CREDENTIALS = {
  email: "keyboard-journeys@openstudy.test",
  password: "e2e-keyboard-journeys-password-001",
};

const TRAVERSED_ROUTES = [
  { path: "/app", heading: "Decks" },
  { path: "/app/browser", heading: "Browser" },
  { path: "/app/stats", heading: "Stats" },
  { path: "/app/admin", heading: "Instance Admin" },
  { path: "/app/settings", heading: "Settings" },
  { path: "/app/deck-presets", heading: null },
  { path: "/app/sync", heading: "Sync Hub" },
  { path: "/app/trash", heading: "Trash" },
  { path: "/app/import-export", heading: "Import / Export" },
  { path: "/app/tokens", heading: "API Tokens" },
  { path: "/app/note-types", heading: "Note Types" },
  { path: "/app/user", heading: null },
] as const;

test.describe("Keyboard-only journeys and traversal (#138)", () => {
  let audit: A11yAuditServer;

  test.beforeAll(async ({ browser }) => {
    audit = await startA11yAuditServer(browser, CREDENTIALS);
  });

  test.afterAll(async () => {
    await audit?.server.stop();
  });

  test("creates a Note with the keyboard only and returns focus to Add Note", async ({
    browser,
  }) => {
    const context = await newAuditContext(browser, "light", "desktop", audit.signedInState);
    const page = await context.newPage();
    await page.goto(`${audit.server.origin}/app`);
    await expect(page.getByRole("heading", { level: 1, name: "Decks" })).toBeVisible();

    const addNote = page.getByRole("button", { name: "Add Note", exact: true });
    await tabTo(page, addNote, { label: "Decks → Add Note" });
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(dialog).toBeVisible();
    // Focus moves into the dialog and Tab stays inside it.
    await expect
      .poll(() => dialog.evaluate((el) => el.contains(document.activeElement)))
      .toBe(true);
    const front = dialog.getByLabel("Front", { exact: true });
    await tabTo(page, front, { label: "Add Note → Front" });
    await page.keyboard.type("Keyboard capital of Italy");
    const back = dialog.getByLabel("Back", { exact: true });
    await tabTo(page, back, { label: "Add Note → Back" });
    await page.keyboard.type("Rome");
    const submit = dialog.getByRole("button", { name: "Add Note", exact: true });
    await tabTo(page, submit, { label: "Add Note → submit" });
    await page.keyboard.press("Enter");
    await expect(dialog.getByTestId("note-added-status")).toContainText("Added Note");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(addNote).toBeFocused();
    await expectVisibleFocus(page, "Add Note after closing the dialog");
    await context.close();
  });

  test("studies and rates a Card with the keyboard only", async ({ browser }) => {
    const context = await newAuditContext(browser, "light", "desktop", audit.signedInState);
    const page = await context.newPage();
    await page.goto(`${audit.server.origin}/app`);
    await expect(page.getByRole("heading", { level: 1, name: "Decks" })).toBeVisible();

    const study = page.getByRole("button", { name: `Study ${audit.seed.deckName}` });
    await tabTo(page, study, { label: "Decks → Study" });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/app\/study\?deckId=/);

    const stage = page.frameLocator("iframe");
    await expect(stage.locator("#qa")).toContainText("build");
    const newCount = page.getByTestId("study-count-new");
    const before = Number(await newCount.textContent());

    const reveal = page.getByTestId("study-reveal-button");
    await tabTo(page, reveal, { label: "Study → Show Answer" });
    await page.keyboard.press("Enter");
    await expect(stage.locator("#qa")).toContainText("Cells");

    const good = page.getByTestId("rate-button-3");
    await tabTo(page, good, { label: "Study → Good" });
    await page.keyboard.press("Enter");
    // The rated New Card leaves the queue (its Cloze sibling is buried too).
    await expect(newCount).not.toHaveText(String(before));
    expect(Number(await newCount.textContent())).toBeLessThan(before);
    await context.close();
  });

  test("runs a Browser bulk action with the keyboard only and returns focus after dialogs", async ({
    browser,
  }) => {
    const context = await newAuditContext(browser, "light", "desktop", audit.signedInState);
    const page = await context.newPage();
    await page.goto(`${audit.server.origin}/app/browser`);
    await expect(page.getByRole("heading", { level: 1, name: "Browser" })).toBeVisible();

    const rowCheckbox = page.getByTestId(`browser-select-row-${audit.seed.basicCardId}`);
    await tabTo(page, rowCheckbox, { label: "Browser → row checkbox" });
    await page.keyboard.press("Space");
    await expect(page.getByTestId("browser-selected-count")).toHaveText("1 selected");

    // Opening and dismissing a dialog returns focus to its trigger.
    const setDueDate = page.getByTestId("bulk-desktop-set-due-date");
    await tabTo(page, setDueDate, { label: "Browser → Set due date" });
    await page.keyboard.press("Enter");
    const dueDialog = page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();
    await expect
      .poll(() => dueDialog.evaluate((el) => el.contains(document.activeElement)))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(dueDialog).toHaveCount(0);
    await expect(setDueDate).toBeFocused();
    await expectVisibleFocus(page, "Set due date after Escape");

    // Completing the action from the keyboard also returns focus to its trigger.
    await page.keyboard.press("Enter");
    await expect(dueDialog).toBeVisible();
    const dueInput = dueDialog.getByTestId("set-due-date-input");
    await tabTo(page, dueInput, { label: "Set due date → days" });
    await page.keyboard.type("5");
    const confirm = dueDialog.getByTestId("set-due-date-confirm");
    await tabTo(page, confirm, { label: "Set due date → confirm" });
    await page.keyboard.press("Enter");
    await expect(dueDialog).toHaveCount(0);
    await expect(setDueDate).toBeFocused();

    await page.getByTestId("browser-search-input").fill("prop:due=5");
    await expect(page.getByTestId("browser-result-count")).toHaveText(/^1 Card/);
    await context.close();
  });

  for (const route of TRAVERSED_ROUTES) {
    test(`Tab reaches every control on ${route.path} with visible focus and no trap`, async ({
      browser,
    }) => {
      const context = await newAuditContext(browser, "light", "desktop", audit.signedInState);
      const page = await context.newPage();
      await page.goto(`${audit.server.origin}${route.path}`);
      const heading = route.heading
        ? page.getByRole("heading", { level: 1, name: route.heading, exact: true })
        : page.getByRole("heading", { level: 1 });
      await expect(heading).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectFullKeyboardTraversal(page, { label: route.path });
      await context.close();
    });
  }
});
