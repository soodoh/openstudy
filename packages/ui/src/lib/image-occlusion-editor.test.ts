import { describe, expect, test } from "bun:test";
import { type ImageOcclusionPayload, validateImageOcclusionPayload } from "@openstudy/domain";
import {
  createEllipseFromDrag,
  createHistory,
  createPolygonFromPoints,
  createRectFromDrag,
  groupShapesById,
  movePolygonVertex,
  pushHistory,
  redoHistory,
  replaceBaseImagePreservingGroups,
  resizeEllipseShape,
  resizeRectShape,
  rotateShape,
  translateShape,
  undoHistory,
  ungroupShapesById,
} from "./image-occlusion-editor";

describe("image-occlusion-editor geometry, grouping, base-image replace & undo/redo", () => {
  test("creates valid normalized rect, ellipse, and polygon shapes strictly inside 0..1", () => {
    const rect = createRectFromDrag(
      { x: 0.4, y: 0.5 },
      { x: 0.1, y: 0.2 },
      { id: "r1", groupId: "g1" },
    );
    expect(rect).toEqual({
      id: "r1",
      groupId: "g1",
      kind: "rect",
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.3,
    });

    const ellipse = createEllipseFromDrag(
      { x: 0.2, y: 0.3 },
      { x: 0.6, y: 0.7 },
      { id: "e1", groupId: "g2" },
    );
    expect(ellipse).toEqual({
      id: "e1",
      groupId: "g2",
      kind: "ellipse",
      cx: 0.4,
      cy: 0.5,
      rx: 0.2,
      ry: 0.2,
    });

    const polygon = createPolygonFromPoints(
      [
        { x: -0.2, y: 0.1 },
        { x: 1.4, y: 0.2 },
        { x: 0.5, y: 0.9 },
      ],
      { id: "p1", groupId: "g3" },
    );
    expect(polygon?.points).toEqual([
      { x: 0, y: 0.1 },
      { x: 1, y: 0.2 },
      { x: 0.5, y: 0.9 },
    ]);

    if (!rect || !ellipse || !polygon) {
      throw new Error("Expected shapes to be created");
    }
    const payload: ImageOcclusionPayload = {
      imageAssetId: "img-1",
      naturalWidth: 800,
      naturalHeight: 600,
      revealMode: "hide-all-guess-one",
      shapes: [rect, ellipse, polygon],
    };
    expect(validateImageOcclusionPayload(payload).ok).toBe(true);
  });

  test("translates, resizes, moves polygon vertices, and rotates while keeping all coordinates valid in 0..1", () => {
    const rect = createRectFromDrag(
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      { id: "r1", groupId: "g1" },
    );
    if (!rect) throw new Error("Expected rect");
    const movedRect = translateShape(rect, 0.8, 0.8);
    expect(movedRect.kind).toBe("rect");
    if (movedRect.kind === "rect") {
      expect(movedRect.x + movedRect.width).toBeLessThanOrEqual(1);
      expect(movedRect.y + movedRect.height).toBeLessThanOrEqual(1);
      expect(movedRect.width).toBeCloseTo(0.3, 4);
    }

    const resizedRect = resizeRectShape(rect, "se", { x: 1.2, y: 0.8 });
    expect(resizedRect.x).toBe(0.2);
    expect(resizedRect.x + resizedRect.width).toBeLessThanOrEqual(1);
    expect(resizedRect.height).toBeCloseTo(0.6, 4);

    const ellipse = createEllipseFromDrag(
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.7 },
      { id: "e1", groupId: "g2" },
    );
    if (!ellipse) throw new Error("Expected ellipse");
    const resizedEllipse = resizeEllipseShape(ellipse, "e", { x: 1.5, y: 0.5 });
    expect(resizedEllipse.cx + resizedEllipse.rx).toBeLessThanOrEqual(1);
    expect(resizedEllipse.cx - resizedEllipse.rx).toBeGreaterThanOrEqual(0);

    const polygon = createPolygonFromPoints(
      [
        { x: 0.1, y: 0.1 },
        { x: 0.4, y: 0.1 },
        { x: 0.25, y: 0.4 },
      ],
      { id: "p1", groupId: "g3" },
    );
    if (!polygon) throw new Error("Expected polygon");
    const movedVertex = movePolygonVertex(polygon, 1, { x: 1.4, y: -0.5 });
    expect(movedVertex.points[1]).toEqual({ x: 1, y: 0 });

    const rotated = rotateShape(rect, 45.26);
    expect(rotated.rotation).toBe(45.3);

    expect(
      validateImageOcclusionPayload({
        imageAssetId: "img-1",
        naturalWidth: 800,
        naturalHeight: 600,
        revealMode: "hide-all-guess-one",
        shapes: [movedRect, resizedEllipse, movedVertex],
      }).ok,
    ).toBe(true);
  });

  test("groups and ungroups shapes while preserving primary groupIds, replaces base image preserving groups, and supports undo/redo", () => {
    const s1 = createRectFromDrag(
      { x: 0.1, y: 0.1 },
      { x: 0.2, y: 0.2 },
      { id: "s1", groupId: "g1" },
    );
    const s2 = createRectFromDrag(
      { x: 0.3, y: 0.1 },
      { x: 0.4, y: 0.2 },
      { id: "s2", groupId: "g2" },
    );
    const s3 = createRectFromDrag(
      { x: 0.5, y: 0.1 },
      { x: 0.6, y: 0.2 },
      { id: "s3", groupId: "g3" },
    );
    if (!s1 || !s2 || !s3) throw new Error("Expected shapes");

    const grouped = groupShapesById([s1, s2, s3], ["s1", "s2"]);
    expect(grouped.map((s) => s.groupId)).toEqual(["g1", "g1", "g3"]);

    let counter = 10;
    const ungrouped = ungroupShapesById(grouped, ["s1", "s2"], () => `g-new-${counter++}`);
    expect(ungrouped.map((s) => s.groupId)).toEqual(["g1", "g-new-10", "g3"]);

    const initialPayload: ImageOcclusionPayload = {
      imageAssetId: "img-old",
      naturalWidth: 800,
      naturalHeight: 600,
      revealMode: "hide-all-guess-one",
      shapes: grouped,
    };

    const replaced = replaceBaseImagePreservingGroups(initialPayload, {
      imageAssetId: "img-new",
      naturalWidth: 1600,
      naturalHeight: 1200,
    });
    expect(replaced.imageAssetId).toBe("img-new");
    expect(replaced.naturalWidth).toBe(1600);
    expect(replaced.naturalHeight).toBe(1200);
    expect(replaced.shapes).toEqual(grouped);

    // Undo/Redo history
    let hist = createHistory<ImageOcclusionPayload | null>(initialPayload);
    hist = pushHistory(hist, replaced);
    expect(hist.present?.imageAssetId).toBe("img-new");
    hist = undoHistory(hist);
    expect(hist.present?.imageAssetId).toBe("img-old");
    hist = redoHistory(hist);
    expect(hist.present?.imageAssetId).toBe("img-new");
  });
});
