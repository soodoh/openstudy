import { expect, test } from "@playwright/test";

test.describe("3-way ThemeSwitcher story", () => {
  test("defaults to System, follows OS prefers-color-scheme, and switches cleanly between Light and Dark", async ({
    mount,
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });

    const component = await mount("components/theme-switcher/Interactive");
    const systemRadio = component.getByRole("radio", { name: "System" });
    const lightRadio = component.getByRole("radio", { name: "Light" });
    const darkRadio = component.getByRole("radio", { name: "Dark" });

    await expect(systemRadio).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

    // OS switches to dark -> System preference follows dynamically
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    // Explicit Light overrides OS dark mode
    await lightRadio.click();
    await expect(lightRadio).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "light");
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

    // Keyboard arrow right moves to Dark and applies .dark class
    await lightRadio.press("ArrowRight");
    await expect(darkRadio).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-resolved-theme", "dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    // Persisted in localStorage
    const stored = await page.evaluate(() => window.localStorage.getItem("openstudy-theme"));
    expect(stored).toBe("dark");
  });

  test("meets 44x44px minimum touch target dimensions on standard switcher", async ({ mount }) => {
    const component = await mount("components/theme-switcher/Interactive");
    for (const label of ["System", "Light", "Dark"]) {
      const box = await component.getByRole("radio", { name: label }).boundingBox();
      expect(box).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});
