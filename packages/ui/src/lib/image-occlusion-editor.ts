import type {
  ImageOcclusionEllipseShape,
  ImageOcclusionPayload,
  ImageOcclusionPoint,
  ImageOcclusionPolygonShape,
  ImageOcclusionRectShape,
  ImageOcclusionShape,
} from "@openstudy/domain";

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface ShapeBoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
}

const MIN_RECT_EXTENT = 0.015;
const MIN_ELLIPSE_RADIUS = 0.008;
const MAX_HISTORY_DEPTH = 60;

export function roundUnit(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 10_000) / 10_000;
}

export function roundExtent(value: number, max = 1): number {
  const clamped = Math.max(0, Math.min(max, value));
  return Math.round(clamped * 10_000) / 10_000;
}

export function createRectFromDrag(
  start: ImageOcclusionPoint,
  end: ImageOcclusionPoint,
  ids: { readonly id: string; readonly groupId: string },
): ImageOcclusionRectShape | null {
  const x1 = roundUnit(Math.min(start.x, end.x));
  const y1 = roundUnit(Math.min(start.y, end.y));
  const x2 = roundUnit(Math.max(start.x, end.x));
  const y2 = roundUnit(Math.max(start.y, end.y));
  const width = roundExtent(x2 - x1, 1 - x1);
  const height = roundExtent(y2 - y1, 1 - y1);
  if (width < MIN_RECT_EXTENT || height < MIN_RECT_EXTENT) {
    return null;
  }
  return {
    id: ids.id,
    groupId: ids.groupId,
    kind: "rect",
    x: x1,
    y: y1,
    width,
    height,
  };
}

export function createEllipseFromDrag(
  start: ImageOcclusionPoint,
  end: ImageOcclusionPoint,
  ids: { readonly id: string; readonly groupId: string },
): ImageOcclusionEllipseShape | null {
  const x1 = roundUnit(Math.min(start.x, end.x));
  const y1 = roundUnit(Math.min(start.y, end.y));
  const x2 = roundUnit(Math.max(start.x, end.x));
  const y2 = roundUnit(Math.max(start.y, end.y));
  const rx = roundExtent((x2 - x1) / 2, 0.5);
  const ry = roundExtent((y2 - y1) / 2, 0.5);
  if (rx < MIN_ELLIPSE_RADIUS || ry < MIN_ELLIPSE_RADIUS) {
    return null;
  }
  const cx = roundUnit(x1 + rx);
  const cy = roundUnit(y1 + ry);
  const safeRx = roundExtent(Math.min(rx, cx, 1 - cx), 0.5);
  const safeRy = roundExtent(Math.min(ry, cy, 1 - cy), 0.5);
  if (safeRx < MIN_ELLIPSE_RADIUS || safeRy < MIN_ELLIPSE_RADIUS) {
    return null;
  }
  return {
    id: ids.id,
    groupId: ids.groupId,
    kind: "ellipse",
    cx,
    cy,
    rx: safeRx,
    ry: safeRy,
  };
}

export function createPolygonFromPoints(
  points: readonly ImageOcclusionPoint[],
  ids: { readonly id: string; readonly groupId: string },
): ImageOcclusionPolygonShape | null {
  if (points.length < 3) {
    return null;
  }
  return {
    id: ids.id,
    groupId: ids.groupId,
    kind: "polygon",
    points: points.map((pt) => ({
      x: roundUnit(pt.x),
      y: roundUnit(pt.y),
    })),
  };
}

export function getShapeBoundingBox(shape: ImageOcclusionShape): ShapeBoundingBox {
  if (shape.kind === "rect") {
    return {
      x: shape.x,
      y: shape.y,
      width: shape.width,
      height: shape.height,
      cx: shape.x + shape.width / 2,
      cy: shape.y + shape.height / 2,
    };
  }
  if (shape.kind === "ellipse") {
    return {
      x: shape.cx - shape.rx,
      y: shape.cy - shape.ry,
      width: shape.rx * 2,
      height: shape.ry * 2,
      cx: shape.cx,
      cy: shape.cy,
    };
  }
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of shape.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  return {
    x: minX,
    y: minY,
    width,
    height,
    cx: minX + width / 2,
    cy: minY + height / 2,
  };
}

export function translateShape(
  shape: ImageOcclusionShape,
  dx: number,
  dy: number,
): ImageOcclusionShape {
  const box = getShapeBoundingBox(shape);
  const clampedDx = Math.max(-box.x, Math.min(1 - (box.x + box.width), dx));
  const clampedDy = Math.max(-box.y, Math.min(1 - (box.y + box.height), dy));

  if (shape.kind === "rect") {
    const nextX = roundUnit(shape.x + clampedDx);
    const nextY = roundUnit(shape.y + clampedDy);
    return {
      ...shape,
      x: Math.min(nextX, roundUnit(1 - shape.width)),
      y: Math.min(nextY, roundUnit(1 - shape.height)),
    };
  }

  if (shape.kind === "ellipse") {
    const nextCx = roundUnit(Math.max(shape.rx, Math.min(1 - shape.rx, shape.cx + clampedDx)));
    const nextCy = roundUnit(Math.max(shape.ry, Math.min(1 - shape.ry, shape.cy + clampedDy)));
    return {
      ...shape,
      cx: nextCx,
      cy: nextCy,
    };
  }

  return {
    ...shape,
    points: shape.points.map((pt) => ({
      x: roundUnit(pt.x + clampedDx),
      y: roundUnit(pt.y + clampedDy),
    })),
  };
}

export function resizeRectShape(
  shape: ImageOcclusionRectShape,
  handle: ResizeHandle,
  point: ImageOcclusionPoint,
): ImageOcclusionRectShape {
  const px = roundUnit(point.x);
  const py = roundUnit(point.y);
  let left = shape.x;
  let right = shape.x + shape.width;
  let top = shape.y;
  let bottom = shape.y + shape.height;

  if (handle.includes("w")) {
    left = Math.min(px, right - MIN_RECT_EXTENT);
  }
  if (handle.includes("e")) {
    right = Math.max(px, left + MIN_RECT_EXTENT);
  }
  if (handle.includes("n")) {
    top = Math.min(py, bottom - MIN_RECT_EXTENT);
  }
  if (handle.includes("s")) {
    bottom = Math.max(py, top + MIN_RECT_EXTENT);
  }

  const x = roundUnit(left);
  const y = roundUnit(top);
  const width = roundExtent(Math.max(MIN_RECT_EXTENT, right - x), 1 - x);
  const height = roundExtent(Math.max(MIN_RECT_EXTENT, bottom - y), 1 - y);
  return {
    ...shape,
    x,
    y,
    width,
    height,
  };
}

export function resizeEllipseShape(
  shape: ImageOcclusionEllipseShape,
  handle: ResizeHandle,
  point: ImageOcclusionPoint,
): ImageOcclusionEllipseShape {
  const px = roundUnit(point.x);
  const py = roundUnit(point.y);
  let left = shape.cx - shape.rx;
  let right = shape.cx + shape.rx;
  let top = shape.cy - shape.ry;
  let bottom = shape.cy + shape.ry;

  const minDiam = MIN_ELLIPSE_RADIUS * 2;
  if (handle.includes("w")) {
    left = Math.min(px, right - minDiam);
  }
  if (handle.includes("e")) {
    right = Math.max(px, left + minDiam);
  }
  if (handle.includes("n")) {
    top = Math.min(py, bottom - minDiam);
  }
  if (handle.includes("s")) {
    bottom = Math.max(py, top + minDiam);
  }

  left = roundUnit(left);
  right = roundUnit(right);
  top = roundUnit(top);
  bottom = roundUnit(bottom);

  const cx = roundUnit((left + right) / 2);
  const cy = roundUnit((top + bottom) / 2);
  const rx = roundExtent(Math.min((right - left) / 2, cx, 1 - cx), 0.5);
  const ry = roundExtent(Math.min((bottom - top) / 2, cy, 1 - cy), 0.5);

  return {
    ...shape,
    cx,
    cy,
    rx: Math.max(MIN_ELLIPSE_RADIUS, rx),
    ry: Math.max(MIN_ELLIPSE_RADIUS, ry),
  };
}

export function movePolygonVertex(
  shape: ImageOcclusionPolygonShape,
  vertexIndex: number,
  point: ImageOcclusionPoint,
): ImageOcclusionPolygonShape {
  if (vertexIndex < 0 || vertexIndex >= shape.points.length) {
    return shape;
  }
  const nextPoints = shape.points.map((pt, idx) =>
    idx === vertexIndex ? { x: roundUnit(point.x), y: roundUnit(point.y) } : pt,
  );
  return {
    ...shape,
    points: nextPoints,
  };
}

export function rotateShape<T extends ImageOcclusionShape>(shape: T, degrees: number): T {
  let normalized = ((((degrees + 180) % 360) + 360) % 360) - 180;
  normalized = Math.round(normalized * 10) / 10;
  if (Object.is(normalized, -0) || Math.abs(normalized) < 0.05) {
    normalized = 0;
  }
  return {
    ...shape,
    rotation: normalized,
  };
}

/**
 * Combines selected shapes into a single Occlusion Group, reusing the earliest selected shape's
 * `groupId` so its existing generated Card and FSRS Scheduling State remain intact.
 */
export function groupShapesById(
  shapes: readonly ImageOcclusionShape[],
  selectedIds: readonly string[],
): ImageOcclusionShape[] {
  const selectedSet = new Set(selectedIds);
  if (selectedSet.size < 2) {
    return [...shapes];
  }
  const primaryShape = shapes.find((s) => selectedSet.has(s.id));
  if (!primaryShape) {
    return [...shapes];
  }
  const targetGroupId = primaryShape.groupId;
  return shapes.map((shape) =>
    selectedSet.has(shape.id) ? { ...shape, groupId: targetGroupId } : shape,
  );
}

/**
 * Ungroups selected shapes that share an Occlusion Group so each shape gets its own stable
 * `groupId` (generating separate Cards) while keeping the first shape in each affected group
 * on the original `groupId`.
 */
export function ungroupShapesById(
  shapes: readonly ImageOcclusionShape[],
  selectedIds: readonly string[],
  createGroupId: () => string,
): ImageOcclusionShape[] {
  const selectedSet = new Set(selectedIds);
  if (selectedSet.size === 0) {
    return [...shapes];
  }

  const groupMemberCounts = new Map<string, number>();
  for (const shape of shapes) {
    groupMemberCounts.set(shape.groupId, (groupMemberCounts.get(shape.groupId) ?? 0) + 1);
  }

  const keptOriginalForGroup = new Set<string>();
  return shapes.map((shape) => {
    if (!selectedSet.has(shape.id)) {
      return shape;
    }
    const count = groupMemberCounts.get(shape.groupId) ?? 0;
    if (count <= 1) {
      return shape;
    }
    if (!keptOriginalForGroup.has(shape.groupId)) {
      keptOriginalForGroup.add(shape.groupId);
      return shape;
    }
    return {
      ...shape,
      groupId: createGroupId(),
    };
  });
}

/**
 * Replaces the base image asset and natural dimensions while preserving every existing shape,
 * `groupId` (Occlusion Group), and generated Card FSRS Scheduling State.
 */
export function replaceBaseImagePreservingGroups(
  payload: ImageOcclusionPayload,
  nextImage: {
    readonly imageAssetId: string;
    readonly naturalWidth: number;
    readonly naturalHeight: number;
  },
): ImageOcclusionPayload {
  return {
    ...payload,
    imageAssetId: nextImage.imageAssetId,
    naturalWidth: Math.max(1, Math.round(nextImage.naturalWidth)),
    naturalHeight: Math.max(1, Math.round(nextImage.naturalHeight)),
  };
}

export interface ImageOcclusionHistoryState<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export function createHistory<T>(initial: T): ImageOcclusionHistoryState<T> {
  return {
    past: [],
    present: initial,
    future: [],
  };
}

export function pushHistory<T>(
  history: ImageOcclusionHistoryState<T>,
  nextPresent: T,
): ImageOcclusionHistoryState<T> {
  const nextPast = [...history.past, history.present].slice(-MAX_HISTORY_DEPTH);
  return {
    past: nextPast,
    present: nextPresent,
    future: [],
  };
}

export function undoHistory<T>(
  history: ImageOcclusionHistoryState<T>,
): ImageOcclusionHistoryState<T> {
  if (history.past.length === 0) {
    return history;
  }
  const previous = history.past[history.past.length - 1] as T;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoHistory<T>(
  history: ImageOcclusionHistoryState<T>,
): ImageOcclusionHistoryState<T> {
  if (history.future.length === 0) {
    return history;
  }
  const next = history.future[0] as T;
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}
