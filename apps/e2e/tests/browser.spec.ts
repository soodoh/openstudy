import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Shared Structured Search & 3-Pane Cards / Notes Browser E2E (#54)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("searches via sidebar, raw query, and Filter Chips, rejects flag:, toggles Cards|Notes clearing selection, persists columns & sort across reload, edits inline in Inspector with Review history, and navigates to Trash", async ({
    browser,
  }) => {
    // 1. Bootstrap local User & sign in
    const password = "e2e-browser-search-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "browser-learner@openstudy.test",
        "--name",
        "Browser Learner",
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
    await page.getByLabel("Email").fill("browser-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // 2. Seed Decks & Notes via Collection API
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
    const clozeNt = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "cloze");
    if (!basicNt || !reversedNt || !clozeNt) {
      throw new Error("Expected seeded Basic, Basic Reversed, and Cloze Note Types");
    }

    const sciDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Science", parentDeckId: null },
    });
    expect(sciDeckRes.status()).toBe(201);
    const sciDeckId = ((await sciDeckRes.json()) as { deckId: string }).deckId;

    const bioDeckRes = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Biology", parentDeckId: sciDeckId },
    });
    expect(bioDeckRes.status()).toBe(201);
    const bioDeckId = ((await bioDeckRes.json()) as { deckId: string }).deckId;

    // Active Note 1 in Science::Biology (will be reviewed once to create Review history)
    const mitoNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNt.id,
        deckId: bioDeckId,
        fields: {
          Front: "<b>Mitochondria</b>",
          Back: "Powerhouse generating ATP",
        },
        tags: ["science::biology", "exam"],
      },
    });
    expect(mitoNoteRes.status()).toBe(201);
    const mitoNote = (
      (await mitoNoteRes.json()) as {
        note: { noteId: string; generatedCards: Array<{ id: string }> };
      }
    ).note;
    const mitoCardId = mitoNote.generatedCards[0]?.id ?? "";
    expect(mitoCardId).not.toBe("");

    // Rate mitoCardId once in Study so Scheduling & Reviews tab shows a real Review
    const rateRes = await context.request.post(`${server.origin}/api/study/rate`, {
      headers: { origin: server.origin },
      data: {
        deckId: bioDeckId,
        cardId: mitoCardId,
        rating: 3,
        durationMs: 2400,
      },
    });
    expect(rateRes.status()).toBe(201);

    // Active Note 2 in Science (Basic Reversed -> 2 Cards)
    const revNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: reversedNt.id,
        deckId: sciDeckId,
        fields: {
          Front: "Chloroplast",
          Back: "Site of photosynthesis",
        },
        tags: ["science::plants"],
      },
    });
    expect(revNoteRes.status()).toBe(201);

    // Active Note 3 (Cloze in Science -> 2 Cards, for Orphaned Card confirmation check)
    const clozeNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: clozeNt.id,
        deckId: sciDeckId,
        fields: {
          Text: "{{c1::Ribosome}} synthesizes {{c2::proteins}}",
          "Back Extra": "Cell organelle",
        },
        tags: ["science::cells"],
      },
    });
    expect(clozeNoteRes.status()).toBe(201);

    // Trashed Note with "Mitochondria" -> must NOT appear in active Browser search results
    const trashedNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNt.id,
        deckId: sciDeckId,
        fields: { Front: "Mitochondria trashed duplicate", Back: "Deleted" },
        tags: ["science"],
      },
    });
    expect(trashedNoteRes.status()).toBe(201);
    const trashedNoteId = ((await trashedNoteRes.json()) as { note: { noteId: string } }).note
      .noteId;
    const deleteRes = await context.request.delete(
      `${server.origin}/api/collection/notes/${trashedNoteId}`,
      { headers: { origin: server.origin } },
    );
    expect(deleteRes.status()).toBe(200);

    // 3. Open /app/browser
    await page.goto(`${server.origin}/app/browser`);
    await expect(page.getByRole("heading", { name: "Browser", exact: true })).toBeVisible();
    await expect(page.getByTestId("browser-result-count")).toHaveText("5 Cards");

    // 4. Filter via Filter Sidebar -> bidirectional raw query & Filter Chip sync
    await page.getByTestId(`browser-sidebar-deck-${bioDeckId}`).click();
    await expect(page.getByTestId("browser-search-input")).toHaveValue("deck:Science::Biology");
    await expect(page.getByTestId("browser-filter-chip-deck:Science::Biology")).toBeVisible();
    await expect(page.getByTestId("browser-result-count")).toHaveText("1 Card of 5");

    // Remove Filter Chip -> clears query
    await page.getByTestId("browser-filter-chip-remove-deck:Science::Biology").click();
    await expect(page.getByTestId("browser-search-input")).toHaveValue("");
    await expect(page.getByTestId("browser-result-count")).toHaveText("5 Cards");

    // 5. Normalized HTML-stripped substring search excludes trashed Note
    await page.getByTestId("browser-search-input").fill("mito");
    await expect(page.getByTestId("browser-result-count")).toHaveText("1 Card of 5");
    await expect(page.getByTestId(`browser-card-row-${mitoCardId}`)).toBeVisible();

    // 6. Reject flag: with inline diagnostic without silently dropping tokens
    await page.getByTestId("browser-search-input").fill("deck:Science flag:1");
    await expect(page.getByTestId("browser-search-diagnostics")).toBeVisible();
    await expect(page.getByTestId("browser-search-diagnostics")).toContainText("flag:1");
    await expect(page.getByTestId("browser-search-input")).toHaveValue("deck:Science flag:1");

    // 7. Toggle Cards -> Notes preserves search query & chips while clearing selection
    await page.getByTestId("browser-search-input").fill("deck:Science");
    await expect(page.getByTestId("browser-result-count")).toHaveText("5 Cards");
    await page.getByTestId(`browser-select-row-${mitoCardId}`).check();
    await expect(page.getByTestId("browser-selected-count")).toHaveText("1 selected");

    await page.getByTestId("browser-mode-notes").click();
    await expect(page.getByTestId("browser-search-input")).toHaveValue("deck:Science");
    await expect(page.getByTestId("browser-filter-chip-deck:Science")).toBeVisible();
    await expect(page.getByTestId("browser-selected-count")).toHaveCount(0);
    await expect(page.getByTestId("browser-result-count")).toHaveText("3 Notes");

    // Switch back to Cards mode
    await page.getByTestId("browser-mode-cards").click();
    await expect(page.getByTestId("browser-result-count")).toHaveText("5 Cards");

    // 8. Customize visible columns (enable Difficulty & Retrievability) and sort order -> verify persistence across reload
    await page.getByTestId("browser-columns-button").click();
    await page.getByTestId("browser-column-toggle-difficulty").check();
    await page.getByTestId("browser-column-toggle-retrievability").check();
    await page.getByTestId("browser-columns-button").click();

    await expect(page.getByTestId("browser-sort-difficulty")).toBeVisible();
    await expect(page.getByTestId("browser-sort-retrievability")).toBeVisible();

    // Sort by Sort Field descending
    await page.getByTestId("browser-sort-sortField").click();
    await page.getByTestId("browser-sort-sortField").click();
    await expect(page.getByTestId("browser-sort-sortField")).toContainText("↓");

    // Wait briefly for preference PATCH to complete, then reload page
    await page.waitForTimeout(300);
    await page.reload();
    await expect(page.getByTestId("browser-sort-difficulty")).toBeVisible();
    await expect(page.getByTestId("browser-sort-retrievability")).toBeVisible();
    await expect(page.getByTestId("browser-sort-sortField")).toContainText("↓");

    // 9. Select Mitochondria Card -> inspect Note editor, Cards tab, and Scheduling & Reviews tab
    await page.getByTestId(`browser-card-row-${mitoCardId}`).click();
    await expect(page.getByTestId("browser-inspector-note-panel")).toBeVisible();

    // Edit Note Tags inline and save
    const inspector = page.getByTestId("browser-inspector");
    const tagInput = inspector.getByLabel("Add tag");
    await tagInput.fill("edited-in-browser");
    await tagInput.press("Enter");
    await inspector.getByRole("button", { name: "Save Note" }).click();
    await expect(page.getByTestId("browser-inspector-save-status")).toHaveText(
      "Saved Note changes.",
    );

    // Verify new tag shows up in search immediately
    await page.getByTestId("browser-search-input").fill("tag:edited-in-browser");
    await expect(page.getByTestId("browser-result-count")).toHaveText("1 Card of 5");

    // Inspect Cards tab & Scheduling & Reviews tab
    await page.getByTestId("browser-inspector-tab-cards").click();
    await expect(page.getByTestId(`browser-inspector-card-item-${mitoCardId}`)).toBeVisible();

    await page.getByTestId("browser-inspector-tab-scheduling").click();
    const schedPanel = page.getByTestId("browser-inspector-scheduling-panel");
    await expect(schedPanel).toBeVisible();
    await expect(schedPanel.getByTestId("card-info-review-rows")).toContainText("Good");

    // 10. Navigate to Trash from Browser
    await page.getByTestId("browser-toolbar-trash-link").click();
    await expect(page).toHaveURL(`${server.origin}/app/trash`);
    await expect(page.getByText("Mitochondria trashed duplicate")).toBeVisible();

    // 11. Mobile full-screen Inspector sheet check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${server.origin}/app/browser`);
    await page.getByTestId(`browser-card-row-${mitoCardId}`).click();
    await expect(page.getByTestId("browser-inspector")).toHaveAttribute("data-mobile-open", "true");
    await page.getByTestId("browser-inspector-close").click();

    errorGuard.assertClean();
    await context.close();
  });
});
