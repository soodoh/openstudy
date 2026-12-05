import { describe, expect, test } from "bun:test";
import {
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type ImageOcclusionPayload,
  type NoteType,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import {
  cardRuntime,
  extractMediaAssetIds,
  extractMediaAssetIdsFromNote,
  listCardsSync,
  resolveCardTemplateName,
} from "./index";

function createImageOcclusionNoteType(): NoteType {
  return {
    id: "nt-io",
    collectionId: "col-1",
    name: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.name,
    kind: "image_occlusion",
    builtInKind: "image_occlusion",
    css: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.css,
    fields: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
      id: `fld-io-${ordinal}`,
      ordinal,
      ...field,
    })),
    cardTemplates: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
      id: `tpl-io-${ordinal}`,
      noteTypeId: "nt-io",
      ordinal,
      deckOverrideId: null,
      ...tpl,
    })),
    createdAt: 1,
    updatedAt: 1,
  };
}

function makePayload(overrides?: Partial<ImageOcclusionPayload>): ImageOcclusionPayload {
  return {
    imageAssetId: "asset-anatomy-01",
    naturalWidth: 1000,
    naturalHeight: 500,
    revealMode: "hide-all-guess-one",
    shapes: [
      {
        id: "s-1",
        groupId: "grp-a",
        kind: "rect",
        x: 0.1,
        y: 0.2,
        width: 0.2,
        height: 0.2,
        rotation: 15,
        label: "Aorta",
      },
      {
        id: "s-2",
        groupId: "grp-a",
        kind: "ellipse",
        cx: 0.5,
        cy: 0.5,
        rx: 0.1,
        ry: 0.15,
      },
      {
        id: "s-3",
        groupId: "grp-b",
        kind: "polygon",
        points: [
          { x: 0.7, y: 0.1 },
          { x: 0.9, y: 0.2 },
          { x: 0.8, y: 0.4 },
        ],
        label: "Vena Cava",
      },
    ],
    ...overrides,
  };
}

describe("@openstudy/card-runtime Image Occlusion engine", () => {
  test("listCards emits one CardSpec per distinct groupId and zero for empty/invalid payloads", async () => {
    const nt = createImageOcclusionNoteType();
    const payload = makePayload();

    const specs = await cardRuntime.listCards(nt, {
      fields: {
        Occlusion: serializeImageOcclusionPayload(payload),
        Header: "Heart Chambers",
      },
    });

    // Two shapes share grp-a, one shape has grp-b -> exactly 2 generated Cards
    expect(specs).toHaveLength(2);
    expect(specs[0]?.generationKey).toBe("grp-a");
    expect(specs[0]?.templateName).toBe("Image Occlusion 1 (Aorta)");
    expect(specs[1]?.generationKey).toBe("grp-b");
    expect(specs[1]?.templateName).toBe("Image Occlusion 2 (Vena Cava)");

    const [s0, s1, s2] = payload.shapes;
    if (!s0 || !s1 || !s2) throw new Error("Expected 3 shapes");
    // Ungrouping s-2 into its own group creates a 3rd Card while preserving grp-a and grp-b
    const ungrouped = makePayload({
      shapes: [s0, { ...s1, groupId: "grp-c" }, s2],
    });
    const ungroupedSpecs = listCardsSync(nt, {
      fields: { Occlusion: serializeImageOcclusionPayload(ungrouped) },
    });
    expect(ungroupedSpecs.map((s) => s.generationKey)).toEqual(["grp-a", "grp-c", "grp-b"]);

    // Replacing base image preserves exact groupIds
    const replaced = makePayload({ imageAssetId: "asset-anatomy-02" });
    const replacedSpecs = listCardsSync(nt, {
      fields: { Occlusion: serializeImageOcclusionPayload(replaced) },
    });
    expect(replacedSpecs.map((s) => s.generationKey)).toEqual(["grp-a", "grp-b"]);

    // Zero shapes or empty/invalid payload produces zero Cards
    expect(
      listCardsSync(nt, {
        fields: { Occlusion: serializeImageOcclusionPayload(makePayload({ shapes: [] })) },
      }),
    ).toHaveLength(0);
    expect(listCardsSync(nt, { fields: { Occlusion: "" } })).toHaveLength(0);
    expect(listCardsSync(nt, { fields: { Occlusion: "{broken" } })).toHaveLength(0);

    expect(resolveCardTemplateName(nt, "grp-a")).toContain("Image Occlusion");
    expect(resolveCardTemplateName(nt, "grp-a")).toContain("grp-a");
  });

  test("prepare renders hide-all-guess-one Front and Back with SVG masks, zero-flicker asset ID, and strict Front/Back separation", async () => {
    const nt = createImageOcclusionNoteType();
    const payload = makePayload({ revealMode: "hide-all-guess-one" });

    const prepared = await cardRuntime.prepare({
      noteType: nt,
      note: {
        fields: {
          Occlusion: serializeImageOcclusionPayload(payload),
          Header: "Identify the highlighted vessel",
          "Back Extra": "Secret aorta explanation",
          Comments: "Remember the arch",
        },
        tags: ["anatomy::heart"],
      },
      generationKey: "grp-a",
      deckContext: { deckPath: "Medicine::Anatomy" },
    });

    expect(prepared.noteTypeKind).toBe("image_occlusion");
    expect(prepared.generationKey).toBe("grp-a");
    expect(prepared.mediaAssetIds).toContain("asset-anatomy-01");
    expect(prepared.front.mediaAssetIds).toContain("asset-anatomy-01");
    expect(prepared.back.mediaAssetIds).toContain("asset-anatomy-01");

    // Front includes Header, base image URI, asset ID, viewBox matching natural dims, and all 3 shapes
    expect(prepared.front.html).toContain("Identify the highlighted vessel");
    expect(prepared.front.html).toContain('src="openstudy-media://asset-anatomy-01"');
    expect(prepared.front.html).toContain('data-openstudy-io-asset-id="asset-anatomy-01"');
    expect(prepared.front.html).toContain('data-openstudy-io-side="front"');
    expect(prepared.front.html).toContain('data-openstudy-io-reveal-mode="hide-all-guess-one"');
    expect(prepared.front.html).toContain('viewBox="0 0 1000 500"');
    expect(prepared.front.html).toContain("<rect");
    expect(prepared.front.html).toContain("rotate(15");
    expect(prepared.front.html).toContain("<ellipse");
    expect(prepared.front.html).toContain("<polygon");
    // In hide-all-guess-one Front: target (s-1, s-2) and sibling (s-3) are both masked
    expect(prepared.front.html).toContain('data-io-shape-id="s-1"');
    expect(prepared.front.html).toContain('data-io-role="target"');
    expect(prepared.front.html).toContain('data-io-role="sibling"');
    expect(prepared.front.html).toContain("data-openstudy-io-zoom-in");
    // Toggle Masks is hidden on Front
    expect(prepared.front.html).toContain("data-openstudy-io-toggle-masks");
    expect(prepared.front.html).toMatch(/data-openstudy-io-toggle-masks[^>]*hidden/);

    // Strict Front/Back separation
    expect(prepared.front.html).not.toContain("Secret aorta explanation");
    expect(prepared.front.html).not.toContain("Remember the arch");

    // Back reveals target shapes (s-1, s-2 -> data-io-visible="false"), keeps sibling (s-3 -> data-io-visible="true")
    expect(prepared.back.html).toContain('data-openstudy-io-asset-id="asset-anatomy-01"');
    expect(prepared.back.html).toContain('data-openstudy-io-side="back"');
    expect(prepared.back.html).toContain("Secret aorta explanation");
    expect(prepared.back.html).toContain("Remember the arch");
    expect(prepared.back.html).toMatch(
      /data-io-shape-id="s-1"[^>]*data-io-role="target"[^>]*data-io-visible="false"/,
    );
    expect(prepared.back.html).toMatch(
      /data-io-shape-id="s-3"[^>]*data-io-role="sibling"[^>]*data-io-visible="true"/,
    );
    // Toggle Masks button is visible on Back (no hidden attribute)
    expect(prepared.back.html).not.toMatch(/data-openstudy-io-toggle-masks[^>]*\bhidden\b/);
  });

  test("prepare renders hide-one-guess-one with sibling shapes unmasked on Front and Back", async () => {
    const nt = createImageOcclusionNoteType();
    const payload = makePayload({ revealMode: "hide-one-guess-one" });

    const prepared = await cardRuntime.prepare({
      noteType: nt,
      note: {
        fields: {
          Occlusion: serializeImageOcclusionPayload(payload),
        },
        tags: [],
      },
      generationKey: "grp-a",
      deckContext: { deckPath: "Default" },
    });

    expect(prepared.front.html).toContain('data-openstudy-io-reveal-mode="hide-one-guess-one"');
    expect(prepared.front.html).toMatch(
      /data-io-shape-id="s-1"[^>]*data-io-role="target"[^>]*data-io-visible="true"/,
    );
    expect(prepared.front.html).toMatch(
      /data-io-shape-id="s-3"[^>]*data-io-role="sibling"[^>]*data-io-visible="false"/,
    );
    expect(prepared.back.html).toMatch(
      /data-io-shape-id="s-1"[^>]*data-io-role="target"[^>]*data-io-visible="false"/,
    );
    expect(prepared.back.html).toMatch(
      /data-io-shape-id="s-3"[^>]*data-io-role="sibling"[^>]*data-io-visible="false"/,
    );
  });

  test("canonical media extractor discovers base imageAssetId alongside Header/Back Extra media", () => {
    const nt = createImageOcclusionNoteType();
    const fields = {
      Occlusion: serializeImageOcclusionPayload(makePayload({ imageAssetId: "io-base-img-99" })),
      Header: '<img src="openstudy-media://header-icon-1" alt="icon">',
      "Back Extra": "[sound:openstudy-media://audio-clip-2]",
    };

    const fromNote = extractMediaAssetIdsFromNote(nt, fields);
    expect(fromNote).toEqual(["io-base-img-99", "header-icon-1", "audio-clip-2"]);

    const unified = extractMediaAssetIds({
      noteType: nt,
      note: { noteType: nt, fields },
    });
    expect(unified).toEqual(["io-base-img-99", "header-icon-1", "audio-clip-2"]);
  });
});
