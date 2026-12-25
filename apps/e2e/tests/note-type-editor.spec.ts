import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone, pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Note Type & Card Template Editor E2E (#50)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("covers Note Type CRUD, built-in delete persistence, live Light/Dark preview & diagnostics, static template media in preview & Active Review, Home Deck override Card generation, and Orphaned Card confirmation + reactivation with Scheduling State intact", async ({
    browser,
  }) => {
    // 1. Bootstrap local Admin & sign in
    const password = "e2e-note-type-editor-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "notetype-author@openstudy.test",
        "--name",
        "Template Author",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("notetype-author@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // 2. Create a Deck ("Reverse Override") for per-template Home Deck override testing
    await page.getByRole("button", { name: "New Deck" }).click();
    const deckDialog = page.getByRole("dialog", { name: "Create Deck" });
    await deckDialog.getByLabel("Deck name").fill("Reverse Override");
    await deckDialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Reverse Override/i })).toBeVisible();

    // 3. Navigate to /app/note-types via sidebar link
    await page.getByRole("link", { name: "Note Types" }).click();
    await expect(page).toHaveURL(`${server.origin}/app/note-types`);
    await expect(page.getByTestId("note-type-editor")).toBeVisible();

    // 4. Delete an unreferenced built-in Note Type ("Basic (type in the answer)") and verify reload does NOT re-seed it
    const typeInBtn = page
      .getByTestId("note-type-list")
      .locator('button[data-note-type-name="Basic (type in the answer)"]');
    await expect(typeInBtn).toBeVisible();
    await typeInBtn.click();
    await page.getByTestId("delete-note-type-button").click();
    await page.getByTestId("confirm-delete-note-type-button").click();
    await expect(page.getByTestId("note-type-status")).toContainText(
      'Deleted Note Type "Basic (type in the answer)"',
    );
    await expect(typeInBtn).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("note-type-editor")).toBeVisible();
    await expect(
      page
        .getByTestId("note-type-list")
        .locator('button[data-note-type-name="Basic (type in the answer)"]'),
    ).toHaveCount(0);

    // 5. Create custom Note Type "Vocab Studio", clone it, and delete the clone
    await page.getByTestId("create-note-type-button").click();
    await page.getByTestId("new-note-type-name-input").fill("Vocab Studio");
    await page.getByTestId("confirm-create-note-type-button").click();
    await expect(page.getByTestId("note-type-name-input")).toHaveValue("Vocab Studio");

    await page.getByTestId("clone-note-type-button").click();
    await expect(page.getByTestId("note-type-name-input")).toHaveValue("Vocab Studio (Copy)");

    await page.getByTestId("delete-note-type-button").click();
    await page.getByTestId("confirm-delete-note-type-button").click();
    await expect(page.getByTestId("note-type-status")).toContainText(
      'Deleted Note Type "Vocab Studio (Copy)"',
    );

    // Select "Vocab Studio"
    const vocabBtn = page
      .getByTestId("note-type-list")
      .locator('button[data-note-type-name="Vocab Studio"]');
    await vocabBtn.click();
    await expect(page.getByTestId("note-type-name-input")).toHaveValue("Vocab Studio");

    // 6. Test live side-by-side Front/Back opaque-iframe preview, Light/Dark toggle & diagnostics
    const frontFrame = page
      .getByTestId("preview-front-pane")
      .frameLocator('iframe[title="Card front"]');
    const backFrame = page
      .getByTestId("preview-back-pane")
      .frameLocator('iframe[title="Card back"]');
    await expect(frontFrame.locator("#qa")).toContainText("Sample Front");
    await expect(backFrame.locator("#qa")).toContainText("Sample Back");

    await page.getByTestId("preview-theme-dark").click();
    await expect(frontFrame.locator("body.card.nightMode")).toBeVisible();
    await expect(backFrame.locator("body.card.nightMode")).toBeVisible();
    await page.getByTestId("preview-theme-light").click();
    await expect(frontFrame.locator("body.card.nightMode")).toHaveCount(0);

    // Trigger unknown field & unmatched section diagnostics, then restore clean template
    const frontTextarea = page.getByTestId("front-template-textarea");
    await frontTextarea.fill("{{Front}} {{BogusField}} {{#Front}}");
    await expect(page.getByTestId("template-diagnostics")).toContainText(
      'Unknown field "{{BogusField}}"',
    );
    await expect(page.getByTestId("template-diagnostics")).toContainText(
      'Unclosed section "{{#Front}}"',
    );
    await frontTextarea.fill("{{Front}}");
    await expect(page.getByTestId("template-diagnostics")).toContainText("No template diagnostics");

    // 7. Upload static template PNG Media Asset, insert into Front HTML, save, and verify rendered in live preview
    await page.getByTestId("editor-tab-media").click();
    await page.getByTestId("static-media-file-input").setInputFiles({
      name: "badge-crest.png",
      mimeType: "image/png",
      buffer: createTestPngBytes(12, 12),
    });

    const staticList = page.getByTestId("static-media-list");
    await expect(staticList).toContainText("badge-crest.png");
    await expect(staticList).toContainText("Static (_export)");
    await staticList.getByRole("button", { name: "Insert Front" }).first().click();

    await page.getByTestId("save-note-type-button").click();
    await expect(page.getByTestId("note-type-status")).toContainText(
      'Saved changes to "Vocab Studio"',
    );

    // Verify image loads with naturalWidth > 0 inside the live preview opaque iframe
    await expect(frontFrame.locator("img")).toHaveCount(1);
    await expect
      .poll(async () =>
        frontFrame.locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);

    // 8. Create a Note of "Vocab Studio" in Default Deck via + Add Note
    await page.getByRole("button", { name: "+ Add Note" }).click();
    const composerDialog = page.getByRole("dialog", { name: "Add Note" });
    await composerDialog.getByLabel("Note Type").selectOption({ label: "Vocab Studio" });
    await composerDialog.getByLabel("Home Deck").selectOption({ label: "Default" });
    await composerDialog.getByRole("textbox", { name: "Front", exact: true }).fill("Ephemeral");
    await composerDialog
      .getByRole("textbox", { name: "Back", exact: true })
      .fill("Lasting a very short time");
    await composerDialog.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(composerDialog.getByTestId("note-added-status")).toContainText("Added Note");
    await page.keyboard.press("Escape");

    // 9. Verify static template Media Asset renders via signed capability URL during Active Review!
    await page.getByRole("link", { name: "Decks" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await page.getByRole("button", { name: /Study Default/i }).click();
    const reviewFrame = page.frameLocator('iframe[title="Card front"]');
    await expect(reviewFrame.locator("#qa")).toContainText("Ephemeral");
    await expect(reviewFrame.locator("img")).toHaveCount(1);
    await expect
      .poll(async () =>
        reviewFrame.locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);

    // 10. Return to /app/note-types: deleting referenced "Vocab Studio" MUST be blocked with a clear error
    await page.goto(`${server.origin}/app/note-types`);
    await page
      .getByTestId("note-type-list")
      .locator('button[data-note-type-name="Vocab Studio"]')
      .click();
    await expect(page.getByTestId("note-type-usage-summary")).toContainText("1 active Note");

    await page.getByTestId("delete-note-type-button").click();
    await page.getByTestId("confirm-delete-note-type-button").click();
    await expect(page.getByTestId("note-type-error")).toContainText(
      "Cannot delete Note Type while active or trashed Notes still reference it.",
    );

    // 11. Add a 2nd Card Template ("Reverse Card") with Home Deck override = "Reverse Override"
    await page.getByTestId("add-template-button").click();
    await page.getByTestId("template-name-input").fill("Reverse Card");
    await page
      .getByTestId("template-deck-override-select")
      .selectOption({ label: "Reverse Override" });
    await page.getByTestId("save-note-type-button").click();
    await expect(page.getByTestId("note-type-status")).toContainText(
      'Saved changes to "Vocab Studio"',
    );
    await expect(page.getByTestId("note-type-usage-summary")).toContainText("2 active Cards");

    // 12. Study & rate the generated Reverse Card in "Reverse Override" deck so it builds FSRS Scheduling State
    await page.getByRole("link", { name: "Decks" }).click();
    await page.getByRole("button", { name: /Study Reverse Override/i }).click();
    const reverseStudyFrame = page.frameLocator('iframe[title="Card front"]');
    await expect(reverseStudyFrame.locator("#qa")).toContainText("Lasting a very short time");
    await page.getByRole("button", { name: /Show Answer/i }).click();
    await page.getByRole("button", { name: /Easy/i }).click();
    await expect(page.getByText(/all caught up/i)).toBeVisible();

    // Fetch collection overview/trash via API to inspect Card reps before orphaning
    const overviewRes = await page.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.ok()).toBe(true);

    // 13. Empty "Reverse Card" front template -> Save triggers Orphaned Card confirmation modal -> Confirm moves to Trash
    await page.goto(`${server.origin}/app/note-types`);
    await page
      .getByTestId("note-type-list")
      .locator('button[data-note-type-name="Vocab Studio"]')
      .click();
    await page.getByTestId("template-tab-1").click();
    await page.getByTestId("front-template-textarea").fill("   ");
    await page.getByTestId("save-note-type-button").click();

    const orphanModal = page.getByTestId("orphan-confirmation-modal");
    await expect(orphanModal).toBeVisible();
    await expect(orphanModal).toContainText("Move 1 Orphaned Card to Trash?");
    await expect(orphanModal).toContainText("Reverse Card");

    await page.getByTestId("confirm-orphan-save-button").click();
    await expect(orphanModal).toHaveCount(0);
    await expect(page.getByTestId("note-type-usage-summary")).toContainText("1 active Card");

    // Verify Trash now shows the Orphaned Card with reps = 1
    const trashDuringOrphan = await page.request.get(`${server.origin}/api/collection/trash`);
    expect(trashDuringOrphan.ok()).toBe(true);
    const trashBody = (await trashDuringOrphan.json()) as {
      trash: {
        items: Array<{ kind: string; templateName?: string; reps?: number; id: string }>;
      };
    };
    const orphanedItem = trashBody.trash.items.find((item) => item.kind === "orphaned_card");
    expect(orphanedItem).toBeDefined();
    if (!orphanedItem) {
      throw new Error("Expected Orphaned Card item in Trash.");
    }
    expect(orphanedItem.templateName).toBe("Reverse Card");
    expect(orphanedItem.reps).toBe(1);
    const orphanedCardId = orphanedItem.id;

    // 14. Restore "Reverse Card" front template before purge -> Card reactivates with Scheduling State (reps=1) intact!
    await page.getByTestId("template-tab-1").click();
    await page.getByTestId("front-template-textarea").fill("{{Back}}");
    await page.getByTestId("save-note-type-button").click();
    await expect(page.getByTestId("note-type-usage-summary")).toContainText("2 active Cards");

    // Verify Trash no longer contains the Orphaned Card AND Card Info shows reps === 1 intact
    const trashAfterRestore = await page.request.get(`${server.origin}/api/collection/trash`);
    const trashAfterBody = (await trashAfterRestore.json()) as {
      trash: { items: Array<{ id: string }> };
    };
    expect(trashAfterBody.trash.items.some((item) => item.id === orphanedCardId)).toBe(false);

    const cardInfoRes = await page.request.get(
      `${server.origin}/api/study/cards/${encodeURIComponent(orphanedCardId)}/info`,
    );
    expect(cardInfoRes.ok()).toBe(true);
    const cardInfoBody = (await cardInfoRes.json()) as {
      cardInfo: { scheduling: { state: string; reps: number; stability: number | null } };
    };
    expect(cardInfoBody.cardInfo.scheduling.state).toBe("review");
    expect(cardInfoBody.cardInfo.scheduling.reps).toBe(1);
    expect(cardInfoBody.cardInfo.scheduling.stability).toBeGreaterThan(0);

    errorGuard.assertClean();
    await context.close();
  });
});
