import { Database } from "bun:sqlite";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";

function openServerSqliteReadonly(dataDir: string): Database {
  return new Database(join(dataDir, "openstudy.db"), { readonly: true });
}

test.describe("Distraction-free Active Review, Type-in Attempt grading & 30-step Undo E2E (#40 / #22)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("complete M2 study loop: nested Deck -> Basic/Reversed/Type-in Notes -> distraction-free study -> Type-in diff -> Sibling bury -> Undo & re-rate -> Card Info -> Leech toast + inline Undo -> Waiting screen -> reload & ADR-0014 persistence", async ({
    browser,
  }) => {
    // 1. Bootstrap local Admin & sign in (verifies per-User isolated Collection seeding)
    const password = "e2e-active-review-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "reviewer@openstudy.test",
        "--name",
        "Active Reviewer",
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

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("reviewer@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();

    // Keep the UTC Study Day rollover ~12 hours away so intraday learning steps and
    // learn-ahead waiting checks never cross the default 04:00 UTC rollover boundary.
    const safeRolloverHour = (new Date().getUTCHours() + 12) % 24;
    const rolloverPrefsRes = await context.request.patch(
      `${server.origin}/api/collection/preferences`,
      {
        headers: { origin: server.origin },
        data: {
          dayRolloverHour: safeRolloverHour,
          operationId: "e2e-active-review-safe-rollover",
        },
      },
    );
    expect(rolloverPrefsRes.status()).toBe(200);

    // 2. Clicking a 0-due Deck shows clean "All caught up" state and preserves navigation back
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page.getByText("All caught up")).toBeVisible();
    await page.getByRole("button", { name: "Back to Decks" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);

    // 3. Create nested Deck "StudyRoot::Core" and sibling top-level Deck "OtherDeck"
    await page.getByRole("button", { name: "New Deck" }).click();
    let dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("StudyRoot");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study StudyRoot/i })).toBeVisible();

    await page.getByRole("button", { name: "Actions for StudyRoot" }).click();
    await page.getByRole("menuitem", { name: "Create subdeck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Subdeck" });
    await dialog.getByLabel("Deck name").fill("Core");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study Core/i })).toBeVisible();

    await page.getByRole("button", { name: "New Deck" }).click();
    dialog = page.getByRole("dialog", { name: "Create Deck" });
    await dialog.getByLabel("Deck name").fill("OtherDeck");
    await dialog.getByRole("button", { name: "Create Deck" }).click();
    await expect(page.getByRole("button", { name: /Study OtherDeck/i })).toBeVisible();

    // 4. Author Type-in, Basic (and reversed card), and Basic Notes via + Add Note with live preview
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const noteDialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(noteDialog).toBeVisible();

    const submitNoteBtn = noteDialog.getByRole("button", { name: "Add Note", exact: true });
    await noteDialog.getByLabel("Home Deck").selectOption({ label: "StudyRoot::Core" });

    // 4a. Type-in Note (newPosition 0)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Basic (type in the answer)" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("Capital of France");
    await noteDialog.getByLabel("Back", { exact: true }).fill("Paris");
    await noteDialog.getByLabel("Add tag").fill("geo::europe");
    await noteDialog.getByRole("button", { name: "Add tag" }).click();
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("1 card");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    // 4b. Basic (and reversed card) Note (newPositions 1 & 2)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Basic (and reversed card)" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("犬");
    await noteDialog.getByLabel("Back", { exact: true }).fill("dog");
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("2 cards");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("2 Cards");

    // 4c. Basic Note (newPosition 3)
    await noteDialog.getByLabel("Note Type").selectOption({ label: "Basic" });
    await noteDialog.getByLabel("Front", { exact: true }).fill("Capital of Japan");
    await noteDialog.getByLabel("Back", { exact: true }).fill("Tokyo");
    await noteDialog.getByLabel("Add tag").fill("geo::asia");
    await noteDialog.getByRole("button", { name: "Add tag" }).click();
    await expect(noteDialog.getByTestId("preview-card-count")).toHaveText("1 card");
    await submitNoteBtn.click();
    await expect(noteDialog.getByTestId("note-added-status")).toContainText("1 Card");

    await noteDialog.getByRole("button", { name: "Done" }).click();
    await expect(noteDialog).toHaveCount(0);

    // Inspect overview & move Card 2 of the reversed note into OtherDeck via domain command seam
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        collection: { id: string; revision: number };
        studyDay: string;
        decks: Array<{ id: string; name: string; path: string; counts: { newCount: number } }>;
      };
    };
    const collectionId = overviewJson.overview.collection.id;
    const studyRootDeck = overviewJson.overview.decks.find((d) => d.name === "StudyRoot");
    const coreDeck = overviewJson.overview.decks.find((d) => d.name === "Core");
    const otherDeck = overviewJson.overview.decks.find((d) => d.name === "OtherDeck");
    expect(studyRootDeck).toBeDefined();
    expect(coreDeck).toBeDefined();
    expect(otherDeck).toBeDefined();

    // Find Card 2 of reversed note in SQLite so we can move it to OtherDeck via domain command API
    const dbCheck1 = openServerSqliteReadonly(server.dataDir);
    const reversedCards = dbCheck1
      .query<{ id: string; new_position: number; note_id: string }, []>(
        `SELECT c.id, c.new_position, c.note_id
         FROM cards c
         INNER JOIN notes n ON n.id = c.note_id
         WHERE n.fields_json LIKE '%犬%'
         ORDER BY c.new_position ASC`,
      )
      .all();
    dbCheck1.close();
    expect(reversedCards).toHaveLength(2);
    const reversedCard2 = reversedCards[1];
    expect(reversedCard2).toBeDefined();

    const moveSibCmd = await context.request.post(`${server.origin}/api/collection/commands`, {
      headers: { origin: server.origin },
      data: {
        schemaVersion: 1,
        operationId: "e2e-move-reversed-sibling",
        collectionId,
        command: {
          type: "card.update_scheduling",
          payload: {
            id: reversedCard2?.id,
            deckId: otherDeck?.id,
            scheduling: {
              state: "new",
              dueAt: null,
              dueDay: null,
              newPosition: reversedCard2?.new_position ?? 2,
              stepIndex: null,
              stability: null,
              difficulty: null,
              reps: 0,
              lapses: 0,
              scheduledDays: null,
              lastReviewAt: null,
              lastReviewStudyDay: null,
              suspended: false,
              buriedUntilDay: null,
              buryKind: null,
              filteredDeckId: null,
              filteredOrder: null,
              filteredCramDueAt: null,
            },
          },
        },
      },
    });
    expect(moveSibCmd.status()).toBe(200);

    // Reload Decks home: StudyRoot now has 3 New, OtherDeck has 1 New
    await page.reload();
    await expect(
      page.getByTestId(`deck-row-${studyRootDeck?.id}`).getByTestId("deck-count-new"),
    ).toHaveText("3");
    await expect(
      page.getByTestId(`deck-row-${otherDeck?.id}`).getByTestId("deck-count-new"),
    ).toHaveText("1");

    // Verify front API payload security invariant (ADR-0010/0011): expected answer "Paris" is NOT leaked!
    const frontApiRes = await context.request.get(
      `${server.origin}/api/study/session?deckId=${studyRootDeck?.id}`,
    );
    expect(frontApiRes.status()).toBe(200);
    const frontApiText = await frontApiRes.text();
    expect(frontApiText).toContain("Capital of France");
    expect(frontApiText).not.toContain("Paris");

    // Verify CSRF origin enforcement on mutating study endpoint
    const badOriginReveal = await context.request.post(`${server.origin}/api/study/reveal`, {
      headers: { origin: "https://evil.example" },
      data: { deckId: studyRootDeck?.id, cardId: "any" },
    });
    expect(badOriginReveal.status()).toBe(403);

    // 5. Click StudyRoot -> enters distraction-free Active Review (sidebar & mobile nav hidden)
    await page.getByRole("button", { name: /Study StudyRoot/i }).click();
    await expect(page).toHaveURL(`${server.origin}/app/study?deckId=${studyRootDeck?.id}`);
    await expect(page.getByRole("heading", { name: "StudyRoot" })).toBeVisible();
    await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toHaveCount(0);
    await expect(page.getByTestId("study-count-new")).toHaveText("3");

    // 6. Card 1 (Type-in): verify opaque iframe, submit misspelled answer, verify diff & deterministic Easy rating
    const iframe = page.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");
    const frame = page.frameLocator("iframe");
    await expect(frame.locator("#qa")).toContainText("Capital of France");
    await expect(frame.locator("input#typeans")).toBeVisible();

    await frame.locator("input#typeans").fill("Parix");
    await page.getByRole("button", { name: "Submit Answer" }).click();

    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("code#typeans .typeGood").first()).toHaveText("Pari");
    await expect(frame.locator("code#typeans .typeBad").first()).toHaveText("x");
    await expect(frame.locator("code#typeans .typeMissed").last()).toHaveText("s");

    const easyIntervalLabel = await page.getByTestId("rate-interval-4").textContent();
    expect(easyIntervalLabel).toMatch(/^\d+d$/);
    await page.getByTestId("rate-button-4").click();

    // 7. Card 2 (Basic Reversed Card 1): Show Answer -> rate Easy -> buries Sibling Card 2 in OtherDeck!
    await expect(page.getByTestId("study-count-new")).toHaveText("2");
    await expect(frame.locator("#qa")).toContainText("犬");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(frame.locator("#qa")).toContainText("dog");
    await page.getByTestId("rate-button-4").click();

    // Toast confirms sibling burial and OtherDeck now has 0 due
    await expect(page.getByTestId("study-toast")).toContainText("Buried 1 sibling Card");
    const otherSessionRes = await context.request.get(
      `${server.origin}/api/study/session?deckId=${otherDeck?.id}`,
    );
    const otherSessionJson = (await otherSessionRes.json()) as {
      session: { status: string; counts: { totalDue: number } };
    };
    expect(otherSessionJson.session.status).toBe("caught_up");
    expect(otherSessionJson.session.counts.totalDue).toBe(0);

    // 8. Card 3 (Basic: Capital of Japan -> Tokyo): reveal via Space, rate Good via Space, Undo via button, inspect Card Info, then re-rate Easy!
    await expect(page.getByTestId("study-count-new")).toHaveText("1");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");

    // Reveal via keyboard Space
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa")).toContainText("Tokyo");

    // Rate Good via keyboard Space -> moves into intraday learning (learnCount=1, newCount=0)
    await page.keyboard.press("Space");
    await expect(page.getByTestId("study-count-new")).toHaveText("0");
    await expect(page.getByTestId("study-count-learn")).toHaveText("1");

    // Undo button tooltip describes the next undoable action -> click Undo!
    const undoBtn = page.getByTestId("study-undo-button");
    await expect(undoBtn).toHaveAttribute("title", "Undo rating (Good)");
    await undoBtn.click();

    // Restored to New (newCount=1, learnCount=0) and Card 3 is back on screen
    await expect(page.getByTestId("study-count-new")).toHaveText("1");
    await expect(page.getByTestId("study-count-learn")).toHaveText("0");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");

    // Open Card Info via "I" shortcut -> displays Home Deck, Note Type, Template, Tags, Scheduling State, and badged Undone review row!
    await page.keyboard.press("i");
    const infoDialog = page.getByRole("dialog", { name: "Card Info" });
    await expect(infoDialog).toBeVisible();
    await expect(infoDialog.getByTestId("card-info-home-deck")).toHaveText("StudyRoot::Core");
    await expect(infoDialog.getByTestId("card-info-note-type")).toHaveText("Basic");
    await expect(infoDialog.getByTestId("card-info-template")).toHaveText("Card 1");
    await expect(infoDialog.getByTestId("card-info-tags")).toContainText("geo::asia");
    await expect(infoDialog.getByTestId("card-info-state")).toHaveText("New");
    await expect(infoDialog.getByTestId("card-info-review-rows")).toContainText("Undone");
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);

    // Re-rate Card 3 with Easy (4) -> finishes StudyRoot cleanly ("All caught up")
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 9. Verify Leech threshold toast + auto-suspend + inline Undo on a due review card
    const dbCheck2 = openServerSqliteReadonly(server.dataDir);
    const basicCardRow = dbCheck2
      .query<{ id: string; note_id: string }, []>(
        `SELECT c.id, c.note_id
         FROM cards c
         INNER JOIN notes n ON n.id = c.note_id
         WHERE n.fields_json LIKE '%Capital of Japan%'
         LIMIT 1`,
      )
      .get();
    dbCheck2.close();
    expect(basicCardRow).toBeDefined();

    // Stage Card 3 as a due review card with lapses=7 (default leechThreshold=8) via domain command seam
    const stageLeechRes = await context.request.post(`${server.origin}/api/collection/commands`, {
      headers: { origin: server.origin },
      data: {
        schemaVersion: 1,
        operationId: "e2e-stage-leech-card",
        collectionId,
        command: {
          type: "card.update_scheduling",
          payload: {
            id: basicCardRow?.id,
            scheduling: {
              state: "review",
              dueAt: null,
              dueDay: overviewJson.overview.studyDay,
              newPosition: 3,
              stepIndex: null,
              stability: 5,
              difficulty: 7,
              reps: 10,
              lapses: 7,
              scheduledDays: 5,
              lastReviewAt: Date.now() - 5 * 86_400_000,
              lastReviewStudyDay: "2020-01-01",
              suspended: false,
              buriedUntilDay: null,
              buryKind: null,
              filteredDeckId: null,
              filteredOrder: null,
              filteredCramDueAt: null,
            },
          },
        },
      },
    });
    expect(stageLeechRes.status()).toBe(200);

    await page.goto(`${server.origin}/app/study?deckId=${studyRootDeck?.id}`);
    await expect(page.getByTestId("study-count-due")).toHaveText("1");
    await page.getByRole("button", { name: "Show Answer" }).click();
    // Rate Again (1) -> crosses Leech threshold (lapses = 8), adds `leech` tag, auto-suspends, shows alert toast with inline Undo!
    await page.getByTestId("rate-button-1").click();

    const leechToast = page.getByTestId("study-toast");
    await expect(leechToast).toHaveAttribute("role", "alert");
    await expect(leechToast).toContainText(/Leech/i);
    await expect(leechToast).toContainText(/suspended/i);

    // Click inline Undo on the Leech toast -> restores Card back into Active Review & removes `leech` tag!
    await leechToast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("study-count-due")).toHaveText("1");
    await expect(page.getByRole("button", { name: "Show Answer" })).toBeVisible();

    // Re-rate Good (3) to graduate and persist review
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-3").click();
    await expect(page.getByText("All caught up")).toBeVisible();

    // 10. Verify Learn-Ahead Waiting Screen + "Study learning cards early"
    const stageWaitingRes = await context.request.post(`${server.origin}/api/collection/commands`, {
      headers: { origin: server.origin },
      data: {
        schemaVersion: 1,
        operationId: "e2e-stage-waiting-card",
        collectionId,
        command: {
          type: "card.update_scheduling",
          payload: {
            id: basicCardRow?.id,
            scheduling: {
              state: "learning",
              dueAt: Date.now() + 45 * 60_000,
              dueDay: null,
              newPosition: 3,
              stepIndex: 1,
              stability: 5,
              difficulty: 7,
              reps: 11,
              lapses: 7,
              scheduledDays: 0,
              lastReviewAt: Date.now(),
              lastReviewStudyDay: overviewJson.overview.studyDay,
              suspended: false,
              buriedUntilDay: null,
              buryKind: null,
              filteredDeckId: null,
              filteredOrder: null,
              filteredCramDueAt: null,
            },
          },
        },
      },
    });
    expect(stageWaitingRes.status()).toBe(200);

    await page.goto(`${server.origin}/app/study?deckId=${studyRootDeck?.id}`);
    await expect(page.getByTestId("study-waiting-learning")).toBeVisible();
    await expect(page.getByTestId("waiting-countdown")).toContainText(/\d{2}:\d{2}/);
    await page.getByRole("button", { name: "Study learning cards early" }).click();
    await expect(page.getByRole("button", { name: "Show Answer" })).toBeVisible();

    // 11. Reload & verify persisted Scheduling State, Attempts, soft-retracted undoneAt Reviews, and ADR-0014 scalar columns in SQLite
    await page.goto(`${server.origin}/app`);
    await expect(page.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await page.reload();
    await expect(
      page.getByTestId(`deck-row-${studyRootDeck?.id}`).getByTestId("deck-count-new"),
    ).toHaveText("0");
    await expect(
      page.getByTestId(`deck-row-${otherDeck?.id}`).getByTestId("deck-count-new"),
    ).toHaveText("0");

    const dbFinal = openServerSqliteReadonly(server.dataDir);
    try {
      const attemptRows = dbFinal
        .query<{ id: string; submitted_answer: string }, []>(
          "SELECT id, submitted_answer FROM attempts",
        )
        .all();
      expect(attemptRows).toHaveLength(1);
      expect(attemptRows[0]?.submitted_answer).toBe("Parix");

      const reviewRows = dbFinal
        .query<
          {
            id: string;
            attempt_id: string | null;
            study_day: string;
            kind: string;
            rating: number | null;
            duration_ms: number;
            card_state_before: string | null;
            scheduled_days_before: number | null;
            elapsed_days: number | null;
            undone_at: number | null;
          },
          []
        >(
          `SELECT id, attempt_id, study_day, kind, rating, duration_ms,
                  card_state_before, scheduled_days_before, elapsed_days, undone_at
           FROM reviews`,
        )
        .all();

      // At least 6 reviews total (type-in, reversed card 1, basic undone, basic easy, leech undone, review good)
      expect(reviewRows.length).toBeGreaterThanOrEqual(6);
      // Type-in review linked to persisted Attempt
      const linkedAttemptReview = reviewRows.find((r) => r.attempt_id === attemptRows[0]?.id);
      expect(linkedAttemptReview).toBeDefined();
      expect(linkedAttemptReview?.study_day).toBe(overviewJson.overview.studyDay);
      expect(linkedAttemptReview?.card_state_before).toBe("new");

      // Soft-retracted undone reviews preserved in DB with undone_at stamped
      const undoneReviews = reviewRows.filter((r) => r.undone_at !== null);
      expect(undoneReviews.length).toBeGreaterThanOrEqual(2);

      // Interday review row has ADR-0014 scalar scheduled_days_before & elapsed_days populated
      const interdayReview = reviewRows.find(
        (r) => r.kind === "review" && r.undone_at === null && r.card_state_before === "review",
      );
      expect(interdayReview).toBeDefined();
      expect(interdayReview?.scheduled_days_before).toBe(5);
      expect(interdayReview?.elapsed_days).toBeGreaterThan(0);

      // Cross-deck sibling card 2 persisted as sibling-buried for today
      const sibRow = dbFinal
        .query<{ buried_until_day: string | null; bury_kind: string | null }, [string]>(
          "SELECT buried_until_day, bury_kind FROM cards WHERE id = ?",
        )
        .get(reversedCard2?.id ?? "");
      expect(sibRow?.buried_until_day).toBe(overviewJson.overview.studyDay);
      expect(sibRow?.bury_kind).toBe("sibling");

      // Leech tag was cleanly removed when inline Undo ran
      const leechTagLink = dbFinal
        .query<{ tag_id: string }, [string]>(
          `SELECT nt.tag_id
           FROM note_tags nt
           INNER JOIN tags t ON t.id = nt.tag_id
           WHERE nt.note_id = ? AND t.name_normalized = 'leech'`,
        )
        .get(basicCardRow?.note_id ?? "");
      expect(leechTagLink).toBeNull();
    } finally {
      dbFinal.close();
    }

    await context.close();
  });
});
