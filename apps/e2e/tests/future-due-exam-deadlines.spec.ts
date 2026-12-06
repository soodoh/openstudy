import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

async function seedExamDeadlines(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const api = `${server.origin}/api/collection`;
  const preferences = await request.patch(`${api}/preferences`, {
    headers,
    data: {
      timezone: "UTC",
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "exam-stats-preferences",
    },
  });
  expect(preferences.ok()).toBe(true);
  const response = await request.get(`${api}/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: { studyDay: string; noteTypes: { id: string; builtInKind: string | null }[] };
  };
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("Expected Basic Note Type");
  const dateIn = (days: number) =>
    new Date(Date.parse(overview.studyDay) + days * 86_400_000).toISOString().slice(0, 10);
  const scienceDate = dateIn(30);
  const chemistryDate = dateIn(91);

  for (const deck of [
    { id: "science", name: "Science" },
    { id: "biology", name: "Biology", parentDeckId: "science" },
    { id: "chemistry", name: "Chemistry", parentDeckId: "science" },
  ]) {
    const result = await request.post(`${api}/decks`, {
      headers,
      data: { ...deck, operationId: `exam-stats-deck-${deck.id}` },
    });
    expect(result.status()).toBe(201);
  }
  for (const [deckId, targetDate] of [
    ["science", scienceDate],
    ["chemistry", chemistryDate],
  ]) {
    const result = await request.patch(`${api}/decks/${deckId}`, {
      headers,
      data: {
        overrides: { examDeadline: { targetDate, leadTimeDays: 2 } },
        operationId: `exam-stats-deadline-${deckId}`,
      },
    });
    expect(result.status()).toBe(200);
  }
  for (const [id, deckId, tags] of [
    ["science-new", "science", []],
    ["biology-overdue", "biology", ["focus"]],
    ["biology-scheduled", "biology", []],
    ["chemistry-new", "chemistry", []],
  ] as const) {
    const result = await request.post(`${api}/notes`, {
      headers,
      data: {
        id,
        deckId,
        noteTypeId: basic.id,
        fields: { Front: id, Back: `Answer for ${id}` },
        tags,
        operationId: `exam-stats-note-${id}`,
      },
    });
    expect(result.status()).toBe(201);
  }
  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const schedule = sqlite.query(
    "update cards set state = 'review', scheduled_days = 4, due_day = ? where note_id = ?",
  );
  schedule.run(dateIn(-1), "biology-overdue");
  schedule.run(scienceDate, "biology-scheduled");
  return { scienceDate, chemistryDate };
}

test("Future Due Exam Deadline markers and workload follow the forecast horizon and Stats scope (#78)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "exam-stats@openstudy.test";
    const password = "e2e-forecast-exam-deadlines-password";
    const admin = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Exam Learner",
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
    const { scienceDate, chemistryDate } = await seedExamDeadlines(server, context.request);
    await page.goto(`${server.origin}/app/stats`);

    const forecast = page.getByRole("region", { name: "Future Due Forecast" });
    const horizon = forecast.getByLabel("Forecast horizon");
    const marker = (deck: string, date: string) =>
      forecast.getByRole("img", { name: `Exam Deadline: ${deck} (${date})`, exact: true });
    const scienceMarker = marker("Science", scienceDate);
    const chemistryMarker = marker("Science::Chemistry", chemistryDate);
    const summaries = forecast.getByRole("region", { name: "Exam Deadlines" });
    const summary = (deck: string) =>
      summaries
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: deck, exact: true }) });
    const science = summary("Science");
    const chemistry = summary("Science::Chemistry");

    await expect(horizon).toHaveValue("30");
    await expect(scienceMarker).toBeVisible();
    await expect(forecast.getByRole("img", { name: /^Exam Deadline:/ })).toHaveCount(1);
    await expect(science.getByText(scienceDate, { exact: true })).toBeVisible();
    await expect(science.getByText("30 Study Days remaining")).toBeVisible();
    await expect(science.getByText("1 New", { exact: true })).toBeVisible();
    await expect(science.getByText("1 Overdue", { exact: true })).toBeVisible();
    await expect(science.getByText("1 Scheduled", { exact: true })).toBeVisible();
    await expect(chemistryMarker).toHaveCount(0);
    await expect(chemistry).toHaveCount(0);

    const dueBar = forecast.getByRole("img", { name: "Day 30: 1 Young", exact: true });
    const barBox = await dueBar.boundingBox();
    const markerBox = await scienceMarker.boundingBox();
    if (!barBox || !markerBox) throw new Error("Expected the marker and due bar to share Day 30");
    expect(Math.abs(barBox.x + barBox.width / 2 - markerBox.x - markerBox.width / 2)).toBeLessThan(
      1,
    );

    await horizon.selectOption("90");
    await expect(chemistryMarker).toHaveCount(0);
    await expect(chemistry).toHaveCount(0);
    await horizon.selectOption("all");
    await expect(chemistryMarker).toBeVisible();
    await expect(forecast.getByText(`Day 91 · ${chemistryDate}`)).toBeVisible();
    await expect(chemistry.getByText("1 New", { exact: true })).toBeVisible();

    const scope = page.getByLabel("Stats scope");
    await scope.selectOption({ label: "Science::Biology" });
    await expect(chemistryMarker).toHaveCount(0);
    await expect(chemistry).toHaveCount(0);
    await expect(scienceMarker).toBeVisible();
    await expect(science.getByText("0 New", { exact: true })).toBeVisible();
    await expect(science.getByText("1 Scheduled", { exact: true })).toBeVisible();

    await scope.selectOption("search");
    await page.getByLabel("Search query").fill("tag:focus");
    await page.getByRole("button", { name: "Apply Search" }).click();
    await expect(horizon).toHaveValue("all");
    await expect(scienceMarker).toBeVisible();
    await expect(chemistryMarker).toHaveCount(0);
    await expect(chemistry).toHaveCount(0);
    await expect(science.getByText("1 Overdue", { exact: true })).toBeVisible();
    await expect(science.getByText("0 Scheduled", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    errorGuard.assertClean();
    await context.close();
  } finally {
    await server.stop();
  }
});
