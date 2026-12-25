import { expect, test } from "@playwright/test";

test.describe("Mobile PWA study ergonomics & display preferences stories", () => {
  test("StudyPreferencesSettingsCard toggles all 5 preferences with >=44px mobile hit targets", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount(
      "components/mobile-study-ergonomics/StudyPreferencesSettingsDemo",
    );

    const switches = [
      { id: "study-pref-show-remaining-counts", initial: "true" },
      { id: "study-pref-show-next-intervals", initial: "true" },
      { id: "study-pref-show-review-timer", initial: "false" },
      { id: "study-pref-swipe-gestures", initial: "false" },
      { id: "study-pref-wake-lock", initial: "true" },
    ] as const;

    for (const sw of switches) {
      const btn = component.getByTestId(sw.id);
      await expect(btn).toHaveAttribute("aria-checked", sw.initial);
      const box = await btn.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    await component.getByTestId("study-pref-show-remaining-counts").click();
    await component.getByTestId("study-pref-show-next-intervals").click();
    await component.getByTestId("study-pref-show-review-timer").click();
    await component.getByTestId("study-pref-swipe-gestures").click();
    await component.getByTestId("study-pref-wake-lock").click();

    await expect(component.getByTestId("study-preferences-status")).toContainText(
      "Study preferences saved.",
    );
    await expect(component.getByTestId("prefs-json")).toHaveText(
      JSON.stringify({
        showRemainingCounts: false,
        showNextIntervals: false,
        showReviewTimer: true,
        swipeGesturesEnabled: true,
        wakeLockEnabled: false,
      }),
    );
  });

  test("ActiveReview reflects all display preferences, 48px thumb-zone buttons, 44px hit targets, swipe preview/cancel/commit, and IO pan/zoom suppression", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount(
      "components/mobile-study-ergonomics/MobileActiveReviewErgonomics",
    );

    // Defaults: counts visible, timer hidden, swipes off
    await expect(component.getByTestId("study-count-new")).toBeVisible();
    await expect(component.getByTestId("study-elapsed-timer")).toHaveCount(0);

    // Header interactive controls >= 44x44px
    for (const label of ["Exit study", "Undo", "Card actions"]) {
      const box = await component.getByRole("button", { name: label }).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Reveal Basic card
    await component.getByTestId("study-reveal-button").click();

    // Rating buttons >= 48px tall & next intervals shown by default
    for (const rating of [1, 2, 3, 4] as const) {
      const btn = component.getByTestId(`rate-button-${rating}`);
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
      await expect(component.getByTestId(`rate-interval-${rating}`)).toBeVisible();
    }

    // Toggle counts off, intervals off, timer on -> reflected immediately
    await component.getByTestId("story-toggle-counts").click();
    await component.getByTestId("story-toggle-intervals").click();
    await component.getByTestId("story-toggle-timer").click();

    await expect(component.getByTestId("study-count-new")).toHaveCount(0);
    await expect(component.getByTestId("rate-interval-3")).toHaveCount(0);
    await expect(component.getByTestId("study-elapsed-timer")).toBeVisible();

    // Swipe is OFF by default: dragging horizontally across stage does NOT show preview or rate
    const stage = component.getByTestId("study-card-stage-landmark");
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    const startX = (stageBox?.x ?? 20) + 280;
    const startY = (stageBox?.y ?? 140) + 40;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 150, startY, { steps: 6 });
    await expect(component.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("none");

    // Enable post-reveal swipe gestures. The hint is host state; wait until the card frame has
    // also applied the toggle, or the next pointerdown inside it is not tracked as a swipe.
    await component.getByTestId("story-toggle-swipe").click();
    await expect(component.getByTestId("study-swipe-hint")).toBeVisible();
    await expect(
      component.frameLocator("iframe").locator("body.openstudy-swipe-ready"),
    ).toHaveCount(1);

    // Drag-back cancel: drag right past threshold -> preview shows commit -> drag back -> release does NOT rate
    const swipeStartX = (stageBox?.x ?? 20) + 80;
    const swipeY = (stageBox?.y ?? 140) + 20;
    await page.mouse.move(swipeStartX, swipeY);
    await page.mouse.down();
    await page.mouse.move(swipeStartX + 140, swipeY, { steps: 6 });
    const preview = component.getByTestId("study-swipe-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-swipe-direction", "right");
    await expect(preview).toHaveAttribute("data-swipe-will-commit", "true");
    // Drag back near origin
    await page.mouse.move(swipeStartX + 20, swipeY, { steps: 4 });
    await expect(preview).toHaveAttribute("data-swipe-will-commit", "false");
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("none");
    await expect(component.getByTestId("study-live-status")).toHaveText("Swipe cancelled.");

    // Swipe Right -> rates Good (3)
    await page.mouse.move(swipeStartX, swipeY);
    await page.mouse.down();
    await page.mouse.move(swipeStartX + 150, swipeY, { steps: 6 });
    await expect(component.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-direction",
      "right",
    );
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("3");

    // Before reveal: swipe is suppressed even though swipeGesturesEnabled is true
    await expect(component.getByTestId("study-reveal-button")).toBeVisible();
    await page.mouse.move(swipeStartX, swipeY);
    await page.mouse.down();
    await page.mouse.move(swipeStartX + 150, swipeY, { steps: 6 });
    await expect(component.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("3");

    // Reveal again, wait for back face inside iframe, then Swipe Left -> rates Again (1)
    await component.getByTestId("study-reveal-button").click();
    await expect(component.frameLocator("iframe").locator("hr#answer")).toBeVisible();
    const leftStartX = (stageBox?.x ?? 20) + 280;
    await page.mouse.move(leftStartX, swipeY);
    await page.mouse.down();
    await page.mouse.move(leftStartX - 150, swipeY, { steps: 6 });
    await expect(component.getByTestId("study-swipe-preview")).toHaveAttribute(
      "data-swipe-direction",
      "left",
    );
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("3,1");

    // Switch to Image Occlusion card, reveal, zoom in, and verify swiping is suppressed during IO pan/zoom
    await component.getByTestId("story-select-io").click();
    await component.getByTestId("study-reveal-button").click();
    const frame = component.frameLocator("iframe");
    await frame.locator("[data-openstudy-io-zoom-in]").click();
    await expect(frame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    // Verify IO buttons inside iframe meet >= 44px touch target
    const ioZoomBox = await frame.locator("[data-openstudy-io-zoom-in]").boundingBox();
    expect(ioZoomBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(ioZoomBox?.width ?? 0).toBeGreaterThanOrEqual(44);

    // Drag across zoomed IO viewport -> swipe preview must NOT appear and rating log must NOT change
    const ioViewportBox = await frame.locator("[data-openstudy-io-viewport]").boundingBox();
    expect(ioViewportBox).not.toBeNull();
    const ioX = (ioViewportBox?.x ?? 40) + 80;
    const ioY = (ioViewportBox?.y ?? 200) + 60;
    await page.mouse.move(ioX, ioY);
    await page.mouse.down();
    await page.mouse.move(ioX + 140, ioY, { steps: 6 });
    await expect(component.getByTestId("study-swipe-preview")).toHaveCount(0);
    await page.mouse.up();
    await expect(component.getByTestId("story-rated-log")).toHaveText("3,1");
  });

  test("swipes stay measured on screen while the card frame moves, and host-started swipes keep their pointer over the frame", async ({
    mount,
    page,
  }) => {
    // Reduced motion makes the host scroll and swipe drag translation apply instantly, so the
    // frame moves under the pointer deterministically.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount(
      "components/mobile-study-ergonomics/MobileActiveReviewErgonomics",
    );
    const frame = component.frameLocator("iframe");
    const stage = component.getByTestId("study-card-stage-landmark");
    const preview = component.getByTestId("study-swipe-preview");
    const ratedLog = component.getByTestId("story-rated-log");

    await component.getByTestId("story-toggle-swipe").click();

    // Host scroll between pointerdown and the first move must not read as a vertical gesture.
    await component.getByTestId("study-reveal-button").click();
    await expect(frame.locator("body.openstudy-swipe-ready")).toHaveCount(1);
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();
    const startX = (box?.x ?? 16) + 280;
    const startY = (box?.y ?? 140) + 100;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    const scrolledBy = await page.evaluate(() => {
      const before = window.scrollY;
      window.scrollBy({ top: -40, behavior: "instant" });
      return before - window.scrollY;
    });
    expect(scrolledBy).toBeGreaterThan(20);
    await page.mouse.move(startX - 150, startY, { steps: 6 });
    await expect(preview).toHaveAttribute("data-swipe-direction", "left");
    await page.mouse.up();
    await expect(ratedLog).toHaveText("1");

    // A slow drag lets the swipe surface translate the frame between moves; a 140px drag must
    // still cross the commit threshold.
    await component.getByTestId("study-reveal-button").click();
    await expect(frame.locator("body.openstudy-swipe-ready")).toHaveCount(1);
    const dragBox = await stage.boundingBox();
    const dragX = (dragBox?.x ?? 16) + 80;
    const dragY = (dragBox?.y ?? 140) + 100;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    for (let step = 1; step <= 7; step++) {
      await page.mouse.move(dragX + step * 20, dragY);
      await expect(preview).toBeVisible();
    }
    await expect(preview).toHaveAttribute("data-swipe-will-commit", "true");
    await page.mouse.up();
    await expect(ratedLog).toHaveText("1,3");

    // A swipe that starts on the host stage keeps its pointer after crossing into the frame.
    await component.getByTestId("study-reveal-button").click();
    await expect(frame.locator("body.openstudy-swipe-ready")).toHaveCount(1);
    const frameBox = await component.locator("iframe").boundingBox();
    expect(frameBox).not.toBeNull();
    const hostX = (frameBox?.x ?? 16) + 280;
    const hostY = (frameBox?.y ?? 140) + (frameBox?.height ?? 220) + 4;
    await page.mouse.move(hostX, hostY);
    await page.mouse.down();
    await page.mouse.move(hostX - 150, hostY - 10, { steps: 6 });
    await expect(preview).toHaveAttribute("data-swipe-will-commit", "true");
    await page.mouse.up();
    await expect(ratedLog).toHaveText("1,3,1");
  });

  test("visualViewport keyboard resize keeps Type-in input and Submit Answer visible, and Screen Wake Lock respects lifecycle & opt-out", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    // Instrument navigator.wakeLock before mounting story
    await page.addInitScript(() => {
      const log: string[] = [];
      let visibility: "visible" | "hidden" = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
      });
      (window as unknown as Record<string, unknown>).__wakeLockLog = log;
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

    const component = await mount(
      "components/mobile-study-ergonomics/MobileActiveReviewErgonomics",
    );

    // Wake Lock acquired automatically on mount
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen"]);

    // Document hidden -> releases; visibility restore -> re-acquires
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

    // Opt-out via wakeLockEnabled=false releases lock immediately
    await component.getByTestId("story-toggle-wakelock").click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __wakeLockLog: string[] }).__wakeLockLog),
      )
      .toEqual(["request:screen", "release", "request:screen", "release"]);

    // Switch to Type-in card and simulate a software keyboard shrinking visualViewport to 420px
    await component.getByTestId("story-select-typein").click();
    const frame = component.frameLocator("iframe");
    await expect(frame.locator("input#typeans")).toBeVisible();

    await page.evaluate(() => {
      const vv = window.visualViewport;
      if (!vv) return;
      Object.defineProperty(vv, "height", { configurable: true, get: () => 420 });
      Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event("resize"));
    });

    const reviewRoot = component.locator("[data-visual-viewport-keyboard='open']");
    await expect(reviewRoot).toBeVisible();

    const rootBox = await reviewRoot.boundingBox();
    const submitBtn = component.getByTestId("study-reveal-button");
    const submitBox = await submitBtn.boundingBox();
    const inputBox = await frame.locator("input#typeans").boundingBox();

    expect(rootBox).not.toBeNull();
    expect(submitBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    // ActiveReview container shrinks cleanly to the 420px visualViewport height,
    // and both Type-in input and Submit Answer stay strictly inside it!
    expect(Math.round(rootBox?.height ?? 0)).toBe(420);
    const rootBottom = (rootBox?.y ?? 0) + (rootBox?.height ?? 0);
    expect((submitBox?.y ?? 999) + (submitBox?.height ?? 0)).toBeLessThanOrEqual(rootBottom);
    expect((inputBox?.y ?? 999) + (inputBox?.height ?? 0)).toBeLessThanOrEqual(rootBottom);

    await frame.locator("input#typeans").fill("Paris");
    await submitBtn.click();
    await expect(component.getByTestId("rate-button-3")).toBeVisible();
  });
});
