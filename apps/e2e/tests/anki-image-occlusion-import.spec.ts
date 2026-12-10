import {
  buildImageOcclusionEnhancedFixture,
  buildNativeImageOcclusionFixture,
} from "@openstudy/anki-interop/image-occlusion-fixtures";
import { expect, type Page, test } from "@playwright/test";
import { startHttpsOpenStudyServer } from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { pinSafeStudyDayRollover } from "./study-day-rollover";

async function importAndStudy(
  page: Page,
  origin: string,
  bytes: Uint8Array,
  deckName: string,
  preflightReason: RegExp,
  count = 2,
) {
  await page.goto(`${origin}/app/import-export`);
  await page.getByLabel("Anki archive").setInputFiles({
    name: "occlusion.apkg",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  await page.getByRole("button", { name: "Review archive" }).click();
  await expect(page.getByRole("heading", { name: "Preflight report" })).toBeVisible();
  await expect(page.getByText(preflightReason)).toBeVisible();
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
  const response = await page.request.get(`${origin}/api/collection/overview`);
  const { overview } = await response.json();
  const deck = overview.decks.find(({ path }: { path: string }) => path === deckName);
  expect(deck?.counts.totalCards).toBe(count);
  await page.goto(`${origin}/app/study?deckId=${deck.id}`);
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  return page.frameLocator("iframe");
}

test("studies imported native Anki IO and stock IO Enhanced in the opaque iframe (#65)", async ({
  browser,
}) => {
  const server = await startHttpsOpenStudyServer({ mode: "local" });
  const password = "e2e-anki-occlusion-password";
  const email = "occlusion@openstudy.test";
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const account = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        email,
        "--name",
        "Occlusion Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(account.exitCode).toBe(0);
    const page = await context.newPage();
    const errors = attachPageErrorGuard(page);
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await pinSafeStudyDayRollover(page.request, server.origin);

    const native = await importAndStudy(
      page,
      server.origin,
      buildNativeImageOcclusionFixture(),
      "Native IO",
      /mask appearance can differ after rendering and quantization/,
    );
    const nativeStage = native.locator("[data-openstudy-io-stage]");
    await expect(nativeStage).toHaveAttribute("data-openstudy-io-active-group", "c1");
    await expect
      .poll(() =>
        native
          .locator("[data-openstudy-io-image]")
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(100);
    await expect(
      native.locator('polygon[data-io-role="target"][data-io-visible="true"]'),
    ).toHaveCount(2);
    const rotatedRectangle = native.locator('polygon[data-io-shape-id="anki-io-shape-1"]');
    await expect(rotatedRectangle).toHaveAttribute("points", "30,5 30,25 20,25 20,5");
    await expect(rotatedRectangle).toHaveCSS("opacity", "1");
    const sibling = native.locator('ellipse[data-io-role="sibling"]');
    await expect(sibling).toHaveAttribute("transform", "rotate(90 50 15)");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(nativeStage).toHaveAttribute("data-openstudy-io-side", "back");
    await expect(native.getByText("Back information")).toBeVisible();
    await expect(native.locator('[data-io-role="target"][data-io-visible="false"]')).toHaveCount(2);
    await expect(sibling).toHaveAttribute("data-io-visible", "true");
    await native.getByRole("button", { name: /Toggle Masks/ }).click();
    await expect(sibling).toHaveAttribute("data-io-visible", "false");
    await page.keyboard.press("e");
    await expect(page.getByTestId("image-occlusion-editor")).toBeVisible();

    const enhanced = await importAndStudy(
      page,
      server.origin,
      buildImageOcclusionEnhancedFixture(),
      "Enhanced IO",
      /SVG masks rasterized to PNG/,
    );
    const base = enhanced.locator("#io-original > img");
    const overlay = enhanced.locator("#io-overlay > img");
    await expect(enhanced.getByText(/^Enhanced [12]$/)).toBeVisible();
    await expect(base).toBeVisible();
    await expect(overlay).toBeVisible();
    await expect
      .poll(() => overlay.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(100);
    await expect
      .poll(() => base.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(100);
    expect(await overlay.boundingBox()).toEqual(await base.boundingBox());
    const front = await overlay.getAttribute("src");
    expect(front).toContain("/api/media/");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(enhanced.getByText("Remarks", { exact: true }).last()).toBeVisible();
    await expect(base).toBeVisible();
    await expect(overlay).toBeVisible();
    await expect
      .poll(() => overlay.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(100);
    expect(await overlay.getAttribute("src")).not.toBe(front);
    expect(await overlay.boundingBox()).toEqual(await base.boundingBox());
    await enhanced.getByRole("button", { name: "Toggle Masks" }).click();
    await expect(overlay).toBeHidden();
    await expect(base).toBeVisible();
    await enhanced.getByRole("button", { name: "Toggle Masks" }).click();
    await expect(overlay).toBeVisible();
    await page.keyboard.press("e");
    await expect(page.getByRole("dialog", { name: "Edit Note" })).toBeVisible();
    await expect(page.getByTestId("image-occlusion-editor")).toHaveCount(0);
    const converted = await importAndStudy(
      page,
      server.origin,
      buildImageOcclusionEnhancedFixture({ singleTarget: "oa" }),
      "Enhanced Native IO",
      /converted to editable Image Occlusion/,
      1,
    );
    const convertedTarget = converted.locator('rect[data-io-role="target"]');
    await expect(convertedTarget).toHaveAttribute("x", "10");
    await expect(convertedTarget).toHaveAttribute("width", "20");
    await expect(convertedTarget).toHaveAttribute("data-io-visible", "true");
    await expect(convertedTarget).toHaveCSS("fill", "rgb(255, 126, 126)");
    await expect(convertedTarget).toHaveCSS("opacity", "1");
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(convertedTarget).toHaveAttribute("data-io-visible", "false");
    await expect(convertedTarget).toHaveCSS("fill", "rgba(0, 0, 0, 0)");
    await expect(converted.getByText("Remarks")).toBeVisible();
    await page.keyboard.press("e");
    await expect(page.getByTestId("image-occlusion-editor")).toBeVisible();
    errors.assertClean();
  } finally {
    await context.close();
    await server.stop();
  }
});
