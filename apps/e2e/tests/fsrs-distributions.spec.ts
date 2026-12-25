import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

async function seedMemoryStates(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      studyDay: string;
      decks: { id: string; isDefault: boolean }[];
      noteTypes: { id: string; builtInKind: string | null }[];
    };
  };
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  const homeDeck = overview.decks.find(({ isDefault }) => isDefault);
  if (!basic || !homeDeck) throw new Error("Expected a Basic Note Type and the default Deck");

  for (const id of ["active-note", "suspended-note", "migrated-note"]) {
    const note = await request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        id,
        deckId: homeDeck.id,
        noteTypeId: basic.id,
        fields: { Front: id, Back: `Answer for ${id}` },
        tags: [id],
        operationId: `fsrs-${id}`,
      },
    });
    expect(note.status()).toBe(201);
  }

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  const setMemory =
    sqlite.query(`update cards set state = 'review', stability = ?1, difficulty = ?2,
    suspended = ?3, last_review_study_day = ?4 where note_id = ?5`);
  setMemory.run(10, 3, 0, overview.studyDay, "active-note");
  setMemory.run(30, 7, 1, overview.studyDay, "suspended-note");
  sqlite.run("update cards set state = 'review' where note_id = 'migrated-note'");
}

test("Stats includes suspended Cards in FSRS distributions only when selected (#79)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "fsrs-stats@openstudy.test";
    const password = "e2e-fsrs-distributions-001";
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
    });
    try {
      const page = await context.newPage();
      const guard = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await chooseTimezone(page);
      await seedMemoryStates(server, context.request);
      await page.goto(`${server.origin}/app/stats`);

      const panel = page.getByRole("region", { name: "FSRS Memory Distributions" });
      const includeSuspended = panel.getByRole("checkbox", { name: "Include suspended" });
      const stability = panel.getByRole("heading", { name: "Stability (days)", exact: true });
      await expect(includeSuspended).not.toBeChecked();
      await expect(panel.getByRole("status")).toHaveText("1 Card with initialized memory");
      await expect(panel.getByText("1 Card awaiting FSRS initialization")).toBeVisible();
      await expect(stability).toBeVisible();
      await expect(panel.getByText("10 days", { exact: true })).toHaveCount(2);
      await expect(panel.getByText("Average Retrievability")).toBeVisible();
      await expect(panel.getByText("Estimated Total Knowledge")).toBeVisible();

      await includeSuspended.check();
      await expect(panel.getByRole("status")).toHaveText("2 Cards with initialized memory");
      await expect(panel.getByText("20 days", { exact: true })).toHaveCount(2);
      await includeSuspended.uncheck();
      await expect(panel.getByRole("status")).toHaveText("1 Card with initialized memory");

      await page.getByLabel("Stats scope").selectOption("search");
      await page.getByLabel("Search query").fill("tag:suspended-note");
      await page.getByRole("button", { name: "Apply Search" }).click();
      await expect(panel.getByRole("status")).toHaveText("0 Cards with initialized memory");
      await expect(
        panel.getByText("No Cards with initialized FSRS memory in this scope."),
      ).toBeVisible();
      await expect(stability).toHaveCount(0);
      await includeSuspended.check();
      await expect(panel.getByRole("status")).toHaveText("1 Card with initialized memory");
      await expect(panel.getByText("30 days", { exact: true })).toHaveCount(2);
      await expect(page.getByLabel("Search query")).toHaveValue("tag:suspended-note");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
      guard.assertClean();
    } finally {
      await context.close();
    }
  } finally {
    await server.stop();
  }
});
