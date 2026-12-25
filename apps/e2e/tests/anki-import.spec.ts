import type { AnkiImportPreflight } from "@openstudy/anki-interop/import-report";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import {
  createTestPngBytes,
  createTestTrueTypeFontBytes,
  createTestWavBytes,
  createTestWebmVideoBytes,
} from "@openstudy/config/test-media-fixtures";
import { test as base, expect } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone } from "./study-day-rollover";

const test = base.extend<{ server: ManagedHttpsOpenStudyServer }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture parameter destructuring even with no dependencies.
  server: async ({}, use) => {
    const server = await startHttpsOpenStudyServer({ mode: "local" });
    try {
      await use(server);
    } finally {
      await server.stop();
    }
  },
});

test.describe("Anki Import (#61, #62, #63, #64, #66)", () => {
  test("plays imported private media, cancels a repeat, and reports Deck settings findings", async ({
    browser,
    server,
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
      const externalRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("outside.invalid")) externalRequests.push(request.url());
      });
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("import@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await chooseTimezone(page);
      await page.goto(`${server.origin}/app/import-export`);
      const file = {
        name: "import.colpkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(
          buildAnkiArchiveFixture({
            version: 3,
            front:
              '<b>Front</b><img alt="Package diagram" src="café.png"><video controls preload="auto" src="clip.webm"></video>[sound:clip.wav]<script>window.importPreviewExecuted=true</script>',
            frontTemplate:
              '{{Front}}<span id="package-font-probe">A</span><img src="https://outside.invalid/blocked.png">',
            css: '@font-face { font-family: PackageFont; src: url("_package.ttf") format("truetype"); } #package-font-probe { font-family: PackageFont; background-image: url("_background.png"); }',
            media: [
              { filename: "cafe\u0301.png", bytes: createTestPngBytes(4, 4) },
              { filename: "clip.webm", bytes: createTestWebmVideoBytes() },
              { filename: "clip.wav", bytes: createTestWavBytes(1500) },
              { filename: "_package.ttf", bytes: createTestTrueTypeFontBytes("PackageFont") },
              { filename: "_background.png", bytes: createTestPngBytes(2, 2) },
            ],
            configureDatabase(db) {
              db.run("UPDATE notes SET guid = ?", [
                "<script>window.importPreviewExecuted=true</script>",
              ]);
            },
          }),
        ),
      };
      const before = await (
        await context.request.get(`${server.origin}/api/collection/overview`)
      ).json();
      await page.getByLabel("Anki archive").setInputFiles(file);
      const preflightResponse = page.waitForResponse(
        (response) =>
          response.url().includes("/api/collection/anki-import?") &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(page.getByRole("heading", { name: "Preflight report" })).toBeVisible();
      await expect(page.getByText("1 Media Asset: External media URL blocked")).toBeVisible();
      const preflight = (await (await preflightResponse).json()) as AnkiImportPreflight;
      const mediaItems =
        preflight.report.entries.find(
          (entry) => entry.entity === "Media Asset" && entry.category === "create",
        )?.items ?? [];
      expect(mediaItems).toHaveLength(5);
      const signMedia = async () => {
        const response = await context.request.post(`${server.origin}/api/media/sign`, {
          headers: { origin: server.origin },
          data: { mediaAssetIds: mediaItems.map(({ id }) => id) },
        });
        expect(response.status()).toBe(200);
        return ((await response.json()) as { urls: Record<string, string> }).urls;
      };
      expect(await signMedia()).toEqual({});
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
      const importedDeck = committed.overview.decks.find(
        (deck: { path: string }) => deck.path === "Default::Child",
      );
      expect(importedDeck?.counts.totalCards).toBe(1);
      expect(Object.keys(await signMedia())).toHaveLength(5);
      const mediaId = (filename: string) => mediaItems.find(({ label }) => label === filename)?.id;
      await page.goto(`${server.origin}/app/study?deckId=${importedDeck.id}`);
      await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
      const frame = page.frameLocator("iframe");
      const image = frame.getByAltText("Package diagram");
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBe(4);
      expect(await image.getAttribute("src")).toContain(`/api/media/${mediaId("café.png")}?`);
      const video = frame.locator("video");
      await expect
        .poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth))
        .toBe(16);
      expect(await video.getAttribute("src")).toContain(`/api/media/${mediaId("clip.webm")}?`);
      const probe = frame.locator("#package-font-probe");
      await expect
        .poll(() =>
          probe.evaluate(async () => {
            await document.fonts.ready;
            return [...document.fonts].some(
              (font) => font.family === "PackageFont" && font.status === "loaded",
            );
          }),
        )
        .toBe(true);
      expect(
        await probe.evaluate((element) => getComputedStyle(element).backgroundImage),
      ).toContain(`/api/media/${mediaId("_background.png")}?`);
      const dock = page.getByTestId("audio-player-dock");
      await dock.getByRole("button", { name: "Replay audio" }).click();
      const audio = page.getByTestId("host-audio-element");
      await expect
        .poll(() => audio.evaluate((element: HTMLAudioElement) => element.currentTime))
        .toBeGreaterThan(0);
      expect(await audio.getAttribute("src")).toContain(`/api/media/${mediaId("clip.wav")}?`);
      expect(externalRequests).toEqual([]);
      await page.goto(`${server.origin}/app/import-export`);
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

  test("reviews migrated scheduling and explicitly accepts a safe continuation", async ({
    browser,
    server,
  }) => {
    const password = "e2e-anki-scheduling-password-001";
    const account = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "schedule@openstudy.test",
        "--name",
        "Schedule Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(account.exitCode, account.stderr.toString()).toBe(0);
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      const errors = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("schedule@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await chooseTimezone(page);
      await page.goto(`${server.origin}/app/import-export`);
      const input = (later: boolean) => ({
        name: "schedule.colpkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(
          buildAnkiArchiveFixture({
            version: 2,
            media: [],
            configureDatabase(db) {
              db.run("UPDATE col SET conf = json_set(conf, '$.localOffset', 300)");
              db.run("UPDATE cards SET type = 2, queue = 2, due = ?, reps = ?", [
                later ? 10 : 8,
                later ? 2 : 1,
              ]);
              db.run("UPDATE revlog SET type = 0, lastIvl = 0, ivl = 3, ease = 3");
              if (later)
                db.run("INSERT INTO revlog VALUES (1700003600123, 20, 0, 3, 10, 3, 2500, 1200, 1)");
            },
          }),
        ),
      });
      const option = page.getByRole("checkbox", { name: "Overwrite Scheduling State when safe" });
      await expect(option).not.toBeChecked();
      await page.getByLabel("Anki archive").setInputFiles(input(false));
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(
        page.getByText("1 Card: FSRS-6 memory replayed from complete history"),
      ).toBeVisible();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      await page.getByLabel("Anki archive").setInputFiles(input(true));
      await option.check();
      await page.getByRole("button", { name: "Review archive" }).click();
      await expect(
        page.getByText("1 Card: Imported Scheduling State updated; Home Deck kept"),
      ).toBeVisible();
      await expect(page.getByText("1 Review: Source Review already retained")).toBeVisible();
      await expect(
        page.getByText("1 Review: Historical Review without an undo snapshot"),
      ).toBeVisible();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      errors.assertClean();
    } finally {
      await context.close();
    }
  });

  test("requires separate confirmation to replace a Collection from a .colpkg", async ({
    browser,
    server,
  }) => {
    const password = "e2e-anki-replace-password-001";
    const email = "replace@openstudy.test";
    const account = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Replacement Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(account.exitCode, account.stderr.toString()).toBe(0);
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      const errors = attachPageErrorGuard(page);
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await chooseTimezone(page);
      await page.goto(`${server.origin}/app/import-export`);
      const input = page.getByLabel("Anki archive");
      const mode = page.getByLabel("Import mode");
      const file = {
        name: "replacement.apkg",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(buildAnkiArchiveFixture({ version: 2, media: [] })),
      };
      const replacementName = "Replace my entire Collection";
      await input.setInputFiles(file);
      await expect(mode.getByRole("option", { name: replacementName })).toHaveCount(0);
      const url = `${server.origin}/api/collection/anki-import`;
      const rejected = await context.request.post(`${url}?filename=replacement.apkg&mode=replace`, {
        headers: { origin: server.origin },
        data: file.buffer,
      });
      expect(rejected.status()).toBe(400);
      expect(await rejected.json()).toMatchObject({
        error: "Collection replacement requires a .colpkg archive.",
      });

      await input.setInputFiles({ ...file, name: "replacement.colpkg" });
      await expect(mode).toHaveValue("additive");
      await mode.selectOption({ label: replacementName });
      const overview = async () => {
        const response = await context.request.get(`${server.origin}/api/collection/overview`);
        expect(response.ok()).toBe(true);
        return (await response.json()).overview;
      };
      const before = await overview();
      const post = page.waitForResponse(
        (response) =>
          response.url().startsWith(`${url}?`) && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Review archive" }).click();
      const staged = (await (await post).json()) as AnkiImportPreflight;
      await expect(page.getByRole("heading", { name: "Preflight report" })).toBeVisible();
      await expect(
        page.getByText(/not an Instance restore or a full-fidelity OpenStudy backup/),
      ).toBeVisible();
      await expect(page.getByText(/Exam Deadlines, Trash, and Orphaned Cards/)).toBeVisible();
      const confirm = page.getByRole("button", { name: "Confirm Collection replacement" });
      await expect(confirm).toBeDisabled();
      await expect(page.getByRole("button", { name: "Confirm import", exact: true })).toHaveCount(
        0,
      );
      const notAcknowledged = await context.request.put(`${url}?sessionId=${staged.sessionId}`, {
        headers: { origin: server.origin },
      });
      expect(notAcknowledged.status()).toBe(400);
      expect(await overview()).toEqual(before);

      await page.getByRole("checkbox", { name: /I understand/ }).check();
      await confirm.click();
      await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
      await expect(mode).toHaveValue("additive");
      const after = await overview();
      expect(after.collection.id).toBe(before.collection.id);
      expect(after.defaultDeckId).not.toBe(before.defaultDeckId);
      expect(after.decks).toContainEqual(
        expect.objectContaining({
          path: "Default::Child",
          counts: expect.objectContaining({ totalCards: 1 }),
        }),
      );
      errors.assertClean();
    } finally {
      await context.close();
    }
  });
});
