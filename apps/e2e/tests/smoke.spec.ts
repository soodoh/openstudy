import { expect, test } from "@playwright/test";
import { attachPageErrorGuard } from "./page-error-guard";

test("exposes non-cached /health/live and /health/ready probes with terse status", async ({
  request,
}) => {
  const liveGet = await request.get("/health/live");
  expect(liveGet.status()).toBe(200);
  expect(liveGet.headers()["cache-control"]).toBe("no-store");
  expect(await liveGet.json()).toEqual({ status: "ok" });

  const liveHead = await request.head("/health/live");
  expect(liveHead.status()).toBe(200);
  expect(liveHead.headers()["cache-control"]).toBe("no-store");

  const readyGet = await request.get("/health/ready");
  expect(readyGet.status()).toBe(200);
  expect(readyGet.headers()["cache-control"]).toBe("no-store");
  const readyBody = await readyGet.text();
  expect(JSON.parse(readyBody)).toEqual({ status: "ok" });
  expect(readyBody).not.toContain("openstudy.local");
  expect(readyBody).not.toContain("openstudy.db");

  const readyHead = await request.head("/health/ready");
  expect(readyHead.status()).toBe(200);
  expect(readyHead.headers()["cache-control"]).toBe("no-store");
});

test("boots the built Nitro Bun server, serves SSR HTML, and hydrates cleanly", async ({
  page,
}) => {
  const guard = attachPageErrorGuard(page);

  const response = await page.goto("/");
  expect(response?.status()).toBe(200);

  await expect(page.getByRole("heading", { name: "OpenStudy" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Verify hydration" })).toHaveCount(0);
  await expect(page.getByTestId("hydration-count")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("deck delimiter");
  await expect(page.locator("body")).not.toContainText("mature threshold");

  const signInLink = page.getByRole("link", { name: "Sign in" });
  await expect(signInLink).toBeVisible();
  await expect(signInLink).toHaveCSS("border-radius", "6px");

  await signInLink.click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  guard.assertClean();
});
