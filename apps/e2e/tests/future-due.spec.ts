import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

async function seedScheduledCards(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const preferences = await request.patch(`${server.origin}/api/collection/preferences`, {
    headers,
    data: {
      timezone: "UTC",
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "forecast-preferences",
    },
  });
  expect(preferences.ok()).toBe(true);
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      studyDay: string;
      decks: { id: string; name: string }[];
      noteTypes: { id: string; builtInKind: string | null }[];
    };
  };
  const deck = overview.decks.find(({ name }) => name === "Default");
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!deck || !basic) throw new Error("Expected Default Deck and Basic Note Type");

  const offsets = [-1, 0, 30, 31, 90, 91, 365, 366];
  for (const offset of offsets) {
    const note = await request.post(`${server.origin}/api/collection/notes`, {
      headers,
      data: {
        id: `forecast-${offset}`,
        deckId: deck.id,
        noteTypeId: basic.id,
        fields: { Front: `Forecast ${offset}`, Back: `Answer ${offset}` },
        tags: offset === 366 ? ["distant"] : [],
        operationId: `forecast-note-${offset}`,
      },
    });
    expect(note.status()).toBe(201);
  }

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const schedule = sqlite.query(`
    update cards set state = 'review', scheduled_days = 4, due_day = date(?1, ?2)
    where note_id = ?3
  `);
  for (const offset of offsets) {
    schedule.run(overview.studyDay, `${offset} days`, `forecast-${offset}`);
  }
}

test("Future Due separates Overdue from Cards due today and honors each forward horizon (#77)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "forecast@openstudy.test";
    const password = "e2e-future-due-password-001";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Forecast Learner",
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
    const errorGuard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await seedScheduledCards(server, context.request);
    await page.goto(`${server.origin}/app/stats`);

    const forecast = page.getByRole("region", { name: "Future Due Forecast" });
    const horizon = forecast.getByLabel("Forecast horizon");
    const young = (day: number) =>
      forecast.getByRole("img", { name: `Day ${day}: 1 Young`, exact: true });
    await expect(horizon).toHaveValue("30");
    await expect(
      forecast.getByRole("img", { name: "Today: 1 Overdue", exact: true }),
    ).toBeVisible();
    await expect(forecast.getByRole("img", { name: "Today: 1 Young", exact: true })).toBeVisible();
    await expect(young(30)).toBeVisible();
    await expect(young(31)).toHaveCount(0);
    await expect(forecast.getByText("2 reviews/day", { exact: true })).toBeVisible();

    await horizon.selectOption({ label: "90d" });
    await expect(young(31)).toBeVisible();
    await expect(young(90)).toBeVisible();
    await expect(young(91)).toHaveCount(0);
    await horizon.selectOption({ label: "365d" });
    await expect(young(91)).toBeVisible();
    await expect(young(365)).toBeVisible();
    await expect(young(366)).toHaveCount(0);
    await horizon.selectOption({ label: "All" });
    await expect(young(366)).toBeVisible();
    await expect(forecast.getByText("2 reviews/day", { exact: true })).toBeVisible();

    await page.getByLabel("Stats scope").selectOption({ label: "Search" });
    await page.getByLabel("Search query").fill("tag:distant");
    await page.getByRole("button", { name: "Apply Search" }).click();
    await expect(horizon).toHaveValue("all");
    await expect(young(366)).toBeVisible();
    await expect(young(365)).toHaveCount(0);
    await expect(forecast.getByText("0.25 reviews/day", { exact: true })).toBeVisible();
    await horizon.selectOption({ label: "30d" });
    await expect(forecast.getByText("No Cards due in this horizon.")).toBeVisible();
    await expect(forecast.getByText("0.25 reviews/day", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    errorGuard.assertClean();
    await context.close();
  } finally {
    await server.stop();
  }
});
