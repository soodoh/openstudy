import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Manual Card Scheduling & Browser Bulk Actions E2E (#55)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("executes Active Review Set Due Date & Reset Card with Undo, full Cards & Notes Browser bulk actions, and mobile multi-select sticky bottom bar", async ({
    browser,
  }) => {
    const password = "e2e-manual-bulk-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "manual-bulk@openstudy.test",
        "--name",
        "Manual Bulk Learner",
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
      viewport: { width: 1366, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("manual-bulk@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // Seed Decks & Notes via Collection API
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        defaultDeckId: string;
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const basicNt = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    const reversedNt = overviewJson.overview.noteTypes.find(
      (nt) => nt.builtInKind === "basic_reversed",
    );
    if (!basicNt || !reversedNt) {
      throw new Error("Expected seeded Basic and Basic Reversed Note Types");
    }

    const studyDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Study Manual", parentDeckId: null },
    });
    expect(studyDeckRes.status()).toBe(201);
    const studyDeckId = ((await studyDeckRes.json()) as { deckId: string }).deckId;

    const targetDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Archive Target", parentDeckId: null },
    });
    expect(targetDeckRes.status()).toBe(201);
    const targetDeckId = ((await targetDeckRes.json()) as { deckId: string }).deckId;

    // Note A (Basic in Study Manual) -> used for Active Review Set Due Date + Reset Card + Undo
    const noteARes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNt.id,
        deckId: studyDeckId,
        fields: { Front: "Enzyme Alpha", Back: "Catalyzes reactions" },
        tags: ["biochem"],
      },
    });
    expect(noteARes.status()).toBe(201);
    const noteA = (
      (await noteARes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;
    const cardAId = noteA.generatedCards[0]?.id ?? "";
    expect(cardAId).not.toBe("");

    // Note B (Basic Reversed in Study Manual -> 2 Sibling Cards) -> for Cards-mode partial-Sibling trash & bulk actions
    const noteBRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: reversedNt.id,
        deckId: studyDeckId,
        fields: { Front: "Mitochondria ATP", Back: "Cellular respiration" },
        tags: ["bio::cells"],
      },
    });
    expect(noteBRes.status()).toBe(201);
    const noteB = (
      (await noteBRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;
    const cardB1Id = noteB.generatedCards[0]?.id ?? "";
    expect(cardB1Id).not.toBe("");

    // Note C (Basic Reversed in Archive Target -> 2 Sibling Cards) -> for Notes-mode Change Note Type (ADR-0005) & Find & Replace
    const noteCRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: reversedNt.id,
        deckId: targetDeckId,
        fields: { Front: "Chloroplast ATP", Back: "Photosynthesis ATP" },
        tags: ["bio::plants"],
      },
    });
    expect(noteCRes.status()).toBe(201);
    const noteC = (
      (await noteCRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;

    // 1. ACTIVE REVIEW: Set Due Date (5!) & Undo -> verify Manual + Undone in Card Info
    await page.goto(`${server.origin}/app/study?deckId=${encodeURIComponent(studyDeckId)}`);
    await expect(page.getByRole("button", { name: "Show Answer" })).toBeVisible();

    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByTestId("study-menu-set-due-date").click();
    const studyDueDialog = page.getByTestId("set-due-date-dialog");
    await expect(studyDueDialog).toBeVisible();
    await studyDueDialog.getByTestId("set-due-date-input").fill("5!");
    await studyDueDialog.getByTestId("set-due-date-confirm").click();
    await expect(studyDueDialog).toHaveCount(0);
    await expect(page.getByTestId("study-toast")).toContainText("Updated Card due date.");

    // Undo Set Due Date via inline toast Undo -> brings Card back & soft-retracts manual Review
    await page.getByTestId("study-toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("study-toast")).toContainText("Set Due Date undone.");
    await expect(page.getByTestId("study-toast")).not.toHaveAttribute("role", "status");
    await expect(page.getByTestId("study-live-status")).toContainText("Set Due Date undone.");

    // Open Card Info -> confirm Manual & Undone badges appear
    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByRole("menuitem", { name: "Card Info" }).click();
    const cardInfoDialog = page.getByRole("dialog", { name: "Card Info" });
    await expect(cardInfoDialog).toBeVisible();
    await expect(cardInfoDialog.getByTestId("card-info-review-rows")).toContainText("Manual");
    await expect(cardInfoDialog.getByTestId("card-info-review-rows")).toContainText("Undone");
    await page.keyboard.press("Escape");
    await expect(cardInfoDialog).toHaveCount(0);

    // Reset Card via Active Review menu -> confirm -> Undo restores cleanly
    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByTestId("study-menu-reset-card").click();
    const studyResetDialog = page.getByTestId("reset-cards-dialog");
    await expect(studyResetDialog).toBeVisible();
    await studyResetDialog.getByTestId("reset-cards-zero-counts").check();
    await studyResetDialog.getByTestId("reset-cards-confirm").click();
    await expect(studyResetDialog).toHaveCount(0);
    await expect(page.getByTestId("study-toast")).toContainText("Reset Card to New.");

    await page.getByTestId("study-toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("study-toast")).toContainText("Reset Card undone.");
    await expect(page.getByTestId("study-live-status")).toContainText("Reset Card undone.");

    // 2. BROWSER CARDS MODE: Suspend/Unsuspend, Bury/Unbury, Change Home Deck, Tags ("Affects M Notes"), Set Due Date (range!), Reset, Move Notes to Trash with partial-Sibling warning
    await page.goto(`${server.origin}/app/browser`);
    await expect(page.getByTestId("collection-browser")).toBeVisible();
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toBeVisible();

    // Select cardA -> immediate Suspend + Unsuspend + Bury + Unbury + Change Home Deck
    await page.getByTestId(`browser-select-row-${cardAId}`).check();
    await expect(page.getByTestId("browser-desktop-bulk-bar")).toBeVisible();

    await page.getByTestId("bulk-desktop-suspend").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Suspended 1 Card.");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("Suspended");

    await page.getByTestId("bulk-desktop-unsuspend").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Unsuspended 1 Card.");

    await page.getByTestId("bulk-desktop-bury").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Buried 1 Card.");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("Buried");

    await page.getByTestId("bulk-desktop-unbury").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Unburied 1 Card.");

    // Change Home Deck (immediate with toast feedback)
    await page.getByTestId("bulk-desktop-change-deck").click();
    await page.getByTestId("bulk-change-deck-select").selectOption(targetDeckId);
    await page.getByTestId("bulk-change-deck-apply").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Moved 1 Card");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("Archive Target");

    // Add Tags in Cards mode -> displays "Affects 1 Note"
    await page.getByTestId("bulk-desktop-tags").click();
    await expect(page.getByTestId("bulk-tags-affects-notes")).toContainText("Affects 1 Note");
    await page.getByTestId("bulk-add-tags-input").fill("bulk-added");
    await page.getByTestId("bulk-tags-apply").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Updated Tags on 1 Note.");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("bulk-added");

    // Set Due Date (range 3-6!) via confirmation dialog
    await page.getByTestId("bulk-desktop-set-due-date").click();
    const browserDueDialog = page.getByTestId("set-due-date-dialog");
    await expect(browserDueDialog).toBeVisible();
    await browserDueDialog.getByTestId("set-due-date-input").fill("3-6!");
    await browserDueDialog.getByTestId("set-due-date-confirm").click();
    await expect(browserDueDialog).toHaveCount(0);
    await expect(page.getByTestId("browser-toast")).toContainText("Updated due dates for 1 Card.");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("Review");

    // Reset / Forget via confirmation dialog -> returns to New while preserving Reviews
    await page.getByTestId("bulk-desktop-reset").click();
    const browserResetDialog = page.getByTestId("reset-cards-dialog");
    await expect(browserResetDialog).toBeVisible();
    await browserResetDialog.getByTestId("reset-cards-confirm").click();
    await expect(browserResetDialog).toHaveCount(0);
    await expect(page.getByTestId("browser-toast")).toContainText("Reset 1 Card to New.");
    await expect(page.getByTestId(`browser-card-row-${cardAId}`)).toContainText("New");

    // Partial-Sibling warning when moving Note B to Trash with only 1 of 2 Sibling Cards selected
    await page.getByTestId("bulk-clear-selection").click();
    await page.getByTestId(`browser-select-row-${cardB1Id}`).check();
    await page.getByTestId("bulk-desktop-trash").click();
    const trashDialog = page.getByTestId("browser-trash-confirm-dialog");
    await expect(trashDialog).toBeVisible();
    await expect(trashDialog.getByTestId("browser-partial-sibling-warning")).toContainText(
      "1 unselected Sibling Card",
    );
    await trashDialog.getByTestId("browser-trash-confirm").click();
    await expect(trashDialog).toHaveCount(0);
    await expect(page.getByTestId("browser-toast")).toContainText(
      "Moved 1 Note (2 Cards) to Trash.",
    );
    await expect(page.getByTestId(`browser-card-row-${cardB1Id}`)).toHaveCount(0);

    // 3. BROWSER NOTES MODE: Find & Replace (regex + live preview) & Change Note Type (ADR-0005 Orphaned Card confirmation)
    await page.getByTestId("browser-mode-notes").click();
    await expect(page.getByTestId(`browser-note-row-${noteC.noteId}`)).toBeVisible();
    await page.getByTestId(`browser-select-row-${noteC.noteId}`).check();

    // Find & Replace with regex capture group & live match preview
    await page.getByTestId("bulk-desktop-find-replace").click();
    const frDialog = page.getByTestId("find-replace-dialog");
    await expect(frDialog).toBeVisible();
    await frDialog.getByTestId("find-replace-regex-toggle").check();
    await frDialog.getByTestId("find-replace-case-toggle").check();
    await frDialog.getByTestId("find-replace-find-input").fill("\\b(ATP)\\b");
    await frDialog.getByTestId("find-replace-replace-input").fill("$1-Energy");
    await expect(frDialog.getByTestId("find-replace-match-summary")).toContainText("2 matches");
    await expect(frDialog.getByTestId("find-replace-preview-row").first()).toContainText(
      "ATP-Energy",
    );
    await frDialog.getByTestId("find-replace-submit").click();
    await expect(frDialog).toHaveCount(0);
    await expect(page.getByTestId(`browser-note-row-${noteC.noteId}`)).toContainText("ATP-Energy");

    // Change Note Type: Basic Reversed (2 Cards) -> Basic (1 Card) -> live Orphaned Card preview + required confirmation
    await page.getByTestId("bulk-desktop-change-note-type").click();
    const ntDialog = page.getByTestId("change-note-type-dialog");
    await expect(ntDialog).toBeVisible();
    await ntDialog.getByTestId("change-note-type-target-select").selectOption(basicNt.id);
    await expect(ntDialog.getByTestId("change-note-type-orphan-warning")).toBeVisible();
    await expect(ntDialog.getByTestId("change-note-type-orphan-count")).toHaveText("1");
    await expect(ntDialog.getByTestId("change-note-type-submit")).toBeDisabled();
    await ntDialog.getByTestId("change-note-type-confirm-orphans").check();
    await ntDialog.getByTestId("change-note-type-submit").click();
    await expect(ntDialog).toHaveCount(0);
    await expect(page.getByTestId("browser-toast")).toContainText("Changed Note Type for 1 Note.");
    await expect(page.getByTestId(`browser-note-row-${noteC.noteId}`)).toContainText("Basic");

    // Verify Trash route shows BOTH the trashed Note B AND the Orphaned Card from Note C's Note Type change!
    await page.getByTestId("browser-toolbar-trash-link").click();
    await expect(page).toHaveURL(`${server.origin}/app/trash`);
    await expect(page.getByText("Mitochondria ATP")).toBeVisible();
    await page.getByRole("tab", { name: /Orphaned Cards/i }).click();
    await expect(page.getByText("Chloroplast ATP-Energy")).toBeVisible();

    // 4. MOBILE MULTI-SELECT MODE: sticky bottom bulk-action bar on 390x844 viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${server.origin}/app/browser`);
    await expect(page.getByTestId("browser-mobile-multiselect-toggle")).toBeVisible();
    await page.getByTestId("browser-mobile-multiselect-toggle").click();
    await expect(page.getByTestId("browser-mobile-bulk-bar")).toBeVisible();

    await page.getByTestId(`browser-card-row-${cardAId}`).click();
    await expect(page.getByTestId("browser-mobile-selected-summary")).toHaveText("1 Card selected");
    await page.getByTestId("bulk-mobile-suspend").click();
    await expect(page.getByTestId("browser-toast")).toContainText("Suspended 1 Card.");
    await page.getByTestId("browser-mobile-select-done").click();
    await expect(page.getByTestId("browser-mobile-bulk-bar")).toHaveCount(0);

    errorGuard.assertClean();
    await context.close();
  });
});
