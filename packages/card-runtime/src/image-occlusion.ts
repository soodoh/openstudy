import {
  type CardTemplate,
  getImageOcclusionGroups,
  type ImageOcclusionPayload,
  type ImageOcclusionShape,
  type Note,
  type NoteFieldDefinition,
  type NoteType,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { escapeHtmlAttribute, escapeHtmlText } from "./html-utils";
import { formatMediaAssetUri } from "./media-references";
import type { CardSpec } from "./types";

export function getPrimaryImageOcclusionTemplate(noteType: NoteType): CardTemplate | undefined {
  return [...noteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal)[0];
}

export function getPrimaryImageOcclusionField(noteType: NoteType): NoteFieldDefinition | undefined {
  const ordered = [...noteType.fields].sort((a, b) => a.ordinal - b.ordinal);
  return ordered.find((field) => field.kind === "image_occlusion");
}

export function formatImageOcclusionCardDisplayName(
  templateName: string,
  ordinal: number,
  label: string | null,
): string {
  const trimmedLabel = label?.trim() ?? "";
  if (trimmedLabel) {
    return `${templateName} ${ordinal} (${trimmedLabel})`;
  }
  return `${templateName} ${ordinal}`;
}

export function formatImageOcclusionFallbackName(
  templateName: string,
  generationKey: string,
): string {
  return `${templateName} (${generationKey})`;
}

export function listImageOcclusionCards(
  noteType: NoteType,
  note: Pick<Note, "fields">,
): readonly CardSpec[] {
  const primaryTemplate = getPrimaryImageOcclusionTemplate(noteType);
  const ioField = getPrimaryImageOcclusionField(noteType);
  if (!primaryTemplate || !ioField) {
    return [];
  }

  const rawValue = note.fields[ioField.name] ?? "";
  if (!rawValue.trim()) {
    return [];
  }

  const parsed = parseImageOcclusionPayload(rawValue);
  if (!parsed.ok || parsed.value.shapes.length === 0) {
    return [];
  }

  const groups = getImageOcclusionGroups(parsed.value);
  return groups.map((group, index) => ({
    generationKey: group.groupId,
    templateId: primaryTemplate.id,
    templateName: formatImageOcclusionCardDisplayName(primaryTemplate.name, index + 1, group.label),
    ordinal: index,
    deckOverrideId: primaryTemplate.deckOverrideId,
  }));
}

export function quantizeImageOcclusionSvgCoord(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Number.isFinite(rounded) ? rounded : 0;
}

function roundCoord(value: number): string {
  return String(quantizeImageOcclusionSvgCoord(value));
}

function getShapeCenterInNaturalCoords(
  shape: ImageOcclusionShape,
  naturalWidth: number,
  naturalHeight: number,
): { readonly cx: number; readonly cy: number } {
  if (shape.kind === "rect") {
    return {
      cx: (shape.x + shape.width / 2) * naturalWidth,
      cy: (shape.y + shape.height / 2) * naturalHeight,
    };
  }
  if (shape.kind === "ellipse") {
    return {
      cx: shape.cx * naturalWidth,
      cy: shape.cy * naturalHeight,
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
  return {
    cx: ((minX + maxX) / 2) * naturalWidth,
    cy: ((minY + maxY) / 2) * naturalHeight,
  };
}

function isMaskVisibleOnFace(
  role: "target" | "sibling",
  side: "front" | "back",
  revealMode: ImageOcclusionPayload["revealMode"],
): boolean {
  if (role === "target") {
    return side === "front";
  }
  // Sibling shapes are masked on both Front and Back in hide-all-guess-one (so they don't spoil
  // sibling cards until the learner peeks with Toggle Masks), and unmasked in hide-one-guess-one.
  return revealMode === "hide-all-guess-one";
}

function renderShapeSvgElement(
  shape: ImageOcclusionShape,
  naturalWidth: number,
  naturalHeight: number,
  activeGroupId: string,
  side: "front" | "back",
  revealMode: ImageOcclusionPayload["revealMode"],
): string {
  const role: "target" | "sibling" = shape.groupId === activeGroupId ? "target" : "sibling";
  const visible = isMaskVisibleOnFace(role, side, revealMode);
  const commonAttrs = [
    `class="openstudy-io-mask openstudy-io-mask-${role}"`,
    `data-io-shape-id="${escapeHtmlAttribute(shape.id)}"`,
    `data-io-group-id="${escapeHtmlAttribute(shape.groupId)}"`,
    `data-io-role="${role}"`,
    `data-io-visible="${visible ? "true" : "false"}"`,
  ];

  if (shape.rotation && shape.rotation !== 0) {
    const center = getShapeCenterInNaturalCoords(shape, naturalWidth, naturalHeight);
    commonAttrs.push(
      `transform="rotate(${roundCoord(shape.rotation)} ${roundCoord(center.cx)} ${roundCoord(center.cy)})"`,
    );
  }

  const attrsStr = commonAttrs.join(" ");

  if (shape.kind === "rect") {
    const x = roundCoord(shape.x * naturalWidth);
    const y = roundCoord(shape.y * naturalHeight);
    const w = roundCoord(shape.width * naturalWidth);
    const h = roundCoord(shape.height * naturalHeight);
    return `<rect ${attrsStr} x="${x}" y="${y}" width="${w}" height="${h}" rx="3" ry="3" />`;
  }

  if (shape.kind === "ellipse") {
    const cx = roundCoord(shape.cx * naturalWidth);
    const cy = roundCoord(shape.cy * naturalHeight);
    const rx = roundCoord(shape.rx * naturalWidth);
    const ry = roundCoord(shape.ry * naturalHeight);
    return `<ellipse ${attrsStr} cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" />`;
  }

  const pointsAttr = shape.points
    .map((pt) => `${roundCoord(pt.x * naturalWidth)},${roundCoord(pt.y * naturalHeight)}`)
    .join(" ");
  return `<polygon ${attrsStr} points="${pointsAttr}" />`;
}

export function renderImageOcclusionFieldHtml(
  rawFieldJson: string,
  activeGroupId: string,
  side: "front" | "back",
): string {
  const parsed = parseImageOcclusionPayload(rawFieldJson);
  if (!parsed.ok) {
    return '<div class="openstudy-io-empty">Image Occlusion payload is incomplete or invalid.</div>';
  }

  const payload = parsed.value;
  const mediaUri = formatMediaAssetUri(payload.imageAssetId);
  const w = Math.max(1, Math.round(payload.naturalWidth));
  const h = Math.max(1, Math.round(payload.naturalHeight));

  const svgShapes = payload.shapes
    .map((shape) => renderShapeSvgElement(shape, w, h, activeGroupId, side, payload.revealMode))
    .join("");

  const toggleHiddenAttr = side === "front" ? " hidden" : "";

  return [
    `<div class="openstudy-io-stage" data-openstudy-io-stage data-openstudy-io-asset-id="${escapeHtmlAttribute(payload.imageAssetId)}" data-openstudy-io-side="${side}" data-openstudy-io-reveal-mode="${escapeHtmlAttribute(payload.revealMode)}" data-openstudy-io-active-group="${escapeHtmlAttribute(activeGroupId)}" data-openstudy-io-masks-toggled="false" data-openstudy-io-zoom="1">`,
    '<div class="openstudy-io-controls" data-openstudy-io-controls>',
    '<div class="openstudy-io-zoom-group">',
    '<button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-out aria-label="Zoom out">&minus;</button>',
    '<span class="openstudy-io-zoom-label" data-openstudy-io-zoom-label>100%</span>',
    '<button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-in aria-label="Zoom in">+</button>',
    '<button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-reset aria-label="Reset zoom">Reset</button>',
    "</div>",
    `<button type="button" class="openstudy-io-btn openstudy-io-toggle-btn" data-openstudy-io-toggle-masks aria-pressed="false"${toggleHiddenAttr}>Toggle Masks <kbd>G</kbd></button>`,
    "</div>",
    `<div class="openstudy-io-viewport" data-openstudy-io-viewport>`,
    `<div class="openstudy-io-canvas" data-openstudy-io-canvas style="aspect-ratio:${w} / ${h};">`,
    `<img class="openstudy-io-image" data-openstudy-io-image src="${escapeHtmlAttribute(mediaUri)}" width="${w}" height="${h}" alt="${escapeHtmlText("Image Occlusion diagram")}" draggable="false" />`,
    `<svg class="openstudy-io-overlay" data-openstudy-io-overlay viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${svgShapes}</svg>`,
    "</div>",
    "</div>",
    "</div>",
  ].join("");
}
