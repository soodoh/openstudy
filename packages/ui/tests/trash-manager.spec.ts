import { expect, test } from "@playwright/test";

test.describe("TrashManager & CleanupSettingsCard browser stories", () => {
  test("filters by All | Notes | Decks | Orphaned Cards, displays Purges in Nd countdowns, prompts for Home Deck fallback, and triggers Edit Note to restore & permanent purge", async ({
    mount,
  }) => {
    const component = await mount("components/trash-manager/InteractiveTrash");

    // Verify all 3 initial items and countdowns are visible in All tab
    await expect(component.getByTestId("trash-item-deck-deck-old-fr")).toBeVisible();
    await expect(component.getByTestId("trash-item-note-note-trashed-deck")).toBeVisible();
    await expect(component.getByTestId("trash-item-orphaned_card-card-orphan-1")).toBeVisible();
    await expect(component.getByTestId("trash-countdown-desktop-deck-old-fr")).toHaveText(
      "Purges in 27d",
    );
    await expect(component.getByTestId("trash-countdown-desktop-card-orphan-1")).toHaveText(
      "Purges in 29d",
    );

    // Filter to Orphaned Cards -> only orphaned card visible with "Edit Note to restore"
    await component.getByTestId("trash-tab-orphaned_cards").click();
    await expect(component.getByTestId("trash-item-orphaned_card-card-orphan-1")).toBeVisible();
    await expect(component.getByTestId("trash-item-deck-deck-old-fr")).toHaveCount(0);
    await component.getByRole("button", { name: "Edit Note to restore" }).click();
    await expect(component.getByTestId("trash-last-action")).toHaveText(
      "edit-orphan:note-cloze-9:card-orphan-1",
    );

    // Filter to Notes -> restore note whose original Deck is trashed -> Home Deck picker opens
    await component.getByTestId("trash-tab-notes").click();
    const noteRow = component.getByTestId("trash-item-note-note-trashed-deck");
    await expect(noteRow).toBeVisible();
    await noteRow.getByRole("button", { name: "Restore" }).click();

    const pickerDialog = component.getByRole("dialog", { name: "Choose Target Home Deck" });
    await expect(pickerDialog).toBeVisible();
    await pickerDialog.getByLabel("Target Home Deck").selectOption("deck-science");
    await pickerDialog.getByRole("button", { name: "Restore to Deck" }).click();
    await expect(component.getByTestId("trash-last-action")).toHaveText(
      "restore:note-trashed-deck -> deck-science",
    );

    // Filter to Decks -> permanent purge confirmation dialog
    await component.getByTestId("trash-tab-decks").click();
    const deckRow = component.getByTestId("trash-item-deck-deck-old-fr");
    await deckRow.getByRole("button", { name: "Delete permanently" }).click();

    const purgeDialog = component.getByRole("dialog", { name: "Delete Permanently" });
    await expect(purgeDialog).toBeVisible();
    await expect(purgeDialog).toContainText("Historical Reviews and Attempts remain permanently");
    await purgeDialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect(component.getByTestId("trash-last-action")).toHaveText("purge:deck-old-fr");
  });

  test("validates and saves configurable Trash retention and unused Media Asset cleanup settings", async ({
    mount,
  }) => {
    const component = await mount("components/trash-manager/InteractiveCleanupSettings");

    await expect(component.getByLabel(/Trash auto-purge retention/i)).toHaveValue("30");
    await expect(component.getByLabel(/Unused Media Asset upload grace window/i)).toHaveValue("24");
    await expect(component.getByLabel(/Enable daily unused Media Asset cleanup/i)).toBeChecked();
    await expect(component.getByLabel(/Daily unused Media Asset cleanup hour/i)).toHaveValue("0");

    await component.getByLabel(/Trash auto-purge retention/i).fill("14");
    await component.getByLabel(/Unused Media Asset upload grace window/i).fill("48");
    await component.getByLabel(/Daily unused Media Asset cleanup hour/i).selectOption("3");
    await component.getByRole("button", { name: "Save cleanup settings" }).click();

    await expect(component.getByTestId("cleanup-settings-status")).toHaveText(
      "Saved cleanup settings.",
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"trashRetentionDays":14',
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"unusedMediaCleanupHour":3',
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"unusedMediaGraceHours":48',
    );
  });

  test("preserves unsaved Cleanup settings when parent re-renders with a new object holding the same values (#348)", async ({
    mount,
  }) => {
    const component = await mount("components/trash-manager/InteractiveStaleCleanupSettings");

    await component.getByLabel(/Trash auto-purge retention/i).fill("14");
    await component.getByLabel(/Unused Media Asset upload grace window/i).fill("48");
    await component.getByLabel(/Daily unused Media Asset cleanup hour/i).selectOption("3");
    await component.getByRole("button", { name: "Save cleanup settings" }).click();

    await expect(component.getByTestId("cleanup-settings-error")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );
    await expect(component.getByLabel(/Trash auto-purge retention/i)).toHaveValue("14");
    await expect(component.getByLabel(/Unused Media Asset upload grace window/i)).toHaveValue("48");
    await expect(component.getByLabel(/Daily unused Media Asset cleanup hour/i)).toHaveValue("3");

    await component.getByRole("button", { name: "Save cleanup settings" }).click();
    await expect(component.getByTestId("cleanup-settings-status")).toHaveText(
      "Saved cleanup settings.",
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"trashRetentionDays":14',
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"unusedMediaCleanupHour":3',
    );
    await expect(component.getByTestId("saved-cleanup-prefs")).toContainText(
      '"unusedMediaGraceHours":48',
    );
  });
});
