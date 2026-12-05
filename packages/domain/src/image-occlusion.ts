import { isValidMediaAssetIdentifier } from "./media";
import {
  isFiniteNumber,
  isValidEntityId,
  type ValidationIssue,
  type ValidationResult,
} from "./validation/primitives";

export type ImageOcclusionRevealMode = "hide-all-guess-one" | "hide-one-guess-one";

export const DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE: ImageOcclusionRevealMode = "hide-all-guess-one";

const VALID_REVEAL_MODES = new Set<ImageOcclusionRevealMode>([
  "hide-all-guess-one",
  "hide-one-guess-one",
]);

export type ImageOcclusionShapeKind = "rect" | "ellipse" | "polygon";

export interface ImageOcclusionPoint {
  readonly x: number;
  readonly y: number;
}

export interface ImageOcclusionShapeBase {
  readonly id: string;
  readonly groupId: string;
  readonly rotation?: number;
  readonly label?: string;
}

export interface ImageOcclusionRectShape extends ImageOcclusionShapeBase {
  readonly kind: "rect";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ImageOcclusionEllipseShape extends ImageOcclusionShapeBase {
  readonly kind: "ellipse";
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

export interface ImageOcclusionPolygonShape extends ImageOcclusionShapeBase {
  readonly kind: "polygon";
  readonly points: readonly ImageOcclusionPoint[];
}

export type ImageOcclusionShape =
  | ImageOcclusionRectShape
  | ImageOcclusionEllipseShape
  | ImageOcclusionPolygonShape;

export interface ImageOcclusionPayload {
  readonly imageAssetId: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly revealMode: ImageOcclusionRevealMode;
  readonly shapes: readonly ImageOcclusionShape[];
}

export interface ImageOcclusionGroup {
  readonly groupId: string;
  readonly ordinal: number;
  readonly label: string | null;
  readonly shapes: readonly ImageOcclusionShape[];
}

const COORD_EPSILON = 1e-6;
const MAX_LABEL_LENGTH = 200;

function isUnitCoord(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

function isPositiveUnitExtent(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0 && value <= 1;
}

function validateShape(
  rawShape: unknown,
  index: number,
  seenShapeIds: Set<string>,
  issues: ValidationIssue[],
): ImageOcclusionShape | null {
  const prefix = `shapes[${index}]`;
  if (!rawShape || typeof rawShape !== "object" || Array.isArray(rawShape)) {
    issues.push({ path: prefix, message: "Shape must be an object." });
    return null;
  }

  const record = rawShape as Record<string, unknown>;
  const id = record.id;
  if (!isValidEntityId(id)) {
    issues.push({ path: `${prefix}.id`, message: "Shape id must be a valid non-empty ID." });
  } else if (seenShapeIds.has(id)) {
    issues.push({ path: `${prefix}.id`, message: `Duplicate shape id "${id}".` });
  } else {
    seenShapeIds.add(id);
  }

  const groupId = record.groupId;
  if (!isValidEntityId(groupId)) {
    issues.push({
      path: `${prefix}.groupId`,
      message: "Shape groupId must be a valid non-empty ID.",
    });
  }

  let rotation: number | undefined;
  if (record.rotation !== undefined) {
    if (!isFiniteNumber(record.rotation)) {
      issues.push({ path: `${prefix}.rotation`, message: "Rotation must be a finite number." });
    } else {
      rotation = record.rotation;
    }
  }

  let label: string | undefined;
  if (record.label !== undefined) {
    if (typeof record.label !== "string" || record.label.length > MAX_LABEL_LENGTH) {
      issues.push({
        path: `${prefix}.label`,
        message: `Label must be a string up to ${MAX_LABEL_LENGTH} characters.`,
      });
    } else {
      label = record.label;
    }
  }

  const kind = record.kind;
  const base = {
    id: typeof id === "string" ? id : "",
    groupId: typeof groupId === "string" ? groupId : "",
    ...(rotation !== undefined ? { rotation } : {}),
    ...(label !== undefined ? { label } : {}),
  };

  if (kind === "rect") {
    const { x, y, width, height } = record;
    const xOk = isUnitCoord(x);
    const yOk = isUnitCoord(y);
    const wOk = isPositiveUnitExtent(width);
    const hOk = isPositiveUnitExtent(height);
    if (!xOk) {
      issues.push({ path: `${prefix}.x`, message: "Rect x must be in [0, 1]." });
    }
    if (!yOk) {
      issues.push({ path: `${prefix}.y`, message: "Rect y must be in [0, 1]." });
    }
    if (!wOk) {
      issues.push({ path: `${prefix}.width`, message: "Rect width must be in (0, 1]." });
    }
    if (!hOk) {
      issues.push({ path: `${prefix}.height`, message: "Rect height must be in (0, 1]." });
    }
    if (xOk && wOk && x + width > 1 + COORD_EPSILON) {
      issues.push({
        path: `${prefix}.width`,
        message: "Rect x + width must not exceed 1.",
      });
    }
    if (yOk && hOk && y + height > 1 + COORD_EPSILON) {
      issues.push({
        path: `${prefix}.height`,
        message: "Rect y + height must not exceed 1.",
      });
    }

    return {
      ...base,
      kind: "rect",
      x: xOk ? x : 0,
      y: yOk ? y : 0,
      width: wOk ? width : 0,
      height: hOk ? height : 0,
    };
  }

  if (kind === "ellipse") {
    const { cx, cy, rx, ry } = record;
    const cxOk = isUnitCoord(cx);
    const cyOk = isUnitCoord(cy);
    const rxOk = isFiniteNumber(rx) && rx > 0 && rx <= 0.5 + COORD_EPSILON;
    const ryOk = isFiniteNumber(ry) && ry > 0 && ry <= 0.5 + COORD_EPSILON;
    if (!cxOk) {
      issues.push({ path: `${prefix}.cx`, message: "Ellipse cx must be in [0, 1]." });
    }
    if (!cyOk) {
      issues.push({ path: `${prefix}.cy`, message: "Ellipse cy must be in [0, 1]." });
    }
    if (!rxOk) {
      issues.push({ path: `${prefix}.rx`, message: "Ellipse rx must be in (0, 0.5]." });
    }
    if (!ryOk) {
      issues.push({ path: `${prefix}.ry`, message: "Ellipse ry must be in (0, 0.5]." });
    }
    if (cxOk && rxOk && (cx - rx < -COORD_EPSILON || cx + rx > 1 + COORD_EPSILON)) {
      issues.push({
        path: `${prefix}.rx`,
        message: "Ellipse horizontal bounds [cx - rx, cx + rx] must stay within [0, 1].",
      });
    }
    if (cyOk && ryOk && (cy - ry < -COORD_EPSILON || cy + ry > 1 + COORD_EPSILON)) {
      issues.push({
        path: `${prefix}.ry`,
        message: "Ellipse vertical bounds [cy - ry, cy + ry] must stay within [0, 1].",
      });
    }

    return {
      ...base,
      kind: "ellipse",
      cx: cxOk ? cx : 0.5,
      cy: cyOk ? cy : 0.5,
      rx: rxOk ? rx : 0,
      ry: ryOk ? ry : 0,
    };
  }

  if (kind === "polygon") {
    const rawPoints = record.points;
    if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
      issues.push({
        path: `${prefix}.points`,
        message: "Polygon must have at least 3 normalized points.",
      });
      return null;
    }

    const points: ImageOcclusionPoint[] = [];
    for (let pIdx = 0; pIdx < rawPoints.length; pIdx += 1) {
      const pt = rawPoints[pIdx];
      if (!pt || typeof pt !== "object" || Array.isArray(pt)) {
        issues.push({
          path: `${prefix}.points[${pIdx}]`,
          message: "Polygon point must be an object with x and y.",
        });
        continue;
      }
      const { x, y } = pt as Record<string, unknown>;
      const pxOk = isUnitCoord(x);
      const pyOk = isUnitCoord(y);
      if (!pxOk) {
        issues.push({
          path: `${prefix}.points[${pIdx}].x`,
          message: "Polygon point x must be in [0, 1].",
        });
      }
      if (!pyOk) {
        issues.push({
          path: `${prefix}.points[${pIdx}].y`,
          message: "Polygon point y must be in [0, 1].",
        });
      }
      if (pxOk && pyOk) {
        points.push({ x, y });
      }
    }

    return {
      ...base,
      kind: "polygon",
      points,
    };
  }

  issues.push({
    path: `${prefix}.kind`,
    message: `Unknown shape kind "${String(kind)}". Expected "rect", "ellipse", or "polygon".`,
  });
  return null;
}

/**
 * Validates a structured Image Occlusion payload object, rejecting missing `imageAssetId` /
 * `groupId`, unknown shape kinds, and coordinates outside normalized `0..1` bounds.
 */
export function validateImageOcclusionPayload(
  raw: unknown,
): ValidationResult<ImageOcclusionPayload> {
  const issues: ValidationIssue[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      issues: [{ path: "", message: "Image Occlusion payload must be an object." }],
    };
  }

  const record = raw as Record<string, unknown>;
  const imageAssetId = record.imageAssetId;
  if (typeof imageAssetId !== "string" || !isValidMediaAssetIdentifier(imageAssetId)) {
    issues.push({
      path: "imageAssetId",
      message: "imageAssetId must be a valid Media Asset identifier.",
    });
  }

  const naturalWidth = record.naturalWidth;
  if (!isFiniteNumber(naturalWidth) || naturalWidth <= 0) {
    issues.push({
      path: "naturalWidth",
      message: "naturalWidth must be a positive finite number.",
    });
  }

  const naturalHeight = record.naturalHeight;
  if (!isFiniteNumber(naturalHeight) || naturalHeight <= 0) {
    issues.push({
      path: "naturalHeight",
      message: "naturalHeight must be a positive finite number.",
    });
  }

  let revealMode: ImageOcclusionRevealMode = DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE;
  if (record.revealMode !== undefined) {
    if (
      typeof record.revealMode !== "string" ||
      !VALID_REVEAL_MODES.has(record.revealMode as ImageOcclusionRevealMode)
    ) {
      issues.push({
        path: "revealMode",
        message: 'revealMode must be "hide-all-guess-one" or "hide-one-guess-one".',
      });
    } else {
      revealMode = record.revealMode as ImageOcclusionRevealMode;
    }
  }

  const shapes: ImageOcclusionShape[] = [];
  if (!Array.isArray(record.shapes)) {
    issues.push({ path: "shapes", message: "shapes must be an array." });
  } else {
    const seenShapeIds = new Set<string>();
    for (let i = 0; i < record.shapes.length; i += 1) {
      const validatedShape = validateShape(record.shapes[i], i, seenShapeIds, issues);
      if (validatedShape) {
        shapes.push(validatedShape);
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      imageAssetId: imageAssetId as string,
      naturalWidth: naturalWidth as number,
      naturalHeight: naturalHeight as number,
      revealMode,
      shapes,
    },
  };
}

/**
 * Parses and validates a JSON-encoded Image Occlusion field value.
 */
export function parseImageOcclusionPayload(
  rawJson: string,
): ValidationResult<ImageOcclusionPayload> {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      issues: [{ path: "", message: "Image Occlusion field value is empty." }],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      issues: [{ path: "", message: "Image Occlusion field value is not valid JSON." }],
    };
  }
  return validateImageOcclusionPayload(parsed);
}

export function serializeImageOcclusionPayload(payload: ImageOcclusionPayload): string {
  return JSON.stringify(payload);
}

/**
 * Groups ordered shapes into distinct **Occlusion Groups** (1:1 with generated Cards)
 * preserving first-appearance order.
 */
export function getImageOcclusionGroups(
  payload: Pick<ImageOcclusionPayload, "shapes">,
): readonly ImageOcclusionGroup[] {
  const byGroupId = new Map<string, ImageOcclusionShape[]>();
  const order: string[] = [];

  for (const shape of payload.shapes) {
    const existing = byGroupId.get(shape.groupId);
    if (existing) {
      existing.push(shape);
    } else {
      order.push(shape.groupId);
      byGroupId.set(shape.groupId, [shape]);
    }
  }

  return order.map((groupId, index) => {
    const groupShapes = byGroupId.get(groupId) ?? [];
    const firstLabel =
      groupShapes.map((s) => s.label?.trim() ?? "").find((trimmed) => trimmed.length > 0) ?? null;
    return {
      groupId,
      ordinal: index + 1,
      label: firstLabel,
      shapes: groupShapes,
    };
  });
}
