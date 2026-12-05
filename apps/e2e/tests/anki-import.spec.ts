import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

test.describe("Anki Import (#61, #62)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("renders import findings, confirms, reuses existing Notes, and cancels", async ({
    browser,
  }) => {
    const password = "e2e-anki-import-password-001";
    const account = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "import@openstudy.test",
        "--name",
        "Import Learner",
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
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    try {
      const page = await context.newPage();
      const errors = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("import@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await page.goto(`${server.origin}/app/import-export`);
      const file = {
        name: "import.colpkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(
          buildAnkiArchiveFixture({
            version: 3,
            configureDatabase(db) {
              db.run("UPDATE notes SET guid = ?, flds = ?", [
                "<script>window.importPreviewExecuted=true</script>",
                "<b>Front</b><script>window.importPreviewExecuted=true</script>\x1fBack",
              ]);
            },
          }),
        ),
      };
      const before = await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json();
      await page.getByLabel("Anki archive").setInputFiles(file);
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(page.getByRole("heading", { name: "Preflight report" })).toBeVisible();
      await expect(page.getByText("1 Note: New Note GUID")).toBeVisible();
      await expect(
        page
          .getByRole("listitem")
          .filter({ hasText: "1 Note: New Note GUID" })
          .getByText("<script>window.importPreviewExecuted=true</script>", { exact: true }),
      ).toBeVisible();
      expect(await page.evaluate(() => Object.hasOwn(window, "importPreviewExecuted"))).toBe(false);
      const staged = await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json();
      expect(staged.overview.collection.revision).toBe(before.overview.collection.revision);
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      const committed = await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json();
      expect(
        committed.overview.decks.find((deck: { path: string }) => deck.path === "Default::Child")
          ?.counts.totalCards,
      ).toBe(1);
      await page.getByLabel("Anki archive").setInputFiles(file);
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(page.getByText("1 Note: No incoming changes to apply")).toBeVisible();
      await page.getByRole("button", { name: "Cancel import" }).click();
      await expect(page.getByRole("heading", { name: "Preflight report" })).toHaveCount(0);
      await page.getByLabel("Anki archive").setInputFiles({
        ...file,
        name: "deck-settings.apkg",
        buffer: Buffer.from(
          buildAnkiArchiveFixture({
            version: 2,
            configureDatabase(db) {
              db.run(
                `UPDATE col SET conf = json_set(conf, '$.fsrs', json('false'), '$.cardStateCustomizer', ?),
            decks = json_set(decks, '$."1".name', 'Imported Deck',
              '$."1".newLimitToday', json('{"limit":7,"today":1}'),
              '$."2"', json('{"id":2,"name":"Focus","dyn":1,"resched":true,"terms":[["tag:one",10,6]]}'),
              '$."3"', json('{"id":3,"name":"Unsupported","dyn":1,"resched":true,"terms":[["tag:one*",10,6]]}'))`,
                ["window.importPreviewExecuted=true"],
              );
              db.run("UPDATE cards SET did = 2, odid = 0");
            },
          }),
        ),
      });
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(
        page.getByText("1 Deck Preset: Live SM-2 scheduling is unsupported; using FSRS defaults"),
      ).toBeVisible();
      await expect(
        page.getByText(
          "1 Deck Preset: Custom Scheduling JavaScript is unsupported and was not imported",
        ),
      ).toBeVisible();
      await expect(
        page.getByText("1 Deck: Unverifiable today-only daily limit was not imported"),
      ).toBeVisible();
      await expect(
        page.getByText("1 Filtered Deck: New definition without an active session"),
      ).toBeVisible();
      await expect(
        page.getByText("1 Filtered Deck: Unsupported Anki search syntax; definition skipped"),
      ).toBeVisible();
      await expect(
        page.getByText("1 Card: Source Card Home Deck could not be recovered unambiguously"),
      ).toBeVisible();
      await expect(
        page.getByText("window.importPreviewExecuted=true", { exact: true }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      await expect(
        page.getByText("1 Filtered Deck: Unsupported Anki search syntax; definition skipped"),
      ).toBeVisible();
      errors.assertClean();
    } finally {
      await context.close();
    }
  });
});
