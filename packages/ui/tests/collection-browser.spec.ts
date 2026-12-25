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

  test("traps Tab/Shift+Tab inside the mobile Filter Sidebar dialog, dismisses on Escape, and restores trigger focus (#314)", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    const openTrigger = component.getByTestId("browser-open-sidebar-mobile");
    await openTrigger.click();
    const mobileSidebar = component.getByTestId("browser-filter-sidebar-mobile");
    await expect(mobileSidebar).toBeVisible();

    const closeBtn = mobileSidebar.getByRole("button", { name: "Close Filters" });
    const trashLink = mobileSidebar.getByTestId("browser-sidebar-trash-link");
    await expect(closeBtn).toBeFocused();

    await page.keyboard.press("Shift+Tab");
    await expect(trashLink).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(closeBtn).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(mobileSidebar).toHaveCount(0);
    await expect(openTrigger).toBeFocused();

    // Backdrop click also dismisses and restores trigger focus
    await openTrigger.click();
    await expect(mobileSidebar).toBeVisible();
    await page
      .getByRole("button", { name: "Close Filter Sidebar backdrop" })
      .click({ position: { x: 350, y: 400 } });
    await expect(mobileSidebar).toHaveCount(0);
    await expect(openTrigger).toBeFocused();
  });

  test("omits backdrop buttons from Tab order and retains backdrop blur across all 5 Browser bulk-action dialogs", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    const expectBackdropExcluded = async (dialogTestId: string) => {
      const dialog = page.getByTestId(dialogTestId);
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("tabindex", "-1");
      const backdrop = page.getByRole("button", { name: /^Close dialog( backdrop)?$/ });
      await expect(backdrop).toHaveAttribute("tabindex", "-1");
      await expect(backdrop).toHaveClass(/backdrop-blur-xs/);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    };

    // Cards-mode bulk-action dialogs
    await component.getByTestId("browser-select-row-card-chloro-1").check();

    await component.getByTestId("bulk-desktop-set-due-date").click();
    await expectBackdropExcluded("set-due-date-dialog");

    await component.getByTestId("bulk-desktop-reset").click();
    await expectBackdropExcluded("reset-cards-dialog");

    await component.getByTestId("bulk-desktop-trash").click();
    await expectBackdropExcluded("browser-trash-confirm-dialog");

    // Notes-mode bulk-action dialogs
    await component.getByTestId("browser-mode-notes").click();
    await component.getByTestId("browser-select-row-note-chloro").check();

    await component.getByTestId("bulk-desktop-find-replace").click();
    await expectBackdropExcluded("find-replace-dialog");

    await component.getByTestId("bulk-desktop-change-note-type").click();
    await expectBackdropExcluded("change-note-type-dialog");
  });

  test("closes the mobile Filter Sidebar on resize to desktop and preserves Tab and modal focus restoration (#314)", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    await component.getByTestId("browser-open-sidebar-mobile").click();
    const mobileSidebar = component.getByTestId("browser-filter-sidebar-mobile");
    await expect(mobileSidebar).toBeVisible();
    await expect(mobileSidebar.getByRole("button", { name: "Close Filters" })).toBeFocused();

    // Resize to desktop (>= 1024px) without closing first
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(mobileSidebar).toHaveCount(0);

    // Desktop Tab navigation moves focus normally across visible elements (not deadlocked)
    await page.keyboard.press("Tab");
    const firstFocused = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const rect = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        visible: rect.width > 0 && rect.height > 0,
        testId: el.getAttribute("data-testid"),
        label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
      };
    });
    expect(firstFocused?.visible).toBe(true);

    await page.keyboard.press("Tab");
    const secondFocused = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const rect = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        visible: rect.width > 0 && rect.height > 0,
        testId: el.getAttribute("data-testid"),
        label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
      };
    });
    expect(secondFocused?.visible).toBe(true);
    expect(secondFocused).not.toEqual(firstFocused);

    // Subsequent desktop modal restores focus to its trigger when dismissed
    await component.getByTestId("browser-select-row-card-chloro-1").check();
    const setDueDateBtn = component.getByTestId("bulk-desktop-set-due-date");
    await setDueDateBtn.click();
    const dueDialog = page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dueDialog).toHaveCount(0);
    await expect(setDueDateBtn).toBeFocused();

    // Resizing back to mobile and reopening the Filter Sidebar traps focus immediately
    await page.setViewportSize({ width: 390, height: 844 });
    await component.getByTestId("browser-open-sidebar-mobile").click();
    await expect(mobileSidebar).toBeVisible();
    await expect(mobileSidebar.getByRole("button", { name: "Close Filters" })).toBeFocused();
  });

  test("executes desktop Cards-mode & Notes-mode bulk actions including partial-Sibling warning, Change Note Type orphan confirmation, and Find & Replace live preview", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    // Select 1 of 2 Sibling Cards of Chloroplast -> verify Cards-mode bulk bar & Tags "Affects 1 Note"
    await component.getByTestId("browser-select-row-card-chloro-1").check();
    await expect(component.getByTestId("browser-desktop-bulk-bar")).toBeVisible();

    // Reversible immediate action: Suspend with toast feedback (no confirmation modal)
    await component.getByTestId("bulk-desktop-suspend").click();
    await expect(component.getByTestId("browser-toast")).toContainText("Applied suspend");

    // Tags panel shows "Affects 1 Note (Tags belong to Notes)"
    await component.getByTestId("bulk-desktop-tags").click();
    await expect(component.getByTestId("bulk-tags-affects-notes")).toContainText("Affects 1 Note");
    await component.getByTestId("bulk-add-tags-input").fill("exam-prep");
    await component.getByTestId("bulk-tags-apply").click();
    await expect(component.getByTestId("browser-toast")).toContainText("Updated Tags on 1 Note");

    // Set Due Date confirmation dialog with min-max! syntax
    await component.getByTestId("bulk-desktop-set-due-date").click();
    const dueDialog = page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();
    await dueDialog.getByTestId("set-due-date-input").fill("3-5!");
    await expect(dueDialog.getByTestId("set-due-date-align-interval")).toBeChecked();
    await dueDialog.getByTestId("set-due-date-confirm").click();
    await expect(dueDialog).toHaveCount(0);
    await expect(component.getByTestId("browser-toast")).toContainText("Updated due dates");

    // Reset / Forget confirmation dialog
    await component.getByTestId("bulk-desktop-reset").click();
    const resetDialog = page.getByTestId("reset-cards-dialog");
    await expect(resetDialog).toBeVisible();
    await resetDialog.getByTestId("reset-cards-zero-counts").check();
    await resetDialog.getByTestId("reset-cards-confirm").click();
    await expect(resetDialog).toHaveCount(0);
    await expect(component.getByTestId("browser-toast")).toContainText("Reset 1 Card");

    // Move Notes to Trash with ONLY 1 of 2 Siblings selected -> shows partial-Sibling warning!
    await component.getByTestId("bulk-desktop-trash").click();
    const trashDialog = page.getByTestId("browser-trash-confirm-dialog");
    await expect(trashDialog).toBeVisible();
    await expect(trashDialog.getByTestId("browser-partial-sibling-warning")).toContainText(
      "1 unselected Sibling Card",
    );
    await trashDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(trashDialog).toHaveCount(0);

    // Switch to Notes mode -> test Change Note Type (Basic Reversed -> Basic orphans 1 Card) & Find & Replace
    await component.getByTestId("browser-mode-notes").click();
    await component.getByTestId("browser-select-row-note-chloro").check();

    // Find & Replace with live match preview
    await component.getByTestId("bulk-desktop-find-replace").click();
    const frDialog = page.getByTestId("find-replace-dialog");
    await expect(frDialog).toBeVisible();
    await frDialog.getByTestId("find-replace-find-input").fill("Chloroplast");
    await frDialog.getByTestId("find-replace-replace-input").fill("Plastid");
    await expect(frDialog.getByTestId("find-replace-match-summary")).toContainText("1 match");
    await expect(frDialog.getByTestId("find-replace-preview-row")).toContainText("Plastid");
    await frDialog.getByTestId("find-replace-submit").click();
    await expect(frDialog).toHaveCount(0);
    await expect(component.getByTestId("browser-note-row-note-chloro")).toContainText("Plastid");

    // Change Note Type: Basic (and reversed card) -> Basic shows 1 Orphaned Card & requires checkbox confirmation
    await component.getByTestId("bulk-desktop-change-note-type").click();
    const ntDialog = page.getByTestId("change-note-type-dialog");
    await expect(ntDialog).toBeVisible();
    await expect(ntDialog.getByTestId("change-note-type-orphan-warning")).toBeVisible();
    await expect(ntDialog.getByTestId("change-note-type-orphan-count")).toHaveText("1");
    await expect(ntDialog.getByTestId("change-note-type-submit")).toBeDisabled();
    await ntDialog.getByTestId("change-note-type-confirm-orphans").check();
    await expect(ntDialog.getByTestId("change-note-type-submit")).toBeEnabled();
    await ntDialog.getByTestId("change-note-type-submit").click();
    await expect(ntDialog).toHaveCount(0);
    await expect(component.getByTestId("browser-toast")).toContainText("Changed Note Type");
  });

  test("supports explicit multi-select mode with sticky bottom bulk-action bar on mobile viewports", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    // Multi-select bar hidden initially; tap "Select" enters explicit multi-select mode
    await expect(component.getByTestId("browser-mobile-bulk-bar")).toHaveCount(0);
    await component.getByTestId("browser-mobile-multiselect-toggle").click();
    await expect(component.getByTestId("browser-mobile-bulk-bar")).toBeVisible();

    // Tapping a row in mobile multi-select mode selects it instead of opening Inspector
    await component.getByTestId("browser-card-row-card-mito-1").click();
    await expect(component.getByTestId("browser-mobile-selected-summary")).toHaveText(
      "1 Card selected",
    );
    await expect(component.getByTestId("browser-inspector")).not.toBeVisible();

    // Execute immediate Bury action from sticky bottom bar
    await component.getByTestId("bulk-mobile-bury").click();
    await expect(component.getByTestId("browser-toast")).toContainText("Applied bury");

    // Exit multi-select mode via Done
    await component.getByTestId("browser-mobile-select-done").click();
    await expect(component.getByTestId("browser-mobile-bulk-bar")).toHaveCount(0);
  });
});
