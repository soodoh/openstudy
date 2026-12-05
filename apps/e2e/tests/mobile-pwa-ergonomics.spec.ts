import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

test.describe("Mobile PWA study ergonomics, display preferences, swipes, visualViewport & Wake Lock E2E (#58)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("persists all 5 study preferences across reloads, enforces mobile touch targets & 48px rating dock, handles opt-in 2-way swipes & IO suppression, visualViewport Type-in, and Screen Wake Lock lifecycle", async ({
    browser,
  }) => {
    const password = "e2e-mobile-ergonomics-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "mobile-learner@openstudy.test",
        "--name",
        "Mobile Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    // Instrument navigator.wakeLock & document.visibilityState for deterministic lifecycle verification
    await context.addInitScript(() => {
      const log: string[] = [];
      let visibility: "visible" | "hidden" = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
      });
      (window as unknown as Record<string, unknown>).__wakeLockLog = log;
      (window as unknown as Record<string, unknown>).__clearWakeLockLog = () => {
        log.length = 0;
      };
      (window as unknown as Record<string, unknown>).__setDocVisibility = (
        next: "visible" | "hidden",
      ) => {
        visibility = next;
        document.dispatchEvent(new Event("visibilitychange"));
      };
      Object.defineProperty(navigator, "wakeLock", {
        configurable: true,
        value: {
          async request(type: string) {
            log.push(`request:${type}`);
            let released = false;
            return {
              get released() {
                return released;
              },
              async release() {
                if (!released) {
                  released = true;
                  log.push("release");
                }
              },
              addEventListener() {},
              removeEventListener() {},
            };
          },
        },
      });
    });

    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("mobile-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);

    // 1. Verify viewport meta includes interactive-widget=resizes-content
    const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(viewportMeta).toContain("interactive-widget=resizes-content");

    // Keep Study Day rollover far away so intraday steps never roll over mid-test
    const safeRolloverHour = (new Date().getUTCHours() + 12) % 24;
    const rolloverRes = await context.request.patch(`${server.origin}/api/collection/preferences`, {
      headers: { origin: server.origin },
      data: {
        dayRolloverHour: safeRolloverHour,
        operationId: "e2e-58-safe-rollover",
      },
    });
    expect(rolloverRes.status()).toBe(200);

    // Seed a parent Deck + subdeck, Type-in Note, two Basic Notes, and an Image Occlusion Note
    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewBody = (await overviewRes.json()) as {
      overview: {
        noteTypes: Array<{ id: string; builtInKind: string | null }>;
      };
    };
    const basicNt = overviewBody.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    const typeInNt = overviewBody.overview.noteTypes.find(
      (nt) => nt.builtInKind === "basic_type_in",
    );
    const ioNt = overviewBody.overview.noteTypes.find((nt) => nt.builtInKind === "image_occlusion");
    expect(basicNt && typeInNt && ioNt).toBeTruthy();
    if (!basicNt || !typeInNt || !ioNt) return;

    const createParentDeck = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "MobileDeck", parentDeckId: null, operationId: "e2e-58-deck-parent" },
    });
    expect(createParentDeck.status()).toBe(201);
    const { deckId: mobileDeckId } = (await createParentDeck.json()) as { deckId: string };

    const createSubdeck = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "Subdeck", parentDeckId: mobileDeckId, operationId: "e2e-58-deck-sub" },
    });
    expect(createSubdeck.status()).toBe(201);

    const createIoDeck = await context.request.post(`${server.origin}/api/collection/decks`, {
      headers: { origin: server.origin },
      data: { name: "MobileIODeck", parentDeckId: null, operationId: "e2e-58-deck-io" },
    });
    expect(createIoDeck.status()).toBe(201);
    const { deckId: ioDeckId } = (await createIoDeck.json()) as { deckId: string };

    // Card 1: Type-in card (in MobileDeck)
    const typeInRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: typeInNt.id,
        deckId: mobileDeckId,
        fields: { Front: "Capital of Japan", Back: "Tokyo" },
        tags: ["mobile"],
        operationId: "e2e-58-note-typein",
      },
    });
    expect(typeInRes.status()).toBe(201);

    // Card 2 & 3: Basic cards (in MobileDeck)
    for (const [idx, pair] of [
      ["Mitochondria function", "ATP production"],
      ["Largest planet", "Jupiter"],
    ].entries()) {
      const res = await context.request.post(`${server.origin}/api/collection/notes`, {
        headers: { origin: server.origin },
        data: {
          noteTypeId: basicNt.id,
          deckId: mobileDeckId,
          fields: { Front: pair[0], Back: pair[1] },
          tags: ["mobile"],
          operationId: `e2e-58-note-basic-${idx}`,
        },
      });
      expect(res.status()).toBe(201);
    }

    // Upload a real PNG fixture and create an Image Occlusion Note in MobileIODeck
    const pngBytes = createTestPngBytes();
    const uploadRes = await context.request.post(`${server.origin}/api/media`, {
      headers: { origin: server.origin },
      multipart: {
        file: {
          name: "anatomy.png",
          mimeType: "image/png",
          buffer: Buffer.from(pngBytes),
        },
        operationId: "e2e-58-upload-io-png",
      },
    });
    expect(uploadRes.status()).toBe(201);
    const uploaded = (await uploadRes.json()) as { mediaAsset: { id: string } };
    const ioPayload = JSON.stringify({
      version: 1,
      imageAssetId: uploaded.mediaAsset.id,
      naturalWidth: 160,
      naturalHeight: 120,
      revealMode: "hide-all-guess-one",
      shapes: [
        {
          id: "shape-1",
          groupId: "group-1",
          kind: "rect",
          x: 0.1,
          y: 0.1,
          width: 0.4,
          height: 0.3,
        },
      ],
    });
    const ioNoteRes = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: ioNt.id,
        deckId: ioDeckId,
        fields: { Header: "Mobile IO", Occlusion: ioPayload, BackExtra: "Label" },
        tags: ["mobile-io"],
        operationId: "e2e-58-note-io",
      },
    });
    expect(ioNoteRes.status()).toBe(201);

    // 2. Audit mobile touch targets (>= 44x44px) on AppShell, Decks, and Browser
    await page.goto(`${server.origin}/app`);
    await expect(page.getByRole("button", { name: "Study MobileDeck" })).toBeVisible();

    // Mobile bottom nav tabs >= 44x44px
    const mobileNavLinks = page.locator('nav[aria-label="Mobile navigation"] a');
    const navCount = await mobileNavLinks.count();
    expect(navCount).toBe(4);
    for (let i = 0; i < navCount; i += 1) {
      const box = await mobileNavLinks.nth(i).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // DeckTree mobile controls >= 44x44px
    for (const label of ["Collapse MobileDeck", "Study MobileDeck", "Actions for MobileDeck"]) {
      const box = await page.getByRole("button", { name: label }).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Browser mobile toolbar buttons >= 44x44px
    await page.goto(`${server.origin}/app/browser`);
    await expect(page.getByTestId("collection-browser")).toBeVisible();
    for (const testId of [
      "browser-open-sidebar-mobile",
      "browser-mobile-multiselect-toggle",
      "browser-mode-cards",
      "browser-mode-notes",
      "browser-columns-button",
      "browser-toolbar-trash-link",
    ]) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // 3. Enter study on MobileDeck with DEFAULT preferences:
    //    - Wake Lock acquires on start, releases on hidden, re-acquires on visible
    //    - visualViewport simulated software keyboard keeps Type-in input & Submit Answer visible
    //    - Rating buttons >= 48px tall with safe-area bottom inset dock & >= 44x44px header buttons
    //    - Swipe gestures are OFF by default
    await page.evaluate(() =>
      (window as unknown as { __clearWakeLockLog: () => void }).__clearWakeLockLog(),
    );
    await page.goto(`${server.origin}/app/study?deckId=${mobileDeckId}`);

    await expect(page.getByTestId("study-count-new")).toBeVisible();
    await expect(page.getByTestId("study-elapsed-timer")).toHaveCount(0);

    // Wake Lock acquired on study entry
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen"]);

    // Hidden releases, visible re-acquires
    await page.evaluate(() =>
      (
        window as unknown as { __setDocVisibility: (v: "visible" | "hidden") => void }
      ).__setDocVisibility("hidden"),
    );
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen", "release"]);

    await page.evaluate(() =>
      (
        window as unknown as { __setDocVisibility: (v: "visible" | "hidden") => void }
      ).__setDocVisibility("visible"),
    );
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen", "release", "request:screen"]);

    // Active Review header controls >= 44x44px
    for (const label of ["Exit study", "Edit Note", "Undo", "Card actions"]) {
      const box = await page.getByRole("button", { name: label }).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Card 1 is Type-in: simulate mobile software keyboard resize via visualViewport (420px)
    const frame = page.frameLocator("iframe");
    await expect(frame.locator("input#typeans")).toBeVisible();
    await page.evaluate(() => {
      const vv = window.visualViewport;
      if (!vv) return;
      Object.defineProperty(vv, "height", { configurable: true, get: () => 420 });
      Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect(page.locator("[data-visual-viewport-keyboard='open']")).toBeVisible();

    const submitBtn = page.getByTestId("study-reveal-button");
    const submitBox = await submitBtn.boundingBox();
    const typeInputBox = await frame.locator("input#typeans").boundingBox();
    expect(submitBox).not.toBeNull();
    expect(typeInputBox).not.toBeNull();
    expect((submitBox?.y ?? 999) + (submitBox?.height ?? 0)).toBeLessThanOrEqual(420);
    expect((typeInputBox?.y ?? 999) + (typeInputBox?.height ?? 0)).toBeLessThanOrEqual(420);

    // Type answer and submit while keyboard is open
    await frame.locator("input#typeans").fill("Tokyo");
    await submitBtn.click();
    await expect(page.getByTestId("rate-button-3")).toBeVisible();

    // Restore visualViewport height (close simulated keyboard)
    await page.evaluate(() => {
      const vv = window.visualViewport;
      if (!vv) return;
      Object.defineProperty(vv, "height", { configurable: true, get: () => 844 });
      Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event("resize"));
    });

    // Verify >= 48px rating buttons & next-interval previews visible by default
    for (const rating of [1, 2, 3, 4] as const) {
      const btn = page.getByTestId(`rate-button-${rating}`);
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
      await expect(page.getByTestId(`rate-interval-${rating}`)).toBeVisible();
    }

    // Swipes are OFF by default: horizontal drag on revealed card does NOT trigger swipe preview or rating
    const stageBox = await page.getByTestId("study-card-stage-landmark").boundingBox();
    expect(stageBox).not.toBeNull();
    await page.mouse.move((stageBox?.x ?? 20) + 60, (stageBox?.y ?? 100) + 40);
    await page.mouse.down();
    await page.mouse.move((stageBox?.x ?? 20) + 240, (stageBox?.y ?? 100) + 40, { steps: 6 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.getByTestId("rate-button-3")).toBeVisible();

    // Exit study -> releases Wake Lock cleanly
    await page.getByRole("button", { name: "Exit study" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen", "release", "request:screen", "release"]);

    // 4. Toggle all 5 study preferences in Settings and verify persistence across reload
    await page.goto(`${server.origin}/app/settings`);
    await expect(page.getByTestId("study-preferences-settings-card")).toBeVisible();

    const toggleIds = [
      "study-pref-show-remaining-counts",
      "study-pref-show-next-intervals",
      "study-pref-show-review-timer",
      "study-pref-swipe-gestures",
      "study-pref-wake-lock",
    ] as const;

    for (const id of toggleIds) {
      await page.getByTestId(id).click();
      await expect(page.getByTestId("study-preferences-status")).toContainText("saved");
    }

    // Reload Settings to verify DB persistence
    await page.reload();
    await expect(page.getByTestId("study-pref-show-remaining-counts")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(page.getByTestId("study-pref-show-next-intervals")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(page.getByTestId("study-pref-show-review-timer")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(page.getByTestId("study-pref-swipe-gestures")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(page.getByTestId("study-pref-wake-lock")).toHaveAttribute("aria-checked", "false");

    // 5. Re-enter study: verify all 5 toggled preferences take effect immediately!
    await page.evaluate(() =>
      (window as unknown as { __clearWakeLockLog: () => void }).__clearWakeLockLog(),
    );
    await page.goto(`${server.origin}/app/study?deckId=${mobileDeckId}`);

    await expect(page.getByTestId("study-count-new")).toHaveCount(0);
    await expect(page.getByTestId("study-elapsed-timer")).toBeVisible();
    // Wake Lock opt-out respected: no wakeLock.request calls!
    expect(
      await page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
    ).toEqual([]);

    // Pre-reveal swipe is suppressed even with swipeGesturesEnabled = true
    const preRevealBox = await page.getByTestId("study-card-stage-landmark").boundingBox();
    await page.mouse.move((preRevealBox?.x ?? 20) + 60, (preRevealBox?.y ?? 100) + 40);
    await page.mouse.down();
    await page.mouse.move((preRevealBox?.x ?? 20) + 240, (preRevealBox?.y ?? 100) + 40, {
      steps: 6,
    });
    await expect(page.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();

    // Reveal card -> next-interval labels are hidden!
    await page.getByTestId("study-reveal-button").click();
    await expect(page.getByTestId("rate-button-3")).toBeVisible();
    await expect(page.getByTestId("rate-interval-3")).toHaveCount(0);
    await expect(page.frameLocator("iframe").locator("hr#answer")).toBeVisible();

    // Drag-back cancel before release does NOT rate
    const postBox = await page.getByTestId("study-card-stage-landmark").boundingBox();
    const startX = (postBox?.x ?? 20) + 60;
    const startY = (postBox?.y ?? 100) + 40;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 150, startY, { steps: 6 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-direction",
      "right",
    );
    await expect(page.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-will-commit",
      "true",
    );
    await page.mouse.move(startX + 15, startY, { steps: 4 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-will-commit",
      "false",
    );
    await page.mouse.up();
    // Still on the same revealed card
    await expect(page.getByTestId("rate-button-3")).toBeVisible();

    // Swipe Right -> commits Good (3)
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 170, startY, { steps: 6 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-direction",
      "right",
    );
    await page.mouse.up();
    await expect(page.getByTestId("study-undo-button")).toHaveAttribute(
      "title",
      "Undo rating (Good)",
    );

    // Next card: reveal and Swipe Left -> commits Again (1)
    await expect(page.getByTestId("study-reveal-button")).toBeVisible();
    await page.getByTestId("study-reveal-button").click();
    await expect(page.frameLocator("iframe").locator("hr#answer")).toBeVisible();
    const leftStartX = (postBox?.x ?? 20) + 290;
    await page.mouse.move(leftStartX, startY);
    await page.mouse.down();
    await page.mouse.move(leftStartX - 170, startY, { steps: 6 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-direction",
      "left",
    );
    await page.mouse.up();
    await expect(page.getByTestId("study-undo-button")).toHaveAttribute(
      "title",
      "Undo rating (Again)",
    );

    // 6. Verify Image Occlusion pan/zoom suppresses swiping on MobileIODeck
    await page.goto(`${server.origin}/app/study?deckId=${ioDeckId}`);
    await expect(page.getByTestId("study-reveal-button")).toBeVisible();
    await page.getByTestId("study-reveal-button").click();
    const ioFrame = page.frameLocator("iframe");
    await expect(ioFrame.locator("[data-openstudy-io-zoom-in]")).toBeVisible();
    await ioFrame.locator("[data-openstudy-io-zoom-in]").click();
    await expect(ioFrame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    const ioViewportBox = await ioFrame.locator("[data-openstudy-io-viewport]").boundingBox();
    expect(ioViewportBox).not.toBeNull();
    const ioX = (ioViewportBox?.x ?? 40) + 60;
    const ioY = (ioViewportBox?.y ?? 180) + 40;
    await page.mouse.move(ioX, ioY);
    await page.mouse.down();
    await page.mouse.move(ioX + 160, ioY, { steps: 6 });
    await expect(page.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();
    // Still on revealed IO card (not rated by swipe)
    await expect(page.getByTestId("rate-button-3")).toBeVisible();

    errorGuard.assertClean();
    await context.close();
  });
});
