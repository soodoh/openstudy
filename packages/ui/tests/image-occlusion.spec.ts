import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";

test.describe("Image Occlusion Editor & Flicker-Free Opaque-Iframe Viewer (#47)", () => {
  test("draws rect/ellipse/polygon masks, groups/ungroups Occlusion Groups, undoes/redoes, replaces base image preserving groupIds, and previews live in opaque iframe", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/image-occlusion/ImageOcclusionEditorWorkbench");

    // 1. Upload initial base image via hidden file input
    const fileInput = component.getByTestId("io-image-file-input");
    await fileInput.setInputFiles({
      name: "diagram-v1.png",
      mimeType: "image/png",
      buffer: createTestPngBytes(320, 200),
    });

    const svg = component.getByTestId("io-editor-svg");
    await expect(svg).toBeVisible();
    await expect(component.getByTestId("io-editor-base-image")).toHaveAttribute(
      "data-asset-id",
      "io-media-1",
    );

    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    // 2. Draw a Rectangle shape (default tool = rect)
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.4, { steps: 4 });
    await page.mouse.up();

    await expect(component.getByTestId("io-group-count")).toHaveText("1");
    await expect(component.getByTestId("preview-card-count")).toHaveText("1 card");

    // 3. Draw an Ellipse shape
    await component.getByTestId("io-tool-ellipse").click();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 4 });
    await page.mouse.up();

    await expect(component.getByTestId("io-group-count")).toHaveText("2");
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");

    // 4. Draw a Polygon shape (3 vertices + Finish polygon)
    await component.getByTestId("io-tool-polygon").click();
    const polyBox = await svg.boundingBox();
    expect(polyBox).not.toBeNull();
    if (!polyBox) return;
    await svg.click({ position: { x: polyBox.width * 0.72, y: polyBox.height * 0.58 } });
    await svg.click({ position: { x: polyBox.width * 0.92, y: polyBox.height * 0.65 } });
    await svg.click({ position: { x: polyBox.width * 0.82, y: polyBox.height * 0.85 } });
    await component.getByTestId("io-finish-polygon-button").click();

    await expect(component.getByTestId("io-group-count")).toHaveText("3");
    await expect(component.getByTestId("preview-card-count")).toHaveText("3 cards");

    // 5. Undo & Redo polygon creation
    await component.getByTestId("io-undo-button").click();
    await expect(component.getByTestId("io-group-count")).toHaveText("2");
    await component.getByTestId("io-redo-button").click();
    await expect(component.getByTestId("io-group-count")).toHaveText("3");

    // 6. Multi-select Rect + Ellipse and Group them -> collapses to 2 Occlusion Groups (2 cards)
    await component.getByTestId("io-multiselect-toggle").click();
    const rectShape = svg.locator('[data-shape-kind="rect"]').first();
    const ellipseShape = svg.locator('[data-shape-kind="ellipse"]').first();
    const polyShape = svg.locator('[data-shape-kind="polygon"]').first();

    const initialRectGroupId = await rectShape.getAttribute("data-group-id");
    const initialPolyGroupId = await polyShape.getAttribute("data-group-id");
    expect(initialRectGroupId).toBeTruthy();
    expect(initialPolyGroupId).toBeTruthy();
    if (!initialRectGroupId || !initialPolyGroupId) return;

    await rectShape.click();
    await ellipseShape.click();
    await component.getByTestId("io-group-button").click();

    await expect(component.getByTestId("io-group-count")).toHaveText("2");
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");
    await expect(ellipseShape).toHaveAttribute("data-group-id", initialRectGroupId);

    // 7. Ungroup -> splits back into 3 Occlusion Groups (3 cards)
    await component.getByTestId("io-ungroup-button").click();
    await expect(component.getByTestId("io-group-count")).toHaveText("3");
    await expect(component.getByTestId("preview-card-count")).toHaveText("3 cards");

    // Re-group Rect + Ellipse so we verify 2 groups survive image replacement
    await component.getByTestId("io-group-button").click();
    await expect(component.getByTestId("io-group-count")).toHaveText("2");

    // 8. Replace base image -> asset ID updates to io-media-2 while exact groupIds are preserved
    await fileInput.setInputFiles({
      name: "diagram-v2.png",
      mimeType: "image/png",
      buffer: createTestPngBytes(400, 260),
    });
    await expect(component.getByTestId("io-editor-base-image")).toHaveAttribute(
      "data-asset-id",
      "io-media-2",
    );
    await expect(rectShape).toHaveAttribute("data-group-id", initialRectGroupId);
    await expect(ellipseShape).toHaveAttribute("data-group-id", initialRectGroupId);
    await expect(polyShape).toHaveAttribute("data-group-id", initialPolyGroupId);

    // 9. Verify live opaque-iframe Card preview renders the replaced image & SVG overlay
    const previewFrame = component.frameLocator("iframe");
    await expect(previewFrame.locator("[data-openstudy-io-stage]")).toHaveAttribute(
      "data-openstudy-io-asset-id",
      "io-media-2",
    );
    await expect(previewFrame.locator("[data-io-shape-id]")).toHaveCount(3);

    // 10. Submit Note and inspect canonical serialized payload
    await component.getByRole("button", { name: "Add Note", exact: true }).click();
    await expect(component.getByTestId("io-submitted-count")).toHaveText("1");
    const submittedJson =
      (await component.getByTestId("io-last-submitted-occlusion").textContent()) ?? "";
    const parsed = JSON.parse(submittedJson);
    expect(parsed.imageAssetId).toBe("io-media-2");
    expect(parsed.shapes).toHaveLength(3);
    expect(parsed.shapes[0].groupId).toBe(initialRectGroupId);
    expect(parsed.shapes[1].groupId).toBe(initialRectGroupId);
    expect(parsed.shapes[2].groupId).toBe(initialPolyGroupId);
  });

  test("studies Image Occlusion with flicker-free Front -> Back reveal, Back Toggle Masks (button & G shortcut), and pan/zoom inside opaque iframe", async ({
    mount,
    page,
  }) => {
    const component = await mount("components/image-occlusion/ImageOcclusionStudyStage");
    const frame = component.frameLocator("iframe");

    const stage = frame.locator("[data-openstudy-io-stage]");
    const img = frame.locator("[data-openstudy-io-image]");
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "front");
    await expect(img).toBeVisible();

    // Tag the exact DOM HTMLImageElement reference on Front so we can prove zero replacement on Reveal
    await img.evaluate((el) => {
      (el as HTMLImageElement & { __openstudyFrontNode?: boolean }).__openstudyFrontNode = true;
    });

    // Front masks: both target and sibling are visible in hide-all-guess-one; Toggle Masks is hidden
    await expect(frame.locator('[data-io-shape-id="mask-target-1"]')).toHaveAttribute(
      "data-io-visible",
      "true",
    );
    await expect(frame.locator('[data-io-shape-id="mask-sibling-1"]')).toHaveAttribute(
      "data-io-visible",
      "true",
    );
    await expect(frame.locator("[data-openstudy-io-toggle-masks]")).toBeHidden();

    // Zoom in inside iframe BEFORE revealing -> verify zoom persists seamlessly across Front -> Back
    await frame.locator("[data-openstudy-io-zoom-in]").click();
    await expect(frame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    // Reveal Back (same iframe!)
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(stage).toHaveAttribute("data-openstudy-io-side", "back");
    await expect(frame.locator(".io-extra")).toContainText(
      "main artery leaving the left ventricle",
    );

    // Prove ZERO base-image flicker: exact same HTMLImageElement DOM node is still mounted!
    const preservedSameImgNode = await img.evaluate((el) =>
      Boolean((el as HTMLImageElement & { __openstudyFrontNode?: boolean }).__openstudyFrontNode),
    );
    expect(preservedSameImgNode).toBe(true);
    // Zoom state survived reveal intact!
    await expect(frame.locator("[data-openstudy-io-zoom-label]")).toHaveText("125%");

    // Back default state: target revealed (visible=false), sibling still masked (visible=true)
    await expect(frame.locator('[data-io-shape-id="mask-target-1"]')).toHaveAttribute(
      "data-io-visible",
      "false",
    );
    await expect(frame.locator('[data-io-shape-id="mask-sibling-1"]')).toHaveAttribute(
      "data-io-visible",
      "true",
    );

    // Back Toggle Masks via host keyboard shortcut `G` -> hides all masks so user can peek full diagram
    await page.keyboard.press("g");
    await expect(stage).toHaveAttribute("data-openstudy-io-masks-toggled", "true");
    await expect(frame.locator('[data-io-shape-id="mask-sibling-1"]')).toHaveAttribute(
      "data-io-visible",
      "false",
    );

    // Toggle Masks back off via in-frame button
    await frame.locator("[data-openstudy-io-toggle-masks]").click();
    await expect(stage).toHaveAttribute("data-openstudy-io-masks-toggled", "false");
    await expect(frame.locator('[data-io-shape-id="mask-sibling-1"]')).toHaveAttribute(
      "data-io-visible",
      "true",
    );

    // Interactive pan while zoomed + Reset zoom
    const viewport = frame.locator("[data-openstudy-io-viewport]");
    const vpBox = await viewport.boundingBox();
    expect(vpBox).not.toBeNull();
    if (vpBox) {
      await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(vpBox.x + vpBox.width / 2 + 40, vpBox.y + vpBox.height / 2 + 25, {
        steps: 3,
      });
      await page.mouse.up();
    }
    const canvasTransform = await frame
      .locator("[data-openstudy-io-canvas]")
      .evaluate((el) => (el as HTMLElement).style.transform);
    expect(canvasTransform).toContain("scale(1.25)");

    await frame.locator("[data-openstudy-io-zoom-reset]").click();
    await expect(frame.locator("[data-openstudy-io-zoom-label]")).toHaveText("100%");
    await expect(stage).toHaveAttribute("data-openstudy-io-zoom", "1");
  });

  test("syncs moved, resized, and rotated IO shape geometry in Live Preview without remounting <img> and restores orphaned Occlusion Groups", async ({
    mount,
    page,
  }) => {
    const component = await mount(
      "components/image-occlusion/ImageOcclusionOrphanRestoreWorkbench",
    );

    const previewFrame = component.frameLocator("iframe");
    const previewImg = previewFrame.locator("[data-openstudy-io-image]");
    const previewShape = previewFrame.locator('[data-io-shape-id="shp-active-1"]');

    await expect(previewShape).toBeVisible();
    await expect(previewShape).toHaveAttribute("x", "80");
    await expect(previewShape).toHaveAttribute("y", "75");
    await expect(previewShape).toHaveAttribute("width", "200");

    // Mark the live preview <img> node so we prove geometry updates NEVER remount <img>
    await previewImg.evaluate((el) => {
      (el as HTMLImageElement & { __samePreviewImg?: boolean }).__samePreviewImg = true;
    });

    // Select the active rect in editor
    await component.getByTestId("io-tool-select").click();
    const editorShape = component.getByTestId("io-shape-shp-active-1");
    await editorShape.click();

    // 1. Move shape by dragging -> preview SVG x/y update in place
    const shapeBox = await editorShape.boundingBox();
    expect(shapeBox).not.toBeNull();
    if (!shapeBox) return;
    await page.mouse.move(shapeBox.x + shapeBox.width / 2, shapeBox.y + shapeBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      shapeBox.x + shapeBox.width / 2 + 60,
      shapeBox.y + shapeBox.height / 2 + 30,
      { steps: 4 },
    );
    await page.mouse.up();

    await expect.poll(async () => Number(await previewShape.getAttribute("x"))).toBeGreaterThan(80);
    await expect.poll(async () => Number(await previewShape.getAttribute("y"))).toBeGreaterThan(75);

    // 2. Resize shape using SE handle -> preview SVG width updates in place
    const seHandle = component.getByTestId("io-resize-handle-se");
    const seBox = await seHandle.boundingBox();
    expect(seBox).not.toBeNull();
    if (!seBox) return;
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(seBox.x + seBox.width / 2 + 50, seBox.y + seBox.height / 2 + 25, {
      steps: 4,
    });
    await page.mouse.up();

    await expect
      .poll(async () => Number(await previewShape.getAttribute("width")))
      .toBeGreaterThan(200);

    // 3. Rotate shape via rotation input -> preview SVG transform updates in place
    const rotationInput = component.getByLabel("Rotation");
    await rotationInput.fill("30");
    await expect(previewShape).toHaveAttribute("transform", /^rotate\(30 /);

    // Confirm <img> was NEVER detached/remounted across move, resize, and rotate!
    const imgPreserved = await previewImg.evaluate((el) =>
      Boolean((el as HTMLImageElement & { __samePreviewImg?: boolean }).__samePreviewImg),
    );
    expect(imgPreserved).toBe(true);

    // 4. Restore orphaned Occlusion Group via "Add mask for group"
    const orphanPanel = component.getByTestId("io-orphaned-groups-panel");
    await expect(orphanPanel).toBeVisible();
    await expect(orphanPanel).toContainText("grp-orphaned-fsrs");
    await component.getByTestId("io-restore-orphan-new-grp-orphaned-fsrs").click();

    await expect(orphanPanel).toHaveCount(0);
    await expect(component.getByTestId("io-group-count")).toHaveText("2");
    await expect(component.getByTestId("preview-card-count")).toHaveText("2 cards");
    await expect(previewFrame.locator('[data-io-group-id="grp-orphaned-fsrs"]')).toHaveCount(1);

    // Save Note and confirm submitted payload preserves the exact orphaned groupId
    await component.getByRole("button", { name: "Save Note", exact: true }).click();
    const submittedText =
      (await component.getByTestId("io-orphan-submitted-occlusion").textContent()) ?? "";
    const parsed = JSON.parse(submittedText);
    expect(parsed.shapes.map((s: { groupId: string }) => s.groupId)).toContain("grp-orphaned-fsrs");
  });
});
