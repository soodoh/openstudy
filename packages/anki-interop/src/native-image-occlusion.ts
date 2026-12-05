import { createHash } from "node:crypto";
import { quantizeImageOcclusionSvgCoord } from "@openstudy/card-runtime";
import {
  type ImageOcclusionPayload,
  type ImageOcclusionPoint,
  type ImageOcclusionShape,
  validateImageOcclusionPayload,
} from "@openstudy/domain";
import type { AnkiNotetype } from "./types";

export interface AnkiOcclusionImage {
  readonly assetId: string;
  readonly width: number;
  readonly height: number;
}

// Anki clamps generated Card ordinals to 499; c501 and later do not have distinct Cards.
export const MAX_CLOZE_NUMBER = 500;
// Stock CSS from 23.10 and later releases, respectively.
const STOCK_CSS_HASHES = new Set([
  "0a4ad33c8736e5fb434dbdef52fe249298d99910011aebebd8d83edcfc291472",
  "0547764f8df6730b75ee1aa8e15a117c2fd3110012f2df5ab504ec8493525b88",
]);
const TAGGED_FIELDS = ["Occlusion", "Image", "Header", "Back Extra", "Comments"];

// Match the stock mask opacity so imported questions do not show through the mask.
export const NATIVE_ANKI_MASK_CSS = `
body.card .openstudy-io-stage .openstudy-io-mask-target[data-io-visible="true"] {
  opacity: 1;
  fill: #ff8e8e;
  stroke: #212121;
  stroke-width: 1;
}
body.card .openstudy-io-stage .openstudy-io-mask-target[data-io-visible="false"] {
  fill: transparent;
  stroke: #ff8e8e;
  stroke-width: 1;
  stroke-dasharray: none;
}
body.card .openstudy-io-stage .openstudy-io-mask-sibling[data-io-visible="true"] {
  opacity: 1;
  fill: #ffeba2;
  stroke: #212121;
  stroke-width: 1;
}`;

export function nativeImageOcclusionSchema(source: AnkiNotetype) {
  if (source.originalStockKind !== "image_occlusion" || source.kind !== "cloze") return null;
  const byTag = new Map(source.fields.map((field) => [field.tag, field]));
  if (
    byTag.size !== source.fields.length ||
    !source.fields.every(({ tag }) => tag !== null && TAGGED_FIELDS[tag] !== undefined)
  )
    return null;
  const occlusion = byTag.get(0);
  const image = byTag.get(1);
  const header = byTag.get(2);
  const backExtra = byTag.get(3);
  if (!occlusion || !image || !header || !backExtra || source.templates.length !== 1) return null;
  return {
    occlusion,
    image,
    header,
    backExtra,
    fieldName: (tag: number | null) => TAGGED_FIELDS[tag ?? -1],
  };
}

export function hasStockNativeOcclusionPresentation(source: AnkiNotetype): boolean {
  const fields = nativeImageOcclusionSchema(source);
  const template = source.templates[0];
  if (!fields || !template) return false;
  const compact = (value: string) => value.replace(/\s+/g, "");
  if (!STOCK_CSS_HASHES.has(createHash("sha256").update(compact(source.css)).digest("hex")))
    return false;
  const header = fields.header.name;
  const extra = fields.backExtra.name;
  const front = template.questionFormat.trim();
  const structure = compact(`{{#${header}}}<div>{{${header}}}</div>{{/${header}}}
<div style="display: none">{{cloze:${fields.occlusion.name}}}</div>
<div id="err"></div>
<div id="image-occlusion-container">{{${fields.image.name}}}<canvas id="image-occlusion-canvas"></canvas></div>
<script>stock</script>`);
  const script =
    /<script>\s*try\s*\{\s*anki\.imageOcclusion\.setup\(\);\s*\}\s*catch\s*\(exc\)\s*\{\s*document\.getElementById\("err"\)\.innerHTML\s*=\s*`[^`$]*<br><br>\$\{exc\}`;\s*\}\s*<\/script>/;
  const back = template.answerFormat.trim();
  if (
    !script.test(front) ||
    compact(front.replace(script, "<script>stock</script>")) !== structure ||
    !back.startsWith(front)
  )
    return false;
  const suffix = back
    .slice(front.length)
    .replace(/(<button id="toggle">)[^<]+(<\/button>)/, "$1stock$2");
  return (
    compact(suffix) ===
    compact(
      `<div><button id="toggle">stock</button></div>{{#${extra}}}<div>{{${extra}}}</div>{{/${extra}}}`,
    )
  );
}

const DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
function decimal(raw: string | undefined): number {
  return raw !== undefined && DECIMAL.test(raw) ? Number(raw) : Number.NaN;
}

function withinUnit(n: number): boolean {
  return n >= 0 && n <= 1;
}

function clampRoundingError(n: number): number {
  if (Math.abs(n) < 1e-12) return 0;
  if (Math.abs(n - 1) < 1e-12) return 1;
  return n;
}

function translateFromAnkiPivot(
  left: number,
  top: number,
  width: number,
  height: number,
  angle: number,
  image: AnkiOcclusionImage,
): ImageOcclusionPoint {
  const radians = (angle * Math.PI) / 180;
  // The source rotation is in image pixels, not in the normalized (possibly non-square) space.
  return {
    x: clampRoundingError(
      left + width * Math.cos(radians) - (height * image.height * Math.sin(radians)) / image.width,
    ),
    y: clampRoundingError(
      top + (width * image.width * Math.sin(radians)) / image.height + height * Math.cos(radians),
    ),
  };
}

function shapeFromAnki(
  kind: string,
  properties: ReadonlyMap<string, string>,
  image: AnkiOcclusionImage,
  groupId: string,
  index: number,
): ImageOcclusionShape | null {
  const keys =
    kind === "rect" ? ["width", "height"] : kind === "ellipse" ? ["rx", "ry"] : ["points"];
  if (
    [...properties.keys()].some(
      (key) => !["left", "top", "angle", "fill", "oi", ...keys].includes(key),
    )
  )
    return null;
  const left = decimal(properties.get("left"));
  const top = decimal(properties.get("top"));
  if (!withinUnit(left) || !withinUnit(top)) return null;
  const angleUnits = decimal(properties.get("angle") ?? "0");
  if (!Number.isSafeInteger(angleUnits)) return null;
  const angle = ((angleUnits % 10_000) / 10_000) * 360;
  const base = { id: `anki-io-shape-${index + 1}`, groupId };
  if (kind === "rect") {
    const width = decimal(properties.get("width"));
    const height = decimal(properties.get("height"));
    if (!withinUnit(width) || !withinUnit(height) || !width || !height) return null;
    // OpenStudy's native rectangles have rounded corners; polygon vertices retain square edges.
    const points = [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ].map(([w = 0, h = 0]) => translateFromAnkiPivot(left, top, w, h, angle, image));
    return { ...base, kind: "polygon", points };
  }
  if (kind === "ellipse") {
    const rx = decimal(properties.get("rx"));
    const ry = decimal(properties.get("ry"));
    if (!(rx > 0 && rx <= 0.5 && ry > 0 && ry <= 0.5)) return null;
    const { x: cx, y: cy } = translateFromAnkiPivot(left, top, rx, ry, angle, image);
    const radians = (angle * Math.PI) / 180;
    const extentX = Math.hypot(
      rx * Math.cos(radians),
      (ry * image.height * Math.sin(radians)) / image.width,
    );
    const extentY = Math.hypot(
      (rx * image.width * Math.sin(radians)) / image.height,
      ry * Math.cos(radians),
    );
    if (
      ![cx - extentX, cx + extentX, cy - extentY, cy + extentY].every((n) =>
        withinUnit(clampRoundingError(n)),
      )
    )
      return null;
    return { ...base, kind, cx, cy, rx, ry, ...(angle ? { rotation: angle } : {}) };
  }
  if (kind !== "polygon" || angle !== 0) return null;
  const pairs = properties.get("points")?.trim().split(/\s+/) ?? [];
  if (pairs.length < 3 || pairs.length > 2048) return null;
  const points: ImageOcclusionPoint[] = [];
  let minX = 1;
  let minY = 1;
  for (const pair of pairs) {
    const coords = pair.split(",");
    const x = decimal(coords[0]);
    const y = decimal(coords[1]);
    if (coords.length !== 2 || !withinUnit(x) || !withinUnit(y)) return null;
    points.push({ x, y });
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
  }
  if (!hasPolygonArea(points)) return null;
  return {
    ...base,
    kind,
    points: points.map(({ x, y }) => ({
      x: clampRoundingError(left + x - minX),
      y: clampRoundingError(top + y - minY),
    })),
  };
}

function hasPolygonArea(points: readonly ImageOcclusionPoint[]): boolean {
  const origin = points[0];
  const second = origin && points.find((point) => point.x !== origin.x || point.y !== origin.y);
  return (
    !!origin &&
    !!second &&
    points.some(
      (point) =>
        Math.abs(
          (second.x - origin.x) * (point.y - origin.y) -
            (second.y - origin.y) * (point.x - origin.x),
        ) > 1e-12,
    )
  );
}

function survivesStudyQuantization(shape: ImageOcclusionShape, image: AnkiOcclusionImage): boolean {
  const zoomX = (x: number) => quantizeImageOcclusionSvgCoord(x * image.width);
  const zoomY = (y: number) => quantizeImageOcclusionSvgCoord(y * image.height);
  switch (shape.kind) {
    case "ellipse":
      return zoomX(shape.rx) > 0 && zoomY(shape.ry) > 0;
    case "rect":
      return zoomX(shape.width) > 0 && zoomY(shape.height) > 0;
    case "polygon":
      return hasPolygonArea(shape.points.map(({ x, y }) => ({ x: zoomX(x), y: zoomY(y) })));
  }
}

export function decodeNativeAnkiImageOcclusion(
  occlusions: string,
  image: AnkiOcclusionImage,
): { ok: true; payload: ImageOcclusionPayload } | { ok: false; reason: string } {
  if (occlusions.length > 256 * 1024)
    return { ok: false, reason: "Native Anki Image Occlusion field exceeds import limits" };
  const tag = /\{\{[cC]([0-9,]+)::image-occlusion:([a-z]+):([^{}]*)\}\}/gy;
  const separator = /(?:\s|<br\s*\/?>)*/giy;
  const shapes: ImageOcclusionShape[] = [];
  let hideAll: boolean | undefined;
  for (let offset = 0; offset < occlusions.length; ) {
    separator.lastIndex = offset;
    separator.exec(occlusions);
    offset = separator.lastIndex;
    if (offset === occlusions.length) break;
    tag.lastIndex = offset;
    const match = tag.exec(occlusions);
    if (!match || shapes.length >= 2048)
      return { ok: false, reason: "Unrecognized or oversized native Anki Image Occlusion field" };
    offset = tag.lastIndex;
    const [, membership = "", kind = "", rawProperties = ""] = match;
    if (membership.split(",").some((ordinal) => Number(ordinal) === 0))
      return { ok: false, reason: "Native Anki Image Occlusion contains a non-generating c0 mask" };
    if (membership.includes(","))
      return {
        ok: false,
        reason: "Native Anki Image Occlusion contains overlapping ordinal memberships",
      };
    const ordinal = Number(membership);
    if (!(ordinal >= 1 && ordinal <= MAX_CLOZE_NUMBER))
      return {
        ok: false,
        reason: "Native Anki Image Occlusion ordinal is outside the supported c1–c500 range",
      };
    if (kind === "text")
      return { ok: false, reason: "Native Anki Image Occlusion contains a text shape" };
    const properties = new Map<string, string>();
    for (const entry of rawProperties.split(":")) {
      const parts = entry.split("=");
      const [key, value] = parts;
      if (parts.length !== 2 || !key || !value || properties.has(key))
        return { ok: false, reason: "Unsupported native Anki Image Occlusion shape properties" };
      properties.set(key, value);
    }
    const oi = properties.get("oi");
    if (
      (oi !== undefined && oi !== "1") ||
      (properties.has("fill") && properties.get("fill")?.toLowerCase() !== "#ffeba2")
    ) {
      return { ok: false, reason: "Unsupported native Anki Image Occlusion mask style" };
    }
    if (hideAll !== undefined && hideAll !== (oi === "1"))
      return { ok: false, reason: "Native Anki Image Occlusion mixes per-shape reveal modes" };
    hideAll = oi === "1";
    const shape = shapeFromAnki(kind, properties, image, `c${ordinal}`, shapes.length);
    if (!shape) return { ok: false, reason: "Unsupported native Anki Image Occlusion geometry" };
    shapes.push(shape);
  }
  const parsed = validateImageOcclusionPayload({
    imageAssetId: image.assetId,
    naturalWidth: image.width,
    naturalHeight: image.height,
    revealMode: hideAll ? "hide-all-guess-one" : "hide-one-guess-one",
    shapes,
  });
  if (!shapes.length || !parsed.ok)
    return {
      ok: false,
      reason:
        "Native Anki Image Occlusion geometry cannot be represented without clipping or distortion",
    };
  if (shapes.some((shape) => !survivesStudyQuantization(shape, image)))
    return {
      ok: false,
      reason: "Native Anki Image Occlusion geometry disappears after study rendering quantization",
    };
  return { ok: true, payload: parsed.value };
}

export function nativeAnkiOcclusionGenerationKey(ordinal: number): string | undefined {
  return Number.isInteger(ordinal) && ordinal >= 0 && ordinal < MAX_CLOZE_NUMBER
    ? `c${ordinal + 1}`
    : undefined;
}
