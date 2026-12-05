import { expect, test } from "@playwright/test";

test.describe("CollectionBrowser browser stories", () => {
  test("supports sidebar filtering, bidirectional Filter Chips, inline flag: diagnostics, Cards|Notes toggle preserving query while clearing selection, column customization, and 3-tab Inspector", async ({
    mount,
  }) => {
    const component = await mount("components/collection-browser/InteractiveBrowser");

    // 1. All 3 Cards visible initially
    await expect(component.getByTestId("browser-result-count")).toHaveText("3 Cards");
    await expect(component.getByTestId("browser-card-row-card-mito-1")).toBeVisible();
    await expect(component.getByTestId("browser-card-row-card-chloro-1")).toBeVisible();
    await expect(component.getByTestId("browser-card-row-card-chloro-2")).toBeVisible();

    // 2. Click Filter Sidebar Deck "Biology" -> updates raw query & adds Filter Chip
    await component.getByTestId("browser-sidebar-deck-deck-bio").click();
    await expect(component.getByTestId("browser-search-input")).toHaveValue(
      "deck:Science::Biology",
    );
    await expect(component.getByTestId("browser-filter-chip-deck:Science::Biology")).toBeVisible();
    await expect(component.getByTestId("browser-result-count")).toHaveText("1 Card of 3");

    // 3. Remove Filter Chip -> clears raw query and restores all 3 Cards
    await component.getByTestId("browser-filter-chip-remove-deck:Science::Biology").click();
    await expect(component.getByTestId("browser-search-input")).toHaveValue("");
    await expect(component.getByTestId("browser-result-count")).toHaveText("3 Cards");

    // 4. Reject flag: with inline syntax diagnostic without silently stripping
    await component.getByTestId("browser-search-input").fill("deck:Science flag:1");
    await expect(component.getByTestId("browser-search-diagnostics")).toBeVisible();
    await expect(component.getByTestId("browser-search-diagnostics")).toContainText("flag:1");
    await expect(component.getByTestId("browser-search-input")).toHaveValue("deck:Science flag:1");

    // 5. Select a row, switch Cards -> Notes: query & chips preserved, row selection cleared!
    await component.getByTestId("browser-search-input").fill("deck:Science");
    await expect(component.getByTestId("browser-result-count")).toHaveText("3 Cards");
    await component.getByTestId("browser-select-row-card-mito-1").check();
    await expect(component.getByTestId("browser-selected-count")).toHaveText("1 selected");

    await component.getByTestId("browser-mode-notes").click();
    await expect(component.getByTestId("browser-search-input")).toHaveValue("deck:Science");
    await expect(component.getByTestId("browser-filter-chip-deck:Science")).toBeVisible();
    await expect(component.getByTestId("browser-selected-count")).toHaveCount(0);
    await expect(component.getByTestId("browser-result-count")).toHaveText("2 Notes");

    // Switch back to Cards and toggle optional Difficulty column + sort
    await component.getByTestId("browser-mode-cards").click();
    await component.getByTestId("browser-columns-button").click();
    await component.getByTestId("browser-column-toggle-difficulty").check();
    await expect(component.getByTestId("browser-story-last-pref")).toContainText('"difficulty"');
    await component.getByTestId("browser-sort-difficulty").click();
    await expect(component.getByTestId("browser-story-last-pref")).toContainText(
      '"cardsSortBy":"difficulty"',
    );

    // 6. Click Mitochondria row -> opens Inspector with Note, Cards, and Scheduling & Reviews (with Rescheduled/Cram/Manual/Undone badges)
    await component.getByTestId("browser-card-row-card-mito-1").click();
    await expect(component.getByTestId("browser-inspector-note-panel")).toBeVisible();

    await component.getByTestId("browser-inspector-tab-cards").click();
    await expect(component.getByTestId("browser-inspector-cards-panel")).toBeVisible();
    await expect(component.getByTestId("browser-inspector-card-item-card-mito-1")).toBeVisible();

    await component.getByTestId("browser-inspector-tab-scheduling").click();
    const schedPanel = component.getByTestId("browser-inspector-scheduling-panel");
    await expect(schedPanel).toBeVisible();
    await expect(schedPanel).toContainText("Rescheduled");
    await expect(schedPanel).toContainText("Cram");
    await expect(schedPanel).toContainText("Undone");
    await expect(schedPanel).toContainText("Manual");

    // 7. Toggle Inspector layout to Bottom
    await component.getByTestId("browser-inspector-layout-bottom").click();
    await expect(component.getByTestId("browser-inspector")).toHaveAttribute(
      "data-position",
      "bottom",
    );
  });

  test("virtualizes 400 rows in the DOM and smoothly scrolls to the bottom row", async ({
    mount,
  }) => {
    const component = await mount("components/collection-browser/VirtualizedLargeBrowser");

    await expect(component.getByTestId("browser-result-count")).toHaveText("400 Cards");
    await expect(component.getByTestId("browser-card-row-vcard-1")).toBeVisible();

    // Verify DOM virtualization: far fewer than 400 rows rendered
    const renderedRows = await component.locator('[data-testid^="browser-card-row-"]').count();
    expect(renderedRows).toBeGreaterThan(5);
    expect(renderedRows).toBeLessThan(60);

    // Scroll to the bottom -> last row becomes visible
    const scrollContainer = component.getByTestId("browser-results-scroll-container");
    await scrollContainer.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(component.getByTestId("browser-card-row-vcard-400")).toBeVisible();
  });

  test("opens Filter Sidebar drawer and full-screen Inspector sheet on mobile viewports", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    // Open mobile Filters sidebar and filter by Leech state
    await component.getByTestId("browser-open-sidebar-mobile").click();
    const mobileSidebar = component.getByTestId("browser-filter-sidebar-mobile");
    await expect(mobileSidebar).toBeVisible();
    await mobileSidebar.getByTestId("browser-sidebar-state-leech").click();
    await mobileSidebar.getByRole("button", { name: "Close Filters" }).click();

    await expect(component.getByTestId("browser-result-count")).toHaveText("1 Card of 3");

    // Tap Card row -> opens full-screen Inspector sheet
    await component.getByTestId("browser-card-row-card-mito-1").click();
    const inspector = component.getByTestId("browser-inspector");
    await expect(inspector).toBeVisible();
    await expect(inspector).toHaveAttribute("data-mobile-open", "true");
    await expect(component.getByTestId("browser-inspector-note-panel")).toBeVisible();

    // Close Inspector returns to list
    await component.getByTestId("browser-inspector-close").click();
    await expect(component.getByTestId("browser-card-row-card-mito-1")).toBeVisible();
  });
});
