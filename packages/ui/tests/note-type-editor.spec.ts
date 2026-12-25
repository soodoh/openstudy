import { expect, test } from "@playwright/test";

test.describe("NoteTypeEditor browser stories", () => {
  test("updates live side-by-side Front/Back opaque-iframe preview, toggles Light/Dark theme, shows template diagnostics, and renders AudioPlayerDock for TTS cues", async ({
    mount,
  }) => {
    const component = await mount("components/note-type-editor/InteractiveNoteTypeEditor");

    const frontFrame = component
      .getByTestId("preview-front-pane")
      .frameLocator('iframe[title="Card front"]');
    const backFrame = component
      .getByTestId("preview-back-pane")
      .frameLocator('iframe[title="Card back"]');

    await expect(frontFrame.locator("#qa")).toContainText("Sample Front");
    await expect(backFrame.locator("#qa")).toContainText("Sample Back");

    // Switch preview data source to existing Note
    await component.getByTestId("preview-data-source-select").selectOption("note-sample-1");
    await expect(frontFrame.locator("#qa")).toContainText("Photosynthesis");
    await expect(backFrame.locator("#qa")).toContainText("Light to chemical energy");

    // Toggle preview to Dark theme -> both iframes gain .nightMode and dark background
    await component.getByTestId("preview-theme-dark").click();
    await expect(frontFrame.locator("body.card.nightMode")).toBeVisible();
    await expect(backFrame.locator("body.card.nightMode")).toBeVisible();

    const darkBg = await frontFrame.locator("body.card").evaluate((el) => {
      return window.getComputedStyle(el).backgroundColor;
    });
    expect(darkBg).not.toBe("rgb(255, 255, 255)");

    // Toggle back to Light theme -> .nightMode removed
    await component.getByTestId("preview-theme-light").click();
    await expect(frontFrame.locator("body.card.nightMode")).toHaveCount(0);

    // Edit Front template with unknown field, unmatched Mustache section, and TTS cue
    const frontTextarea = component.getByTestId("front-template-textarea");
    await frontTextarea.fill("{{Front}} {{UnknownField}} {{#Front}} {{tts en_US:Front}}");

    const diagnostics = component.getByTestId("template-diagnostics");
    await expect(diagnostics).toContainText('Unknown field "{{UnknownField}}"');
    await expect(diagnostics).toContainText('Unclosed section "{{#Front}}"');

    // AudioPlayerDock appears in Front preview for the TTS cue
    await expect(
      component.getByTestId("preview-front-pane").getByTestId("audio-player-dock"),
    ).toBeVisible();

    // Empty Front triggers empty_front warning
    await frontTextarea.fill("   ");
    await expect(diagnostics).toContainText("Front template is empty");
  });

  test("handles static media insertion, field destructive warnings, orphan confirmation modal, and referenced Note Type delete guard", async ({
    mount,
  }) => {
    const component = await mount("components/note-type-editor/InteractiveNoteTypeEditor");

    // Insert static template image into Front template
    await component.getByTestId("editor-tab-media").click();
    await component.getByTestId("insert-front-media-static-crest-png").click();

    const frontFrame = component
      .getByTestId("preview-front-pane")
      .frameLocator('iframe[title="Card front"]');
    await expect(frontFrame.locator("img")).toHaveCount(1);

    // Removing Card 2 on a Note Type with active Notes triggers destructive warning & Orphaned Card confirmation modal
    await component.getByTestId("template-tab-1").click();
    await component.getByTestId("remove-template-button").click();
    await expect(component.getByTestId("destructive-impact-warnings")).toContainText(
      'Removing Card Template "Card 2"',
    );

    await component.getByTestId("save-note-type-button").click();
    const orphanModal = component.getByTestId("orphan-confirmation-modal");
    await expect(orphanModal).toBeVisible();
    await expect(orphanModal).toContainText("Move 2 Orphaned Cards to Trash?");

    await component.getByTestId("confirm-orphan-save-button").click();
    await expect(orphanModal).toHaveCount(0);
    await expect(component.getByTestId("story-last-action")).toContainText("confirmed=true:tpls=1");

    // Attempting to delete referenced Note Type displays clear server error
    await component.getByTestId("delete-note-type-button").click();
    await component.getByTestId("confirm-delete-note-type-button").click();
    await expect(component.getByTestId("note-type-error")).toContainText(
      "Cannot delete Note Type while active or trashed Notes still reference it.",
    );

    // Clone and delete the unreferenced clone cleanly
    await component.getByTestId("clone-note-type-button").click();
    await expect(component.getByTestId("note-type-name-input")).toHaveValue(
      "Basic (and reversed card) (Copy)",
    );
    await component.getByTestId("delete-note-type-button").click();
    await component.getByTestId("confirm-delete-note-type-button").click();
    await expect(component.getByTestId("note-type-status")).toContainText(
      'Deleted Note Type "Basic (and reversed card) (Copy)"',
    );
  });

  test("renders interactive Light/Dark live preview for the seeded Image Occlusion Note Type without errors", async ({
    mount,
  }) => {
    const component = await mount("components/note-type-editor/InteractiveNoteTypeEditor");

    // Select the seeded Image Occlusion Note Type from the list
    await component
      .getByTestId("note-type-list")
      .getByRole("button", { name: /Image Occlusion/ })
      .click();

    // Must NOT show any preview error alert
    await expect(component.getByTestId("note-type-live-preview").getByRole("alert")).toHaveCount(0);

    const frontFrame = component
      .getByTestId("preview-front-pane")
      .frameLocator('iframe[title="Card front"]');
    const backFrame = component
      .getByTestId("preview-back-pane")
      .frameLocator('iframe[title="Card back"]');

    await expect(frontFrame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-side",
      "front",
    );
    await expect(frontFrame.locator("[data-openstudy-io-image]")).toBeVisible();
    await expect(frontFrame.locator("[data-io-shape-id]")).toHaveCount(2);

    await expect(backFrame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-side",
      "back",
    );
    await expect(backFrame.locator("[data-openstudy-io-image]")).toBeVisible();

    // Toggle Light / Dark preview theme on Image Occlusion Note Type
    await component.getByTestId("preview-theme-dark").click();
    await expect(frontFrame.locator("body.card.nightMode")).toBeVisible();
    await expect(backFrame.locator("body.card.nightMode")).toBeVisible();

    await component.getByTestId("preview-theme-light").click();
    await expect(frontFrame.locator("body.card.nightMode")).toHaveCount(0);
  });

  test("blocks Escape, backdrop click, and Cancel across Create, Delete, and Orphaned Card dialogs while busy (#351)", async ({
    mount,
    page,
  }) => {
    const deferred = async (pattern: string) => {
      let release: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        void page.route(pattern, async (route) => {
          resolve();
          await new Promise<void>((done) => {
            release = done;
          });
          await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        });
      });
      return { started, release: () => release() };
    };

    const createGate = await deferred("**/__story/note-type-create");
    const orphanGate = await deferred("**/__story/note-type-orphan-save");
    const deleteGate = await deferred("**/__story/note-type-delete");

    const component = await mount("components/note-type-editor/InteractiveNoteTypeEditor", {
      deferMutations: true,
    });

    // 1. Create Note Type dialog
    await component.getByTestId("create-note-type-button").click();
    const createDialog = component.getByTestId("create-note-type-dialog");
    await expect(createDialog).toBeVisible();
    await createDialog.getByTestId("new-note-type-name-input").fill("Busy Created");
    await createDialog.getByTestId("confirm-create-note-type-button").click();
    await createGate.started;

    const createBackdrop = component.getByRole("button", {
      name: "Close create Note Type backdrop",
    });
    await expect(createDialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(createBackdrop).toBeDisabled();
    await createBackdrop.click({ force: true });
    await page.keyboard.press("Escape");
    await expect(createDialog).toBeVisible();

    createGate.release();
    await expect(createDialog).toHaveCount(0);
    await expect(component.getByTestId("story-last-action")).toHaveText("created:Busy Created");

    // 2. Delete Note Type dialog (using the newly created unreferenced Note Type)
    await component.getByTestId("delete-note-type-button").click();
    const deleteDialog = component.getByTestId("delete-note-type-dialog");
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByTestId("confirm-delete-note-type-button").click();
    await deleteGate.started;

    const deleteBackdrop = component.getByRole("button", {
      name: "Close delete Note Type backdrop",
    });
    await expect(deleteDialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(deleteBackdrop).toBeDisabled();
    await deleteBackdrop.click({ force: true });
    await page.keyboard.press("Escape");
    await expect(deleteDialog).toBeVisible();

    deleteGate.release();
    await expect(deleteDialog).toHaveCount(0);

    // 3. Orphaned Card confirmation dialog
    await component
      .getByTestId("note-type-list")
      .getByRole("button", { name: /Basic \(and reversed card\)/ })
      .click();
    await component.getByTestId("template-tab-1").click();
    await component.getByTestId("remove-template-button").click();
    await component.getByTestId("save-note-type-button").click();

    const orphanDialog = component.getByTestId("orphan-confirmation-modal");
    await expect(orphanDialog).toBeVisible();
    await orphanDialog.getByTestId("confirm-orphan-save-button").click();
    await orphanGate.started;

    const orphanBackdrop = component.getByRole("button", {
      name: "Close Orphaned Card confirmation backdrop",
    });
    await expect(orphanDialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(orphanBackdrop).toBeDisabled();
    await orphanBackdrop.click({ force: true });
    await page.keyboard.press("Escape");
    await expect(orphanDialog).toBeVisible();

    orphanGate.release();
    await expect(orphanDialog).toHaveCount(0);
    await expect(component.getByTestId("story-last-action")).toContainText("confirmed=true:tpls=1");
  });
});
