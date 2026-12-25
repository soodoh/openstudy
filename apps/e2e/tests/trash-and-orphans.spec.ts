import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone, pinSafeStudyDayRollover } from "./study-day-rollover";

function openServerSqliteReadonly(dataDir: string): Database {
  return new Database(join(dataDir, "openstudy.db"), { readonly: true });
}

test.describe("Orphaned Cards, Unified Trash & Cleanup Settings E2E (#45)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("covers Deck/Review trashing, filtering, trashed-Deck fallback restore, Orphaned Card confirmation & reactivation with FSRS state intact, Review-preserving purge, and Settings persistence", async ({
    browser,
  }) => {
    // 1. Bootstrap local Admin & sign in
    const password = "e2e-trash-orphans-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "trash-learner@openstudy.test",
        "--name",
        "Trash Learner",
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
    await page.getByLabel("Email").fill("trash-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await pinSafeStudyDayRollover(context.request, server.origin);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();

    // 2. Create Decks: Languages -> French, and Science
    await page.getByRole("button", { name: "New Deck" }).click();
    let dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("Languages");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Languages/i })).toBeVisible();

    await page.getByRole("button", { name: "Actions for Languages" }).click();
    await page.getByRole("menuitem", { name: "Create subdeck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Subdeck" });
    await dialog.getByLabel("Deck name").fill("French");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study French/i })).toBeVisible();

    await page.getByRole("button", { name: "New Deck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("Science");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Science/i })).toBeVisible();

    // Load overview IDs for API-assisted Note setup & verification
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        defaultDeckId: string;
        decks: Array<{ id: string; name: string; path: string }>;
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const frenchDeck = overviewJson.overview.decks.find((d) => d.name === "French");
    const languagesDeck = overviewJson.overview.decks.find((d) => d.name === "Languages");
    const scienceDeck = overviewJson.overview.decks.find((d) => d.name === "Science");
    const basicNoteType = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    const clozeNoteType = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "cloze");
    expect(frenchDeck).toBeDefined();
    expect(languagesDeck).toBeDefined();
    expect(scienceDeck).toBeDefined();
    expect(basicNoteType).toBeDefined();
    expect(clozeNoteType).toBeDefined();

    // 3. Create Notes:
    //    (a) French vocab Basic Note in Languages::French (will be reviewed, then Deck trashed)
    //    (b) Cloze Note in Science (will be reviewed, c1 orphaned via confirmed save, then reactivated via /app/trash)
    //    (c) Default Basic Note (will be trashed directly from Active Review)
    const frenchNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNoteType?.id,
        deckId: frenchDeck?.id,
        fields: { Front: "Bonjour", Back: "Hello" },
        tags: ["french::greetings"],
      },
    });
    expect(frenchNoteRes.status()).toBe(201);
    const frenchNoteBody = (
      (await frenchNoteRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;
    const frenchCardId = frenchNoteBody.generatedCards[0]?.id ?? "";

    const clozeNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: clozeNoteType?.id,
        deckId: scienceDeck?.id,
        fields: {
          Text: "{{c1::Paris}} is the capital of {{c2::France}}",
          "Back Extra": "Geography fact",
        },
        tags: ["geo"],
      },
    });
    expect(clozeNoteRes.status()).toBe(201);
    const clozeNoteBody = (
      (await clozeNoteRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;

    const reviewTrashNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNoteType?.id,
        deckId: overviewJson.overview.defaultDeckId,
        fields: { Front: "Trash from study", Back: "Should move to Trash" },
        tags: [],
      },
    });
    expect(reviewTrashNoteRes.status()).toBe(201);
    const reviewTrashNoteBody = (
      (await reviewTrashNoteRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;

    // 4. Study & rate French card in Languages::French (creates durable Review + Attempt rows)
    await page.goto(`${server.origin}/app/study?deckId=${frenchDeck?.id}`);
    await expect(page.frameLocator("iframe").locator("#qa")).toContainText("Bonjour");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 5. Study & rate Cloze c1 in Science so it gains non-initial FSRS Scheduling State
    await page.goto(`${server.origin}/app/study?deckId=${scienceDeck?.id}`);
    await expect(page.frameLocator("iframe").locator("#qa .cloze")).toHaveText("[...]");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    const dbBeforeOrphan = openServerSqliteReadonly(server.dataDir);
    const c1Before = dbBeforeOrphan
      .query<
        {
          id: string;
          reps: number;
          stability: number;
          difficulty: number;
          state: string;
          due_at: number | null;
        },
        [string]
      >(
        "SELECT id, reps, stability, difficulty, state, due_at FROM cards WHERE note_id = ? AND generation_key = 'c1'",
      )
      .get(clozeNoteBody.noteId);
    const frenchReviewsBefore = dbBeforeOrphan
      .query<{ id: string; card_id: string | null }, [string]>(
        "SELECT id, card_id FROM reviews WHERE card_id = ?",
      )
      .all(frenchCardId);
    dbBeforeOrphan.close();

    expect(c1Before).not.toBeNull();
    expect(c1Before?.reps).toBe(1);
    expect((c1Before?.stability ?? 0) > 0).toBe(true);
    expect(frenchReviewsBefore.length).toBe(1);

    // 6. Active Review -> Delete to Trash from overflow menu, verify Undo restores it, then trash via Ctrl+Backspace
    await page.goto(`${server.origin}/app/study?deckId=${overviewJson.overview.defaultDeckId}`);
    await expect(page.frameLocator("iframe").locator("#qa")).toContainText("Trash from study");
    await page.getByRole("button", { name: "Card actions" }).click();
    await page.getByRole("menuitem", { name: /Delete to Trash/i }).click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // Undo Delete to Trash -> Note returns immediately to Active Review
    await page.getByRole("button", { name: /Undo Delete to Trash/i }).click();
    await expect(page.frameLocator("iframe").locator("#qa")).toContainText("Trash from study");

    // Delete to Trash via Cmd/Ctrl+Backspace keyboard shortcut
    await page.keyboard.press("Control+Backspace");
    await expect(page.getByText("All caught up")).toBeVisible();

    // 7. Orphaned Card reconciliation: unconfirmed save removing c1 returns 409 + structured impact
    const unconfirmedEdit = await context.request.patch(
      `${server.origin}/api/collection/notes/${clozeNoteBody.noteId}`,
      {
        headers: { origin: server.origin },
        data: {
          fields: {
            Text: "Paris is the capital of {{c2::France}}",
            "Back Extra": "Geography fact",
          },
          confirmOrphanCards: false,
        },
      },
    );
    expect(unconfirmedEdit.status()).toBe(409);
    const impactBody = (await unconfirmedEdit.json()) as {
      code: string;
      impact: {
        kind: string;
        affectedCount: number;
        affectedCards: Array<{ cardId: string; generationKey: string; templateName: string }>;
      };
    };
    expect(impactBody.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
    expect(impactBody.impact.affectedCount).toBe(1);
    expect(impactBody.impact.affectedCards[0]?.generationKey).toBe("c1");
    expect(impactBody.impact.affectedCards[0]?.cardId).toBe(c1Before?.id);

    // Confirm save -> c1 moves to Trash with trash_reason = 'orphan'
    const confirmedEdit = await context.request.patch(
      `${server.origin}/api/collection/notes/${clozeNoteBody.noteId}`,
      {
        headers: { origin: server.origin },
        data: {
          fields: {
            Text: "Paris is the capital of {{c2::France}}",
            "Back Extra": "Geography fact",
          },
          confirmOrphanCards: true,
        },
      },
    );
    expect(confirmedEdit.status()).toBe(200);

    // 8. Delete Languages Deck subtree to Trash from the Decks tree UI
    await page.goto(`${server.origin}/app`);
    await page.getByRole("button", { name: "Actions for Languages" }).click();
    await page.getByRole("menuitem", { name: "Delete to Trash" }).click();
    const trashDeckDialog = page.getByRole("dialog", { name: "Delete Deck to Trash" });
    await expect(trashDeckDialog).toBeVisible();
    await trashDeckDialog.getByRole("button", { name: "Delete to Trash" }).click();
    await expect(page.getByRole("button", { name: /Study Languages/i })).toHaveCount(0);

    // 9. Open /app/trash and verify filtering across All | Notes | Decks | Orphaned Cards
    await page.goto(`${server.origin}/app/trash`);
    await expect(page.getByRole("heading", { name: "Trash", exact: true })).toBeVisible();
    await expect(page.getByTestId(`trash-item-deck-${languagesDeck?.id}`)).toBeVisible();
    await expect(page.getByTestId(`trash-item-note-${frenchNoteBody.noteId}`)).toBeVisible();
    await expect(page.getByTestId(`trash-item-note-${reviewTrashNoteBody.noteId}`)).toBeVisible();
    await expect(page.getByTestId(`trash-item-orphaned_card-${c1Before?.id}`)).toBeVisible();
    await expect(page.getByTestId(`trash-countdown-desktop-${c1Before?.id}`)).toHaveText(
      "Purges in 30d",
    );

    // 10. Filter to Orphaned Cards -> Edit Note to restore -> reactivates c1 with exact FSRS state intact!
    await page.getByTestId("trash-tab-orphaned_cards").click();
    await expect(page.getByTestId(`trash-item-orphaned_card-${c1Before?.id}`)).toBeVisible();
    await expect(page.getByTestId(`trash-item-deck-${languagesDeck?.id}`)).toHaveCount(0);

    await page.getByRole("button", { name: "Edit Note to restore" }).click();
    const editOrphanDialog = page.getByRole("dialog", {
      name: "Edit Note to Restore Orphaned Card",
    });
    await expect(editOrphanDialog).toBeVisible();
    await editOrphanDialog
      .getByLabel("Text", { exact: true })
      .fill("{{c1::Paris}} is the capital of {{c2::France}}");
    await editOrphanDialog.getByRole("button", { name: "Save Note" }).click();
    await expect(editOrphanDialog).toHaveCount(0);
    await expect(page.getByTestId(`trash-item-orphaned_card-${c1Before?.id}`)).toHaveCount(0);

    // Verify exact Card ID reactivated with identical FSRS Scheduling State
    const dbAfterReactivate = openServerSqliteReadonly(server.dataDir);
    const c1After = dbAfterReactivate
      .query<
        {
          id: string;
          reps: number;
          stability: number;
          difficulty: number;
          state: string;
          due_at: number | null;
          trashed_at: number | null;
          trash_reason: string | null;
        },
        [string]
      >(
        "SELECT id, reps, stability, difficulty, state, due_at, trashed_at, trash_reason FROM cards WHERE id = ?",
      )
      .get(c1Before?.id ?? "");
    dbAfterReactivate.close();

    expect(c1After?.trashed_at).toBeNull();
    expect(c1After?.trash_reason).toBeNull();
    expect(c1After?.reps).toBe(c1Before?.reps);
    expect(c1After?.stability).toBe(c1Before?.stability);
    expect(c1After?.difficulty).toBe(c1Before?.difficulty);
    expect(c1After?.state).toBe(c1Before?.state);
    expect(c1After?.due_at).toBe(c1Before?.due_at);

    // 11. Filter to Notes -> Restore French Note whose original Deck (Languages::French) is still trashed -> Home Deck picker
    await page.getByTestId("trash-tab-notes").click();
    const frenchTrashRow = page.getByTestId(`trash-item-note-${frenchNoteBody.noteId}`);
    await expect(frenchTrashRow).toBeVisible();
    await frenchTrashRow.getByRole("button", { name: "Restore" }).click();

    const pickerDialog = page.getByRole("dialog", { name: "Choose Target Home Deck" });
    await expect(pickerDialog).toBeVisible();
    await pickerDialog.getByLabel("Target Home Deck").selectOption(scienceDeck?.id ?? "");
    await pickerDialog.getByRole("button", { name: "Restore to Deck" }).click();
    await expect(pickerDialog).toHaveCount(0);
    await expect(frenchTrashRow).toHaveCount(0);

    // Confirm restored French card now lives in Science Deck
    const dbAfterRestore = openServerSqliteReadonly(server.dataDir);
    const restoredFrenchCard = dbAfterRestore
      .query<{ deck_id: string; trashed_at: number | null }, [string]>(
        "SELECT deck_id, trashed_at FROM cards WHERE id = ?",
      )
      .get(frenchCardId);
    dbAfterRestore.close();
    expect(restoredFrenchCard?.trashed_at).toBeNull();
    expect(restoredFrenchCard?.deck_id).toBe(scienceDeck?.id);

    // 12. Trash the reviewed French Note again and permanently purge Trash -> verify Reviews & Attempts survive with card_id = NULL!
    const reTrashFrenchRes = await context.request.delete(
      `${server.origin}/api/collection/notes/${frenchNoteBody.noteId}`,
      { headers: { origin: server.origin } },
    );
    expect(reTrashFrenchRes.status()).toBe(200);

    // Reload /app/trash and click Empty Trash to permanently purge all remaining Decks & Notes
    await page.reload();
    await expect(page.getByTestId(`trash-item-note-${frenchNoteBody.noteId}`)).toBeVisible();
    await page.getByRole("button", { name: "Empty Trash" }).click();
    const confirmEmptyDialog = page.getByRole("dialog", { name: "Empty Trash Permanently" });
    await expect(confirmEmptyDialog).toBeVisible();
    await expect(confirmEmptyDialog).toContainText(
      "Historical Reviews and Attempts remain permanently",
    );
    await confirmEmptyDialog.getByRole("button", { name: "Empty Trash" }).click();
    await expect(confirmEmptyDialog).toHaveCount(0);
    await expect(page.getByTestId("trash-empty-state")).toBeVisible();

    // Verify in SQLite that French Card & Languages Decks are permanently gone while Review & Attempt rows are preserved!
    const dbAfterPurge = openServerSqliteReadonly(server.dataDir);
    const deletedFrenchCard = dbAfterPurge
      .query<{ id: string }, [string]>("SELECT id FROM cards WHERE id = ?")
      .get(frenchCardId);
    const deletedLangDeck = dbAfterPurge
      .query<{ id: string }, [string]>("SELECT id FROM decks WHERE id = ?")
      .get(languagesDeck?.id ?? "");
    const preservedReview = dbAfterPurge
      .query<{ id: string; card_id: string | null }, [string]>(
        "SELECT id, card_id FROM reviews WHERE id = ?",
      )
      .get(frenchReviewsBefore[0]?.id ?? "");
    dbAfterPurge.close();

    expect(deletedFrenchCard).toBeNull();
    expect(deletedLangDeck).toBeNull();
    expect(preservedReview).not.toBeNull();
    expect(preservedReview?.card_id).toBeNull();

    // 13. Configure cleanup preferences in /app/settings and verify persistence across reload & /app/trash
    await page.goto(`${server.origin}/app/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await expect(page.getByLabel(/Trash auto-purge retention/i)).toHaveValue("30");
    await expect(page.getByLabel(/Unused Media Asset upload grace window/i)).toHaveValue("24");
    await expect(page.getByLabel(/Enable daily unused Media Asset cleanup/i)).toBeChecked();
    await expect(page.getByLabel(/Daily unused Media Asset cleanup hour/i)).toHaveValue("0");

    await page.getByLabel(/Trash auto-purge retention/i).fill("14");
    await page.getByLabel(/Unused Media Asset upload grace window/i).fill("48");
    await page.getByLabel(/Daily unused Media Asset cleanup hour/i).selectOption("3");
    await page.getByRole("button", { name: "Save cleanup settings" }).click();
    await expect(page.getByTestId("cleanup-settings-status")).toHaveText(
      "Cleanup preferences saved.",
    );

    // Reload /app/settings to confirm SQLite persistence
    await page.reload();
    await expect(page.getByLabel(/Trash auto-purge retention/i)).toHaveValue("14");
    await expect(page.getByLabel(/Unused Media Asset upload grace window/i)).toHaveValue("48");
    await expect(page.getByLabel(/Daily unused Media Asset cleanup hour/i)).toHaveValue("3");

    // Verify /app/trash reflects the updated 14-day retention window
    await page.goto(`${server.origin}/app/trash`);
    await expect(page.getByText("14 days")).toBeVisible();

    errorGuard.assertClean();
    await context.close();
  });
});
