import { expect, test } from "@playwright/test";

test.describe("Adaptive AppShell stories", () => {
  test("desktop sidebar renders primary nav, + Add Note, utilities, collapses/expands, and gates Admin menu item by role", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    // Admin user view
    const adminShell = await mount("components/app-shell/DesktopAdmin");
    const sidebar = adminShell.locator('aside[aria-label="Navigation sidebar"]');
    await expect(sidebar).toBeVisible();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    // Primary nav items & aria-current
    const primaryNav = sidebar.getByRole("navigation", { name: "Primary navigation" });
    await expect(primaryNav.getByRole("link", { name: "Decks" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(primaryNav.getByRole("link", { name: "Browser" })).toBeVisible();
    await expect(primaryNav.getByRole("link", { name: "Stats" })).toBeVisible();
    await expect(primaryNav.getByRole("link", { name: "Sync Hub" })).toBeVisible();

    // + Add Note slot
    await expect(sidebar.getByRole("button", { name: "+ Add Note" })).toBeVisible();

    // Collection utility links
    const utilityNav = sidebar.getByRole("navigation", { name: "Collection utilities" });
    await expect(utilityNav.getByRole("link", { name: "Trash" })).toBeVisible();
    await expect(utilityNav.getByRole("link", { name: "Note Types" })).toBeVisible();
    await expect(utilityNav.getByRole("link", { name: "Deck Presets" })).toBeVisible();
    await expect(utilityNav.getByRole("link", { name: "Import / Export" })).toBeVisible();

    // Mobile bottom bar is hidden on desktop
    await expect(adminShell.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();

    // Collapse & expand sidebar
    const expandedBox = await sidebar.boundingBox();
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");
    await expect
      .poll(async () => (await sidebar.boundingBox())?.width ?? 999)
      .toBeLessThan(expandedBox?.width ?? 0);

    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    // Footer User menu includes Admin when authorized
    await sidebar.getByRole("button", { name: /User menu/i }).click();
    const userMenu = adminShell.getByRole("menu");
    await expect(userMenu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
    await expect(userMenu.getByRole("menuitem", { name: "API Tokens" })).toBeVisible();
    await expect(userMenu.getByRole("menuitem", { name: "Admin" })).toBeVisible();
    await expect(userMenu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();

    // Non-admin user MUST NOT see Admin menu item
    const learnerShell = await mount("components/app-shell/DesktopUser");
    await learnerShell
      .locator('aside[aria-label="Navigation sidebar"]')
      .getByRole("button", { name: /User menu/i })
      .click();
    const learnerMenu = learnerShell.getByRole("menu");
    await expect(learnerMenu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
    await expect(learnerMenu.getByRole("menuitem", { name: "API Tokens" })).toBeVisible();
    await expect(learnerMenu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await expect(learnerMenu.getByRole("menuitem", { name: "Admin" })).toHaveCount(0);
  });

  test("mobile viewport renders 4-tab bottom bar with aria-current and >=44x44px hit targets plus empty Decks landing view", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const mobileShell = await mount("components/app-shell/MobileDecks");

    // Desktop sidebar is hidden on mobile
    await expect(mobileShell.locator('aside[aria-label="Navigation sidebar"]')).toBeHidden();

    // Empty Decks landing view is visible
    await expect(mobileShell.getByRole("heading", { name: "Decks", exact: true })).toBeVisible();
    await expect(mobileShell.getByText(/No decks yet/i)).toBeVisible();

    // Mobile 4-tab bottom bar
    const mobileNav = mobileShell.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();

    const tabs = ["Decks", "Study", "Sync Hub", "User"];
    for (const label of tabs) {
      const tab = mobileNav.getByRole("link", { name: label });
      await expect(tab).toBeVisible();
      const box = await tab.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    await expect(mobileNav.getByRole("link", { name: "Decks" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(mobileNav.getByRole("link", { name: "Study" })).not.toHaveAttribute(
      "aria-current",
      "page",
    );

    // Switching active tab updates aria-current="page"
    await mobileNav.getByRole("link", { name: "Sync Hub" }).click();
    await expect(mobileNav.getByRole("link", { name: "Sync Hub" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(mobileNav.getByRole("link", { name: "Decks" })).not.toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("distractionFree hides desktop sidebar and mobile bottom tab bar while keeping main content accessible", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const desktopStudy = await mount("components/app-shell/DistractionFreeStudy");
    await expect(desktopStudy.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
    await expect(desktopStudy.getByRole("navigation", { name: "Mobile navigation" })).toHaveCount(
      0,
    );
    await expect(desktopStudy.getByTestId("study-canvas")).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileStudy = await mount("components/app-shell/DistractionFreeStudy");
    await expect(mobileStudy.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
    await expect(mobileStudy.getByRole("navigation", { name: "Mobile navigation" })).toHaveCount(0);
    await expect(mobileStudy.getByTestId("study-canvas")).toBeVisible();
  });
});
