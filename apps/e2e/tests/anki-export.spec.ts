import { readFile } from "node:fs/promises";
import { readAnkiArchive } from "@openstudy/anki-interop";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

test.describe("Anki Export (#67, #68)", () => {
  let server: ManagedHttpsOpenStudyServer;
  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });
  test.afterAll(async () => {
    await server?.stop();
  });

  test("downloads a Deck subtree and full active Collection, and re-imports the downloaded archive", async ({
    browser,
  }) => {
    const password = "e2e-anki-export-password-001";
    const account = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "export@openstudy.test",
        "--name",
        "Export Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(account.exitCode).toBe(0);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true });
    try {
      const page = await context.newPage();
      const errors = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("export@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await chooseTimezone(page);
      await page.goto(`${server.origin}/app/import-export`);
      await page.getByLabel("Anki archive").setInputFiles({
        name: "seed.apkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(
          buildAnkiArchiveFixture({
            version: 3,
            front: '<img src="study.png">Study material',
            media: [{ filename: "study.png", bytes: createTestPngBytes(5, 5) }],
            configureDatabase(db) {
              db.run("UPDATE decks SET name = 'Biology'");
              db.run("UPDATE cards SET type = 3 WHERE id = 20");
              db.run("UPDATE fields SET config = x'487b' WHERE ord = 0");
              db.run("UPDATE templates SET config = CAST(config || x'407c' AS BLOB)");
            },
          }),
        ),
      });
      await page.getByRole("button", { name: "Review archive" }).click();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();

      await page.goto(`${server.origin}/app`);
      await page.getByRole("button", { name: "Actions for Biology" }).click();
      await page.getByRole("menuitem", { name: "Export Deck" }).click();
      await expect(page.getByLabel("Biology", { exact: true })).toBeChecked();
      const scheduling = page.getByLabel("Include Scheduling State and Reviews");
      await expect(scheduling).not.toBeChecked();
      await page.getByRole("button", { name: "Review export" }).click();
      await expect(page.getByRole("heading", { name: "Export report" })).toBeVisible();
      await expect(page.getByText(/no longer subject to OpenStudy's iframe sandbox/)).toBeVisible();
      const deckDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download .apkg" }).click();
      const deckFile = await deckDownload;
      expect(deckFile.suggestedFilename()).toBe("openstudy.apkg");
      const deckBytes = await readFile(await deckFile.path());
      {
        using archive = readAnkiArchive(deckBytes);
        expect(archive.decoded.diagnostics).toEqual([]);
        expect(archive.decoded.decks.map(({ name }) => name)).toEqual(["Biology"]);
        expect(archive.decoded.notetypes[0]?.fields[0]?.id).toBe(123n);
        expect(archive.decoded.notetypes[0]?.templates[0]?.id).toBe(124n);
        expect(archive.decoded.cards).toEqual([expect.objectContaining({ queue: 0, cardType: 0 })]);
        expect(archive.decoded.revlogs).toEqual([]);
        expect(archive.decoded.mediaManifest.map(({ filename }) => filename)).toEqual([
          "study.png",
        ]);
      }
      await scheduling.check();
      await expect(page.getByRole("heading", { name: "Export report" })).toHaveCount(0);
      await page.getByRole("button", { name: "Review export" }).click();
      const scheduledDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download .apkg" }).click();
      {
        using archive = readAnkiArchive(await readFile(await (await scheduledDownload).path()));
        expect(archive.decoded.cards).toEqual([
          expect.objectContaining({ queue: 1, cardType: 3, due: 1_700_000_600 }),
        ]);
        expect(archive.decoded.revlogs).toHaveLength(1);
      }
      await page.getByLabel("Archive format").selectOption("colpkg");
      await expect(scheduling).toBeChecked();
      await page.getByLabel("Include Media Assets").uncheck();
      await page.getByRole("button", { name: "Review export" }).click();
      await expect(page.getByText(/Media Assets intentionally omitted/)).toBeVisible();
      const collectionDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download .colpkg" }).click();
      const collectionFile = await collectionDownload;
      expect(collectionFile.suggestedFilename()).toBe("openstudy.colpkg");
      {
        using archive = readAnkiArchive(await readFile(await collectionFile.path()));
        expect(archive.decoded.diagnostics).toEqual([]);
        expect(archive.decoded.decks.map(({ name }) => name)).toEqual(["Default", "Biology"]);
        expect(archive.decoded.notes[0]?.fields[0]).toContain('src="study.png"');
        expect(archive.decoded.mediaManifest).toEqual([]);
        expect(archive.decoded.cards[0]).toMatchObject({
          queue: 1,
          cardType: 3,
          due: 1_700_000_600,
        });
        expect(archive.decoded.revlogs).toHaveLength(1);
      }
      await scheduling.uncheck();
      await page.getByRole("button", { name: "Review export" }).click();
      await expect(
        page.getByText("Cards are exported as New; Scheduling State and Reviews are not included."),
      ).toBeVisible();
      const contentDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download .colpkg" }).click();
      {
        using archive = readAnkiArchive(await readFile(await (await contentDownload).path()));
        expect(archive.decoded.cards[0]).toMatchObject({ queue: 0, cardType: 0 });
        expect(archive.decoded.revlogs).toEqual([]);
      }
      await page.getByRole("link", { name: "Import", exact: true }).click();
      await page.getByLabel("Anki archive").setInputFiles({
        name: "openstudy.apkg",
        mimeType: "application/octet-stream",
        buffer: deckBytes,
      });
      await page.getByLabel("Import mode").selectOption("copies");
      await page.getByRole("button", { name: "Review archive" }).click();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      const data = await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json();
      expect(
        data.overview.decks.find(({ name }: { name: string }) => name === "Biology")?.counts
          .totalCards,
      ).toBe(2);
      errors.assertClean();
    } finally {
      await context.close();
    }
  });
});
