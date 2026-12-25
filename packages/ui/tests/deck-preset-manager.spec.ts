import { expect, test } from "@playwright/test";

test.describe("DeckPresetManager, DeckOverridesDialog & StudyDaySettingsCard", () => {
  test("creates, clones, edits scheduling controls & Easy Days, blocks Default delete, previews reassignment on non-default delete, and runs opt-in Reschedule cards", async ({
    mount,
  }) => {
    const component = await mount("components/deck-preset-manager/InteractivePresetManager");

    // 1. Default preset Delete button is disabled
    const deleteBtn = component.getByRole("button", { name: "Delete" });
    await expect(deleteBtn).toBeDisabled();

    // 2. Create a new preset
    await component.getByRole("button", { name: "New Preset" }).click();
    const createDialog = component.getByRole("dialog", { name: "Create Deck Preset" });
    await createDialog.getByLabel("Preset name").fill("Language Sprint");
    await createDialog.getByRole("button", { name: "Create Preset" }).click();
    await expect(component.getByTestId("deck-presets-status")).toContainText("Language Sprint");

    // 3. Edit review sort order (descending_intervals), desired retention, and Easy Days (Sunday = Minimum 0%, Saturday = Custom 25%)
    await component.getByLabel("Desired retention (0.70–0.99)").fill("0.93");
    await component.getByLabel("Review sort order").selectOption("descending_intervals");
    await component.getByLabel("Sunday Easy Day load").selectOption("minimum");
    await component.getByLabel("Saturday Easy Day load").selectOption("custom");
    await component.getByLabel("Saturday custom percentage").fill("25");

    await component.getByRole("button", { name: "Save Preset" }).click();
    await expect(component.getByTestId("deck-presets-status")).toContainText(
      "Existing Cards were not automatically rescheduled",
    );

    // 4. Opt-in Reschedule cards opens preview dialog, toggles mode, and applies
    await component.getByRole("button", { name: "Reschedule cards..." }).click();
    const reschedDialog = component.getByRole("dialog", { name: /Reschedule Cards/i });
    await expect(reschedDialog.getByTestId("reschedule-affected-count")).toHaveText("3");

    await reschedDialog.getByLabel(/Replay Review history/i).check();
    await expect(reschedDialog.getByTestId("reschedule-affected-count")).toHaveText("5");

    await reschedDialog.getByRole("button", { name: "Reschedule 5 Cards" }).click();
    await expect(component.getByTestId("story-last-reschedule")).toContainText("replay_history:5");

    // 5. Clone the preset
    await component.getByRole("button", { name: "Clone" }).click();
    await expect(component.getByTestId("deck-presets-status")).toContainText(
      "Language Sprint (Copy)",
    );

    // 6. Select Exam Intensive (assigned to 2 Decks) and verify delete dialog shows exact reassignment count
    await component.getByTestId("preset-item-preset-intensive").click();
    await component.getByRole("button", { name: "Delete" }).click();
    const delDialog = component.getByRole("dialog", { name: "Delete Deck Preset" });
    await expect(delDialog.getByTestId("delete-preset-reassignment-notice")).toContainText(
      "2 Decks will be reassigned to the Default Deck Preset",
    );
    await delDialog.getByRole("button", { name: "Delete Preset" }).click();
    await expect(component.getByTestId("preset-item-preset-intensive")).toHaveCount(0);
    await expect(component.getByTestId("preset-item-preset-default")).toContainText("3 Decks");
  });

  test("traps Tab/Shift+Tab inside Create and Delete Deck Preset dialogs, dismisses on Escape, and restores trigger focus (#314)", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/deck-preset-manager/InteractivePresetManager");

    // CreateDeckPresetDialog
    const newPresetTrigger = component.getByRole("button", { name: "New Preset" });
    await newPresetTrigger.click();
    const createDialog = component.getByRole("dialog", { name: "Create Deck Preset" });
    await expect(createDialog).toBeVisible();

    const closeBtn = createDialog.getByRole("button", { name: "Close dialog" });
    const nameInput = createDialog.getByLabel("Preset name");
    const createCancelBtn = createDialog.getByRole("button", { name: "Cancel" });
    const createSubmitBtn = createDialog.getByRole("button", { name: "Create Preset" });

    await expect(closeBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(nameInput).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(createCancelBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(createSubmitBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(closeBtn).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(createSubmitBtn).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(createDialog).toHaveCount(0);
    await expect(newPresetTrigger).toBeFocused();

    // Backdrop dismissal on CreateDeckPresetDialog
    await newPresetTrigger.click();
    await expect(createDialog).toBeVisible();
    await component
      .getByRole("button", { name: "Close create preset dialog backdrop" })
      .click({ position: { x: 8, y: 8 } });
    await expect(createDialog).toHaveCount(0);
    await expect(newPresetTrigger).toBeFocused();

    // DeleteDeckPresetDialog
    await component.getByTestId("preset-item-preset-intensive").click();
    const deleteTrigger = component.getByRole("button", { name: "Delete" });
    await deleteTrigger.click();
    const deleteDialog = component.getByRole("dialog", { name: "Delete Deck Preset" });
    await expect(deleteDialog).toBeVisible();

    const deleteCancelBtn = deleteDialog.getByRole("button", { name: "Cancel" });
    const deleteConfirmBtn = deleteDialog.getByRole("button", { name: "Delete Preset" });

    await expect(deleteCancelBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(deleteConfirmBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(deleteCancelBtn).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(deleteConfirmBtn).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(deleteDialog).toHaveCount(0);
    await expect(deleteTrigger).toBeFocused();

    // Backdrop dismissal on DeleteDeckPresetDialog
    await deleteTrigger.click();
    await expect(deleteDialog).toBeVisible();
    await component
      .getByRole("button", { name: "Close delete preset dialog backdrop" })
      .click({ position: { x: 8, y: 8 } });
    await expect(deleteDialog).toHaveCount(0);
    await expect(deleteTrigger).toBeFocused();
  });

  test("DeckOverridesDialog switches preset, applies preset to subdecks, and saves today-only & retention overrides", async ({
    mount,
  }) => {
    const component = await mount("components/deck-preset-manager/InteractiveDeckOverrides");
    const dialog = component.getByRole("dialog", { name: /Deck Preset & Overrides/i });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Deck Preset").selectOption("preset-intensive");
    await dialog.getByRole("button", { name: "Apply preset to subdecks" }).click();
    await expect(dialog.getByTestId("deck-overrides-status")).toContainText("2 subdecks");
    await expect(component.getByTestId("overrides-subtree-applied")).toHaveText("preset-intensive");

    await dialog.getByLabel("Override duration").selectOption("today");
    await dialog.getByLabel("New cards / day override").fill("50");
    await dialog.getByLabel("Reviews / day override").fill("300");
    await dialog.getByLabel(/Desired retention override/i).fill("0.95");
    await dialog.getByRole("button", { name: "Save Deck settings" }).click();

    await expect(component.getByTestId("overrides-saved-preset")).toHaveText("preset-intensive");
    await expect(component.getByTestId("overrides-saved-json")).toContainText(
      '"studyDay":"2026-06-15"',
    );
    await expect(component.getByTestId("overrides-saved-json")).toContainText(
      '"desiredRetention":0.95',
    );
  });

  test("StudyDaySettingsCard offers Automatic with zone in use, explains UTC browsers, validates fixed IANA timezone, and saves", async ({
    mount,
  }) => {
    const component = await mount("components/deck-preset-manager/InteractiveStudyDaySettings");

    // Starts on Automatic showing the zone in use and explaining browsers that always report UTC
    await expect(component.getByRole("radio", { name: /Automatic/i })).toBeChecked();
    await expect(component.getByText(/Zone in use: UTC/i)).toBeVisible();
    await expect(
      component.getByText(/browsers that always report UTC need a fixed time zone/i),
    ).toBeVisible();
    await expect(component.getByLabel("Timezone (IANA)")).toHaveCount(0);

    // Switch to Fixed time zone -> validates invalid zone and saves fixed zone + rollover hour
    await component.getByRole("radio", { name: /Fixed time zone/i }).check();
    await component.getByLabel("Timezone (IANA)").fill("Not/A_Zone");
    await component.getByRole("button", { name: "Save Study Day settings" }).click();
    await expect(component.getByTestId("study-day-settings-error")).toContainText(
      "Invalid IANA timezone",
    );

    await component.getByLabel("Timezone (IANA)").fill("Asia/Tokyo");
    await component.getByLabel("Next Study Day starts at").selectOption("5");
    await component.getByRole("button", { name: "Save Study Day settings" }).click();

    await expect(component.getByTestId("study-day-settings-status")).toContainText("Asia/Tokyo");
    await expect(component.getByTestId("study-day-saved-json")).toContainText(
      '"timezone":"Asia/Tokyo","timezoneAutomatic":false,"dayRolloverHour":5',
    );

    // Switch back to Automatic and save
    await component.getByRole("radio", { name: /Automatic/i }).check();
    await component.getByRole("button", { name: "Save Study Day settings" }).click();
    await expect(component.getByTestId("study-day-saved-json")).toContainText(
      '"timezoneAutomatic":true,"dayRolloverHour":5',
    );
  });

  test.describe("StudyDaySettingsCard monotonic Automatic previews", () => {
    // 2026-06-15 08:00 UTC -> Tokyo is 17:00 (2026-06-15), LA is 01:00 (2026-06-14 at 04:00 rollover, 2026-06-15 at 00:00 rollover)
    const PINNED_NOW = Date.parse("2026-06-15T08:00:00Z");

    test.use({ timezoneId: "America/Los_Angeles" });

    test("already Automatic on Asia/Tokyo shows waiting copy and preserves Asia/Tokyo on save", async ({
      mount,
    }) => {
      const component = await mount("components/deck-preset-manager/InteractiveStudyDaySettings", {
        initialPreferences: {
          timezone: "Asia/Tokyo",
          timezoneAutomatic: true,
          dayRolloverHour: 4,
        },
        now: PINNED_NOW,
      });

      await expect(component.getByRole("radio", { name: /Automatic/i })).toBeChecked();
      await expect(
        component.getByText(
          "Zone in use: Asia/Tokyo (waiting for America/Los_Angeles to catch up).",
        ),
      ).toBeVisible();

      await component.getByLabel("Next Study Day starts at").selectOption("6");
      await component.getByRole("button", { name: "Save Study Day settings" }).click();
      await expect(component.getByTestId("study-day-saved-json")).toHaveText(
        '{"timezone":"Asia/Tokyo","timezoneAutomatic":true,"dayRolloverHour":6}',
      );
    });

    test("Fixed Asia/Tokyo selecting Automatic previews waiting copy and keeps Asia/Tokyo on save", async ({
      mount,
    }) => {
      const component = await mount("components/deck-preset-manager/InteractiveStudyDaySettings", {
        initialPreferences: {
          timezone: "Asia/Tokyo",
          timezoneAutomatic: false,
          dayRolloverHour: 4,
        },
        now: PINNED_NOW,
      });

      await component.getByRole("radio", { name: /Automatic/i }).check();
      await expect(
        component.getByText(
          "Zone in use: Asia/Tokyo (will switch to America/Los_Angeles once its Study Day catches up).",
        ),
      ).toBeVisible();

      await component.getByRole("button", { name: "Save Study Day settings" }).click();
      await expect(component.getByTestId("study-day-saved-json")).toHaveText(
        '{"timezone":"Asia/Tokyo","timezoneAutomatic":true,"dayRolloverHour":4}',
      );
    });

    test("changing rollover hour to 00:00 switches preview live and applies caught-up zone on save", async ({
      mount,
    }) => {
      const component = await mount("components/deck-preset-manager/InteractiveStudyDaySettings", {
        initialPreferences: {
          timezone: "Asia/Tokyo",
          timezoneAutomatic: false,
          dayRolloverHour: 4,
        },
        now: PINNED_NOW,
      });

      await component.getByRole("radio", { name: /Automatic/i }).check();
      await expect(
        component.getByText(
          "Zone in use: Asia/Tokyo (will switch to America/Los_Angeles once its Study Day catches up).",
        ),
      ).toBeVisible();

      await component.getByLabel("Next Study Day starts at").selectOption("0");
      await expect(
        component.getByText("Will switch from Asia/Tokyo to America/Los_Angeles."),
      ).toBeVisible();

      await component.getByRole("button", { name: "Save Study Day settings" }).click();
      await expect(component.getByTestId("study-day-saved-json")).toHaveText(
        '{"timezone":"America/Los_Angeles","timezoneAutomatic":true,"dayRolloverHour":0}',
      );
    });

    test("keeps current zone with no waiting copy when browser reports an invalid zone", async ({
      mount,
      page,
    }) => {
      const initScript = await page.addInitScript(() => {
        const original = Intl.DateTimeFormat.prototype.resolvedOptions;
        Intl.DateTimeFormat.prototype.resolvedOptions = function () {
          return { ...original.call(this), timeZone: "Etc/Unknown" };
        };
      });

      try {
        const component = await mount(
          "components/deck-preset-manager/InteractiveStudyDaySettings",
          {
            initialPreferences: {
              timezone: "Asia/Tokyo",
              timezoneAutomatic: false,
              dayRolloverHour: 4,
            },
            now: PINNED_NOW,
          },
        );

        await component.getByRole("radio", { name: /Automatic/i }).check();
        await expect(
          component.getByText("Follows your device's time zone. Zone in use: Asia/Tokyo."),
        ).toBeVisible();
        await expect(component.getByText(/waiting for|will switch/i)).toHaveCount(0);

        await component.getByRole("button", { name: "Save Study Day settings" }).click();
        await expect(component.getByTestId("study-day-saved-json")).toHaveText(
          '{"timezone":"Asia/Tokyo","timezoneAutomatic":true,"dayRolloverHour":4}',
        );
        await expect(
          component.getByText("Follows your device's time zone. Zone in use: Asia/Tokyo."),
        ).toBeVisible();
        await expect(component.getByText(/waiting for|will switch/i)).toHaveCount(0);
      } finally {
        await initScript.dispose();
      }
    });
  });

  test("preserves unsaved form edits and shows stale-refresh errors inside the form and dialogs on unchanged preset refreshes (#348)", async ({
    mount,
  }) => {
    const component = await mount("components/deck-preset-manager/InteractiveStalePresetManager");

    // 1. Update fails once while parent supplies cloned preset objects with identical data.
    await component.getByLabel("Preset name").fill("Renamed Preset");
    await component.getByLabel("Desired retention (0.70–0.99)").fill("0.92");
    await component.getByRole("button", { name: "Save Preset" }).click();

    await expect(component.getByTestId("deck-presets-error")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );
    await expect(component.getByLabel("Preset name")).toHaveValue("Renamed Preset");
    await expect(component.getByLabel("Desired retention (0.70–0.99)")).toHaveValue("0.92");

    await component.getByRole("button", { name: "Save Preset" }).click();
    await expect(component.getByTestId("deck-presets-status")).toContainText(
      'Saved Deck Preset "Renamed Preset".',
    );

    // 2. Create dialog keeps name and renders error inside the open dialog on failure.
    await component.getByRole("button", { name: "New Preset" }).click();
    const createDialog = component.getByRole("dialog", { name: "Create Deck Preset" });
    await createDialog.getByLabel("Preset name").fill("Exam Sprint");
    await createDialog.getByRole("button", { name: "Create Preset" }).click();

    await expect(createDialog).toBeVisible();
    await expect(createDialog.getByRole("alert")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );
    await expect(component.getByTestId("deck-presets-error")).toHaveCount(0);
    await expect(createDialog.getByLabel("Preset name")).toHaveValue("Exam Sprint");

    await createDialog.getByRole("button", { name: "Create Preset" }).click();
    await expect(createDialog).toHaveCount(0);
    await expect(component.getByTestId("deck-presets-status")).toContainText(
      'Created Deck Preset "Exam Sprint".',
    );

    // 3. Delete dialog keeps open and renders error inside the dialog on failure.
    await component.getByRole("button", { name: "Delete" }).click();
    const deleteDialog = component.getByRole("dialog", { name: "Delete Deck Preset" });
    await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();

    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog.getByRole("alert")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );
    await expect(component.getByTestId("deck-presets-error")).toHaveCount(0);

    await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();
    await expect(deleteDialog).toHaveCount(0);
    await expect(component.getByTestId("deck-presets-status")).toContainText(
      'Deleted Deck Preset "Exam Sprint".',
    );
  });

  test("closes Delete and Reschedule dialogs with page-level error when refresh removes the targeted preset (#348)", async ({
    mount,
  }) => {
    // 1. Default is presets[0]: Delete dialog closes with error and does not reopen when selecting another non-default preset.
    const defaultFirst = await mount(
      "components/deck-preset-manager/InteractiveDeletedTargetPresetManager",
    );
    await defaultFirst.getByTestId("preset-item-preset-intensive").click();
    await defaultFirst.getByRole("button", { name: "Delete" }).click();
    const deleteDialog = defaultFirst.getByRole("dialog", { name: "Delete Deck Preset" });
    await expect(deleteDialog).toContainText("Exam Intensive");

    await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();
    await expect(deleteDialog).toHaveCount(0);
    await expect(defaultFirst.getByTestId("deck-presets-error")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );

    // Selecting another non-default preset must not resurrect a zombie Delete dialog.
    await defaultFirst.getByTestId("preset-item-preset-other").click();
    await expect(deleteDialog).toHaveCount(0);

    // 2. Non-default is presets[0]: Delete dialog closes instead of retargeting to presets[0].
    const nonDefaultFirst = await mount(
      "components/deck-preset-manager/InteractiveDeletedTargetNonDefaultFirst",
    );
    await nonDefaultFirst.getByTestId("preset-item-preset-intensive").click();
    await nonDefaultFirst.getByRole("button", { name: "Delete" }).click();
    const retargetDeleteDialog = nonDefaultFirst.getByRole("dialog", {
      name: "Delete Deck Preset",
    });
    await expect(retargetDeleteDialog).toContainText("Exam Intensive");

    await retargetDeleteDialog.getByRole("button", { name: "Delete Preset" }).click();
    await expect(retargetDeleteDialog).toHaveCount(0);
    await expect(nonDefaultFirst.getByTestId("deck-presets-error")).toContainText(
      "Your Collection changed elsewhere. Please try again.",
    );
  });

  test("closes Reschedule dialog without retargeting preview when refresh removes the targeted preset (#348)", async ({
    mount,
  }) => {
    for (const story of [
      "components/deck-preset-manager/InteractiveDeletedTargetPresetManager",
      "components/deck-preset-manager/InteractiveDeletedTargetSplitCommit",
    ]) {
      const component = await mount(story);
      await component.getByTestId("preset-item-preset-intensive").click();
      await component.getByRole("button", { name: "Reschedule cards" }).click();
      const reschedDialog = component.getByRole("dialog", {
        name: /Reschedule Cards — Exam Intensive/,
      });
      await expect(reschedDialog.getByTestId("reschedule-affected-count")).toHaveText("3");
      await expect(component.getByTestId("story-preview-log")).toHaveText("preset-intensive");

      await reschedDialog.getByRole("button", { name: "Reschedule 3 Cards" }).click();
      await expect(reschedDialog).toHaveCount(0);
      await expect(component.getByTestId("deck-presets-error")).toContainText(
        "Your Collection changed elsewhere. Please try again.",
      );
      await expect(component.getByTestId("story-preview-log")).toHaveText("preset-intensive");
    }
  });
});
