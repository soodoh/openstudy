import { describe, expect, test } from "bun:test";
import {
  BUILTIN_NOTE_TYPES,
  DEFAULT_IMAGE_OCCLUSION_CARD_CSS,
  DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE,
  getImageOcclusionGroups,
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type ImageOcclusionPayload,
  parseImageOcclusionPayload,
  serializeImageOcclusionPayload,
  validateImageOcclusionPayload,
  validateNoteTypeInput,
} from "./index";

describe("@openstudy/domain Image Occlusion payload & built-in Note Type", () => {
  test("validates structured payload with rect, ellipse, polygon, rotation, and label", () => {
    const payload: ImageOcclusionPayload = {
      imageAssetId: "media-heart-diagram-01",
      naturalWidth: 1200,
      naturalHeight: 800,
      revealMode: "hide-all-guess-one",
      shapes: [
        {
          id: "shape-1",
          groupId: "group-aorta",
          kind: "rect",
          x: 0.1,
          y: 0.2,
          width: 0.25,
          height: 0.15,
          rotation: 12.5,
          label: "Aorta",
        },
        {
          id: "shape-2",
          groupId: "group-aorta",
          kind: "ellipse",
          cx: 0.5,
          cy: 0.5,
          rx: 0.12,
          ry: 0.08,
          rotation: -15,
        },
        {
          id: "shape-3",
          groupId: "group-ventricle",
          kind: "polygon",
          points: [
            { x: 0.65, y: 0.6 },
            { x: 0.85, y: 0.65 },
            { x: 0.75, y: 0.9 },
          ],
          label: "Left Ventricle",
        },
      ],
    };

    const result = validateImageOcclusionPayload(payload);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toEqual(payload);
    const json = serializeImageOcclusionPayload(result.value);
    const parsed = parseImageOcclusionPayload(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toEqual(payload);
    }

    const groups = getImageOcclusionGroups(result.value);
    expect(
      groups.map((g) => ({ groupId: g.groupId, count: g.shapes.length, label: g.label })),
    ).toEqual([
      { groupId: "group-aorta", count: 2, label: "Aorta" },
      { groupId: "group-ventricle", count: 1, label: "Left Ventricle" },
    ]);
  });

  test("defaults revealMode to hide-all-guess-one and supports hide-one-guess-one", () => {
    expect(DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE).toBe("hide-all-guess-one");

    const defaulted = validateImageOcclusionPayload({
      imageAssetId: "asset-1",
      naturalWidth: 640,
      naturalHeight: 480,
      shapes: [],
    });
    expect(defaulted.ok).toBe(true);
    if (defaulted.ok) {
      expect(defaulted.value.revealMode).toBe("hide-all-guess-one");
    }

    const hideOne = validateImageOcclusionPayload({
      imageAssetId: "asset-1",
      naturalWidth: 640,
      naturalHeight: 480,
      revealMode: "hide-one-guess-one",
      shapes: [],
    });
    expect(hideOne.ok).toBe(true);
    if (hideOne.ok) {
      expect(hideOne.value.revealMode).toBe("hide-one-guess-one");
    }

    const invalidMode = validateImageOcclusionPayload({
      imageAssetId: "asset-1",
      naturalWidth: 640,
      naturalHeight: 480,
      revealMode: "hide-some",
      shapes: [],
    });
    expect(invalidMode.ok).toBe(false);
  });

  test("rejects missing/invalid imageAssetId, natural dimensions, and malformed JSON", () => {
    expect(parseImageOcclusionPayload("{not-json")).toMatchObject({ ok: false });
    expect(parseImageOcclusionPayload("")).toMatchObject({ ok: false });

    expect(
      validateImageOcclusionPayload({
        imageAssetId: "",
        naturalWidth: 100,
        naturalHeight: 100,
        shapes: [],
      }).ok,
    ).toBe(false);

    expect(
      validateImageOcclusionPayload({
        imageAssetId: "../escape",
        naturalWidth: 100,
        naturalHeight: 100,
        shapes: [],
      }).ok,
    ).toBe(false);

    expect(
      validateImageOcclusionPayload({
        imageAssetId: "asset-1",
        naturalWidth: 0,
        naturalHeight: 100,
        shapes: [],
      }).ok,
    ).toBe(false);

    expect(
      validateImageOcclusionPayload({
        imageAssetId: "asset-1",
        naturalWidth: 100,
        naturalHeight: -50,
        shapes: [],
      }).ok,
    ).toBe(false);
  });

  test("rejects unknown shape kinds, missing groupId, duplicate shape IDs, and out-of-range 0..1 coordinates", () => {
    const base = {
      imageAssetId: "asset-1",
      naturalWidth: 800,
      naturalHeight: 600,
      revealMode: "hide-all-guess-one" as const,
    };

    // Unknown shape kind
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [{ id: "s1", groupId: "g1", kind: "circle", cx: 0.5, cy: 0.5, r: 0.1 }],
      }).ok,
    ).toBe(false);

    // Missing groupId
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [{ id: "s1", groupId: "", kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
      }).ok,
    ).toBe(false);

    // Duplicate shape id
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          { id: "dup", groupId: "g1", kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
          { id: "dup", groupId: "g2", kind: "rect", x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
        ],
      }).ok,
    ).toBe(false);

    // Rect coordinates outside 0..1 (negative x, x + width > 1, zero height)
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          { id: "s1", groupId: "g1", kind: "rect", x: -0.05, y: 0.1, width: 0.2, height: 0.2 },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          { id: "s1", groupId: "g1", kind: "rect", x: 0.85, y: 0.1, width: 0.25, height: 0.2 },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [{ id: "s1", groupId: "g1", kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0 }],
      }).ok,
    ).toBe(false);

    // Ellipse overflowing 0..1 bounds or invalid radii
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [{ id: "s1", groupId: "g1", kind: "ellipse", cx: 0.95, cy: 0.5, rx: 0.1, ry: 0.1 }],
      }).ok,
    ).toBe(false);
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [{ id: "s1", groupId: "g1", kind: "ellipse", cx: 0.5, cy: 0.5, rx: 0, ry: 0.1 }],
      }).ok,
    ).toBe(false);

    // Polygon with < 3 points or point outside 0..1
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          {
            id: "s1",
            groupId: "g1",
            kind: "polygon",
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.5, y: 0.5 },
            ],
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          {
            id: "s1",
            groupId: "g1",
            kind: "polygon",
            points: [
              { x: 0.1, y: 0.1 },
              { x: 1.05, y: 0.2 },
              { x: 0.2, y: 0.5 },
            ],
          },
        ],
      }).ok,
    ).toBe(false);

    // Non-finite rotation
    expect(
      validateImageOcclusionPayload({
        ...base,
        shapes: [
          {
            id: "s1",
            groupId: "g1",
            kind: "rect",
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
            rotation: Number.NaN,
          },
        ],
      }).ok,
    ).toBe(false);
  });

  test("defines the canonical Image Occlusion built-in Note Type and includes it in BUILTIN_NOTE_TYPES", () => {
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.name).toBe("Image Occlusion");
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.kind).toBe("image_occlusion");
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.builtInKind).toBe("image_occlusion");
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.css).toBe(DEFAULT_IMAGE_OCCLUSION_CARD_CSS);
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.fields).toEqual([
      { name: "Occlusion", kind: "image_occlusion", sticky: false, rtl: false },
      { name: "Header", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back Extra", kind: "rich_text", sticky: false, rtl: false },
      { name: "Comments", kind: "rich_text", sticky: false, rtl: false },
    ]);
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates).toHaveLength(1);
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates[0]?.frontTemplate).toContain(
      "{{Occlusion}}",
    );
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates[0]?.backTemplate).toContain(
      "{{Occlusion}}",
    );
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates[0]?.backTemplate).toContain(
      "{{Back Extra}}",
    );
    expect(IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates[0]?.backTemplate).toContain(
      "{{Comments}}",
    );

    const validated = validateNoteTypeInput({
      name: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.name,
      kind: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.kind,
      builtInKind: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.builtInKind,
      css: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.css,
      fields: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.fields.map((field, index) => ({
        id: `fld-${index}`,
        ordinal: index,
        ...field,
      })),
      cardTemplates: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, index) => ({
        id: `tpl-${index}`,
        ordinal: index,
        deckOverrideId: null,
        ...tpl,
      })),
    });
    expect(validated.ok).toBe(true);

    expect(BUILTIN_NOTE_TYPES.map((nt) => nt.builtInKind)).toContain("image_occlusion");
  });
});
