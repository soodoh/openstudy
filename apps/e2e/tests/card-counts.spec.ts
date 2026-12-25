import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

async function seedCardCounts(server: ManagedHttpsOpenStudyServer, request: APIRequestContext) {
  const headers = { origin: server.origin };
  const response = await request.get(`${server.origin}/api/collection/overview`);
  expect(response.ok()).toBe(true);
  const { overview } = (await response.json()) as {
    overview: {
      decks: { id: string }[];
      noteTypes: { id: string; builtInKind: string | null }[];
    };
  };
  const [defaultDeck] = overview.decks;
  const basic = overview.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!defaultDeck || !basic) throw new Error("Expected a seeded Deck and Basic Note Type");
  const deck = await request.post(`${server.origin}/api/collection/decks`, {
    headers,
    data: { id: "science", name: "Science", operationId: "card-counts-deck" },
  });
  expect(deck.status()).toBe(201);
  for (const [id, deckId] of [
    ["atom", "science"],
    ["cell", "science"],
    ["word", defaultDeck.id],
  ] as const) {
    const note = await request.post(`${server.origin}/api/collection/notes`, {
      headers,
      data: {
        id,
        deckId,
        noteTypeId: basic.id,
        fields: { Front: id, Back: `Answer for ${id}` },
        tags: [id],
        operationId: `card-counts-note-${id}`,
      },
    });
    expect(note.status()).toBe(201);
  }

  using sqlite = new Database(join(server.dataDir, "openstudy.db"), { readwrite: true });
  sqlite.run("update cards set state = 'relearning' where note_id = 'cell'");
  sqlite.run("update cards set state = 'review', scheduled_days = 21 where note_id = 'word'");
}

test("Card Counts shows totals, Scheduling State, and shares for the selected Stats scope (#76)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  try {
    const email = "card-counts@openstudy.test";
    const password = "e2e-card-counts-password-001";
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
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await seedCardCounts(server, context.request);
    await page.goto(`${server.origin}/app/stats`);

    const panel = page.getByRole("region", { name: "Card Counts" });
    const scope = page.getByLabel("Stats scope");
    const statsRow = (label: string) =>
      panel
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
    await expect(panel.getByText("Active Cards: 3", { exact: true })).toBeVisible();
    await expect(panel.getByText("Distinct Notes: 3", { exact: true })).toBeVisible();
    await expect(panel.getByRole("rowheader")).toHaveText([
      "Suspended",
      "Buried",
      "New",
      "Learning",
      "Young",
      "Mature",
    ]);
    await expect(statsRow("Mature").getByRole("cell")).toHaveText(["1", "33.3%"]);
    await expect(panel.getByText("Relearning: 1 (included in Learning)")).toBeVisible();

    await scope.selectOption({ label: "Science" });
    await expect(panel.getByText("Active Cards: 2", { exact: true })).toBeVisible();
    await expect(panel.getByText("Distinct Notes: 2", { exact: true })).toBeVisible();
    await expect(statsRow("Mature").getByRole("cell")).toHaveText(["0", "0%"]);
    await expect(statsRow("New").getByRole("cell")).toHaveText(["1", "50%"]);

    await scope.selectOption({ label: "Search" });
    const query = page.getByLabel("Search query");
    const apply = page.getByRole("button", { name: "Apply Search" });
    await query.fill("tag:cell");
    await apply.click();
    await expect(panel.getByText("Active Cards: 1", { exact: true })).toBeVisible();
    await expect(statsRow("Learning").getByRole("cell").nth(1)).toHaveText("100%");
    await query.fill("tag:no-match");
    await apply.click();
    await expect(panel.getByText("No active Cards in this scope.")).toBeVisible();
    await expect(panel.getByText("Distinct Notes: 0", { exact: true })).toBeVisible();
    await expect(statsRow("Learning").getByRole("cell").nth(1)).toHaveText("—");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    guard.assertClean();
    await context.close();
  } finally {
    await server.stop();
  }
});
