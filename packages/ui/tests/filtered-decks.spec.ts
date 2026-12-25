import { expect, test } from "@playwright/test";

test.describe("Filtered Decks, Builder Dialog, Custom Study & Cram Active Review (#56)", () => {
  test("creates a 2-filter Cram Filtered Deck with inline diagnostics & live preview, then empties, rebuilds, and deletes", async ({
    mount,
  }) => {
    const component = await mount("components/filtered-decks/FilteredDecksLifecycleStory");

    await expect(component.getByTestId("filtered-decks-section")).toBeVisible();
    await expect(component.getByTestId("filtered-deck-mode-badge-fd-1")).toHaveText("Reschedule");

    // Empty and Rebuild inline actions
    await component.getByTestId("filtered-deck-empty-fd-1").click();
    await expect(component.getByTestId("filtered-deck-remaining-fd-1")).toHaveText("0 Cards");
    await expect(component.getByTestId("filtered-deck-study-fd-1")).toBeDisabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-1")).toBeDisabled();
    await component.getByTestId("filtered-deck-rebuild-fd-1").click();
    await expect(component.getByTestId("filtered-deck-remaining-fd-1")).toHaveText("7 Cards");
    await expect(component.getByTestId("filtered-deck-held-fd-1")).toHaveCount(0);
    await expect(component.getByTestId("filtered-deck-study-fd-1")).toBeEnabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-1")).toBeEnabled();

    // Open New Filtered Deck builder
    await component.getByTestId("new-filtered-deck-button").click();
    const dialog = component.getByTestId("filtered-deck-builder-dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByTestId("filtered-deck-name-input").fill("Bio Cram Two-Filter");
    // Invalid token triggers inline diagnostic and disables submit
    await dialog.getByTestId("filtered-deck-filter-0-search").fill("flag:1");
    await expect(dialog.getByTestId("filtered-deck-filter-0-diagnostics")).toContainText("flag:1");
    await expect(dialog.getByTestId("filtered-deck-submit")).toBeDisabled();

    // Fix filter 1, add filter 2, verify live preview total updates
    await dialog.getByTestId("filtered-deck-filter-0-search").fill("deck:Science::Biology is:due");
    await dialog.getByTestId("filtered-deck-toggle-filter-2").click();
    await dialog.getByTestId("filtered-deck-filter-1-search").fill("tag:exam");
    await expect(dialog.getByTestId("filtered-deck-preview-total")).toContainText("13 Cards");

    // Switch to Cram mode and customize repeat delays
    await dialog.getByTestId("filtered-deck-mode-cram").click();
    await expect(dialog.getByTestId("filtered-deck-cram-delays")).toBeVisible();
    await dialog.getByTestId("filtered-deck-cram-again").fill("2");
    await dialog.getByTestId("filtered-deck-submit").click();

    await expect(dialog).toHaveCount(0);
    await expect(component.getByTestId("story-last-action")).toHaveText("create:fd-2:cram:2");
    await expect(component.getByTestId("filtered-deck-mode-badge-fd-2")).toHaveText("Cram");

    // Delete with confirmation
    await component.getByTestId("filtered-deck-delete-fd-2").click();
    await component.getByTestId("confirm-delete-filtered-deck-button").click();
    await expect(component.getByTestId("filtered-deck-row-fd-2")).toHaveCount(0);
  });

  test("Custom Study dialog supports increasing today's limits and rebuilding/creating Filtered Decks for presets 2-5", async ({
    mount,
  }) => {
    const component = await mount("components/filtered-decks/CustomStudyPresetsStory");

    // Preset 1: Increase today's limits
    await component.getByTestId("custom-study-extra-new").fill("15");
    await component.getByTestId("custom-study-extra-reviews").fill("30");
    await component.getByTestId("custom-study-submit").click();
    await expect(component.getByTestId("custom-study-story-result")).toHaveText(
      "limits:d-bio:35:130",
    );

    // Re-open and test Preset 3 (Review ahead) -> detects matching existing Filtered Deck to rebuild
    await component.getByRole("button", { name: "Open Custom Study" }).click();
    await component.getByTestId("custom-study-preset-review_ahead").click();
    await component.getByTestId("custom-study-days").fill("3");
    await expect(component.getByTestId("custom-study-preview-count")).toContainText("9 Cards");
    await component.getByTestId("custom-study-submit").click();
    await expect(component.getByTestId("custom-study-story-result")).toHaveText(
      "fd:fd-existing:reschedule:deck:Science::Biology prop:due<=3",
    );

    // Re-open and test Preset 5 (Study by state or Tag) creating a new Filtered Deck
    await component.getByRole("button", { name: "Open Custom Study" }).click();
    await component.getByTestId("custom-study-preset-study_by_state_or_tag").click();
    await component.getByTestId("custom-study-tag-include-exam").click();
    await component.getByTestId("custom-study-tag-exclude-leech").click();
    await component.getByTestId("custom-study-target-filtered-deck").selectOption("__new__");
    await component.getByTestId("custom-study-submit").click();
    await expect(component.getByTestId("custom-study-story-result")).toHaveText(
      "fd:new:reschedule:deck:Science::Biology is:due tag:exam -tag:leech",
    );
  });

  test("Active Review renders Filtered · Cram pill and Easy -> Exit rating button", async ({
    mount,
  }) => {
    const component = await mount("components/filtered-decks/FilteredCramActiveReviewStory");

    await expect(component.getByTestId("study-filtered-mode-pill")).toHaveText("Filtered · Cram");
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(component.getByTestId("rate-interval-1")).toHaveText("2m");
    await expect(component.getByTestId("rate-interval-2")).toHaveText("6m");
    await expect(component.getByTestId("rate-interval-3")).toHaveText("12m");
    await expect(component.getByTestId("rate-interval-4")).toHaveText("Exit");
  });

  test("keeps Empty enabled, disables Study, distinguishes held Cards, and reports 1 pulled Card on Delete when only buried or suspended Cards remain (#324)", async ({
    mount,
  }) => {
    const component = await mount("components/filtered-decks/HeldFilteredDeckStory");

    // Buried/suspended-only row
    await expect(component.getByTestId("filtered-deck-remaining-fd-held")).toHaveText("1 Card");
    await expect(component.getByTestId("filtered-deck-held-fd-held")).toHaveText(
      "0 eligible · 1 buried or suspended",
    );
    await expect(component.getByTestId("filtered-deck-study-fd-held")).toBeDisabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-held")).toBeEnabled();

    await component.getByTestId("filtered-deck-delete-fd-held").click();
    const confirmDialog = component.getByTestId("delete-filtered-deck-confirm");
    await expect(confirmDialog).toContainText(
      "All 1 pulled Card will return losslessly to its Home Deck with scheduling intact.",
    );
    await confirmDialog.getByRole("button", { name: "Cancel" }).click();

    // Waiting intraday learning row remains eligible (Study enabled, no held indicator)
    await expect(component.getByTestId("filtered-deck-remaining-fd-waiting")).toHaveText("1 Card");
    await expect(component.getByTestId("filtered-deck-held-fd-waiting")).toHaveCount(0);
    await expect(component.getByTestId("filtered-deck-study-fd-waiting")).toBeEnabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-waiting")).toBeEnabled();

    // Mixed ready + waiting + held row
    await expect(component.getByTestId("filtered-deck-remaining-fd-mixed")).toHaveText("3 Cards");
    await expect(component.getByTestId("filtered-deck-held-fd-mixed")).toHaveText(
      "2 eligible · 1 buried or suspended",
    );
    await expect(component.getByTestId("filtered-deck-study-fd-mixed")).toBeEnabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-mixed")).toBeEnabled();

    // Empty clears pulled count, held indicator, and button enablement
    await component.getByTestId("filtered-deck-empty-fd-held").click();
    await expect(component.getByTestId("filtered-deck-remaining-fd-held")).toHaveText("0 Cards");
    await expect(component.getByTestId("filtered-deck-held-fd-held")).toHaveCount(0);
    await expect(component.getByTestId("filtered-deck-study-fd-held")).toBeDisabled();
    await expect(component.getByTestId("filtered-deck-empty-fd-held")).toBeDisabled();
  });

  test("traps Tab/Shift+Tab inside the Delete Filtered Deck dialog, dismisses on Escape, and restores trigger focus (#314)", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/filtered-decks/HeldFilteredDeckStory");

    const deleteTrigger = component.getByTestId("filtered-deck-delete-fd-held");
    await deleteTrigger.click();
    const confirmDialog = component.getByTestId("delete-filtered-deck-confirm");
    await expect(confirmDialog).toBeVisible();

    const cancelButton = confirmDialog.getByRole("button", { name: "Cancel" });
    const confirmButton = confirmDialog.getByTestId("confirm-delete-filtered-deck-button");
    await expect(cancelButton).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(confirmButton).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cancelButton).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(confirmButton).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(confirmDialog).toHaveCount(0);
    await expect(deleteTrigger).toBeFocused();

    // Backdrop button is separated from the dialog panel and dismisses on click
    await deleteTrigger.click();
    await expect(confirmDialog).toBeVisible();
    const deleteBackdrop = component.getByRole("button", {
      name: "Close delete Filtered Deck backdrop",
    });
    await expect(confirmDialog.locator(":scope > button")).toHaveCount(0);
    await expect(deleteBackdrop).toHaveAttribute("tabindex", "-1");
    await deleteBackdrop.click({ position: { x: 8, y: 8 } });
    await expect(confirmDialog).toHaveCount(0);
    await expect(deleteTrigger).toBeFocused();
  });

  test("separates Custom Study and Filtered Deck Builder dialog panels from guarded backdrop buttons (#351)", async ({
    mount,
  }) => {
    const assertSeparatedBackdropDismisses = async (
      root: Awaited<ReturnType<typeof mount>>,
      dialogTestId: string,
      backdropLabel: string,
    ) => {
      const dialog = root.getByTestId(dialogTestId);
      await expect(dialog).toBeVisible();
      const backdrop = root.getByRole("button", { name: backdropLabel });
      await expect(dialog.locator(":scope > button")).toHaveCount(0);
      await expect(backdrop).toHaveAttribute("tabindex", "-1");
      await backdrop.click({ position: { x: 8, y: 8 } });
      await expect(dialog).toHaveCount(0);
    };

    const lifecycle = await mount("components/filtered-decks/FilteredDecksLifecycleStory");
    const newBuilderTrigger = lifecycle.getByTestId("new-filtered-deck-button");
    await newBuilderTrigger.click();
    await assertSeparatedBackdropDismisses(
      lifecycle,
      "filtered-deck-builder-dialog",
      "Close Filtered Deck Builder backdrop",
    );
    await expect(newBuilderTrigger).toBeFocused();

    const customStudy = await mount("components/filtered-decks/CustomStudyPresetsStory");
    await assertSeparatedBackdropDismisses(
      customStudy,
      "custom-study-dialog",
      "Close Custom Study backdrop",
    );
  });
});
