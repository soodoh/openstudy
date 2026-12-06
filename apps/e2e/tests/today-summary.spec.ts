import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

async function seedReviewHistory(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const rollover = (new Date().getUTCHours() + 12) % 24;
  const preferences = await request.patch(`${server.origin}/api/collection/preferences`, {
    headers,
    data: { timezone: "UTC", dayRolloverHour: rollover, operationId: "stats-preferences" },
  });
  expect(preferences.ok()).toBe(true);
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      collection: { id: string };
      studyDay: string;
      noteTypes: { id: string; builtInKind: string | null }[];
    };
  };
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("Basic Note Type not found");
  for (const deck of [
    { id: "science", name: "Science" },
    { id: "biology", name: "Biology", parentDeckId: "science" },
  ]) {
    const created = await request.post(`${server.origin}/api/collection/decks`, {
      headers,
      data: { ...deck, operationId: `stats-deck-${deck.id}` },
    });
    expect(created.status()).toBe(201);
  }
  const note = await request.post(`${server.origin}/api/collection/notes`, {
    headers,
    data: {
      id: "cell-note",
      deckId: "biology",
      noteTypeId: basic.id,
      fields: { Front: "Cell", Back: "Basic unit of life" },
      tags: ["science::biology"],
      operationId: "stats-note-cell",
    },
  });
  expect(note.status()).toBe(201);

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const card = sqlite
    .query<{ id: string }, []>("select id from cards where note_id = 'cell-note'")
    .get();
  if (!card) throw new Error("Expected generated Cell Card");
  sqlite
    .query(`
    insert into reviews (id, collection_id, card_id, reviewed_at, study_day, kind, rating, duration_ms, card_state_before, undone_at)
    values ('cell-review', ?1, ?2, ?3, ?4, 'learn', 3, 3000, 'new', null),
           ('detached-review', ?1, null, ?3, ?4, 'review', 1, 7000, 'review', null),
           ('cram-review', ?1, ?2, ?3, ?4, 'cram', 1, 2000, 'review', null),
           ('undone-review', ?1, ?2, ?3, ?4, 'learn', 1, 11000, 'new', ?3)
  `)
    .run(overview.collection.id, card.id, Date.now(), overview.studyDay);
}

test("Stats shows Today Summary for Collection, Deck, and Search on desktop and mobile (#71)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const password = "e2e-today-summary-password-001";
    const email = "stats@openstudy.test";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Stats Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(admin.exitCode, admin.stderr.toString()).toBe(0);
    const desktop = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await desktop.newPage();
    const desktopGuard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/app/stats`);
    await expect(page).toHaveURL(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await seedReviewHistory(server, desktop.request);
    await page.reload();
    await page.getByRole("link", { name: "Stats", exact: true }).click();

    const summary = page.getByRole("region", { name: "Today Summary" });
    const scope = page.getByLabel("Stats scope");
    await expect(scope).toHaveValue("collection");
    // Three retained study Reviews, 3 + 7 + 2 seconds, and one passing grade out of two scheduled.
    await expect(summary.getByTestId("stats-total-reviews")).toHaveText("3");
    await expect(summary.getByTestId("stats-scheduled-pass-rate")).toHaveText("50%");
    await expect(summary.getByText("12 s", { exact: true })).toBeVisible();
    await scope.selectOption({ label: "Science" });
    // Only the attached Learn and Cram; the undone Learn contributes neither time nor grade.
    await expect(summary.getByTestId("stats-total-reviews")).toHaveText("2");
    await expect(summary.getByTestId("stats-scheduled-pass-rate")).toHaveText("100%");
    await expect(summary.getByText("5 s", { exact: true })).toBeVisible();
    desktopGuard.assertClean();

    const mobile = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: await desktop.storageState(),
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage = await mobile.newPage();
    const mobileGuard = attachPageErrorGuard(mobilePage);
    await mobilePage.goto(`${server.origin}/app/stats`);
    const mobileSummary = mobilePage.getByRole("region", { name: "Today Summary" });
    await expect(mobileSummary.getByTestId("stats-total-reviews")).toHaveText("3");
    await mobilePage.getByLabel("Stats scope").selectOption({ label: "Search" });
    const query = mobilePage.getByLabel("Search query");
    const apply = mobilePage.getByRole("button", { name: "Apply Search" });
    await query.fill("tag:no-match");
    await apply.click();
    await expect(mobileSummary.getByTestId("stats-total-reviews")).toHaveText("0");
    await expect(mobileSummary.getByTestId("stats-scheduled-pass-rate")).toHaveText("—");
    await query.fill("tag:science");
    await apply.click();
    await expect(mobileSummary.getByTestId("stats-total-reviews")).toHaveText("2");
    await query.fill("is:typo");
    await apply.click();
    await expect(mobilePage.getByRole("alert")).toContainText("typo");
    await expect(mobileSummary).toHaveCount(0);
    await mobilePage.getByLabel("Stats scope").selectOption({ label: "Collection" });
    await expect(mobileSummary.getByTestId("stats-total-reviews")).toHaveText("3");
    await expect
      .poll(() => mobilePage.evaluate(() => document.documentElement.scrollWidth))
      .toBe(375);
    mobileGuard.assertClean();
    await mobile.close();
    await desktop.close();
  } finally {
    await server.stop();
  }
});
