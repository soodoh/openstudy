import { expect, test } from "@playwright/test";

test.describe("Modal shell, focus trap, busy guards, stacking & iframe coordination", () => {
  test("manages default & initialFocusRef placement, Tab/Shift+Tab wrap, busy Escape absorption, disabled-controls Tab fallback, and trigger restoration", async ({
    mount,
    page,
  }) => {
    let releaseBusy: () => void = () => {};
    const busyStarted = new Promise<void>((resolve) => {
      void page.route("**/__story/modal-busy", async (route) => {
        resolve();
        await new Promise<void>((done) => {
          releaseBusy = done;
        });
        await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      });
    });

    const component = await mount("components/modal/FocusTrapAndBusyModal");
    const openDefaultBtn = component.getByRole("button", { name: "Open default modal" });
    const openPreferredBtn = component.getByRole("button", {
      name: "Open modal with initialFocusRef",
    });

    // 1. Default initial focus lands on first focusable control; Tab / Shift+Tab wrap inside dialog
    await openDefaultBtn.click();
    const defaultModal = component.getByTestId("default-focus-modal");
    await expect(defaultModal).toBeVisible();
    const firstAction = defaultModal.getByRole("button", { name: "First action" });
    const secondAction = defaultModal.getByRole("button", { name: "Second action" });
    await expect(firstAction).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(secondAction).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(firstAction).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(secondAction).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(firstAction).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(defaultModal).toHaveCount(0);
    await expect(openDefaultBtn).toBeFocused();
    await expect(component.getByTestId("underlying-escape-count")).toHaveText("0");

    // 2. initialFocusRef lands on preferred control; dismissible={false} with all controls disabled
    await openPreferredBtn.click();
    const busyModal = component.getByTestId("busy-modal");
    await expect(busyModal).toBeVisible();
    const startBusyBtn = busyModal.getByRole("button", { name: "Start busy" });
    await expect(startBusyBtn).toBeFocused();

    await startBusyBtn.click();
    await busyStarted;
    await expect(busyModal.getByRole("button", { name: "Working..." })).toBeDisabled();

    // Backdrop click is blocked while busy
    const backdrop = component.getByRole("button", { name: "Close busy modal backdrop" });
    await expect(backdrop).toBeDisabled();
    await backdrop.click({ force: true });
    await expect(busyModal).toBeVisible();

    // Escape is absorbed while busy without closing modal or firing underlying global.escape
    await page.keyboard.press("Escape");
    await expect(busyModal).toBeVisible();
    await expect(component.getByTestId("underlying-escape-count")).toHaveText("0");

    // Tab / Shift+Tab while all inner controls are disabled keep focus on the tabIndex={-1} panel
    await page.keyboard.press("Tab");
    await expect(busyModal).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(busyModal).toBeFocused();

    // Releasing busy flips dismissible back to true without losing original trigger
    releaseBusy();
    await expect(busyModal.getByRole("button", { name: "Start busy" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(busyModal).toHaveCount(0);
    await expect(openPreferredBtn).toBeFocused();
    await expect(component.getByTestId("underlying-escape-count")).toHaveText("0");

    // Once no modal is open, Escape reaches underlying global.escape handler
    await page.keyboard.press("Escape");
    await expect(component.getByTestId("underlying-escape-count")).toHaveText("1");
  });

  test("coordinates stacked dialog + alertdialog (Tab trap, inner Escape with/without returnFocusRef, disconnected fallback, outer restore, simultaneous close)", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/modal/StackedDialogAndAlertDialog");
    const openOuterBtn = component.getByRole("button", { name: "Open outer dialog" });
    await openOuterBtn.click();

    const outerDialog = component.getByTestId("outer-dialog");
    await expect(outerDialog).toBeVisible();

    // 1. Auto-captured trigger (no returnFocusRef) + inner Tab trap + z-[60] stacking
    const openAutoInnerBtn = outerDialog.getByRole("button", { name: "Open inner (auto trigger)" });
    await openAutoInnerBtn.click();

    const innerAlert = outerDialog.getByTestId("inner-alertdialog");
    await expect(innerAlert).toBeVisible();
    await expect(innerAlert).toHaveAttribute("role", "alertdialog");
    const stackingZ = await innerAlert.evaluate((el) =>
      Number.parseInt(window.getComputedStyle(el.parentElement as HTMLElement).zIndex, 10),
    );
    expect(stackingZ).toBe(60);

    const keepEditingBtn = innerAlert.getByRole("button", { name: "Keep editing" });
    const confirmCloseBothBtn = innerAlert.getByRole("button", {
      name: "Confirm and close both",
    });
    await expect(keepEditingBtn).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(confirmCloseBothBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(keepEditingBtn).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(confirmCloseBothBtn).toBeFocused();

    // Escape closes ONLY inner alertdialog and restores focus to auto trigger inside outer dialog
    await page.keyboard.press("Escape");
    await expect(innerAlert).toHaveCount(0);
    await expect(outerDialog).toBeVisible();
    await expect(openAutoInnerBtn).toBeFocused();

    // 2. Explicit returnFocusRef restores to custom target inside outer dialog
    const openExplicitInnerBtn = outerDialog.getByRole("button", {
      name: "Open inner (explicit returnFocusRef)",
    });
    const customReturnBtn = outerDialog.getByRole("button", { name: "Custom return target" });
    await openExplicitInnerBtn.click();
    await expect(innerAlert).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(innerAlert).toHaveCount(0);
    await expect(outerDialog).toBeVisible();
    await expect(customReturnBtn).toBeFocused();

    // 3. Disconnected inner trigger falls back to focusing outer dialog container
    const openDisconnectInnerBtn = outerDialog.getByRole("button", {
      name: "Open inner (disconnect trigger)",
    });
    await openDisconnectInnerBtn.click();
    await expect(innerAlert).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(innerAlert).toHaveCount(0);
    await expect(outerDialog).toBeVisible();
    await expect(outerDialog).toBeFocused();

    // 4. Closing outer dialog restores focus to page trigger
    await page.keyboard.press("Escape");
    await expect(outerDialog).toHaveCount(0);
    await expect(openOuterBtn).toBeFocused();

    // 5. Simultaneous parent + child close restores focus to outer page trigger
    await openOuterBtn.click();
    await expect(outerDialog).toBeVisible();
    await outerDialog.getByRole("button", { name: "Open inner (auto trigger)" }).click();
    await expect(innerAlert).toBeVisible();
    await innerAlert.getByRole("button", { name: "Confirm and close both" }).click();
    await expect(innerAlert).toHaveCount(0);
    await expect(outerDialog).toHaveCount(0);
    await expect(openOuterBtn).toBeFocused();
  });

  test("excludes interactive backdrop from Tab order, dismisses on click, and renders non-interactive backdrop when closeOnBackdrop={false}", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/modal/BackdropSemantics");

    // 1. Interactive backdrop has tabIndex={-1}, stays out of Tab order, and dismisses on click
    const openInteractiveBtn = component.getByRole("button", {
      name: "Open interactive backdrop modal",
    });
    await openInteractiveBtn.click();

    const interactiveModal = component.getByTestId("interactive-backdrop-modal");
    const backdropBtn = component.getByRole("button", {
      name: "Dismiss interactive modal backdrop",
    });
    const buttonA = interactiveModal.getByRole("button", { name: "Button A" });
    const buttonB = interactiveModal.getByRole("button", { name: "Button B" });

    await expect(backdropBtn).toHaveAttribute("tabindex", "-1");
    await expect(buttonA).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(buttonB).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(buttonA).toBeFocused();

    await backdropBtn.click({ position: { x: 8, y: 8 } });
    await expect(interactiveModal).toHaveCount(0);
    await expect(openInteractiveBtn).toBeFocused();

    // 2. closeOnBackdrop={false} renders non-interactive backdrop div (no backdrop button)
    const openStaticBtn = component.getByRole("button", { name: "Open static backdrop modal" });
    await openStaticBtn.click();

    const staticModal = component.getByTestId("static-backdrop-modal");
    await expect(staticModal).toBeVisible();
    const staticOverlay = staticModal.locator("..");
    await expect(staticOverlay.locator(":scope > button")).toHaveCount(0);
    await expect(staticOverlay.locator(':scope > div[aria-hidden="true"]')).toHaveCount(1);

    // Clicking the backdrop corner does not dismiss
    await page.mouse.click(8, 8);
    await expect(staticModal).toBeVisible();

    // Escape still dismisses and restores focus to trigger
    await page.keyboard.press("Escape");
    await expect(staticModal).toHaveCount(0);
    await expect(openStaticBtn).toBeFocused();
  });

  for (const useProvider of [true, false]) {
    test(`absorbs CardStage iframe-forwarded Escape while Modal is busy and restores silent reading focus when empty (provider=${String(useProvider)})`, async ({
      mount,
      page,
    }) => {
      let releaseBusy: () => void = () => {};
      const busyStarted = new Promise<void>((resolve) => {
        void page.route("**/__story/iframe-modal-busy", async (route) => {
          resolve();
          await new Promise<void>((done) => {
            releaseBusy = done;
          });
          await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        });
      });

      const component = await mount("components/modal/CardStageIframeModal", { useProvider });
      const iframe = component.locator("iframe");
      const frame = component.frameLocator("iframe");

      // Wait for CardStage silent reading focus to land on #qa inside iframe
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
        .toBe(true);
      await expect
        .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
        .toBe("qa");
      await expect(iframe).toHaveAttribute("data-frame-focused", "false");

      // Open modal via shortcut forwarded from inside the opaque iframe
      await page.keyboard.press("?");
      const modal = component.getByTestId("iframe-modal");
      await expect(modal).toBeVisible();

      // Enter busy (dismissible={false}) state
      await modal.getByRole("button", { name: "Start busy" }).click();
      await busyStarted;
      await expect(modal.getByRole("button", { name: "Saving..." })).toBeDisabled();

      // Forward Escape directly from inside the opaque iframe while modal is busy -> must be absorbed
      await frame.locator("body").evaluate(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await expect(modal).toBeVisible();
      await expect(component.getByTestId("iframe-underlying-escape-count")).toHaveText("0");

      // Release busy -> iframe-forwarded Escape now dismisses the modal and restores silent reading focus
      releaseBusy();
      await expect(modal.getByRole("button", { name: "Start busy" })).toBeEnabled();

      await frame.locator("body").evaluate(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await expect(modal).toHaveCount(0);
      await expect(component.getByTestId("iframe-underlying-escape-count")).toHaveText("0");

      // Silent reading focus restored inside CardStage iframe
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.tagName === "IFRAME"))
        .toBe(true);
      await expect
        .poll(async () => frame.locator("body").evaluate(() => document.activeElement?.id))
        .toBe("qa");
      await expect(iframe).toHaveAttribute("data-frame-focused", "false");

      // With stack empty, iframe-forwarded Escape now reaches the underlying global.escape handler
      await page.keyboard.press("Escape");
      await expect(component.getByTestId("iframe-underlying-escape-count")).toHaveText("1");
    });
  }

  test("skips deferred rAF focus pass when a sibling overlay opens before the first modal's frame fires", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/modal/DeferredRafTopmostGuard");
    await component.getByRole("button", { name: "Open sibling A then B before rAF" }).click();

    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => resolve());
          });
        }),
    );

    const siblingA = component.getByTestId("sibling-modal-a");
    const siblingB = component.getByTestId("sibling-modal-b");
    await expect(siblingA).toBeVisible();
    await expect(siblingB).toBeVisible();
    await expect(siblingB.getByRole("button", { name: "Sibling B action" })).toBeFocused();
    await expect(component.getByTestId("sibling-focus-steal-count")).toHaveText("0");

    await page.keyboard.press("Escape");
    await expect(siblingB).toHaveCount(0);
    await expect(siblingA).toBeVisible();
  });

  test("skips deferred rAF focus pass when a nested modal opens before an outer modal with initialFocusRef runs its frame", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/modal/DeferredRafTopmostGuard");
    await component
      .getByRole("button", { name: "Open outer (initialFocusRef) then nested before rAF" })
      .click();

    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => resolve());
          });
        }),
    );

    const outerA = component.getByTestId("nested-outer-modal");
    const nestedB = component.getByTestId("nested-inner-modal");
    await expect(outerA).toBeVisible();
    await expect(nestedB).toBeVisible();
    await expect(nestedB.getByRole("button", { name: "Nested B action" })).toBeFocused();
    await expect(component.getByTestId("nested-focus-steal-count")).toHaveText("0");

    await page.keyboard.press("Escape");
    await expect(nestedB).toHaveCount(0);
    await expect(outerA).toBeVisible();
  });
});
