import { createHash } from "node:crypto";
import { quantizeImageOcclusionSvgCoord } from "@openstudy/card-runtime";
import { serializeImageOcclusionPayload, validateImageOcclusionPayload } from "@openstudy/domain";
import type { createAnkiMediaMapper } from "./media-import";
import type { AnkiOcclusionImage } from "./native-image-occlusion";
import type { AnkiNote, AnkiNotetype } from "./types";

export const LEGACY_IO_SUFFIX = " (Legacy IO)";
const FIELD_NAMES = [
  "ID (hidden)",
  "Header",
  "Image",
  "Question Mask",
  "Footer",
  "Remarks",
  "Sources",
  "Extra 1",
  "Extra 2",
  "Answer Mask",
  "Original Mask",
];
// Exact English stock faces/CSS from IO Enhanced 33711026 (allowing surrounding whitespace and CRLF).
const STOCK_FRONT_HASH = "a1807e48ce87ade0e207770858b760dfe0edb5a4c03980f28c27a8762067ceaa";
const STOCK_BACK_HASH = "aaa5a796be4fcd627d65d6593d14cc23f1d364a3088607167bcb4b3e7f1a5111";
const STOCK_CSS_HASH = "4275af3a45fe5e1a6c47af439f0d8db67dc52ca9cc7d8b0498510e82387fefee";
const STOCK_CSS_LENGTH = 1299;

function hasStockFieldRoles(source: AnkiNotetype): boolean {
  return (
    source.fields.length === FIELD_NAMES.length &&
    source.fields.every(({ ordinal, name }) => FIELD_NAMES[ordinal] === name)
  );
}

export function isIoEnhanced(source: AnkiNotetype): boolean {
  return (
    source.originalStockKind !== "image_occlusion" &&
    !source.name.endsWith(LEGACY_IO_SUFFIX) &&
    (/^Image Occlusion Enhanced(?:\s*[-–]\s*\d+)?$/i.test(source.name.trim()) ||
      hasStockFieldRoles(source))
  );
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hasStockCss(css: string): boolean {
  const normalized = css.replaceAll("\r\n", "\n").replace(/^[ \t\n\f\r]+/, "");
  if (hash(normalized.slice(0, STOCK_CSS_LENGTH)) !== STOCK_CSS_HASH) return false;
  // Match the complete stock prefix before reading any suffix. Each comment ends at its
  // first closing delimiter, so active CSS between comments cannot pass the check.
  const whitespace = /[ \t\n\f\r]*/y;
  for (let offset = STOCK_CSS_LENGTH; offset < normalized.length; ) {
    whitespace.lastIndex = offset;
    whitespace.exec(normalized);
    offset = whitespace.lastIndex;
    if (offset === normalized.length) return true;
    if (!normalized.startsWith("/*", offset)) return false;
    const end = normalized.indexOf("*/", offset + 2);
    if (end === -1) return false;
    offset = end + 2;
  }
  return true;
}

export function hasVerifiedIoEnhancedPresentation(source: AnkiNotetype): boolean {
  const template = source.templates[0];
  if (
    source.kind !== "normal" ||
    source.templates.length !== 1 ||
    !template ||
    !hasStockFieldRoles(source)
  )
    return false;
  return (
    hash(template.questionFormat.replaceAll("\r\n", "\n").trim()) === STOCK_FRONT_HASH &&
    hash(template.answerFormat.replaceAll("\r\n", "\n").trim()) === STOCK_BACK_HASH &&
    hasStockCss(source.css)
  );
}

export function labelLegacyIoEnhanced(name: string): string {
  return `${name}${LEGACY_IO_SUFFIX}`;
}

const NATIVE_FIELD_NAMES: Readonly<Partial<Record<number, string>>> = {
  1: "Header",
  3: "Occlusion",
  5: "Back Extra",
};

export function nativeEnhancedFieldName(ordinal: number): string | undefined {
  return NATIVE_FIELD_NAMES[ordinal];
}

export function legacyEnhancedFieldRole(ordinal: number, name: string): string | undefined {
  return FIELD_NAMES[ordinal] === name ? nativeEnhancedFieldName(ordinal) : undefined;
}

export const IO_ENHANCED_MASK_CSS = `
body.card .openstudy-io-stage .openstudy-io-mask-target[data-io-visible="true"] {
  opacity: 1;
  fill: #ff7e7e;
  stroke: none;
}
body.card .openstudy-io-stage .openstudy-io-mask-target[data-io-visible="false"] {
  fill: transparent;
  stroke: none;
}`;

type IoEnhancedMedia = Pick<
  ReturnType<typeof createAnkiMediaMapper>,
  "inspectImage" | "inspectIoEnhancedMask" | "rewriteIoEnhancedMask" | "rewriteNoteField"
>;

function nativeSingleTarget(
  note: AnkiNote,
  id: string,
  group: string,
  image: AnkiOcclusionImage,
  media: IoEnhancedMedia,
) {
  const [, , , question = "", footer, , sources, extra1, extra2, answer = "", original = ""] =
    note.fields;
  // The stock native template carries Header and Remarks, but not a separate Footer or extra sections.
  if ([footer, sources, extra1, extra2].some((value) => value?.trim())) return null;
  const q = media.inspectIoEnhancedMask(question, `${id}-Q.svg`, image)?.rect;
  const a = media.inspectIoEnhancedMask(answer, `${id}-A.svg`, image);
  const o = media.inspectIoEnhancedMask(original, `${group}-O.svg`, image)?.rect;
  if (
    !q ||
    !a ||
    a.rect ||
    !o ||
    q.id !== id ||
    o.id !== id ||
    q.role !== "question" ||
    o.role !== "original"
  )
    return null;
  const axes = ["x", "y", "width", "height"] as const;
  if (axes.some((key) => q[key] !== o[key] || q[key] !== quantizeImageOcclusionSvgCoord(q[key])))
    return null;
  const parsed = validateImageOcclusionPayload({
    imageAssetId: image.assetId,
    naturalWidth: image.width,
    naturalHeight: image.height,
    revealMode: group.endsWith("-ao") ? "hide-all-guess-one" : "hide-one-guess-one",
    shapes: [
      {
        id: "c1-rect",
        groupId: "c1",
        kind: "rect",
        x: q.x / image.width,
        y: q.y / image.height,
        width: q.width / image.width,
        height: q.height / image.height,
      },
    ],
  });
  if (!parsed.ok) return null;
  return {
    ...note,
    fields: note.fields.map((field, ordinal) =>
      ordinal === 3
        ? serializeImageOcclusionPayload(parsed.value)
        : nativeEnhancedFieldName(ordinal)
          ? media.rewriteNoteField(field)
          : "",
    ),
  };
}

export function prepareIoEnhancedNote(
  note: AnkiNote,
  media: IoEnhancedMedia,
  allowNative: boolean,
):
  | { ok: true; note: AnkiNote; nativeEnhanced?: true; issues: string[] }
  | { ok: false; reason: string } {
  const [id = "", , base = "", question = "", , , , , , answer = "", original = ""] = note.fields;
  const identity = /^([a-f\d]{32}-(?:ao|oa))-[1-9]\d{0,8}$/.exec(id);
  if (!identity?.[1] || note.fields.length !== FIELD_NAMES.length)
    return { ok: false, reason: "Unrecognized IO Enhanced Note identity or field layout" };
  const image = media.inspectImage(base);
  if (!image) return { ok: false, reason: "Missing or unsupported IO Enhanced base image" };
  const native = allowNative && nativeSingleTarget(note, id, identity[1], image, media);
  if (native)
    return {
      ok: true,
      note: native,
      nativeEnhanced: true,
      issues: ["IO Enhanced converted to editable Image Occlusion; Card presentation can differ"],
    };
  const q = media.rewriteIoEnhancedMask(question, `${id}-Q.svg`, image);
  if (!q.ok) return q;
  const a = media.rewriteIoEnhancedMask(answer, `${id}-A.svg`, image);
  if (!a.ok) return a;
  const o = media.rewriteIoEnhancedMask(original, `${identity[1]}-O.svg`, image);
  if (!o.ok) return o;
  if (!q.hasPaint || q.uri === a.uri || !o.hasPaint)
    return { ok: false, reason: "IO Enhanced masks do not show a verifiable question and reveal" };
  const masks = new Map([
    [3, q.html],
    [9, a.html],
    [10, o.html],
  ]);
  // SVG front/back overlays can encode masks that persist on both faces on a one-Card Note.
  // Keep the verified artwork and reveal, rather than inventing extra Occlusion Groups/Cards.
  return {
    ok: true,
    note: {
      ...note,
      fields: note.fields.map((field, index) => masks.get(index) ?? media.rewriteNoteField(field)),
    },
    issues: ["IO Enhanced retained as Standard; SVG masks rasterized to PNG"],
  };
}
