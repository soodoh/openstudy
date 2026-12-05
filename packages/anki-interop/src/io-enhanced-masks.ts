import { readFileSync } from "node:fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { SaxesParser } from "saxes";

const MAX_SVG_BYTES = 128 * 1024;
const MAX_MASK_PIXELS = 4 * 1024 * 1024;
const MAX_AXIS = 8192;
const MAX_COORD = MAX_AXIS * 2;
const MAX_ELEMENTS = 256;
const MAX_DEPTH = 6;
const MAX_VERTICES = 1024;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const NUMBER = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const NUMBER_PATTERN = new RegExp(`^${NUMBER}$`);
const LIST_PATTERN = new RegExp(`^${NUMBER}(?:[\\s,]+${NUMBER})*$`);
const GEOMETRY = {
  rect: new Set(["x", "y", "width", "height", "rx", "ry"]),
  ellipse: new Set(["cx", "cy", "rx", "ry"]),
  circle: new Set(["cx", "cy", "r"]),
  polygon: new Set(["points"]),
} as const;
const CONTAINERS = new Set(["svg", "g", "title", "desc", "defs"]);
const PAINT = /^(?:none|black|white|#[\da-f]{3}|#[\da-f]{6})$/i;

// WASM receives only the checked XML and no filesystem, network or system font resolver.
await initWasm(readFileSync(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))));

function boundedNumber(text: string, min: number, max: number): number {
  if (!NUMBER_PATTERN.test(text)) throw new Error("Invalid mask number");
  const value = Number(text);
  if (value < min || value > max) throw new Error("Mask number out of bounds");
  return value;
}

function numberList(text: string, maxCount: number): number[] {
  const trimmed = text.trim();
  if (!LIST_PATTERN.test(trimmed)) throw new Error("Invalid mask number list");
  const parts = trimmed.split(/[\s,]+/);
  if (parts.length > maxCount) throw new Error("Mask number list too long");
  return parts.map((part) => boundedNumber(part, -MAX_COORD, MAX_COORD));
}

function validateTransform(value: string): void {
  const match = /^(matrix|rotate|translate)\(([^()]*)\)$/.exec(value.trim());
  if (!match?.[2]) throw new Error("Unsupported mask transform");
  const args = numberList(match[2], 6);
  const count = args.length;
  if (
    match[1] === "matrix" &&
    count === 6 &&
    args.slice(0, 4).every((number) => Math.abs(number) <= 2)
  )
    return;
  if (match[1] === "rotate" && (count === 1 || count === 3) && Math.abs(args[0] ?? 0) <= 360)
    return;
  if (match[1] === "translate" && (count === 1 || count === 2)) return;
  throw new Error("Unsupported mask transform");
}

interface FlatMaskRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly role: "question" | "original";
}

type FlatMask = { readonly rect: FlatMaskRect | null };

function flatMaskRect(attributes: Record<string, { readonly value: string }>): FlatMaskRect | null {
  if (
    Object.keys(attributes).some(
      (name) => !["x", "y", "width", "height", "fill", "id", "class"].includes(name),
    )
  )
    return null;
  const id = attributes.id?.value;
  const fill = attributes.fill?.value.toLowerCase();
  const role =
    attributes.class?.value === "qshape" && fill === "#ff7e7e"
      ? "question"
      : !attributes.class && fill === "#ffeba2"
        ? "original"
        : null;
  if (!id || !role) return null;
  return {
    id,
    role,
    x: Number(attributes.x?.value ?? 0),
    y: Number(attributes.y?.value ?? 0),
    width: Number(attributes.width?.value ?? 0),
    height: Number(attributes.height?.value ?? 0),
  };
}

function verifyPassiveSvg(svg: string, width: number, height: number): FlatMask | null {
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  let elements = 0;
  let vertices = 0;
  let flat = true;
  let rect: FlatMaskRect | null = null;
  parser.on("doctype", () => {
    throw new Error("Mask document types are unsupported");
  });
  parser.on("processinginstruction", () => {
    throw new Error("Mask processing instructions are unsupported");
  });
  parser.on("error", (error) => {
    throw error;
  });
  parser.on("opentag", ({ local, uri, prefix, attributes }) => {
    const parent = stack.at(-1);
    if (++elements > MAX_ELEMENTS || stack.length >= MAX_DEPTH || prefix || uri !== SVG_NAMESPACE)
      throw new Error("Unsupported mask structure");
    if (
      (parent === undefined) !== (local === "svg") ||
      (parent !== undefined && parent !== "svg" && parent !== "g")
    )
      throw new Error("Unsupported mask structure");
    const geometry = Object.hasOwn(GEOMETRY, local)
      ? GEOMETRY[local as keyof typeof GEOMETRY]
      : undefined;
    if (!geometry && !CONTAINERS.has(local)) throw new Error("Unsupported mask element");
    for (const attr of Object.values(attributes)) {
      const { name, value } = attr;
      if (
        local === "svg" &&
        ((name === "xmlns" && value === SVG_NAMESPACE) ||
          (name === "xmlns:se" && value === "http://svg-edit.googlecode.com") ||
          (name === "xmlns:xlink" && value === "http://www.w3.org/1999/xlink") ||
          (name === "version" && value === "1.1") ||
          name === "width" ||
          name === "height")
      )
        continue;
      if (local === "svg" && name === "viewBox") {
        if (numberList(value, 4).join(" ") !== `0 0 ${width} ${height}`)
          throw new Error("Mask viewBox does not match the base image");
        continue;
      }
      if (name === "id" && /^[a-z\d_-]{1,100}$/i.test(value)) continue;
      if (name === "class" && (value === "qshape" || value === "layer")) continue;
      if (!geometry && local !== "g") throw new Error("Unsupported mask attribute");
      if (name === "transform") {
        validateTransform(value);
        continue;
      }
      if ((name === "fill" || name === "stroke") && PAINT.test(value)) continue;
      if (["opacity", "fill-opacity", "stroke-opacity"].includes(name)) {
        boundedNumber(value, 0, 1);
        continue;
      }
      if (name === "stroke-width") {
        boundedNumber(value, 0, 64);
        continue;
      }
      if (name === "stroke-linejoin" && /^(round|miter|bevel)$/.test(value)) continue;
      if (name === "stroke-linecap" && /^(round|butt|square)$/.test(value)) continue;
      if (name === "fill-rule" && /^(nonzero|evenodd)$/.test(value)) continue;
      if (name === "points" && local === "polygon") {
        const points = numberList(value, MAX_VERTICES * 2);
        vertices += points.length / 2;
        if (points.length < 6 || points.length % 2 || vertices > MAX_VERTICES)
          throw new Error("Unsupported mask polygon");
        continue;
      }
      if (geometry?.has(name)) {
        boundedNumber(value, ["x", "y", "cx", "cy"].includes(name) ? -MAX_COORD : 0, MAX_COORD);
        continue;
      }
      throw new Error("Unsupported mask attribute");
    }
    if (
      local === "svg" &&
      (boundedNumber(attributes.width?.value ?? "", 1, MAX_AXIS) !== width ||
        boundedNumber(attributes.height?.value ?? "", 1, MAX_AXIS) !== height)
    )
      throw new Error("Mask dimensions do not match the base image");
    if (flat) {
      if (local === "rect" && rect === null) {
        rect = flatMaskRect(attributes);
        flat = rect !== null;
      } else if (local === "g") {
        // Native conversion excludes inherited paint and transforms; fallback still supports them.
        flat = Object.keys(attributes).every((name) => name === "id" || name === "class");
      } else if (!["svg", "title", "desc", "defs"].includes(local)) {
        flat = false;
      }
    }
    stack.push(local);
  });
  const checkText = (text: string) => {
    if (text.trim() && !["title", "desc"].includes(stack.at(-1) ?? ""))
      throw new Error("Unexpected mask text");
  };
  parser.on("text", checkText);
  parser.on("cdata", checkText);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(svg).close();
  return flat ? { rect } : null;
}

export function canRasterizeIoEnhancedMask(
  byteSize: number,
  width: number,
  height: number,
): boolean {
  return (
    byteSize > 0 &&
    byteSize <= MAX_SVG_BYTES &&
    width > 0 &&
    width <= MAX_AXIS &&
    height > 0 &&
    height <= MAX_AXIS &&
    width * height <= MAX_MASK_PIXELS
  );
}

export function inspectFlatIoEnhancedMask(bytes: Uint8Array, width: number, height: number) {
  if (!canRasterizeIoEnhancedMask(bytes.length, width, height)) return null;
  try {
    return verifyPassiveSvg(new TextDecoder("utf-8", { fatal: true }).decode(bytes), width, height);
  } catch {
    return null;
  }
}

export function rasterizeIoEnhancedMask(bytes: Uint8Array, width: number, height: number) {
  if (!canRasterizeIoEnhancedMask(bytes.length, width, height)) return null;
  try {
    const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    verifyPassiveSvg(svg, width, height);
    const renderer = new Resvg(svg, { font: { fontBuffers: [] } });
    try {
      const rendered = renderer.render();
      try {
        if (rendered.width !== width || rendered.height !== height) return null;
        const pixels = rendered.pixels;
        return {
          bytes: rendered.asPng(),
          hasPaint: pixels.some((value, i) => i % 4 === 3 && value > 0),
        };
      } finally {
        rendered.free();
      }
    } finally {
      renderer.free();
    }
  } catch {
    return null;
  }
}
