import { expect, test } from "@playwright/test";

test.describe("ActiveReview & CardInfoDialog browser stories", () => {
  test("completes Type-in diff submission, FSRS rating buttons, keyboard shortcuts, Leech inline Undo, and Card Info modal", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/active-review/InteractiveStudyFlow");

    // Top bar shows Deck path & remaining counts; elapsed timer is hidden by default
    await expect(component.getByRole("heading", { name: "Languages::French" })).toBeVisible();
    await expect(component.getByTestId("study-count-new")).toHaveText("2");
    await expect(component.getByTestId("study-elapsed-timer")).toHaveCount(0);
    await expect(component.getByTestId("study-undo-button")).toBeDisabled();

    // Card 1 is Type-in: Submit Answer dock button + opaque iframe #typeans
    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    await expect(iframe).toHaveAttribute("title", "Card front");
    const frame = component.frameLocator("iframe");
    await expect(frame.locator("input#typeans")).toBeVisible();
    await expect(component.getByRole("button", { name: "Submit Answer" })).toBeVisible();

    // Type answer and submit via dock button -> colored diff & 4 FSRS rating buttons (>=48px tall)
    await frame.locator("input#typeans").fill("Parix");
    await component.getByRole("button", { name: "Submit Answer" }).click();

    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(frame.locator("code#typeans .typeGood").first()).toHaveText("Pari");
    await expect(frame.locator("code#typeans .typeBad").first()).toHaveText("x");
    await expect(frame.locator("code#typeans .typeMissed").last()).toHaveText("s");

    for (const rating of [1, 2, 3, 4] as const) {
      const btn = component.getByTestId(`rate-button-${rating}`);
      await expect(btn).toBeVisible();
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
    }
    await expect(component.getByTestId("rate-interval-4")).toHaveText("4d");

    // Rate Again (1) -> triggers Leech warning alert toast with inline Undo button
    await component.getByTestId("rate-button-1").click();
    const leechToast = component.getByTestId("study-toast");
    await expect(leechToast).toHaveAttribute("role", "alert");
    await expect(leechToast).toContainText("Leech");
    await expect(component.getByTestId("study-undo-button")).toHaveAttribute(
      "title",
      "Undo rating (Again)",
    );

    // Inline Undo restores Card 1 cleanly
    await leechToast.getByRole("button", { name: "Undo" }).click();
    await expect(component.getByTestId("study-count-new")).toHaveText("2");
    await expect(component.getByRole("button", { name: "Submit Answer" })).toBeVisible();

    // Rate Card 1 with Easy (4) via button -> advances to Card 2 (Basic)
    await component.getByRole("button", { name: "Submit Answer" }).click();
    await component.getByTestId("rate-button-4").click();
    await expect(component.getByTestId("study-count-new")).toHaveText("1");
    await expect(frame.locator("#qa")).toContainText("Capital of Japan");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Tabbing from the Front to Show Answer and Shift+Tabbing back into the Card shows the focus ring
    await page.keyboard.press("Tab");
    await expect(component.getByTestId("study-reveal-button")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");

    // Opt-in timer can be toggled via overflow menu
    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByRole("menuitem", { name: "Show timer" }).click();
    await expect(component.getByTestId("study-elapsed-timer")).toBeVisible();

    // Open Card Info via "I" shortcut -> displays metadata, Scheduling State, and badged Review History
    await page.keyboard.press("i");
    const infoDialog = page.getByRole("dialog", { name: "Card Info" });
    await expect(infoDialog).toBeVisible();
    await expect(infoDialog.getByTestId("card-info-home-deck")).toHaveText("Languages::French");
    await expect(infoDialog.getByTestId("card-info-note-type")).toHaveText("Basic");
    await expect(infoDialog.getByTestId("card-info-template")).toHaveText("Card 1");
    await expect(infoDialog.getByTestId("card-info-tags")).toContainText("geo::asia");
    await expect(infoDialog.getByTestId("card-info-review-rows")).toContainText("Undone");
    await expect(infoDialog.getByTestId("card-info-review-rows")).toContainText("Manual");
    await expect(infoDialog.getByTestId("card-info-review-rows")).toContainText("Type-in");

    // Close Card Info via Escape
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);

    // Reveal Basic card via Space -> focus moves to answer, and opening/closing Card Info restores it
    const liveStatus = component.getByTestId("study-live-status");
    await expect(liveStatus).toHaveAttribute("role", "status");
    await expect(liveStatus).toHaveAttribute("aria-live", "polite");
    await expect(liveStatus).toHaveAttribute("aria-atomic", "true");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => document.activeElement?.textContent?.trim()),
      )
      .toBe("Tokyo");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await page.keyboard.press("i");
    await expect(infoDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => document.activeElement?.textContent?.trim()),
      )
      .toBe("Tokyo");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Opening Set Due Date, Reset Card, or Card Info from Card actions menu and cancelling/escaping
    // restores focus to the answer inside the iframe
    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByTestId("study-menu-set-due-date").click();
    const cancelDueDialog = page.getByTestId("set-due-date-dialog");
    await expect(cancelDueDialog).toBeVisible();
    await cancelDueDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(cancelDueDialog).toHaveCount(0);
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => document.activeElement?.textContent?.trim()),
      )
      .toBe("Tokyo");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByTestId("study-menu-reset-card").click();
    const cancelResetDialog = page.getByTestId("reset-cards-dialog");
    await expect(cancelResetDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cancelResetDialog).toHaveCount(0);
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => document.activeElement?.textContent?.trim()),
      )
      .toBe("Tokyo");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByRole("menuitem", { name: "Card Info" }).click();
    await expect(infoDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(infoDialog).toHaveCount(0);
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => document.activeElement?.textContent?.trim()),
      )
      .toBe("Tokyo");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Tabbing from the answer to Again and Shift+Tabbing back into the Card shows the focus ring
    await page.keyboard.press("Tab");
    await expect(component.getByTestId("rate-button-1")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
      .toBe(true);
    await expect(iframe).toHaveAttribute("data-frame-focused", "true");

    // Rate Good (3) via Space -> finishes Deck ("All caught up")
    await page.keyboard.press("Space");
    await expect(component.getByText("All caught up")).toBeVisible();
    await expect(liveStatus).toHaveAttribute("role", "status");
    await expect(liveStatus).toHaveAttribute("aria-atomic", "true");

    // Undo from caught-up screen via Cmd/Ctrl+Z brings Card 2 back
    await page.keyboard.press("Control+z");
    await expect(component.getByRole("button", { name: "Show Answer" })).toBeVisible();

    // Active Review overflow menu: Set Due Date (confirmation dialog) & Undo
    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByTestId("study-menu-set-due-date").click();
    const dueDialog = page.getByTestId("set-due-date-dialog");
    await expect(dueDialog).toBeVisible();
    await dueDialog.getByTestId("set-due-date-input").fill("5!");
    await dueDialog.getByTestId("set-due-date-confirm").click();
    await expect(dueDialog).toHaveCount(0);
    await expect(component.getByTestId("story-action-log")).toHaveText("set_due_date:5-5:true");
    const infoToast = component.getByTestId("study-toast");
    await expect(infoToast).toHaveAttribute("data-toast-tone", "info");
    await expect(infoToast).not.toHaveAttribute("role", "status");
    await expect(infoToast).not.toHaveAttribute("aria-live");
    await component.getByRole("button", { name: "Undo Set Due Date" }).click();

    // Active Review overflow menu: Reset Card (confirmation dialog) & Undo
    await component.getByRole("button", { name: "Card actions" }).click();
    await component.getByTestId("study-menu-reset-card").click();
    const resetDialog = page.getByTestId("reset-cards-dialog");
    await expect(resetDialog).toBeVisible();
    await resetDialog.getByTestId("reset-cards-zero-counts").check();
    await resetDialog.getByTestId("reset-cards-confirm").click();
    await expect(resetDialog).toHaveCount(0);
    await expect(component.getByTestId("story-action-log")).toHaveText("reset_card:true:true");
  });

  test("renders live learn-ahead waiting screen and transitions to early study on button click", async ({
    mount,
  }) => {
    const component = await mount("components/active-review/WaitingLearningScreen");
    await expect(component.getByTestId("study-waiting-learning")).toBeVisible();
    await expect(component.getByTestId("waiting-countdown")).toContainText(/\d{2}:\d{2}/);

    await component.getByRole("button", { name: "Study learning cards early" }).click();
    await expect(component.getByTestId("study-waiting-learning")).toHaveCount(0);
    await expect(component.getByRole("button", { name: "Show Answer" })).toBeVisible();
    await expect(component.getByText("Studying learning cards early")).toBeVisible();
  });

  test("back reveal scrolls host viewport toward #answer without focusing rating buttons", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 520 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const component = await mount("components/active-review/TallAnswerAnchorScroll");

    const iframe = component.locator("iframe");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(component.getByRole("button", { name: "Show Answer" })).toBeVisible();

    // Front programmatic reading focus lands on #qa inside the iframe without drawing an iframe ring
    await expect
      .poll(async () =>
        component
          .frameLocator("iframe")
          .locator("body")
          .evaluate(() => document.activeElement?.id),
      )
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    const initialScrollY = await page.evaluate(() => window.scrollY);
    expect(initialScrollY).toBe(0);

    // Reveal via Space shortcut so no button click triggers browser scroll
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");

    // Host viewport must scroll so #answer is positioned near the top of the viewport (below sticky header),
    // NOT stuck at y=0 behind the sticky header and NOT left off-screen below.
    await expect
      .poll(
        async () => {
          const answerBox = await component.frameLocator("iframe").locator("#answer").boundingBox();
          if (!answerBox) {
            return false;
          }
          const y = Math.round(answerBox.y);
          return y >= 40 && y <= 180;
        },
        { timeout: 5_000 },
      )
      .toBe(true);

    // Focus moves inside the iframe to the answer section (NOT on a rating button and NOT below the card),
    // without drawing a spurious ring around the iframe.
    await expect(component.getByTestId("study-revealed-focus-anchor")).toHaveCount(0);
    await expect
      .poll(async () =>
        component
          .frameLocator("iframe")
          .locator("body")
          .evaluate(() => document.activeElement?.id),
      )
      .toBe("answer-section");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Blurring the iframe must keep data-frame-focused="false" after reading focus clears
    // (regression check: Chromium fires window `focus` before clearing document.activeElement).
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await expect
      .poll(async () =>
        component
          .frameLocator("iframe")
          .locator("body")
          .evaluate(() => document.activeElement?.getAttribute("data-openstudy-reading-focus")),
      )
      .toBeNull();
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
  });

  test("focuses the active Cloze span with a fresh focus event on reveal", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/active-review/ClozeRevealFocus");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    await frame.locator("html").evaluate(() => {
      const state = window as unknown as { __revealFocusEvents?: string[] };
      state.__revealFocusEvents = [];
      document.addEventListener("focusin", (event) => {
        const target = event.target as HTMLElement | null;
        state.__revealFocusEvents?.push(target?.className || target?.id || target?.tagName || "");
      });
    });

    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          cls: document.activeElement?.className,
          text: document.activeElement?.textContent,
          events: (window as unknown as { __revealFocusEvents?: string[] }).__revealFocusEvents,
        })),
      )
      .toEqual({
        cls: "cloze",
        text: "mitochondria",
        events: ["cloze"],
      });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
  });

  test("skips CSS-hidden reveal targets without dropping focus to body", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/active-review/HiddenAnswerRevealFocus");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    // Card 1: #answer { display: none } with plain-text Back -> falls back to #qa with a fresh focus event
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("qa");
    await frame.locator("html").evaluate(() => {
      const state = window as unknown as { __hiddenFocusEvents?: string[] };
      state.__hiddenFocusEvents = [];
      document.addEventListener("focusin", (event) => {
        const target = event.target as HTMLElement | null;
        state.__hiddenFocusEvents?.push(target?.id || target?.tagName || "");
      });
    });
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          id: document.activeElement?.id,
          events: (window as unknown as { __hiddenFocusEvents?: string[] }).__hiddenFocusEvents,
        })),
      )
      .toEqual({ id: "qa", events: ["qa"] });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Card 2: display:none element right after <hr id="answer"> -> skips it and focuses #visible-answer
    await page.keyboard.press("3");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("hidden sibling");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
      .toBe("visible-answer");
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
  });

  test("focuses the Image Occlusion stage above trailing <hr id=answer> when extras are empty", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/active-review/ImageOcclusionNoExtrasRevealFocus");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    await expect(iframe).toHaveAttribute("title", "Card front");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame
          .locator("body")
          .evaluate(() => Boolean(document.activeElement?.hasAttribute("data-openstudy-io-stage"))),
      )
      .toBe(true);
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
  });

  test("emits a new live-region mutation for consecutive identical Undo announcements", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/active-review/RepeatedUndoLiveRegion");
    const liveStatus = component.getByTestId("study-live-status");

    await liveStatus.evaluate((el) => {
      const state = window as unknown as { __undoAnnouncements?: string[] };
      state.__undoAnnouncements = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.addedNodes.length > 0 && el.textContent?.trim()) {
            state.__undoAnnouncements?.push(el.textContent.trim());
          }
        }
      });
      observer.observe(el, { childList: true, subtree: true, characterData: true });
    });

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window as unknown as { __undoAnnouncements?: string[] }).__undoAnnouncements,
        ),
      )
      .toEqual(["Good rating undone.", "Good rating undone."]);
  });

  test("focuses bare media siblings after <hr id=answer> on reveal", async ({ mount, page }) => {
    const component = await mount("components/active-review/BareMediaBackRevealFocus");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");

    // Card 1: bare <img> after <hr id="answer">
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Bare image answer prompt");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          id: document.activeElement?.id,
          tag: document.activeElement?.tagName,
        })),
      )
      .toEqual({ id: "back-image", tag: "IMG" });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Card 2: bare <img> followed by caption <div> focuses the image, not the caption
    await page.keyboard.press("3");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Image with caption prompt");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          id: document.activeElement?.id,
          tag: document.activeElement?.tagName,
        })),
      )
      .toEqual({ id: "back-image-caption", tag: "IMG" });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Card 3: bare <svg> after <hr id="answer">
    await page.keyboard.press("3");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Bare SVG answer prompt");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          id: document.activeElement?.id,
          tag: document.activeElement?.tagName.toLowerCase(),
        })),
      )
      .toEqual({ id: "back-svg", tag: "svg" });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");

    // Card 4: bare <video> without controls after <hr id="answer">
    await page.keyboard.press("3");
    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Bare video answer prompt");
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect
      .poll(async () =>
        frame.locator("body").evaluate(() => ({
          id: document.activeElement?.id,
          tag: document.activeElement?.tagName,
        })),
      )
      .toEqual({ id: "back-video", tag: "VIDEO" });
    await expect(iframe).toHaveAttribute("data-frame-focused", "false");
  });

  test("arbitrates host and internal live-region announcements without shadowing hints after host updates or resurfacing stale hints on Undo", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/active-review/HintThenClearAnnouncementLiveRegion");
    const iframe = component.locator("iframe");
    const frame = component.frameLocator("iframe");
    const liveStatus = component.getByTestId("study-live-status");

    await expect(iframe).toHaveAttribute("title", "Card front");
    await expect(frame.locator("#qa")).toContainText("Largest planet");

    await liveStatus.evaluate((el) => {
      const state = window as unknown as { __liveAnnouncements?: string[] };
      state.__liveAnnouncements = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.addedNodes.length > 0) {
            const text = el.textContent?.trim() ?? "";
            if (text) {
              state.__liveAnnouncements?.push(text);
            }
          }
        }
      });
      observer.observe(el, { childList: true, subtree: true, characterData: true });
    });

    // Card 1: reveal Hint 1 -> internal announcement
    await page.keyboard.press("h");
    await expect(liveStatus).toHaveText("Revealed Hint 1.");

    // Card 1: reveal Back -> host announcement
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(liveStatus).toHaveText("Answer revealed.");

    // Card 1: rate Good -> host announcement and advance to Card 2
    await page.keyboard.press("3");
    await expect(frame.locator("#qa")).toContainText("Red planet");
    await expect(liveStatus).toHaveText("Rated Good. Next interval: 10m.");

    // Card 2: reveal Hint 1 AFTER prior host announcements -> must not be shadowed
    await page.keyboard.press("h");
    await expect(frame.locator("[data-openstudy-hint-content]")).toBeVisible();
    await expect(liveStatus).toHaveText("Revealed Hint 1.");

    // Card 2: reveal Back and Undo -> stale hint text must never resurface
    await page.keyboard.press("Space");
    await expect(iframe).toHaveAttribute("title", "Card back");
    await expect(liveStatus).toHaveText("Answer revealed.");

    await page.keyboard.press("Control+z");
    await expect(frame.locator("#qa")).toContainText("Largest planet");
    await expect(liveStatus).toHaveText("Good rating undone.");

    const announcements = await page.evaluate(
      () => (window as unknown as { __liveAnnouncements?: string[] }).__liveAnnouncements ?? [],
    );
    expect(announcements).toEqual([
      "Revealed Hint 1.",
      "Answer revealed.",
      "Rated Good. Next interval: 10m.",
      "Revealed Hint 1.",
      "Answer revealed.",
      "Good rating undone.",
    ]);
  });
});
