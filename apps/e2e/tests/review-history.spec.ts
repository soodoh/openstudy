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
  const preferences = await request.patch(`${server.origin}/api/collection/preferences`, {
    headers,
    data: {
      timezone: "UTC",
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "review-history-preferences",
    },
  });
  expect(preferences.ok()).toBe(true);
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      collection: { id: string };
      decks: { id: string }[];
      studyDay: string;
      noteTypes: { id: string; builtInKind: string | null }[];
    };
  };
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  const deck = overview.decks[0];
  if (!deck || !basic) throw new Error("Expected the default Deck and Basic Note Type");
  const note = await request.post(`${server.origin}/api/collection/notes`, {
    headers,
    data: {
      id: "history-note",
      deckId: deck.id,
      noteTypeId: basic.id,
      fields: { Front: "History", Back: "Review history" },
      operationId: "review-history-note",
    },
  });
  expect(note.status()).toBe(201);

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const card = sqlite
    .query<{ id: string }, []>("select id from cards where note_id = 'history-note'")
    .get();
  if (!card) throw new Error("Expected a generated Card");
  const todayMs = Date.parse(`${overview.studyDay}T00:00:00Z`);
  const pastDay = (days: number) =>
    new Date(todayMs - days * 86_400_000).toISOString().slice(0, 10);
  const matureDay = pastDay(45);
  sqlite
    .query(`
    insert into reviews (id, collection_id, card_id, reviewed_at, study_day, kind, rating, duration_ms, scheduled_days_before)
    values ('recent-learn', ?1, ?2, ?3, ?4, 'learn', 3, 2000, null),
           ('recent-young', ?1, ?2, ?3, ?4, 'review', 2, 3500, 20),
           ('recent-unknown', ?1, ?2, ?3, ?4, 'review', 3, 1500, null),
           ('past-mature', ?1, null, ?3, ?5, 'review', 3, 7000, 21),
           ('past-cram', ?1, null, ?3, ?6, 'cram', 3, 2000, null)
  `)
    .run(overview.collection.id, card.id, Date.now(), overview.studyDay, matureDay, pastDay(430));
  return { deckId: deck.id, matureDay, today: overview.studyDay };
}

test("Review Counts and Time responds to historical windows and Stats scopes (#73)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const password = "e2e-review-history-password-001";
    const email = "history@openstudy.test";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "History Learner",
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
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    const { deckId, matureDay, today } = await seedReviewHistory(server, context.request);
    await page.goto(`${server.origin}/app/stats`);

    const window = page.getByLabel("Historical window");
    const history = page.getByRole("region", { name: "Review Counts and Time" });
    const details = history.getByRole("region", { name: "Bucket details" });
    await expect(window).toHaveValue("1m");
    await expect(history.getByRole("heading", { name: "Review counts: 3" })).toBeVisible();
    await expect(history.getByRole("heading", { name: "Study time: 7 s" })).toBeVisible();
    await expect(details).toContainText(today);
    await expect(details.getByRole("row", { name: "Young 1 3.5 s" })).toBeVisible();
    await expect(details.getByRole("row", { name: "Unknown interval 1 1.5 s" })).toBeVisible();

    await window.selectOption("3m");
    await expect(history.getByRole("heading", { name: "Review counts: 4" })).toBeVisible();
    await history.getByRole("button", { name: `${matureDay}: 7 s` }).click();
    await expect(details.getByRole("row", { name: "Mature 1 7 s" })).toBeVisible();
    await expect(details.getByRole("row", { name: "Young 0 0 s" })).toBeVisible();
    await window.selectOption("1y");
    await expect(history.getByRole("heading", { name: "Study time: 14 s" })).toBeVisible();
    await window.selectOption({ label: "All time" });
    await expect(history.getByRole("heading", { name: "Review counts: 5" })).toBeVisible();
    await expect(history.getByRole("heading", { name: "Study time: 16 s" })).toBeVisible();
    await page.getByLabel("Stats scope").selectOption(`deck:${deckId}`);
    await expect(history.getByRole("heading", { name: "Review counts: 3" })).toBeVisible();
    await expect(window).toHaveValue("all");
    await expect(
      page.getByRole("region", { name: "Today Summary" }).getByTestId("stats-total-reviews"),
    ).toHaveText("3");
    await page.getByLabel("Stats scope").selectOption("search");
    await page.getByLabel("Search query").fill("tag:no-match");
    await page.getByRole("button", { name: "Apply Search" }).click();
    await expect(history.getByText("No Reviews in this scope and window.")).toBeVisible();
    await expect(window).toHaveValue("all");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    guard.assertClean();
    await context.close();
  } finally {
    await server.stop();
  }
});
