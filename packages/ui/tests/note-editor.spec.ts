import { createTestPngBytes, createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";

test.describe("TipTap WYSIWYG NoteEditor, Media Paste/Drop, Cloze Shortcuts & Edit-in-Review (#46)", () => {
  test("formats Rich Text in TipTap (bold, sup, sub, table), inserts MathJax helpers, toggles per-field Raw HTML with sanitization, and saves via Ctrl+Enter", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/TipTapCreateAndMedia");

    const frontEditor = component.getByLabel("Front", { exact: true });
    const backEditor = component.getByLabel("Back", { exact: true });

    // Format text using TipTap toolbar controls: Bold + Superscript + inline MathJax
    await frontEditor.click();
    await component.getByRole("button", { name: "Bold (Front)" }).click();
    await frontEditor.pressSequentially("Einstein");
    await component.getByRole("button", { name: "Bold (Front)" }).click();
    await frontEditor.pressSequentially(" E=mc");
    await component.getByRole("button", { name: "Superscript (Front)" }).click();
    await frontEditor.pressSequentially("2");
    await component.getByRole("button", { name: "Superscript (Front)" }).click();
    await frontEditor.pressSequentially(" ");
    await component.getByRole("button", { name: "Inline MathJax (Front)" }).click();
    await frontEditor.pressSequentially("a^2+b^2");

    // Insert a table on Back and type into header cell
    await backEditor.click();
    await component.getByRole("button", { name: "Insert table (Back)" }).click();
    await expect(backEditor.locator("table")).toBeVisible();
    await backEditor.locator("th").first().click();
    await backEditor.pressSequentially("Formula");

    // Verify live opaque-iframe preview renders formatted Front
    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#qa strong")).toContainText("Einstein");
    await expect(frame.locator("#qa sup")).toHaveText("2");

    // Toggle Raw HTML ONLY on Front via Ctrl+Shift+H -> shows raw HTML textarea while Back stays WYSIWYG
    await frontEditor.click();
    await frontEditor.press("Control+Shift+H");
    const rawFront = component.locator(
      'textarea[data-editor-mode="raw-html"][data-field-name="Front"]',
    );
    await expect(rawFront).toBeVisible();
    await expect(
      component.locator('[data-editor-mode="wysiwyg"][data-field-name="Back"]'),
    ).toBeVisible();
    await expect(rawFront).toHaveValue(/<strong>Einstein<\/strong>/);

    // Inject disallowed <script> in Raw HTML -> stripped in live preview AND on save
    const currentRaw = await rawFront.inputValue();
    await rawFront.fill(`${currentRaw}<script>window.__xss=1</script>`);
    await expect(frame.locator("#qa script")).toHaveCount(0);

    // Save via Ctrl+Enter
    await rawFront.press("Control+Enter");
    await expect(component.getByTestId("submitted-count")).toHaveText("1");
    const submittedFieldsText = await component.getByTestId("last-submitted-fields").textContent();
    expect(submittedFieldsText).toContain("<strong>Einstein</strong>");
    expect(submittedFieldsText).toContain("<sup>2</sup>");
    expect(submittedFieldsText).toContain("<table>");
    expect(submittedFieldsText).not.toContain("<script>");
  });

  test("uploads image and audio via drag-and-drop & paste, stores canonical openstudy-media:// URIs, and previews via signed URL + AudioPlayerDock", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/TipTapCreateAndMedia");
    const pngBase64 = createTestPngBytes(4, 4).toString("base64");
    const wavBase64 = createTestWavBytes().toString("base64");

    const frontEditor = component.getByLabel("Front", { exact: true });
    await frontEditor.click();
    await frontEditor.pressSequentially("Cell diagram: ");

    // Simulate clipboard paste of an image File into TipTap
    await frontEditor.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], "diagram.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const evt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(evt);
    }, pngBase64);

    // Inline image renders in editor with signed URL & canonical data attribute
    const editorImg = frontEditor.locator("img.openstudy-editor-image");
    await expect(editorImg).toBeVisible();
    await expect(editorImg).toHaveAttribute("data-canonical-src", "openstudy-media://media-1");
    await expect(editorImg).toHaveAttribute("src", /^data:image\/png;base64,/);

    // Live opaque-iframe preview also renders the image!
    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#qa img")).toBeVisible();

    // Simulate drag-and-drop of a WAV audio file into Front
    await frontEditor.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], "pronounce.wav", { type: "audio/wav" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const evt = new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true });
      el.dispatchEvent(evt);
    }, wavBase64);

    // Sound cue chip appears in editor AND <AudioPlayerDock /> appears in live preview
    await expect(frontEditor.locator('[data-sound-chip="media-2"]')).toBeVisible();
    await expect(component.getByTestId("audio-player-dock")).toBeVisible();

    // Save Note -> canonical HTML contains openstudy-media:// URIs, never raw data: URLs
    await component.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(component.getByTestId("submitted-count")).toHaveText("1");
    const submitted = (await component.getByTestId("last-submitted-fields").textContent()) ?? "";
    expect(submitted).toContain("openstudy-media://media-1");
    expect(submitted).toContain("[sound:openstudy-media://media-2]");
    expect(submitted).not.toContain("data:image/png");
  });

  test("inserts Cloze deletions with visual chips via toolbar and Ctrl+Shift+C / Ctrl+Shift+Alt+C shortcuts", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/TipTapCreateAndMedia");
    await component.getByLabel("Note Type").selectOption({ label: "Cloze" });

    const textEditor = component.getByLabel("Text", { exact: true });
    await textEditor.fill("Water freezes at zero degrees");

    // Select "Water" and press Ctrl+Shift+C -> wraps in {{c1::Water}} with visual chip
    await textEditor.evaluate((el) => {
      const p = el.querySelector("p");
      const node = p?.firstChild;
      if (!node) return;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 5);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    await textEditor.press("Control+Shift+C");
    await expect(textEditor.locator('[data-cloze-chip="c1"]')).toHaveCount(1);
    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");

    // Select "zero" and press Ctrl+Shift+Alt+C -> wraps in SAME ordinal {{c1::zero}} (still 1 card!)
    await textEditor.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        const idx = current.textContent?.indexOf("zero") ?? -1;
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(current, idx);
          range.setEnd(current, idx + 4);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          return;
        }
        current = walker.nextNode();
      }
    });
    await textEditor.press("Control+Shift+Alt+C");
    await expect(textEditor.locator('[data-cloze-chip="c1"]')).toHaveCount(2);
    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");

    // Click Cloze next ordinal toolbar button with "degrees" selected -> wraps in {{c2::degrees}} (now 2 cards!)
    await textEditor.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        const idx = current.textContent?.indexOf("degrees") ?? -1;
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(current, idx);
          range.setEnd(current, idx + 7);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          return;
        }
        current = walker.nextNode();
      }
    });
    await component.getByRole("button", { name: "Cloze next ordinal (Text)" }).click();
    await expect(textEditor.locator('[data-cloze-chip="c2"]')).toHaveCount(1);
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");
  });

  test("resolves existing media previews in Edit mode and shows Orphaned Card confirmation dialog before saving", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/EditWithOrphanConfirmation");

    const textEditor = component.getByLabel("Text", { exact: true });
    // Existing image resolved via onResolveMediaUrls renders inside TipTap
    await expect(textEditor.locator('img[data-media-asset-id="existing-img"]')).toHaveAttribute(
      "src",
      /^data:image\/png;base64,/,
    );

    // Edit text removing c1 -> prompts Orphaned Card confirmation dialog
    const saveButton = component.getByRole("button", { name: "Save Note" });
    await textEditor.fill("Paris is the capital of {{c2::France}}");
    await saveButton.click();

    const orphanDialog = component.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog).toContainText("Cloze 1");

    // Confirm -> saves with confirmOrphanCards: true and restores focus to Save Note after re-enable
    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();
    await expect(orphanDialog).toHaveCount(0);
    await expect(component.getByTestId("orphan-confirmed-count")).toHaveText("1");
    await expect(saveButton).toBeFocused();
  });

  test("restores focus to TipTap editor after confirming Orphaned Card save triggered via Ctrl+Enter while NoteEditor stays mounted", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/EditWithOrphanConfirmation");

    const textEditor = component.getByLabel("Text", { exact: true });
    await textEditor.fill("Paris is the capital of {{c2::France}}");
    await textEditor.press("Control+Enter");

    const orphanDialog = component.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog).toContainText("Cloze 1");

    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();
    await expect(orphanDialog).toHaveCount(0);
    await expect(component.getByTestId("orphan-confirmed-count")).toHaveText("1");
    await expect(textEditor).toBeFocused();
  });

  test("restores focus to TipTap editor when confirmed Orphaned Card save triggered via Ctrl+Enter throws an error", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/EditWithOrphanConfirmationError");

    const textEditor = component.getByLabel("Text", { exact: true });
    await textEditor.fill("Paris is the capital of {{c2::France}}");
    await textEditor.press("Control+Enter");

    const orphanDialog = component.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog).toContainText("Cloze 1");

    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();
    await expect(orphanDialog).toHaveCount(0);
    await expect(component.getByRole("alert")).toContainText(
      "Simulated save failure after confirmation.",
    );
    await expect(textEditor).toBeFocused();
  });

  test("opens Edit-in-Review drawer via E shortcut without resetting session, live-refreshes active Card, and advances cleanly if orphaned", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/note-editor/EditInReviewDrawer");

    const frame = component.locator("iframe").first().contentFrame();
    await expect(frame.locator("#qa")).toContainText("is the powerhouse of the cell.");

    // Press E -> opens slide-over Edit Note drawer without resetting undo stack
    await page.keyboard.press("e");
    const drawer = component.getByTestId("edit-note-drawer");
    await expect(drawer).toBeVisible();

    // Update text in place -> live refreshes active Card face without resetting Undo button
    const textEditor = drawer.getByLabel("Text", { exact: true });
    await textEditor.fill("{{c1::Mitochondria}} powers every {{c2::eukaryotic cell}}.");
    await drawer.getByRole("button", { name: "Save Note" }).click();

    await expect(drawer).toHaveCount(0);
    await expect(frame.locator("#qa")).toContainText("powers every eukaryotic cell.");
    await expect(component.getByTestId("study-undo-button")).toBeEnabled();

    // Open via toolbar Edit Note button, remove c1 -> Orphaned Card confirmation -> advances cleanly to Cloze 2
    await component.getByTestId("study-edit-note-button").click();
    await expect(drawer).toBeVisible();
    await drawer
      .getByLabel("Text", { exact: true })
      .fill("Mitochondria powers every {{c2::eukaryotic cell}}.");
    await drawer.getByRole("button", { name: "Save Note" }).click();

    const orphanDialog = drawer.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await orphanDialog.getByRole("button", { name: "Confirm & move to Trash" }).click();

    await expect(drawer).toHaveCount(0);
    await expect(frame.locator("#qa")).toContainText("Mitochondria powers every [...]");
    await expect(component.getByTestId("study-undo-button")).toBeEnabled();
  });

  test("resolves missing mimeTypes for pre-signed video/* [sound:] assets so Edit-in-Review live preview renders inline <video>", async ({
    mount,
  }) => {
    const component = await mount("components/note-editor/EditInReviewPresignedVideoPreview");

    await expect(component.getByTestId("video-resolve-calls")).toContainText("video-clip-1");

    const frame = component.frameLocator("iframe");
    const videoEl = frame.locator("#qa video");
    await expect(videoEl).toBeVisible();
    await expect(videoEl).toHaveAttribute("src", "data:video/mp4;base64,AAAA");
    await expect(component.getByTestId("audio-player-dock")).toHaveCount(0);
  });

  test("traps Tab/Shift+Tab focus inside Orphaned Card confirmation dialog in EditInReviewDrawer, dismisses only the dialog on Escape, and restores focus to the editor", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/note-editor/EditInReviewDrawer");

    await component.getByTestId("study-edit-note-button").click();
    const drawer = component.getByTestId("edit-note-drawer");
    await expect(drawer).toBeVisible();

    const textEditor = drawer.getByLabel("Text", { exact: true });
    await textEditor.fill("Mitochondria powers every {{c2::eukaryotic cell}}.");
    const saveButton = drawer.getByRole("button", { name: "Save Note" });
    await saveButton.click();

    const orphanDialog = drawer.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();

    const keepEditingButton = orphanDialog.getByRole("button", { name: "Keep editing" });
    const confirmButton = orphanDialog.getByRole("button", { name: "Confirm & move to Trash" });

    // Focus enters alertdialog on the safe Cancel/Keep editing button
    await expect(keepEditingButton).toBeFocused();

    // Tab cycles forward and wraps back to Keep editing
    await page.keyboard.press("Tab");
    await expect(confirmButton).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(keepEditingButton).toBeFocused();

    // Shift+Tab wraps backward to Confirm & move to Trash
    await page.keyboard.press("Shift+Tab");
    await expect(confirmButton).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(keepEditingButton).toBeFocused();

    // Escape closes only the orphan dialog and restores focus to the triggering Save Note button
    await page.keyboard.press("Escape");
    await expect(orphanDialog).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(saveButton).toBeFocused();

    // Triggering save via Ctrl+Enter in the editor restores focus to the editor on Escape
    await textEditor.focus();
    await textEditor.press("Control+Enter");
    await expect(orphanDialog).toBeVisible();
    await expect(keepEditingButton).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(orphanDialog).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(textEditor).toBeFocused();
  });

  test("ignores Escape and traps Tab inside Orphaned Card confirmation dialog while submitting, then dismisses and restores focus after submitting ends", async ({
    mount,
    page,
  }) => {
    let releaseConfirm: () => void = () => {};
    const confirmStarted = new Promise<void>((resolve) => {
      void page.route("**/__story/orphan-confirm", async (route) => {
        resolve();
        await new Promise<void>((done) => {
          releaseConfirm = done;
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ repeatOrphanConfirmation: true }),
        });
      });
    });

    const component = await mount("components/note-editor/EditNoteDrawerPendingOrphanConfirm");
    const drawer = component.getByTestId("edit-note-drawer");
    await expect(drawer).toBeVisible();

    const textEditor = drawer.getByLabel("Text", { exact: true });
    await textEditor.fill("Paris is the capital of {{c2::France}}");
    await textEditor.press("Control+Enter");

    const orphanDialog = drawer.getByTestId("orphan-confirmation-dialog");
    const keepEditingButton = orphanDialog.getByRole("button", { name: "Keep editing" });
    const confirmButton = orphanDialog.getByRole("button", { name: "Confirm & move to Trash" });
    await expect(keepEditingButton).toBeFocused();

    await confirmButton.click();
    await confirmStarted;
    await expect(orphanDialog.getByRole("button", { name: "Saving..." })).toBeDisabled();

    // Escape is a no-op while submitting and must not close either the dialog or the drawer
    await page.keyboard.press("Escape");
    await expect(orphanDialog).toBeVisible();
    await expect(drawer).toBeVisible();

    // Tab while all buttons are disabled keeps focus on the dialog instead of leaking behind it
    await page.keyboard.press("Tab");
    await expect(orphanDialog).toBeFocused();

    // Releasing the request flips submitting back to false while keeping the dialog mounted;
    // Escape must still dismiss it and restore focus to the original Text editor trigger.
    releaseConfirm();
    await expect(keepEditingButton).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(orphanDialog).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(textEditor).toBeFocused();
  });

  test("restores focus to the triggering element on Escape when NoteEditorOrphanDialog omits returnFocusRef", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/note-editor/OrphanDialogWithoutReturnFocusRef");
    const triggerButton = component.getByRole("button", { name: "Open Orphan Confirmation" });
    await triggerButton.click();

    const orphanDialog = component.getByTestId("orphan-confirmation-dialog");
    await expect(orphanDialog).toBeVisible();
    await expect(orphanDialog.getByRole("button", { name: "Keep editing" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(orphanDialog).toHaveCount(0);
    await expect(triggerButton).toBeFocused();
  });
});
