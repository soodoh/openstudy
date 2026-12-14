import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, type Page, test } from "@playwright/test";

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

test.use({
  viewport: { width: 1720, height: 980 },
});

test.describe("3-pane Collection Browser table, Filter Chips, and Inspector preview visual regression", () => {
  test("renders dense 3-pane Collection Browser with Filter Sidebar, Filter Chips, aligned table columns, and selected Card Inspector opaque-iframe preview in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/collection-browser-visual/CollectionBrowserVisual");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(component.getByTestId("browser-filter-sidebar")).toBeVisible();
    await expect(component.getByTestId("browser-filter-chip-deck:Science")).toBeVisible();
    await expect(component.getByTestId("browser-filter-chip--tag:archived")).toBeVisible();
    await expect(component.getByTestId("browser-result-count")).toHaveText("5 Cards of 6");

    // Verify tabular column alignment across rows in the center results table
    const row1Cells = component.getByTestId("browser-card-row-card-atp-1").locator("td");
    const row2Cells = component.getByTestId("browser-card-row-card-mito-1").locator("td");
    const cellCount = await row1Cells.count();
    expect(cellCount).toBeGreaterThanOrEqual(6);
    for (let col = 0; col < 5; col += 1) {
      const box1 = await row1Cells.nth(col).boundingBox();
      const box2 = await row2Cells.nth(col).boundingBox();
      expect(box1).not.toBeNull();
      expect(box2).not.toBeNull();
      expect(Math.abs(Math.round((box1?.x ?? 0) - (box2?.x ?? 0)))).toBeLessThanOrEqual(1);
    }

    // Select Mitochondria Card row -> opens right-hand Inspector with Edit Note + opaque-iframe Live Preview
    await component.getByTestId("browser-card-row-card-mito-1").locator("td").nth(1).click();
    const inspector = component.getByTestId("browser-inspector");
    await expect(inspector).toBeVisible();
    await expect(inspector.getByTestId("browser-inspector-note-panel")).toBeVisible();

    const previewSection = inspector.getByRole("region", { name: "Live Card preview" });
    await expect(previewSection).toBeVisible();
    await previewSection.getByRole("button", { name: "Back", exact: true }).click();

    const frame = previewSection.frameLocator("iframe");
    await expect(frame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(frame.locator("#qa")).toContainText("Mitochondria");
    await expect(frame.locator("#qa")).toContainText("Powerhouse generating ATP");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("collection-browser-3pane-light.png");

    // Switch to Dark theme and verify host + opaque-iframe .nightMode sync
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("collection-browser-3pane-dark.png");
  });

  test("renders Browser Inspector Scheduling & Reviews panel alongside 3-pane table in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/collection-browser-visual/CollectionBrowserVisual");

    await component.getByTestId("browser-card-row-card-mito-1").locator("td").nth(1).click();
    await component.getByTestId("browser-inspector-tab-scheduling").click();

    const schedPanel = component.getByTestId("browser-inspector-scheduling-panel");
    await expect(schedPanel).toBeVisible();
    await expect(schedPanel).toContainText("Rescheduled");
    await expect(schedPanel).toContainText("Cram");
    await expect(schedPanel).toContainText("Undone");
    await expect(schedPanel).toContainText("Manual");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("collection-browser-scheduling-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("collection-browser-scheduling-dark.png");
  });
});
