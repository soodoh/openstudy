import { createHash } from "node:crypto";
import type { createAnkiMediaMapper } from "./media-import";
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
const STOCK_HASHES = [
  "a1807e48ce87ade0e207770858b760dfe0edb5a4c03980f28c27a8762067ceaa",
  "aaa5a796be4fcd627d65d6593d14cc23f1d364a3088607167bcb4b3e7f1a5111",
  "4275af3a45fe5e1a6c47af439f0d8db67dc52ca9cc7d8b0498510e82387fefee",
];

function hasStockFieldRoles(source: AnkiNotetype): boolean {
  return (
    source.fields.length === FIELD_NAMES.length &&
    source.fields.every(({ ordinal, name }) => FIELD_NAMES[ordinal] === name)
  );
}

export function isIoEnhanced(source: AnkiNotetype): boolean {
  return (
    !source.name.endsWith(LEGACY_IO_SUFFIX) &&
    (/^Image Occlusion Enhanced(?:\s*[-–]\s*\d+)?$/i.test(source.name.trim()) ||
      hasStockFieldRoles(source))
  );
}

export function hasStockIoEnhancedPresentation(source: AnkiNotetype): boolean {
  const template = source.templates[0];
  if (
    source.kind !== "normal" ||
    source.templates.length !== 1 ||
    !template ||
    !hasStockFieldRoles(source)
  )
    return false;
  return [template.questionFormat, template.answerFormat, source.css].every(
    (value, index) =>
      createHash("sha256").update(value.replaceAll("\r\n", "\n").trim()).digest("hex") ===
      STOCK_HASHES[index],
  );
}

export function labelLegacyIoEnhanced(name: string): string {
  return `${name}${LEGACY_IO_SUFFIX}`;
}

export function prepareIoEnhancedNote(
  note: AnkiNote,
  media: Pick<
    ReturnType<typeof createAnkiMediaMapper>,
    "inspectImage" | "rewriteIoEnhancedMask" | "rewriteNoteField"
  >,
): { ok: true; note: AnkiNote; issues: string[] } | { ok: false; reason: string } {
  const [id = "", , base = "", question = "", , , , , , answer = "", original = ""] = note.fields;
  const identity = /^([a-f\d]{32}-(?:ao|oa))-[1-9]\d{0,8}$/.exec(id);
  if (!identity?.[1] || note.fields.length !== FIELD_NAMES.length)
    return { ok: false, reason: "Unrecognized IO Enhanced Note identity or field layout" };
  const image = media.inspectImage(base);
  if (!image) return { ok: false, reason: "Missing or unsupported IO Enhanced base image" };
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
