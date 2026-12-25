import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Materialised Filtered Decks (Reschedule & Cram) & Custom Study E2E (#56)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("delivers 1-2 filter Filtered Decks (Reschedule & Cram), Browser Save as Filtered Deck, lossless Empty/Delete, Undo, Smart Study resume, and all 5 Custom Study presets", async ({
    browser,
  }) => {
    const password = "e2e-filtered-decks-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "filtered-learner@openstudy.test",
        "--name",
        "Filtered Learner",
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
      viewport: { width: 1280, height: 860 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("filtered-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // Seed Biology and History Decks + Notes via API
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        studyDay: string;
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const basicNt = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    if (!basicNt) throw new Error("Expected Basic Note Type");

    const bioDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Biology", parentDeckId: null },
    });
    expect(bioDeckRes.status()).toBe(201);
    const bioDeckId = ((await bioDeckRes.json()) as { deckId: string }).deckId;

    const histDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "History", parentDeckId: null },
    });
    expect(histDeckRes.status()).toBe(201);
    const histDeckId = ((await histDeckRes.json()) as { deckId: string }).deckId;

    const createNote = async (deckId: string, front: string, back: string, tags: string[]) => {
      const res = await context.request.post(`${server.origin}/api/collection/notes`, {
        headers: { origin: server.origin },
        data: { noteTypeId: basicNt.id, deckId, fields: { Front: front, Back: back }, tags },
      });
      expect(res.status()).toBe(201);
      const body = (await res.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      };
      return body.note;
    };

    const bioNote1 = await createNote(bioDeckId, "Mitochondria", "ATP production", [
      "exam",
      "cell",
    ]);
    const bioNote2 = await createNote(bioDeckId, "Ribosome", "Protein synthesis", ["cell"]);
    await createNote(histDeckId, "Magna Carta", "1215 charter", ["exam"]);
    const bioCard1Id = bioNote1.generatedCards[0]?.id;
    const bioCard2Id = bioNote2.generatedCards[0]?.id;
    if (!bioCard1Id || !bioCard2Id) throw new Error("Expected generated Card IDs");

    // Reload Decks home and verify Filtered Decks section
    await page.reload();
    await expect(page.getByTestId("filtered-decks-section")).toBeVisible();

    // 1. Create a 2-filter Reschedule Filtered Deck with live matched-card preview & inline diagnostics
    await page.getByTestId("new-filtered-deck-button").click();
    const builder = page.getByTestId("filtered-deck-builder-dialog");
    await expect(builder).toBeVisible();
    await builder.getByTestId("filtered-deck-name-input").fill("Exam Focus");
    await builder.getByTestId("filtered-deck-filter-0-search").fill("flag:1");
    await expect(builder.getByTestId("filtered-deck-filter-0-diagnostics")).toContainText("flag:1");
    await expect(builder.getByTestId("filtered-deck-submit")).toBeDisabled();

    await builder.getByTestId("filtered-deck-filter-0-search").fill("deck:Biology tag:exam");
    await builder.getByTestId("filtered-deck-toggle-filter-2").click();
    await builder.getByTestId("filtered-deck-filter-1-search").fill("deck:History tag:exam");
    await expect(builder.getByTestId("filtered-deck-preview-total")).toContainText("2 Cards");
    await builder.getByTestId("filtered-deck-submit").click();
    await expect(builder).toHaveCount(0);

    // Grab the created Filtered Deck ID from overview
    const afterCreateRes = await context.request.get(`${server.origin}/api/collection/overview`);
    const afterCreateJson = (await afterCreateRes.json()) as {
      overview: { filteredDecks: Array<{ id: string; name: string; totalCards: number }> };
    };
    const examFocus = afterCreateJson.overview.filteredDecks.find((fd) => fd.name === "Exam Focus");
    expect(examFocus?.totalCards).toBe(2);
    if (!examFocus) throw new Error("Expected Exam Focus Filtered Deck");

    await expect(page.getByTestId(`filtered-deck-mode-badge-${examFocus.id}`)).toHaveText(
      "Reschedule",
    );
    await expect(page.getByTestId(`filtered-deck-remaining-${examFocus.id}`)).toHaveText("2 Cards");

    // 2. Study Exam Focus in Reschedule mode -> verify pill, Easy returns card, Undo brings it back
    await page.getByTestId(`filtered-deck-study-${examFocus.id}`).click();
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Reschedule");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    // 1 card left -> Undo restores 2 cards
    await page.getByTestId("study-undo-button").click();
    await expect(page.getByTestId("study-count-new")).toHaveText("2");

    // Exit back to Decks, Empty -> 0 Cards, Rebuild -> 2 Cards, then Delete -> returns all Cards to Home Decks
    await page.getByRole("button", { name: "Exit study" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await page.getByTestId(`filtered-deck-empty-${examFocus.id}`).click();
    await expect(page.getByTestId(`filtered-deck-remaining-${examFocus.id}`)).toHaveText("0 Cards");
    await page.getByTestId(`filtered-deck-rebuild-${examFocus.id}`).click();
    await expect(page.getByTestId(`filtered-deck-remaining-${examFocus.id}`)).toHaveText("2 Cards");
    await page.getByTestId(`filtered-deck-delete-${examFocus.id}`).click();
    await page.getByTestId("confirm-delete-filtered-deck-button").click();
    await expect(page.getByTestId(`filtered-deck-row-${examFocus.id}`)).toHaveCount(0);

    // 3. Browser -> "Save search as Filtered Deck" in Cram mode
    await page.goto(`${server.origin}/app/browser`);
    await page.getByTestId("browser-search-input").fill("deck:Biology tag:cell");
    await expect(page.getByTestId("browser-save-filtered-deck")).toBeEnabled();
    await page.getByTestId("browser-save-filtered-deck").click();

    const browserBuilder = page.getByTestId("filtered-deck-builder-dialog");
    await expect(browserBuilder).toBeVisible();
    await browserBuilder.getByTestId("filtered-deck-name-input").fill("Bio Cram");
    await browserBuilder.getByTestId("filtered-deck-mode-cram").click();
    await browserBuilder.getByTestId("filtered-deck-cram-again").fill("2");
    await expect(browserBuilder.getByTestId("filtered-deck-preview-total")).toContainText(
      "2 Cards",
    );
    await browserBuilder.getByTestId("filtered-deck-submit").click();
    await expect(page.getByTestId("browser-saved-filtered-deck-banner")).toContainText("Bio Cram");
    await page.getByTestId("browser-study-saved-filtered-deck").click();

    // Verify Filtered · Cram pill, configured 2m Again & Easy -> Exit
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Cram");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(page.getByTestId("rate-interval-1")).toHaveText("2m");
    await expect(page.getByTestId("rate-interval-4")).toHaveText("Exit");

    // Rate Again on first card, then verify smart Study tab (`/app/study` with no query) resumes Bio Cram!
    await page.getByTestId("rate-button-1").click();
    await page.goto(`${server.origin}/app/study`);
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Cram");

    // Rate Easy (Exit) on second card, then click "Study learning cards early" and Exit first card too
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByTestId("study-waiting-learning")).toBeVisible();
    await page.getByRole("button", { name: "Study learning cards early" }).click();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await expect(page.getByTestId("filtered-deck-caught-up")).toBeVisible();

    // Verify Card Info shows cram Review and untouched New scheduling state
    const infoRes = await context.request.get(
      `${server.origin}/api/study/cards/${encodeURIComponent(bioCard1Id)}/info`,
    );
    expect(infoRes.status()).toBe(200);
    const infoJson = (await infoRes.json()) as {
      cardInfo: {
        scheduling: { state: string; reps: number; lapses: number; filteredDeckId: string | null };
        reviews: Array<{ kind: string }>;
      };
    };
    expect(infoJson.cardInfo.scheduling.state).toBe("new");
    expect(infoJson.cardInfo.scheduling.reps).toBe(0);
    expect(infoJson.cardInfo.scheduling.lapses).toBe(0);
    expect(infoJson.cardInfo.scheduling.filteredDeckId).toBeNull();
    expect(infoJson.cardInfo.reviews.some((r) => r.kind === "cram")).toBe(true);

    // 4. Custom Study presets from Decks home `⋯`, Deck Overview, and "All caught up"
    await page.goto(`${server.origin}/app`);
    // Preset 1: Increase today's New / Review limits from Deck `⋯` menu -> launches study!
    await page.getByRole("button", { name: "Actions for Biology" }).click();
    await page.getByTestId(`deck-menu-custom-study-${bioDeckId}`).click();
    await expect(page.getByTestId("custom-study-dialog")).toBeVisible();
    await page.getByTestId("custom-study-extra-new").fill("5");
    await page.getByTestId("custom-study-submit").click();
    await expect(page).toHaveURL(new RegExp(`/app/study\\?deckId=${bioDeckId}`));

    // Rate card 1 Easy (graduates to future review dueDay -> eligible for Review ahead!)
    // Rate card 2 Again (rated:1:1 -> eligible for Review forgotten cards!)
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-4").click();
    await page.getByRole("button", { name: "Show Answer" }).click();
    await page.getByTestId("rate-button-1").click();

    // Preset 2: Review forgotten cards & Preset 3: Review ahead from Deck Overview
    await page.goto(`${server.origin}/app/decks/${encodeURIComponent(bioDeckId)}`);
    await page.getByTestId("open-custom-study-button").click();
    await page.getByTestId("custom-study-preset-review_forgotten").click();
    await expect(page.getByTestId("custom-study-preview-count")).toContainText("2 Cards");
    await page.getByTestId("custom-study-submit").click();
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Cram");

    await page.goto(`${server.origin}/app/decks/${encodeURIComponent(bioDeckId)}`);
    await page.getByTestId("open-custom-study-button").click();
    await page.getByTestId("custom-study-preset-review_ahead").click();
    await page.getByTestId("custom-study-days").fill("30");
    await expect(page.getByTestId("custom-study-preview-count")).toContainText("2 Cards");
    await page.getByTestId("custom-study-submit").click();
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Reschedule");

    // Preset 4: Preview new cards from History Deck Overview (Magna Carta is still New!)
    await page.goto(`${server.origin}/app/decks/${encodeURIComponent(histDeckId)}`);
    await page.getByTestId("open-custom-study-button").click();
    await page.getByTestId("custom-study-preset-preview_new").click();
    await expect(page.getByTestId("custom-study-preview-count")).toContainText("1 Card");
    await page.getByTestId("custom-study-submit").click();
    await expect(page.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Cram");

    // Empty all Filtered Decks and exhaust regular Decks (via today-only 0 limits) so `/app/study` shows "All caught up"
    const allOvRes = await context.request.get(`${server.origin}/api/collection/overview`);
    const allOvJson = (await allOvRes.json()) as {
      overview: {
        studyDay: string;
        decks: Array<{ id: string }>;
        filteredDecks: Array<{ id: string }>;
      };
    };
    for (const fd of allOvJson.overview.filteredDecks) {
      await context.request.post(
        `${server.origin}/api/collection/filtered-decks/${encodeURIComponent(fd.id)}/empty`,
        { headers: { origin: server.origin }, data: {} },
      );
    }
    // Also rate bioCard2 Easy or suspend it so no intraday learning card remains due in Biology
    await context.request.post(`${server.origin}/api/study/action`, {
      headers: { origin: server.origin },
      data: { deckId: bioDeckId, cardId: bioCard2Id, action: "bury_card" },
    });
    for (const d of allOvJson.overview.decks) {
      await context.request.patch(
        `${server.origin}/api/collection/decks/${encodeURIComponent(d.id)}`,
        {
          headers: { origin: server.origin },
          data: {
            overrides: {
              dailyLimits: {
                newPerDay: 0,
                reviewsPerDay: 0,
                studyDay: allOvJson.overview.studyDay,
              },
            },
          },
        },
      );
    }

    // All caught up screen exposes Custom Study -> Preset 5 (Study by card state or Tag) launches into Filtered Deck study!
    await page.goto(`${server.origin}/app/study`);
    await expect(page.getByTestId("all-caught-up-screen")).toBeVisible();
    await page.getByTestId("open-custom-study-button").click();
    await page.getByTestId("custom-study-preset-study_by_state_or_tag").click();
    await page.getByTestId("custom-study-card-state").selectOption("all");
    await page.getByTestId("custom-study-tag-include-exam").click();
    await expect(page.getByTestId("custom-study-preview-count")).toContainText("2 Cards");
    await page.getByTestId("custom-study-submit").click();
    await expect(page.getByTestId("study-filtered-mode-pill")).toBeVisible();

    errorGuard.assertClean();
    await context.close();
  });

  test("keeps Empty enabled, disables Study, distinguishes held Cards, and reports 1 pulled Card on Delete when only buried or suspended Cards remain (#324)", async ({
    browser,
  }) => {
    const password = "e2e-filtered-decks-held-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "filtered-held@openstudy.test",
        "--name",
        "Filtered Held Learner",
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
      viewport: { width: 1280, height: 860 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("filtered-held@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        defaultDeckId: string;
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const basicNt = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    if (!basicNt) throw new Error("Expected Basic Note Type");

    const createHeldScenario = async (tag: string, action: "bury_card" | "suspend_card") => {
      const noteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
        headers: { origin: server.origin },
        data: {
          noteTypeId: basicNt.id,
          deckId: overviewJson.overview.defaultDeckId,
          fields: { Front: `Held ${tag}`, Back: "Answer" },
          tags: [tag],
        },
      });
      expect(noteRes.status()).toBe(201);
      const noteBody = (await noteRes.json()) as {
        note: { generatedCards: Array<{ id: string }> };
      };
      const cardId = noteBody.note.generatedCards[0]?.id;
      if (!cardId) throw new Error(`Expected generated Card ID for ${tag}`);

      const fdRes = await context.request.post(`${server.origin}/api/collection/filtered-decks`, {
        headers: { origin: server.origin },
        data: {
          name: `Held ${tag}`,
          filters: [{ search: `tag:${tag}`, limit: 10, order: "order_added" }],
          reschedule: true,
          cramDelays: { againMinutes: 1, hardMinutes: 10, goodMinutes: 15 },
          buildNow: true,
          operationId: `create-${tag}`,
        },
      });
      expect(fdRes.status()).toBe(201);
      const fdBody = (await fdRes.json()) as { filteredDeckId: string; pulledCount: number };
      expect(fdBody.pulledCount).toBe(1);

      const actionRes = await context.request.post(`${server.origin}/api/study/action`, {
        headers: { origin: server.origin },
        data: {
          filteredDeckId: fdBody.filteredDeckId,
          cardId,
          action,
          operationId: `action-${tag}`,
        },
      });
      expect(actionRes.status()).toBe(200);

      await page.goto(`${server.origin}/app`);
      await expect(page.getByTestId(`filtered-deck-remaining-${fdBody.filteredDeckId}`)).toHaveText(
        "1 Card",
      );
      await expect(page.getByTestId(`filtered-deck-held-${fdBody.filteredDeckId}`)).toHaveText(
        "0 eligible · 1 buried or suspended",
      );
      await expect(page.getByTestId(`filtered-deck-study-${fdBody.filteredDeckId}`)).toBeDisabled();
      await expect(page.getByTestId(`filtered-deck-empty-${fdBody.filteredDeckId}`)).toBeEnabled();

      await page.getByTestId(`filtered-deck-delete-${fdBody.filteredDeckId}`).click();
      const confirmDialog = page.getByTestId("delete-filtered-deck-confirm");
      await expect(confirmDialog).toContainText(
        "All 1 pulled Card will return losslessly to its Home Deck with scheduling intact.",
      );
      await confirmDialog.getByRole("button", { name: "Cancel" }).click();

      await page.getByTestId(`filtered-deck-empty-${fdBody.filteredDeckId}`).click();
      await expect(page.getByTestId(`filtered-deck-remaining-${fdBody.filteredDeckId}`)).toHaveText(
        "0 Cards",
      );
      await expect(page.getByTestId(`filtered-deck-held-${fdBody.filteredDeckId}`)).toHaveCount(0);
      await expect(page.getByTestId(`filtered-deck-study-${fdBody.filteredDeckId}`)).toBeDisabled();
      await expect(page.getByTestId(`filtered-deck-empty-${fdBody.filteredDeckId}`)).toBeDisabled();

      const infoRes = await context.request.get(
        `${server.origin}/api/study/cards/${encodeURIComponent(cardId)}/info`,
      );
      expect(infoRes.status()).toBe(200);
      const infoJson = (await infoRes.json()) as {
        cardInfo: {
          scheduling: {
            filteredDeckId: string | null;
            buriedUntilDay: string | null;
            suspended: boolean;
          };
        };
      };
      expect(infoJson.cardInfo.scheduling.filteredDeckId).toBeNull();
      if (action === "bury_card") {
        expect(infoJson.cardInfo.scheduling.buriedUntilDay).not.toBeNull();
      } else {
        expect(infoJson.cardInfo.scheduling.suspended).toBe(true);
      }
    };

    await createHeldScenario("fd-match", "bury_card");
    await createHeldScenario("fd-suspend", "suspend_card");

    errorGuard.assertClean();
    await context.close();
  });
});
