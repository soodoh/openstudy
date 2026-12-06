import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

async function seedAnswerButtons(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const preferences = await request.patch(`${server.origin}/api/collection/preferences`, {
    headers,
    data: {
      timezone: "UTC",
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "answer-buttons-preferences",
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
  if (!basic) throw new Error("Expected the Basic Note Type");
  const note = await request.post(`${server.origin}/api/collection/notes`, {
    headers,
    data: {
      id: "answer-buttons-note",
      deckId: overview.defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Question", Back: "Answer" },
      operationId: "answer-buttons-note",
    },
  });
  expect(note.status()).toBe(201);

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const card = sqlite
    .query<{ id: string }, []>("select id from cards where note_id = 'answer-buttons-note'")
    .get();
  if (!card) throw new Error("Expected a generated Card");
  sqlite
    .query(`
      insert into reviews (id, collection_id, card_id, reviewed_at, study_day, kind, rating, duration_ms, scheduled_days_before)
      values ('learn-again', ?1, ?2, ?3, ?4, 'learn', 1, 2000, null),
             ('relearn-easy', ?1, ?2, ?3, ?4, 'relearn', 4, 4000, null),
             ('young-hard', ?1, ?2, ?3, ?4, 'review', 2, 1000, 20),
             ('mature-good', ?1, null, ?3 - 45 * 86400000, date(?4, '-45 days'), 'review', 3, 6000, 21)
    `)
    .run(overview.collection.id, card.id, Date.now(), overview.studyDay);
  return overview.defaultDeckId;
}

test("Answer Buttons and Review Counts and Time share the historical window and Stats scope (#74)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "answer-buttons@openstudy.test";
    const password = "e2e-answer-buttons-password-001";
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
      const deckId = await seedAnswerButtons(server, context.request);
      await page.goto(`${server.origin}/app/stats`);

      const window = page.getByLabel("Historical window");
      const history = page.getByRole("region", { name: "Review Counts and Time" });
      const answers = page.getByRole("region", { name: "Answer Buttons" });
      const good = answers.getByRole("row", { name: /^Good / }).getByRole("cell");
      const pass = answers.getByRole("row", { name: /^Pass % / }).getByRole("cell");
      await expect(window).toHaveValue("1m");
      await expect(history.getByRole("heading", { name: "Review counts: 3" })).toBeVisible();
      await expect(answers.getByRole("columnheader")).toHaveText([
        "Answer",
        "Learning",
        "Young",
        "Mature",
      ]);
      await expect(answers.getByRole("row", { name: /^Again / }).getByRole("cell")).toHaveText(
        ["1 50%", "0 0%", "0 —"],
        { useInnerText: true },
      );
      await expect(answers.getByRole("row", { name: /^Hard / }).getByRole("cell")).toHaveText(
        ["0 0%", "1 100%", "0 —"],
        { useInnerText: true },
      );
      await expect(
        answers
          .getByRole("row", { name: /^Easy / })
          .getByRole("cell")
          .first(),
      ).toHaveText("1 50%", { useInnerText: true });
      await expect(pass).toHaveText(["50%", "100%", "—"]);

      await window.selectOption("3m");
      await expect(history.getByRole("heading", { name: "Review counts: 4" })).toBeVisible();
      await expect(history.getByRole("heading", { name: "Study time: 13 s" })).toBeVisible();
      await expect(good.last()).toHaveText("1 100%", { useInnerText: true });
      await expect(pass).toHaveText(["50%", "100%", "100%"]);

      const scope = page.getByLabel("Stats scope");
      await scope.selectOption(`deck:${deckId}`);
      await expect(history.getByRole("heading", { name: "Review counts: 3" })).toBeVisible();
      await expect(history.getByRole("heading", { name: "Study time: 7 s" })).toBeVisible();
      await expect(good.last()).toHaveText("0 —", { useInnerText: true });
      await expect(pass).toHaveText(["50%", "100%", "—"]);
      await expect(window).toHaveValue("3m");

      await scope.selectOption("search");
      await page.getByLabel("Search query").fill("tag:no-match");
      await page.getByRole("button", { name: "Apply Search" }).click();
      await expect(history.getByText("No Reviews in this scope and window.")).toBeVisible();
      await expect(answers.getByText("No rated Reviews in this scope and window.")).toBeVisible();
      await expect(pass).toHaveText(["—", "—", "—"]);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
      guard.assertClean();
    } finally {
      await context.close();
    }
  } finally {
    await server.stop();
  }
});
