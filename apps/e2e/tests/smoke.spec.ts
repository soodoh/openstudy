import { expect, test } from "@playwright/test";

test("boots the built Nitro Bun server, serves SSR HTML, and hydrates cleanly", async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  const response = await page.goto("/");
  expect(response?.status()).toBe(200);

  await expect(page.getByRole("heading", { name: "OpenStudy" })).toBeVisible();
  const verifyButton = page.getByRole("button", { name: "Verify hydration" });
  await expect(verifyButton).toBeVisible();
  await expect(verifyButton).toHaveCSS("border-radius", "6px");

  await verifyButton.click();
  await expect(page.getByTestId("hydration-count")).toHaveText("Checks: 1");
  expect(pageErrors).toEqual([]);
});
