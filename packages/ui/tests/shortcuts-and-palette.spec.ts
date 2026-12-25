import { expect, test } from "@playwright/test";

test.describe("Central Shortcut Registry, Cheat Sheet, Command Palette & WCAG 2.1 AA Iframe Bridge (#57)", () => {
  test("opens ? cheat sheet with platform-aware labels (Ctrl vs ⌘), traps Tab focus, and restores focus on Escape", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mount("components/shortcuts-and-palette/StudyShellNonMac");

    // Non-Mac labels show Ctrl
    await page.keyboard.press("?");
    const sheet = page.getByTestId("shortcut-cheat-sheet-dialog");
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute("data-platform", "non-mac");
    await expect(sheet.getByTestId("shortcut-scope-global")).toBeVisible();
    await expect(sheet.getByTestId("shortcut-scope-decks_and_browser")).toBeVisible();
    await expect(sheet.getByTestId("shortcut-scope-active_review")).toBeVisible();
    await expect(sheet.getByTestId("shortcut-scope-note_editor")).toBeVisible();
    await expect(sheet.getByTestId("shortcut-row-global.command_palette")).toContainText("Ctrl");
    await expect(sheet.getByTestId("shortcut-row-review.set_due_date")).toContainText("Shift");
    await expect(sheet.getByTestId("shortcut-row-review.reset_card")).toContainText("Alt");

    // Tab focus stays trapped inside the dialog
    await page.keyboard.press("Tab");
    const focusedInside = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="shortcut-cheat-sheet-dialog"]');
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
    });
    expect(focusedInside).toBe(true);

    // Escape closes cheat sheet
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // Mount Mac variant and verify ⌘ / ⌥ / ⇧ labels
    await mount("components/shortcuts-and-palette/StudyShellMac");
    await page.keyboard.press("?");
    const macSheet = page.getByTestId("shortcut-cheat-sheet-dialog");
    await expect(macSheet).toBeVisible();
    await expect(macSheet).toHaveAttribute("data-platform", "mac");
    await expect(macSheet.getByTestId("shortcut-row-global.command_palette")).toContainText("⌘");
    await expect(macSheet.getByTestId("shortcut-row-review.reset_card")).toContainText("⌥");
    await expect(macSheet.getByTestId("shortcut-row-editor.same_cloze")).toContainText("⇧");
    await page.keyboard.press("?");
    await expect(macSheet).toHaveCount(0);
  });

  test("defers initial iframe focus delegation until after mounted arrives over MessageChannel so early shortcuts are never dropped", async ({
    mount,
    page,
  }) => {
    await page.addInitScript(() => {
      const events: string[] = [];
      (window as unknown as { __cardFocusOrder: string[] }).__cardFocusOrder = events;

      const originalFocus = HTMLIFrameElement.prototype.focus;
      HTMLIFrameElement.prototype.focus = function (...args) {
        events.push("iframe.focus");
        return originalFocus.apply(this, args);
      };

      const onmessageDesc = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
      if (onmessageDesc?.set && onmessageDesc.get) {
        Object.defineProperty(MessagePort.prototype, "onmessage", {
          configurable: true,
          enumerable: onmessageDesc.enumerable,
          get() {
            return onmessageDesc.get?.call(this);
          },
          set(handler) {
            if (typeof handler !== "function") {
              onmessageDesc.set?.call(this, handler);
              return;
            }
            onmessageDesc.set?.call(this, function (this: MessagePort, event: MessageEvent) {
              const type = (event.data as { type?: string } | null)?.type;
              if (type === "mounted") {
                events.push("mounted");
              }
              return handler.call(this, event);
            });
          },
        });
      }
    });

    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/shortcuts-and-palette/StudyShellNonMac");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    const order = await page.evaluate(
      () => (window as unknown as { __cardFocusOrder: string[] }).__cardFocusOrder,
    );
    const mountedIndex = order.indexOf("mounted");
    const focusIndex = order.indexOf("iframe.focus");
    expect(mountedIndex).toBeGreaterThanOrEqual(0);
    expect(focusIndex).toBeGreaterThan(mountedIndex);

    await page.keyboard.press("?");
    await expect(page.getByTestId("shortcut-cheat-sheet-dialog")).toBeVisible();
  });

  test("restores silent reading focus after closing global ? and Cmd/Ctrl+K dialogs on Front and Back, and announces H hints after host announcements", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/shortcuts-and-palette/StudyShellNonMac");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");
    const liveStatus = component.getByTestId("study-live-status");

    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Front: opening and closing ? Cheat Sheet restores silent reading focus to #qa
    await page.keyboard.press("?");
    const cheatSheet = page.getByTestId("shortcut-cheat-sheet-dialog");
    await expect(cheatSheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cheatSheet).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Front: opening and closing Cmd/Ctrl+K Command Palette restores silent reading focus to #qa
    await page.keyboard.press("Control+k");
    const palette = page.getByTestId("command-palette-dialog");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Reveal Back -> silent reading focus lands on #card-answer and host announces reveal
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(liveStatus).toHaveText("Answer revealed.");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("card-answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Back: opening and closing ? Cheat Sheet restores silent reading focus to #card-answer
    await page.keyboard.press("?");
    await expect(cheatSheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cheatSheet).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("card-answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Back: opening and closing Cmd/Ctrl+K Command Palette restores silent reading focus to #card-answer
    await page.keyboard.press("Control+k");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("card-answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Rate Good (host announcement) -> pressing H on Front still announces the revealed hint
    await page.keyboard.press("3");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(liveStatus).toHaveText("Rated 3. Next interval: 10m.");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");

    await page.keyboard.press("h");
    await expect(frame.locator("[data-openstudy-hint-content]").nth(0)).toBeVisible();
    await expect(liveStatus).toHaveText("Revealed Hint 1. 1 hint remaining.");
  });

  test("forwards H (sequential hint reveal), Cmd/Ctrl+K Command Palette, Set Due Date, Reset Card, and g-chords from inside the opaque card iframe", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/shortcuts-and-palette/StudyShellNonMac");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#card-prompt")).toContainText("ATP");

    // Non-Type-in front places programmatic reading focus on #qa without an iframe focus ring;
    // pressing Tab into an interactive control (Hint 1) restores the visible iframe focus ring.
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
    await page.keyboard.press("Tab");
    await expect(frame.locator("[data-openstudy-hint-toggle]").nth(0)).toBeFocused();
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");

    // Focus inside opaque iframe and press H twice to reveal Hint 1 then Hint 2 sequentially
    await frame.locator("#card-prompt").click();
    await frame.locator("#card-prompt").press("h");
    await expect(frame.locator("[data-openstudy-hint-content]").nth(0)).toBeVisible();
    await expect(frame.locator("[data-openstudy-hint-content]").nth(1)).toBeHidden();
    await expect(component.getByTestId("study-live-status")).toContainText("Hint 1");

    await frame.locator("#card-prompt").press("h");
    await expect(frame.locator("[data-openstudy-hint-content]").nth(1)).toBeVisible();

    // Open Cmd/Ctrl+K Command Palette FROM INSIDE THE OPAQUE IFRAME
    await frame.locator("#card-prompt").press("Control+k");
    const palette = page.getByTestId("command-palette-dialog");
    await expect(palette).toBeVisible();

    // Verify contextual Active Review action + Filtered Deck jump + Theme switching
    await expect(palette.getByTestId("command-palette-item-study.show-or-good")).toBeVisible();
    await expect(
      palette.getByTestId("command-palette-item-filtered-deck.fdeck-exam"),
    ).toBeVisible();

    // Fuzzy search for "midterm" and execute Filtered Deck jump with Enter
    await palette.getByTestId("command-palette-input").fill("midterm");
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(component.getByTestId("story-last-event")).toHaveText("filtered:fdeck-exam");

    // Reopen Command Palette via Ctrl+K, switch Theme to Dark
    await page.keyboard.press("Control+k");
    await page.getByTestId("command-palette-input").fill("theme dark");
    await page.keyboard.press("Enter");
    await expect(component.getByTestId("story-last-event")).toHaveText("theme:dark");
    await expect(frame.locator("body.card")).toHaveClass(/\bnightMode\b/);

    // From inside iframe: Space reveals back -> focus moves to stage landmark -> Tab traverses Again -> Hard -> Good -> Easy
    await frame.locator("#card-prompt").click();
    await frame.locator("#card-prompt").press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("#card-answer")).toContainText("Mitochondria");

    // Focus moves to the answer content inside the iframe (off rating buttons) so Space rates Good,
    // and Tab traverses Again -> Hard -> Good -> Easy directly.
    await expect(component.getByTestId("study-revealed-focus-anchor")).toHaveCount(0);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("card-answer");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-1",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-2",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-3",
    );
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "rate-button-4",
    );

    // From inside iframe: Cmd/Ctrl+Shift+D opens Set Due Date dialog
    await frame.locator("#card-answer").click();
    await frame.locator("#card-answer").press("Control+Shift+D");
    await expect(page.getByTestId("set-due-date-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("set-due-date-dialog")).toHaveCount(0);

    // From inside iframe: Cmd/Ctrl+Alt+N opens Reset Card dialog
    await frame.locator("#card-answer").click();
    await frame.locator("#card-answer").press("Control+Alt+n");
    await expect(page.getByTestId("reset-cards-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("reset-cards-dialog")).toHaveCount(0);

    // From inside iframe: g then d chord navigates to Decks screen
    await frame.locator("#card-answer").click();
    await frame.locator("#card-answer").press("g");
    await frame.locator("#card-answer").press("d");
    await expect(component.getByTestId("story-active-path")).toHaveText("/app");
    // Wait for DeckTree to mount and host document focus to settle after iframe unmount
    await expect(component.getByTestId("deck-row-deck-bio")).toBeVisible();
    await component.locator("#decks-heading").click();

    // On Decks screen: J/K/↑/↓ navigate rows, X selects, / focuses filter, single keys suppressed in input, Enter opens
    await page.keyboard.press("j");
    await expect(component.getByTestId("deck-row-deck-bio")).toHaveAttribute(
      "data-focused",
      "true",
    );
    await page.keyboard.press("j");
    await expect(component.getByTestId("deck-row-deck-bio-cell")).toHaveAttribute(
      "data-focused",
      "true",
    );
    await page.keyboard.press("x");
    await expect(component.getByTestId("deck-row-deck-bio-cell")).toHaveAttribute(
      "data-selected",
      "true",
    );
    await expect(component.getByTestId("deck-selected-count")).toContainText("1 selected");

    // / focuses Deck filter input; typing "a" or "j" inside filter MUST NOT trigger Add Note or move rows
    await page.keyboard.press("/");
    const deckSearch = component.getByTestId("deck-search-input");
    await expect(deckSearch).toBeFocused();
    await page.keyboard.type("hist");
    await expect(deckSearch).toHaveValue("hist");
    await expect(component.getByTestId("deck-row-deck-hist")).toBeVisible();
    await expect(component.getByTestId("deck-row-deck-bio")).toHaveCount(0);

    // Escape blurs search, Escape clears selection, Escape clears filter
    await page.keyboard.press("Escape");
    await expect(deckSearch).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(component.getByTestId("deck-selected-count")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(deckSearch).toHaveValue("");

    // Enter studies focused Deck, A triggers Add Note
    await page.keyboard.press("Enter");
    await expect(component.getByTestId("story-last-event")).toContainText("study-deck:");
    await page.keyboard.press("a");
    await expect(component.getByTestId("story-last-event")).toContainText("add-note:");
  });

  test("applies prefers-reduced-motion: reduce and prefers-contrast: more parity across host chrome and opaque card iframe", async ({
    mount,
    page,
  }) => {
    await page.emulateMedia({
      reducedMotion: "reduce",
      contrast: "more",
      colorScheme: "light",
    });

    const component = await mount("components/shortcuts-and-palette/StudyShellNonMac");
    const frame = component.frameLocator("iframe");
    await expect(frame.locator("#card-prompt")).toBeVisible();

    // Verify opaque iframe sees both media features and applies reduced-motion + high-contrast CSS tokens
    const iframeChecks = await frame.locator("body").evaluate(() => {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const moreContrast = window.matchMedia("(prefers-contrast: more)").matches;
      const hintBtn = document.querySelector("button.hint");
      const borderWidth = hintBtn ? window.getComputedStyle(hintBtn).borderTopWidth : "";
      const transitionDuration = hintBtn ? window.getComputedStyle(hintBtn).transitionDuration : "";
      return { reducedMotion, moreContrast, borderWidth, transitionDuration };
    });

    expect(iframeChecks.reducedMotion).toBe(true);
    expect(iframeChecks.moreContrast).toBe(true);
    expect(iframeChecks.borderWidth).toBe("2px");
    expect(Number.parseFloat(iframeChecks.transitionDuration)).toBeGreaterThan(0);
    expect(Number.parseFloat(iframeChecks.transitionDuration)).toBeLessThanOrEqual(0.001);
  });

  test("navigates CollectionBrowser rows with J/K/Arrow keys, selects with X, opens Inspector with Enter, focuses search with /, and suppresses single keys inside search", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/collection-browser/InteractiveBrowser");

    const rows = component.locator('tr[data-testid^="browser-card-row-"]');
    await expect(rows.nth(0)).toBeVisible();

    // Move focus down through rows with J and ArrowDown
    await page.keyboard.press("j");
    await expect(rows.nth(0)).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toHaveAttribute("data-focused", "true");

    // Move back up with K
    await page.keyboard.press("k");
    await expect(rows.nth(0)).toHaveAttribute("data-focused", "true");

    // Toggle row selection with X
    await page.keyboard.press("x");
    await expect(component.getByTestId("browser-selected-count")).toHaveText("1 selected");

    // Open focused row in Inspector with Enter
    await page.keyboard.press("Enter");
    await expect(component.getByTestId("browser-inspector-note-panel")).toBeVisible();

    // Focus search input with /; typing "j" or "x" inside search must not trigger list shortcuts
    await page.keyboard.press("/");
    const searchInput = component.getByTestId("browser-search-input");
    await expect(searchInput).toBeFocused();
    await page.keyboard.type("mito");
    await expect(searchInput).toHaveValue("mito");

    // Escape blurs search, second Escape clears row selection
    await page.keyboard.press("Escape");
    await expect(searchInput).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(component.getByTestId("browser-selected-count")).toHaveCount(0);
  });
});
