import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

async function seedTrueRetention(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const preferences = await request.patch(`${server.origin}/api/collection/preferences`, {
    headers,
    data: {
      timezone: "UTC",
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "retention-preferences",
    },
  });
  expect(preferences.ok()).toBe(true);
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      collection: { id: string };
      defaultDeckId: string;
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
      data: { ...deck, operationId: `retention-deck-${deck.id}` },
    });
    expect(created.status()).toBe(201);
  }
  const updated = await request.patch(`${server.origin}/api/collection/decks/biology`, {
    headers,
    data: { overrides: { desiredRetention: 0.94 }, operationId: "retention-target" },
  });
  expect(updated.ok()).toBe(true);
  for (const note of [
    { id: "cell-note", deckId: "biology", tags: ["biology"], front: "Cell" },
    { id: "other-note", deckId: overview.defaultDeckId, tags: [], front: "Other" },
  ]) {
    const created = await request.post(`${server.origin}/api/collection/notes`, {
      headers,
      data: {
        id: note.id,
        deckId: note.deckId,
        tags: note.tags,
        noteTypeId: basic.id,
        fields: { Front: note.front, Back: "Answer" },
        operationId: `retention-${note.id}`,
      },
    });
    expect(created.status()).toBe(201);
  }

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const card = sqlite
    .query<{ id: string }, []>("select id from cards where note_id = 'cell-note'")
    .get();
  if (!card) throw new Error("Expected generated Cell Card");
  sqlite
    .query(`
      insert into reviews (id, collection_id, card_id, reviewed_at, study_day, kind, rating, duration_ms, scheduled_days_before, elapsed_days)
      values ('young-hard', ?1, ?2, ?3, ?4, 'review', 2, 3000, 20, 1),
             ('detached-again', ?1, null, ?3, ?4, 'review', 1, 7000, 21, null),
             ('mature-easy', ?1, ?2, ?3, date(?4, '-1 day'), 'review', 4, 2000, 21, 1)
    `)
    .run(overview.collection.id, card.id, Date.now(), overview.studyDay);
}

test("True Retention shows fixed windows and updates across Collection, Deck, and Search (#75)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "retention@openstudy.test";
    const password = "e2e-true-retention-password-001";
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
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      const page = await context.newPage();
      const guard = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await seedTrueRetention(server, context.request);
      await page.goto(`${server.origin}/app/stats`);

      const panel = page.getByRole("region", { name: "True Retention" });
      const table = panel.getByRole("table");
      const today = table
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name: "Today", exact: true }) });
      const sevenDays = table
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name: "7d", exact: true }) });
      const target = panel.getByText("Desired retention", { exact: false });
      await expect(table.getByRole("columnheader")).toHaveText([
        "Window",
        "Young",
        "Mature",
        "Total",
      ]);
      await expect(table.getByRole("rowheader")).toHaveText([
        "Today",
        "7d",
        "30d",
        "365d",
        "All time",
      ]);
      await expect(today.getByRole("cell")).toHaveText([
        /100%\s*1 \/ 1/,
        /0%\s*0 \/ 1/,
        /50%\s*1 \/ 2/,
      ]);
      await expect(sevenDays.getByRole("cell").last()).toHaveText(/66\.7%\s*2 \/ 3/);
      await expect(target).toHaveCount(0);

      const scope = page.getByLabel("Stats scope");
      await scope.selectOption({ label: "Science" });
      await expect(today.getByRole("cell").last()).toHaveText(/100%\s*1 \/ 1/);
      await expect(today.getByRole("cell").nth(1)).toHaveText(/—\s*0 \/ 0/);
      await expect(target).toHaveText("Desired retention: 94%");
      await expect(sevenDays.getByRole("cell").last()).toHaveText(/100%\s*2 \/ 2/);

      await scope.selectOption({ label: "Search" });
      const query = page.getByLabel("Search query");
      const apply = page.getByRole("button", { name: "Apply Search" });
      await query.fill("tag:biology");
      await apply.click();
      await expect(today.getByRole("cell").last()).toHaveText(/100%\s*1 \/ 1/);
      await expect(target).toHaveText("Desired retention: 94%");
      await query.fill("tag:no-match");
      await apply.click();
      await expect(today.getByRole("cell").last()).toHaveText(/—\s*0 \/ 0/);
      await expect(target).toHaveCount(0);

      await scope.selectOption({ label: "Collection" });
      await expect(today.getByRole("cell").last()).toHaveText(/50%\s*1 \/ 2/);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
      guard.assertClean();
    } finally {
      await context.close();
    }
  } finally {
    await server.stop();
  }
});
