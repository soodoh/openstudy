import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Deck Presets, Per-Deck Overrides, Easy Days, Bulk Reschedule & Study Day Rollover E2E (#52)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("manages Deck Presets, per-Deck overrides & apply-to-subdecks, opt-in bulk reschedule, and Study Day rollover end-to-end", async ({
    browser,
  }) => {
    const password = "e2e-deck-presets-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "presets@openstudy.test",
        "--name",
        "Preset Learner",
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
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    try {
      // 1. Sign in
      await page.goto(`${server.origin}/sign-in`);
      await page.getByLabel("Email").fill("presets@openstudy.test");
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${server.origin}/app`);
      await pinSafeStudyDayRollover(context.request, server.origin);

      // 2. Navigate to Deck Presets route, verify Default delete is disabled, create & edit a custom preset
      await page.goto(`${server.origin}/app/deck-presets`);
      await expect(page.getByRole("heading", { name: "Deck Presets", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Delete" })).toBeDisabled();

      await page.getByRole("button", { name: "New Preset" }).click();
      const createPresetDialog = page.getByRole("dialog", { name: "Create Deck Preset" });
      await createPresetDialog.getByLabel("Preset name").fill("Exam Sprint");
      await createPresetDialog.getByRole("button", { name: "Create Preset" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText("Exam Sprint");

      await page.getByLabel("Desired retention (0.70–0.99)").fill("0.94");
      await page.getByLabel("Review sort order").selectOption("ascending_intervals");
      await page.getByLabel("Sunday Easy Day load").selectOption("minimum");
      await page.getByLabel("Saturday Easy Day load").selectOption("reduced");
      await page.getByRole("button", { name: "Save Preset" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText(
        "Existing Cards were not automatically rescheduled",
      );

      // Clone the preset
      await page.getByRole("button", { name: "Clone" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText("Exam Sprint (Copy)");

      // Reload and verify presets persisted
      await page.reload();
      await expect(page.getByRole("button", { name: /Exam Sprint \(Copy\)/i })).toBeVisible();

      // 3. Go to Decks home: create parent "Medicine" + subdeck "Neurology", configure Preset & overrides + Apply to subdecks
      await page.goto(`${server.origin}/app`);
      await page.getByRole("button", { name: "New Deck" }).click();
      let dialog = page.getByRole("dialog", { name: "Create Deck" });
      await dialog.getByLabel("Deck name").fill("Medicine");
      await dialog.getByRole("button", { name: "Create Deck" }).click();
      await expect(page.getByRole("button", { name: /Study Medicine/i })).toBeVisible();

      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await page.getByRole("menuitem", { name: "Create subdeck" }).click();
      dialog = page.getByRole("dialog", { name: "Create Subdeck" });
      await dialog.getByLabel("Deck name").fill("Neurology");
      await dialog.getByRole("button", { name: "Create Deck" }).click();
      await expect(page.getByRole("button", { name: /Study Neurology/i })).toBeVisible();

      // Open Preset & overrides on Medicine, switch to Exam Sprint, apply to subdecks, and set today-only + retention override
      await page.getByRole("button", { name: "Actions for Medicine" }).click();
      await page.getByRole("menuitem", { name: "Preset & overrides" }).click();
      const overridesDialog = page.getByRole("dialog", { name: /Deck Preset & Overrides/i });
      await overridesDialog.getByLabel("Deck Preset").selectOption({ label: "Exam Sprint" });
      await overridesDialog.getByRole("button", { name: "Apply preset to subdecks" }).click();
      await expect(overridesDialog.getByTestId("deck-overrides-status")).toContainText("1 subdeck");

      await overridesDialog.getByLabel("Override duration").selectOption("today");
      await overridesDialog.getByLabel("New cards / day override").fill("35");
      await overridesDialog.getByLabel(/Desired retention override/i).fill("0.95");
      await overridesDialog.getByRole("button", { name: "Save Deck settings" }).click();
      await expect(overridesDialog).toHaveCount(0);

      // Verify Neurology inherited Exam Sprint via Apply preset to subdecks
      await page.reload();
      await page.getByRole("button", { name: "Actions for Neurology" }).click();
      await page.getByRole("menuitem", { name: "Preset & overrides" }).click();
      const neuroDialog = page.getByRole("dialog", { name: /Deck Preset & Overrides/i });
      await expect(neuroDialog.getByLabel("Deck Preset").locator("option:checked")).toHaveText(
        "Exam Sprint",
      );
      await neuroDialog.getByRole("button", { name: "Cancel" }).click();

      // 4. Delete Exam Sprint preset -> verify reassignment count notice (2 Decks) -> Decks reassigned to Default
      await page.goto(`${server.origin}/app/deck-presets`);
      await page
        .locator("aside")
        .getByRole("button", { name: /Exam Sprint/i })
        .first()
        .click();
      await page.getByRole("button", { name: "Delete" }).click();
      const deleteDialog = page.getByRole("dialog", { name: "Delete Deck Preset" });
      await expect(deleteDialog.getByTestId("delete-preset-reassignment-notice")).toContainText(
        "2 Decks will be reassigned to the Default Deck Preset",
      );
      await deleteDialog.getByRole("button", { name: "Delete Preset" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText("reassigned 2 Decks");

      // 5. Create a Note in Default Deck, study it via Easy so it graduates to review, then test non-auto-reschedule + opt-in Reschedule cards
      await page.goto(`${server.origin}/app`);
      await page.getByRole("button", { name: "Add Note", exact: true }).click();
      const noteModal = page.getByRole("dialog", { name: "Add Note" });
      await noteModal.getByLabel("Front", { exact: true }).fill("Powerhouse of the cell");
      await noteModal.getByLabel("Back", { exact: true }).fill("Mitochondria");
      await noteModal.getByRole("button", { name: "Add Note", exact: true }).click();
      await expect(noteModal.getByTestId("note-added-status")).toContainText("1 Card");
      await noteModal.getByRole("button", { name: "Done" }).click();
      await expect(noteModal).toHaveCount(0);

      // Study Default Deck -> Show Answer -> Easy (graduates directly to review with multi-day interval)
      await page.getByRole("button", { name: /Study Default/i }).click();
      await expect(page).toHaveURL(/\/app\/study/);
      await page.getByRole("button", { name: /Show Answer/i }).click();
      await page.getByRole("button", { name: /Easy/i }).click();
      await expect(page.getByText(/All caught up/i)).toBeVisible();

      // Fetch card ID & initial due date via API overview / study check
      const beforeOverview = await page.evaluate(async () => {
        const res = await fetch("/api/collection/overview", { credentials: "same-origin" });
        return res.json();
      });
      const defaultPresetId = (beforeOverview as { overview: { defaultPresetId: string } }).overview
        .defaultPresetId;

      // Update Default preset to max interval 1 & retention 0.99 (saving MUST NOT auto-reschedule!)
      await page.goto(`${server.origin}/app/deck-presets`);
      await page.getByTestId(`preset-item-${defaultPresetId}`).click();
      await page.getByLabel("Desired retention (0.70–0.99)").fill("0.99");
      await page.getByLabel("Maximum interval (days)").fill("1");
      await page.getByRole("button", { name: "Save Preset" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText(
        "Existing Cards were not automatically rescheduled",
      );

      // Open opt-in Reschedule cards dialog -> preview MUST show 1 affected card -> apply
      await page.getByRole("button", { name: "Reschedule cards..." }).click();
      const reschedDialog = page.getByRole("dialog", { name: /Reschedule Cards/i });
      await expect(reschedDialog.getByTestId("reschedule-affected-count")).toHaveText("1");
      await reschedDialog.getByRole("button", { name: "Reschedule 1 Card" }).click();
      await expect(page.getByTestId("deck-presets-status")).toContainText("Rescheduled 1 Card");

      // Opening Reschedule cards again now previews 0 affected cards because the reschedule was applied
      await page.getByRole("button", { name: "Reschedule cards", exact: true }).click();
      const secondReschedDialog = page.getByRole("dialog", { name: /Reschedule Cards/i });
      await expect(secondReschedDialog.getByTestId("reschedule-affected-count")).toHaveText("0");
      await secondReschedDialog.getByRole("button", { name: "Cancel" }).click();

      // 6. Update Study Day timezone & dayRolloverHour in Settings and verify persistence
      await page.goto(`${server.origin}/app/settings`);
      await expect(page.getByRole("heading", { name: /Study Day & Rollover/i })).toBeVisible();
      await page.getByLabel("Timezone (IANA)").fill("America/New_York");
      await page.getByLabel("Next Study Day starts at").selectOption("6");
      await page.getByRole("button", { name: "Save Study Day settings" }).click();
      await expect(page.getByTestId("study-day-settings-status")).toContainText("America/New_York");

      await page.reload();
      await expect(page.getByLabel("Timezone (IANA)")).toHaveValue("America/New_York");
      await expect(page.getByLabel("Next Study Day starts at")).toHaveValue("6");

      errorGuard.assertClean();
    } finally {
      await context.close();
    }
  });
});
