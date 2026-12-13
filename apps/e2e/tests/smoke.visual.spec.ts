import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, test } from "@playwright/test";
import { attachPageErrorGuard } from "./page-error-guard";

test("renders the hydrated OpenStudy home page", async ({ page }) => {
  const guard = attachPageErrorGuard(page);
  await pinVisualClock(page);

  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "OpenStudy" })).toBeVisible();
  await waitForVisualReady(page);

  await expect(page).toHaveScreenshot("home.png");
  guard.assertClean();
});
