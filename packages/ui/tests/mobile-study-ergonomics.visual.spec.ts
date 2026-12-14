import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, test } from "@playwright/test";

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  hasTouch: true,
  isMobile: true,
});

test.describe("Mobile PWA Active Review ergonomics visual regression", () => {
  test("renders phone-viewport Active Review Front with Show Answer dock in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/mobile-study-ergonomics/MobileActiveReviewVisual");
    const frame = component.frameLocator("iframe");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    const revealButton = component.getByTestId("study-reveal-button");
    await expect(revealButton).toHaveText("Show Answer");
    const revealBox = await revealButton.boundingBox();
    expect(revealBox?.height ?? 0).toBeGreaterThanOrEqual(48);

    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("mobile-active-review-front-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("mobile-active-review-front-dark.png");
  });

  test("renders phone-viewport Active Review Back 48px Answer Buttons bar in Light, Dark, and toggled display preferences", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/mobile-study-ergonomics/MobileActiveReviewVisual", {
      initialRevealed: true,
    });
    const frame = component.frameLocator("iframe");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(frame.locator("hr#answer")).toBeVisible();

    for (const rating of [1, 2, 3, 4] as const) {
      const button = component.getByTestId(`rate-button-${rating}`);
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
      await expect(component.getByTestId(`rate-interval-${rating}`)).toBeVisible();
    }

    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("mobile-active-review-back-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("mobile-active-review-back-dark.png");

    await page.emulateMedia({ colorScheme: "light" });
    await component.update({
      initialRevealed: true,
      showRemainingCounts: false,
      showNextIntervals: false,
      showReviewTimer: true,
      swipeGesturesEnabled: true,
    });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(component.getByTestId("study-count-new")).toHaveCount(0);
    await expect(component.getByTestId("rate-interval-3")).toHaveCount(0);
    await expect(component.getByTestId("study-elapsed-timer")).toHaveText("00:00");
    await expect(component.getByTestId("study-swipe-hint")).toBeVisible();
    await expect(frame.locator("body.openstudy-swipe-ready")).toHaveCount(1);

    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("mobile-active-review-back-display-toggles.png");
  });

  test("renders phone-viewport StudyPreferencesSettingsCard display-preference switches", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount(
      "components/mobile-study-ergonomics/MobileStudyPreferencesVisual",
    );

    await component.getByTestId("study-pref-show-next-intervals").click();
    await component.getByTestId("study-pref-show-review-timer").click();
    await expect(component.getByTestId("study-preferences-status")).toContainText(
      "Study preferences saved.",
    );

    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("mobile-study-preferences-toggles.png", {
      fullPage: true,
    });
  });

  test("keeps Type-in input and Submit Answer dock cleanly spaced above a simulated 420px visualViewport software keyboard", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/mobile-study-ergonomics/MobileActiveReviewVisual", {
      cardKind: "typein",
    });
    const frame = component.frameLocator("iframe");
    const typeInput = frame.locator("input#typeans");

    await expect(typeInput).toBeVisible();
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await typeInput.fill("Paris");

    await page.evaluate(() => {
      const vv = window.visualViewport;
      if (!vv) {
        throw new Error("window.visualViewport is required");
      }
      Object.defineProperty(vv, "height", { configurable: true, get: () => 420 });
      Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event("resize"));
    });

    const reviewRoot = component.locator("[data-visual-viewport-keyboard='open']");
    await expect(reviewRoot).toBeVisible();
    await expect(reviewRoot).toHaveAttribute("data-visual-viewport-height", "420");

    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });

    const headerBox = await component.locator("header").boundingBox();
    const rootBox = await reviewRoot.boundingBox();
    const dockBox = await component.getByTestId("study-action-dock").boundingBox();
    const submitBox = await component.getByTestId("study-reveal-button").boundingBox();
    const inputBox = await typeInput.boundingBox();

    expect(headerBox).not.toBeNull();
    expect(rootBox).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(submitBox).not.toBeNull();
    expect(inputBox).not.toBeNull();

    // ActiveReview shrinks to the 420px open-keyboard visualViewport without overlapping or clipping
    expect(Math.round(rootBox?.y ?? -1)).toBe(0);
    expect(Math.round(rootBox?.height ?? 0)).toBe(420);
    expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(48);

    const headerBottom = (headerBox?.y ?? 0) + (headerBox?.height ?? 0);
    const inputBottom = (inputBox?.y ?? 999) + (inputBox?.height ?? 0);
    const dockTop = dockBox?.y ?? 0;
    const dockBottom = (dockBox?.y ?? 999) + (dockBox?.height ?? 0);
    const submitBottom = (submitBox?.y ?? 999) + (submitBox?.height ?? 0);

    expect(inputBox?.y ?? 0).toBeGreaterThanOrEqual(headerBottom);
    expect(inputBottom).toBeLessThanOrEqual(dockTop);
    expect(submitBottom).toBeLessThanOrEqual(420);
    expect(dockBottom).toBeLessThanOrEqual(420);

    await expect(page).toHaveScreenshot("mobile-typein-visual-viewport-keyboard.png");
  });
});
