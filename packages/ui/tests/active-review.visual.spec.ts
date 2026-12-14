import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, type Page, test } from "@playwright/test";

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    window.scrollTo(0, 0);
  });

  const iframes = page.locator('iframe[sandbox="allow-scripts"]');
  const count = await iframes.count();
  for (let i = 0; i < count; i += 1) {
    const iframe = iframes.nth(i);
    if (await iframe.isVisible()) {
      await iframe
        .contentFrame()
        .locator("html")
        .evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        });
    }
  }
}

test.describe("Active Review and Card Sandbox visual regression", () => {
  test("renders Active Review Front, Back with #answer divider, and Answer Buttons bar in Light and Dark themes with .nightMode iframe sync", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/active-review-visual/ActiveReviewBasicVisual");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(frame.locator("#qa")).toContainText("Cellular Respiration");
    await expect(frame.locator("#qa")).not.toContainText("Mitochondria");
    await expect(component.getByRole("button", { name: "Show Answer" })).toBeVisible();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-front-light.png");

    // Switch to Dark theme on Front -> verify live .nightMode sync inside opaque iframe
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-front-dark.png");

    // Reveal Back in Light theme -> #answer divider + 4 Answer Buttons with interval previews
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("hr#answer")).toBeVisible();
    await expect(frame.locator("#qa")).toContainText("Mitochondria");
    await expect(component.getByTestId("rate-button-1")).toContainText("Again");
    await expect(component.getByTestId("rate-interval-1")).toHaveText("1m");
    await expect(component.getByTestId("rate-button-2")).toContainText("Hard");
    await expect(component.getByTestId("rate-interval-2")).toHaveText("6m");
    await expect(component.getByTestId("rate-button-3")).toContainText("Good");
    await expect(component.getByTestId("rate-interval-3")).toHaveText("10m");
    await expect(component.getByTestId("rate-button-4")).toContainText("Easy");
    await expect(component.getByTestId("rate-interval-4")).toHaveText("4d");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-back-light.png");

    // Switch to Dark theme on Back -> verify .nightMode sync inside opaque iframe
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-back-dark.png");
  });

  test("renders Type-in Answer character-level grading diff (.typeGood, .typeBad, .typeMissed) in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/active-review-visual/ActiveReviewTypeInVisual");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame.locator("input#typeans")).toBeVisible();

    // Typo against "Photosynthesis" -> produces .typeGood, .typeBad, and .typeMissed spans
    await frame.locator("input#typeans").fill("Photoxynthesi");
    await component.getByRole("button", { name: "Submit Answer" }).click();

    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("code#typeans .typeGood").first()).toBeVisible();
    await expect(frame.locator("code#typeans .typeBad").first()).toBeVisible();
    await expect(frame.locator("code#typeans .typeMissed").first()).toBeVisible();
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-type-in-diff-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("active-review-type-in-diff-dark.png");
  });

  test("renders Cloze deletions with [hint] and [...] placeholders on Front and highlighted reveals on Back", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/active-review-visual/CardSandboxClozeVisual");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa .cloze")).toHaveCount(2);
    await expect(frame.locator("#qa .cloze").nth(0)).toHaveText("[organelle]");
    await expect(frame.locator("#qa .cloze").nth(1)).toHaveText("[...]");
    await expect(frame.locator("#qa")).toContainText("chloroplasts");
    await expect(frame.locator("#qa")).not.toContainText("mitochondria");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-cloze-front-light.png");

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#qa .cloze")).toHaveCount(2);
    await expect(frame.locator("#qa .cloze").nth(0)).toHaveText("mitochondria");
    await expect(frame.locator("#qa .cloze").nth(1)).toHaveText("ATP");
    await expect(frame.locator("#qa")).toContainText("Active c1 deletions");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-cloze-back-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-cloze-back-dark.png");
  });

  test("renders inline, display, mhchem, AMS align, and Cloze-inside-MathJax SVGs in Light and Dark themes with currentColor sync and ResizeObserver height settlement", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1020 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/active-review-visual/CardSandboxMathJaxVisual");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");
    const svgs = frame.locator('#qa mjx-container[jax="SVG"] > svg');

    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(svgs).toHaveCount(6);
    await expect(frame.locator("#qa")).toContainText("(budget $5 or $$100).");
    expect(Number(await iframe.getAttribute("data-content-height"))).toBeGreaterThan(220);

    const lightSvgColor = await svgs.first().evaluate((svg) => {
      const style = window.getComputedStyle(svg);
      const usesCurrentColor = svg.querySelector('g[fill="currentColor"]') !== null;
      return { color: style.color, usesCurrentColor };
    });
    expect(lightSvgColor.usesCurrentColor).toBe(true);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: true } });
    await expect(page).toHaveScreenshot("card-sandbox-mathjax-front-light.png");

    // Switch to Dark theme on Front -> verify .nightMode + SVG currentColor update
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    const darkSvgColor = await svgs.first().evaluate((svg) => window.getComputedStyle(svg).color);
    expect(darkSvgColor).not.toBe(lightSvgColor.color);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: true } });
    await expect(page).toHaveScreenshot("card-sandbox-mathjax-front-dark.png");

    // Reveal Back in Light theme -> reveals Cloze-inside-MathJax + back mhchem SVG (7 total SVGs)
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("html")).toHaveAttribute("data-openstudy-mathjax", "ready", {
      timeout: 15_000,
    });
    await expect(svgs).toHaveCount(7);
    await expect(frame.locator("#qa")).toContainText("Back equilibrium:");
    expect(Number(await iframe.getAttribute("data-content-height"))).toBeGreaterThan(260);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: true } });
    await expect(page).toHaveScreenshot("card-sandbox-mathjax-back-light.png");

    // Switch to Dark theme on Back
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: true } });
    await expect(page).toHaveScreenshot("card-sandbox-mathjax-back-dark.png");
  });

  test("renders Image Occlusion Front masks and Back revealed target overlay with non-target masks retained in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 960 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount(
      "components/active-review-visual/CardSandboxImageOcclusionVisual",
    );
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");
    const stage = frame.locator("[data-openstudy-io-stage]");
    const baseImg = frame.locator("[data-openstudy-io-image]");

    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "front");
    await expect(baseImg).toBeVisible();
    await expect(frame.locator('[data-io-role="target"][data-io-visible="true"]')).toHaveCount(2);
    await expect(frame.locator('[data-io-role="sibling"][data-io-visible="true"]')).toHaveCount(2);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-image-occlusion-front-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "front", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-image-occlusion-front-dark.png");

    // Reveal Back in Light theme -> target masks reveal, non-target sibling masks remain opaque
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);

    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "back");
    await expect(frame.locator('[data-io-role="target"][data-io-visible="false"]')).toHaveCount(2);
    await expect(frame.locator('[data-io-role="sibling"][data-io-visible="true"]')).toHaveCount(2);
    await expect(frame.locator(".io-extra")).toContainText("aortic arch");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-image-occlusion-back-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("card-sandbox-image-occlusion-back-dark.png");
  });
});
