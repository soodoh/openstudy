import { pinVisualClock, waitForVisualReady } from "@openstudy/config/visual";
import { expect, test } from "@playwright/test";

test("renders the primary Button story", async ({ mount, page }) => {
  await pinVisualClock(page);
  const component = await mount("components/button/Primary");

  await expect(component.getByRole("button", { name: "Start studying" })).toBeVisible();
  await waitForVisualReady(page);

  await expect(component).toHaveScreenshot("button-primary.png");
});
