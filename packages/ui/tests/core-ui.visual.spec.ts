import { createTestWavBytes } from "@openstudy/config/test-media-fixtures";
import {
  pinVisualClock,
  waitForAnimationFrames,
  waitForImagesDecoded,
  waitForVisualReady,
} from "@openstudy/config/visual";
import { expect, type Page, test } from "@playwright/test";

async function clearPointerAndFocus(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await waitForAnimationFrames(page, 2);
  await page.evaluate(() => {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

async function readComputedBg(page: Page, testId: string): Promise<string> {
  return page.getByTestId(testId).evaluate((el) => window.getComputedStyle(el).backgroundColor);
}

test.describe("Core UI Components visual regression", () => {
  test("renders Light and Dark semantic theme tokens, borders, inputs, and Button variants/disabled states", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/core-ui-visual/ThemeTokenMatrixVisual");

    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");

    const requiredSurfaces = [
      "token-surface-background",
      "token-surface-card",
      "token-surface-popover",
      "token-surface-sidebar",
      "token-surface-muted",
      "token-surface-secondary",
      "token-surface-accent",
      "token-surface-primary",
      "token-surface-destructive",
      "token-borders-strip",
      "token-inputs-strip",
      "token-buttons-enabled",
      "token-buttons-disabled",
    ] as const;

    for (const surfaceId of requiredSurfaces) {
      await expect(component.getByTestId(surfaceId)).toBeVisible();
    }

    await expect(component.getByTestId("token-input-disabled")).toBeDisabled();
    const disabledButtons = component.getByTestId("token-buttons-disabled").locator("button");
    expect(await disabledButtons.count()).toBe(5);
    for (let i = 0; i < 5; i += 1) {
      await expect(disabledButtons.nth(i)).toBeDisabled();
    }

    const lightBg = {
      background: await readComputedBg(page, "token-surface-background"),
      card: await readComputedBg(page, "token-surface-card"),
      sidebar: await readComputedBg(page, "token-surface-sidebar"),
      primary: await readComputedBg(page, "token-surface-primary"),
    };

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("theme-tokens-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");

    const darkBg = {
      background: await readComputedBg(page, "token-surface-background"),
      card: await readComputedBg(page, "token-surface-card"),
      sidebar: await readComputedBg(page, "token-surface-sidebar"),
      primary: await readComputedBg(page, "token-surface-primary"),
    };

    expect(darkBg.background).not.toBe(lightBg.background);
    expect(darkBg.card).not.toBe(lightBg.card);
    expect(darkBg.sidebar).not.toBe(lightBg.sidebar);
    expect(darkBg.primary).not.toBe(lightBg.primary);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("theme-tokens-dark.png");
  });

  test("renders keyboard Tab :focus-visible rings on Button, Input, and ThemeSwitcher controls in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 960, height: 320 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/core-ui-visual/FocusRingControlsVisual");
    const sentinel = component.getByTestId("focus-ring-sentinel");
    const stage = component.getByTestId("focus-ring-stage");
    const button = stage.getByTestId("focus-target-button");
    const input = stage.getByTestId("focus-target-input");
    const systemRadio = stage.getByRole("radio", { name: "System" });
    const systemLabel = systemRadio.locator("..");

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", theme);

      await page.mouse.move(0, 0);
      await sentinel.focus();

      const unfocusedButtonShadow = await button.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );
      const unfocusedInputShadow = await input.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );
      const unfocusedSystemLabelShadow = await systemLabel.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );

      // 1. Real Tab -> Button :focus-visible ring
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      expect(await button.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      const focusedButtonShadow = await button.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );
      expect(focusedButtonShadow).not.toBe("none");
      expect(focusedButtonShadow).not.toBe(unfocusedButtonShadow);
      await waitForVisualReady(page, { waitForCardIframes: false });
      await expect(stage).toHaveScreenshot(`focus-ring-button-${theme}.png`);

      // 2. Real Tab -> Input :focus-visible ring (caret hidden)
      await page.keyboard.press("Tab");
      await expect(input).toBeFocused();
      expect(await input.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      const focusedInputShadow = await input.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );
      expect(focusedInputShadow).not.toBe("none");
      expect(focusedInputShadow).not.toBe(unfocusedInputShadow);
      await waitForVisualReady(page, { waitForCardIframes: false });
      await expect(stage).toHaveScreenshot(`focus-ring-input-${theme}.png`);

      // 3. Real Tab -> ThemeSwitcher radio :focus-visible ring on parent label (compared against baseline shadow-xs)
      await page.keyboard.press("Tab");
      await expect(systemRadio).toBeFocused();
      expect(await systemRadio.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      const focusedSystemLabelShadow = await systemLabel.evaluate(
        (el) => window.getComputedStyle(el).boxShadow,
      );
      expect(focusedSystemLabelShadow).not.toBe("none");
      expect(focusedSystemLabelShadow).not.toBe(unfocusedSystemLabelShadow);
      await waitForVisualReady(page, { waitForCardIframes: false });
      await expect(stage).toHaveScreenshot(`focus-ring-theme-switcher-${theme}.png`);
    }
  });

  test("renders Command Palette and Deck Overrides modal dialog overlays in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 940 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const paletteView = await mount("components/core-ui-visual/CommandPaletteOverlayVisual");
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    const paletteDialog = paletteView.getByTestId("command-palette-dialog");
    await expect(paletteDialog).toBeVisible();
    await expect(
      paletteDialog.getByTestId("command-palette-item-review.edit-current-note"),
    ).toHaveAttribute("aria-selected", "true");
    await expect(paletteDialog).toContainText("Biology::Cell Biology");
    await expect(paletteDialog).toContainText("7 due");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("dialog-command-palette-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("dialog-command-palette-dark.png");

    // Mount DeckOverridesDialog modal with active daily limit & retention overrides
    await page.emulateMedia({ colorScheme: "light" });
    const overridesView = await mount("components/core-ui-visual/DeckOverridesDialogVisual");
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    const overridesDialog = overridesView.getByRole("dialog", { name: /Deck Preset & Overrides/i });
    await expect(overridesDialog).toBeVisible();
    await expect(overridesDialog).toContainText("Medicine::Neurology");
    await expect(overridesDialog.getByLabel("New cards / day override")).toHaveValue("15");
    await expect(overridesDialog.getByLabel("Reviews / day override")).toHaveValue("120");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("dialog-deck-overrides-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("dialog-deck-overrides-dark.png");
  });

  test("renders Edit-in-Review slide-over drawer chrome over Active Review in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 960 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/core-ui-visual/EditInReviewDrawerVisual");
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");

    const drawer = component.getByTestId("edit-note-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("heading", { name: "Edit Note" })).toBeVisible();
    await expect(drawer.getByTestId("preview-card-count")).toHaveText("2 cards");

    const allCardIframes = component.locator('iframe[sandbox="allow-scripts"]');
    await expect(allCardIframes).toHaveCount(2);
    const activeReviewFrame = allCardIframes.nth(0).contentFrame();
    const previewFrame = drawer.frameLocator('iframe[sandbox="allow-scripts"]');

    await expect(activeReviewFrame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(previewFrame.locator("body.card")).not.toHaveClass(/\bnightMode\b/);
    await expect(activeReviewFrame.locator("#qa")).toContainText("generates ATP via chemiosmosis.");
    await expect(previewFrame.locator("#qa")).toContainText("generates ATP via chemiosmosis.");

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectMathJax: false } });
    await expect(page).toHaveScreenshot("drawer-edit-in-review-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(activeReviewFrame.locator("body.card")).toHaveClass(/\bnightMode\b/);
    await expect(previewFrame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectMathJax: false } });
    await expect(page).toHaveScreenshot("drawer-edit-in-review-dark.png");
  });

  test("renders TipTap Note Editor toolbar and content in empty placeholder and populated rich-content states in Light and Dark themes", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1080 });
    await pinVisualClock(page);
    await page.emulateMedia({ colorScheme: "light" });

    // 1. Empty placeholder state (Light & Dark)
    const emptyEditor = await mount("components/core-ui-visual/TipTapNoteEditorVisual", {
      populated: false,
    });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");

    const emptyText = emptyEditor.getByLabel("Text", { exact: true });
    const emptyBackExtra = emptyEditor.getByLabel("Back Extra", { exact: true });
    await expect(emptyText.locator("p.is-editor-empty")).toHaveAttribute(
      "data-placeholder",
      /Enter Text/i,
    );
    await expect(emptyBackExtra.locator("p.is-editor-empty")).toHaveAttribute(
      "data-placeholder",
      /Enter Back Extra/i,
    );
    await expect(emptyEditor.getByTestId("zero-card-notice")).toBeVisible();
    await expect(emptyEditor.getByRole("button", { name: "Add Note", exact: true })).toBeDisabled();

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("tiptap-note-editor-empty-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { waitForCardIframes: false });
    await expect(page).toHaveScreenshot("tiptap-note-editor-empty-dark.png");

    // 2. Populated rich-content state with active toolbar toggles (Light & Dark)
    await page.emulateMedia({ colorScheme: "light" });
    const wavDataUrl = `data:audio/wav;base64,${createTestWavBytes().toString("base64")}`;
    const populatedEditor = await mount("components/core-ui-visual/TipTapNoteEditorVisual", {
      populated: true,
      audioDataUrl: wavDataUrl,
    });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");

    const richText = populatedEditor.getByLabel("Text", { exact: true });
    const richBackExtra = populatedEditor.getByLabel("Back Extra", { exact: true });

    // Verify all rich-content constructs in TipTap DOM
    await expect(richText.locator('[data-cloze-chip="c1"]')).toBeVisible();
    await expect(richText.locator('[data-cloze-chip="c2"]')).toBeVisible();
    await expect(richText.locator('[data-sound-chip="audio-atp-pronounce"]')).toBeVisible();
    const inlineImg = richText.locator('img.openstudy-editor-image[data-media-status="ready"]');
    await expect(inlineImg).toBeVisible();
    await waitForImagesDecoded(richText);
    expect(await inlineImg.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(
      0,
    );
    await expect(richText.locator("code")).toContainText("ATP synthase");
    await expect(richBackExtra.locator("blockquote")).toBeVisible();
    await expect(richBackExtra.locator("ul li")).toHaveCount(2);
    await expect(richBackExtra.locator("ol li")).toHaveCount(2);
    await expect(richBackExtra.locator("table th")).toHaveCount(2);

    // Position ProseMirror selections to activate Bold + Italic on Text and Underline + Table (+Row/+Col) on Back Extra
    await richText.locator("strong em").click();
    await richBackExtra.locator("td u").click();

    await expect(populatedEditor.getByRole("button", { name: "Bold (Text)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(populatedEditor.getByRole("button", { name: "Italic (Text)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      populatedEditor.getByRole("button", { name: "Underline (Back Extra)" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      populatedEditor.getByRole("button", { name: "Insert table (Back Extra)" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      populatedEditor.getByRole("button", { name: "Add table row (Back Extra)" }),
    ).toBeVisible();
    await expect(
      populatedEditor.getByRole("button", { name: "Add table column (Back Extra)" }),
    ).toBeVisible();

    // Switch Live Preview to Back so blockquote, lists, table, inline image, and AudioPlayerDock all render in preview too
    const previewRegion = populatedEditor.getByRole("region", { name: "Live Card preview" });
    await previewRegion.getByRole("button", { name: "Back", exact: true }).click();
    await expect(populatedEditor.getByTestId("audio-player-dock")).toBeVisible();
    const timeBox = await populatedEditor.getByTestId("audio-time-display").boundingBox();
    const clipLabelBox = await populatedEditor.getByTestId("audio-single-clip-label").boundingBox();
    expect(timeBox).not.toBeNull();
    expect(clipLabelBox).not.toBeNull();
    expect(Math.round((timeBox?.x ?? 0) + (timeBox?.width ?? 0))).toBeLessThanOrEqual(
      Math.round(clipLabelBox?.x ?? 0),
    );
    await populatedEditor
      .getByTestId("host-audio-element")
      .evaluate(async (audio: HTMLAudioElement) => {
        if (audio.readyState < 1) {
          await new Promise<void>((resolve) => {
            const done = () => {
              audio.removeEventListener("loadedmetadata", done);
              audio.removeEventListener("error", done);
              resolve();
            };
            audio.addEventListener("loadedmetadata", done, { once: true });
            audio.addEventListener("error", done, { once: true });
            setTimeout(done, 2_000);
          });
        }
      });

    // Blur DOM focus while verifying ProseMirror preserves active toolbar button states
    await clearPointerAndFocus(page);
    await expect(populatedEditor.getByRole("button", { name: "Bold (Text)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      populatedEditor.getByRole("button", { name: "Insert table (Back Extra)" }),
    ).toHaveAttribute("aria-pressed", "true");

    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("tiptap-note-editor-populated-light.png");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(
      previewRegion.frameLocator('iframe[sandbox="allow-scripts"]').locator("body.card"),
    ).toHaveClass(/\bnightMode\b/);

    await clearPointerAndFocus(page);
    await waitForVisualReady(page, { cardSandbox: { expectSide: "back", expectMathJax: false } });
    await expect(page).toHaveScreenshot("tiptap-note-editor-populated-dark.png");
  });
});
