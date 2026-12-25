import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";
import { chooseTimezone, pinSafeStudyDayRollover } from "./study-day-rollover";

test.describe("Image Occlusion Authoring, Study Viewer, Base-Image Replacement & Orphan Trash E2E (#47)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("authors rect/ellipse/polygon masks with Group/Ungroup, studies with flicker-free Front -> Back reveal, Toggle Masks (G), pan/zoom, replaces base image preserving groups, and confirms Orphaned Card deletion to Trash", async ({
    browser,
  }) => {
    const password = "e2e-image-occlusion-password-001";
    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "io-learner@openstudy.test",
        "--name",
        "IO Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${password}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const errorGuard = attachPageErrorGuard(page);

    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("io-learner@openstudy.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await chooseTimezone(page);
    await pinSafeStudyDayRollover(context.request, server.origin);

    // 1. Open Add Note modal and choose the per-User seeded "Image Occlusion" built-in Note Type
    const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
    await sidebar.getByRole("button", { name: "Add Note" }).click();
    const dialog = page.getByRole("dialog", { name: "Add Note" });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Note Type").selectOption({ label: "Image Occlusion" });
    await expect(dialog.getByTestId("image-occlusion-editor")).toBeVisible();

    // 2. Upload base PNG diagram to private Media Assets
    const fileInput = dialog.getByTestId("io-image-file-input");
    await fileInput.setInputFiles({
      name: "heart-v1.png",
      mimeType: "image/png",
      buffer: createTestPngBytes(360, 220),
    });

    const svg = dialog.getByTestId("io-editor-svg");
    await expect(svg).toBeVisible();
    const firstAssetId = await dialog
      .getByTestId("io-editor-base-image")
      .getAttribute("data-asset-id");
    expect(firstAssetId).toBeTruthy();
    if (!firstAssetId) return;

    const drawBox = await svg.boundingBox();
    expect(drawBox).not.toBeNull();
    if (!drawBox) return;

    // 3. Draw Rectangle, Ellipse, and Polygon masks -> 3 Occlusion Groups -> 3 preview cards
    await page.mouse.move(drawBox.x + drawBox.width * 0.08, drawBox.y + drawBox.height * 0.12);
    await page.mouse.down();
    await page.mouse.move(drawBox.x + drawBox.width * 0.32, drawBox.y + drawBox.height * 0.38, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(dialog.getByTestId("io-group-count")).toHaveText("1");

    await dialog.getByTestId("io-tool-ellipse").click();
    await page.mouse.move(drawBox.x + drawBox.width * 0.42, drawBox.y + drawBox.height * 0.18);
    await page.mouse.down();
    await page.mouse.move(drawBox.x + drawBox.width * 0.66, drawBox.y + drawBox.height * 0.46, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(dialog.getByTestId("io-group-count")).toHaveText("2");

    await dialog.getByTestId("io-tool-polygon").click();
    const polyBox = await svg.boundingBox();
    expect(polyBox).not.toBeNull();
    if (!polyBox) return;
    await svg.click({ position: { x: polyBox.width * 0.72, y: polyBox.height * 0.56 } });
    await svg.click({ position: { x: polyBox.width * 0.92, y: polyBox.height * 0.62 } });
    await svg.click({ position: { x: polyBox.width * 0.82, y: polyBox.height * 0.86 } });
    await dialog.getByTestId("io-finish-polygon-button").click();

    await expect(dialog.getByTestId("io-group-count")).toHaveText("3");
    await expect(dialog.getByTestId("preview-card-count")).toHaveText("3 cards");

    // 4. Select Rect, then Multi-select Ellipse -> Group -> 2 cards; Ungroup -> 3 cards; Group back -> 2 cards
    await dialog.getByTestId("io-tool-select").click();
    const rectShape = svg.locator('[data-shape-kind="rect"]').first();
    const ellipseShape = svg.locator('[data-shape-kind="ellipse"]').first();
    const rectGroupId = await rectShape.getAttribute("data-group-id");
    expect(rectGroupId).toBeTruthy();
    if (!rectGroupId) return;

    await rectShape.click();
    await dialog.getByTestId("io-multiselect-toggle").click();
    await ellipseShape.click();
    await dialog.getByTestId("io-group-button").click();
    await expect(dialog.getByTestId("io-group-count")).toHaveText("2");
    await expect(dialog.getByTestId("preview-card-count")).toHaveText("2 cards");

    await dialog.getByTestId("io-ungroup-button").click();
    await expect(dialog.getByTestId("io-group-count")).toHaveText("3");
    await expect(dialog.getByTestId("preview-card-count")).toHaveText("3 cards");

    await dialog.getByTestId("io-group-button").click();
    await expect(dialog.getByTestId("io-group-count")).toHaveText("2");
    await expect(dialog.getByTestId("preview-card-count")).toHaveText("2 cards");

    // Fill Header and Back Extra
    const headerEditor = dialog.getByLabel("Header", { exact: true });
    await headerEditor.click();
    await headerEditor.pressSequentially("Heart Vessels Quiz");

    const backExtraEditor = dialog.getByLabel("Back Extra", { exact: true });
    await backExtraEditor.click();
    await backExtraEditor.pressSequentially("Major thoracic vessels");

    // Save Note -> creates 2 Cards in Default Deck
    await dialog.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(dialog.getByTestId("note-added-status")).toContainText("2 Cards");
    await dialog.getByRole("button", { name: "Done" }).click();

    // 5. Study the Image Occlusion Card in Active Review
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page).toHaveURL(/\/app\/study/);

    const studyFrame = page.getByTestId("study-card-stage-landmark").frameLocator("iframe");
    const stage = studyFrame.locator("[data-openstudy-io-stage]");
    const baseImg = studyFrame.locator("[data-openstudy-io-image]");

    await expect(stage).toHaveAttribute("data-openstudy-io-side", "front");
    await expect(stage).toHaveAttribute("data-openstudy-io-asset-id", firstAssetId);
    await expect(baseImg).toBeVisible();
    await expect
      .poll(async () =>
        baseImg.evaluate(
          (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
        ),
      )
      .toBe(true);

    // Mark the Front <img> DOM node to prove ZERO base-image flicker on Front -> Back reveal
    await baseImg.evaluate((el) => {
      (el as HTMLImageElement & { __e2eSameImgNode?: boolean }).__e2eSameImgNode = true;
    });

    // Zoom in inside the opaque iframe before reveal
    await studyFrame.locator("[data-openstudy-io-zoom-in]").click();
    await expect(studyFrame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    // Reveal Back inside the same opaque iframe
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "back");
    await expect(studyFrame.locator(".io-extra")).toContainText("Major thoracic vessels");

    // Prove ZERO flicker: exact same <img> DOM node and preserved zoom!
    const sameImgAfterReveal = await baseImg.evaluate((el) =>
      Boolean((el as HTMLImageElement & { __e2eSameImgNode?: boolean }).__e2eSameImgNode),
    );
    expect(sameImgAfterReveal).toBe(true);
    await expect(studyFrame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    // Back Toggle Masks via keyboard shortcut `G` and in-frame button
    const siblingMask = studyFrame.locator('[data-io-role="sibling"]').first();
    await expect(siblingMask).toHaveAttribute("data-io-visible", "true");
    await page.keyboard.press("g");
    await expect(stage).toHaveAttribute("data-openstudy-io-masks-toggled", "true");
    await expect(siblingMask).toHaveAttribute("data-io-visible", "false");

    await studyFrame.locator("[data-openstudy-io-toggle-masks]").click();
    await expect(stage).toHaveAttribute("data-openstudy-io-masks-toggled", "false");
    await expect(siblingMask).toHaveAttribute("data-io-visible", "true");

    // Reset zoom inside opaque iframe
    await studyFrame.locator("[data-openstudy-io-zoom-reset]").click();
    await expect(studyFrame.locator("[data-openstudy-io-zoom-label]")).toHaveText("100%");

    // 6. Edit-in-Review (E): replace base image while preserving all groupIds, then verify live update
    await page.keyboard.press("e");
    const editDrawer = page.getByRole("dialog", { name: "Edit Note" });
    await expect(editDrawer).toBeVisible();
    await expect(editDrawer.getByTestId("image-occlusion-editor")).toBeVisible();

    await editDrawer.getByTestId("io-image-file-input").setInputFiles({
      name: "heart-v2.png",
      mimeType: "image/png",
      buffer: createTestPngBytes(420, 260),
    });

    await expect
      .poll(async () =>
        editDrawer.getByTestId("io-editor-base-image").getAttribute("data-asset-id"),
      )
      .not.toBe(firstAssetId);
    const secondAssetId = await editDrawer
      .getByTestId("io-editor-base-image")
      .getAttribute("data-asset-id");
    expect(secondAssetId).toBeTruthy();
    if (!secondAssetId) return;

    // Group IDs preserved after base-image replacement -> Save succeeds without orphan prompt
    await expect(editDrawer.getByTestId("io-group-count")).toHaveText("2");
    await expect(
      editDrawer.getByTestId("io-editor-svg").locator('[data-shape-kind="rect"]').first(),
    ).toHaveAttribute("data-group-id", rectGroupId);

    await editDrawer.getByRole("button", { name: "Save Note" }).click();
    await expect(editDrawer).toBeHidden();
    await expect(stage).toHaveAttribute("data-openstudy-io-asset-id", secondAssetId);

    // 7. Rate Card 1 (Good) so it acquires FSRS Scheduling State (reps=1, learning),
    //    then Edit-in-Review to remove Occlusion Group 1 -> Orphaned Card confirmation -> moves to Trash
    await page.getByRole("button", { name: /^Good\b/i }).click();
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "front");
    await expect(stage).toHaveAttribute("data-openstudy-io-active-group", rectGroupId);

    await page.keyboard.press("e");
    await expect(editDrawer).toBeVisible();
    await editDrawer.getByTestId("io-remove-group-1").click();
    await expect(editDrawer.getByTestId("io-group-count")).toHaveText("1");
    await editDrawer.getByRole("button", { name: "Save Note" }).click();

    const orphanConfirm = page.getByTestId("orphan-confirmation-dialog");
    await expect(orphanConfirm).toBeVisible();
    await orphanConfirm.getByRole("button", { name: "Confirm & move to Trash" }).click();
    await expect(editDrawer).toBeHidden();

    // 8. Visit /app/trash -> verify the Orphaned Image Occlusion Card is listed -> Edit Note to restore
    //    -> restore the exact orphaned Occlusion Group in the UI -> verify Card reactivates with FSRS Scheduling State intact!
    await page.goto(`${server.origin}/app/trash`);
    await page.getByRole("tab", { name: /Orphaned Cards/i }).click();
    await expect(
      page.getByText(new RegExp(`Image Occlusion \\(${rectGroupId}\\) — Heart Vessels Quiz`)),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Edit Note to restore/i })
      .first()
      .click();

    const restoreDialog = page.getByRole("dialog", { name: "Edit Note to Restore Orphaned Card" });
    await expect(restoreDialog).toBeVisible();
    await expect(restoreDialog.getByTestId("image-occlusion-editor")).toBeVisible();

    const orphanPanel = restoreDialog.getByTestId("io-orphaned-groups-panel");
    await expect(orphanPanel).toBeVisible();
    await expect(orphanPanel).toContainText(rectGroupId);
    await expect(orphanPanel).toContainText("1 review");

    await restoreDialog.getByTestId(`io-restore-orphan-new-${rectGroupId}`).click();
    await expect(orphanPanel).toHaveCount(0);
    await expect(restoreDialog.getByTestId("io-group-count")).toHaveText("2");

    const patchPromise = page.waitForResponse(
      (res) => res.url().includes("/api/collection/notes/") && res.request().method() === "PATCH",
    );
    await restoreDialog.getByRole("button", { name: "Save Note" }).click();
    const patchResponse = await patchPromise;
    expect(patchResponse.status()).toBe(200);
    const patchBody = (await patchResponse.json()) as {
      noteDetail?: {
        cards: ReadonlyArray<{
          generationKey: string;
          trashedAt: number | null;
          scheduling: { reps: number; state: string };
        }>;
      };
    };
    const reactivatedCard = patchBody.noteDetail?.cards.find(
      (card) => card.generationKey === rectGroupId,
    );
    expect(reactivatedCard).toBeDefined();
    expect(reactivatedCard?.trashedAt).toBeNull();
    expect(reactivatedCard?.scheduling.reps).toBe(1);
    expect(reactivatedCard?.scheduling.state).toBe("learning");

    await expect(restoreDialog).toBeHidden();
    await expect(page.getByText(/reactivated with Scheduling State intact/i)).toBeVisible();
    await expect(
      page.getByText(new RegExp(`Image Occlusion \\(${rectGroupId}\\) — Heart Vessels Quiz`)),
    ).toHaveCount(0);

    errorGuard.assertClean();
    await context.close();
  });
});
