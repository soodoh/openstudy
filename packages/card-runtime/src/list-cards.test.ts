import { describe, expect, test } from "bun:test";
import {
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
  type StandardBuiltInNoteTypeKind,
} from "@openstudy/domain";
import { listCards } from "./runtime";

function buildStandardNoteType(
  kind: StandardBuiltInNoteTypeKind,
  overrides?: Partial<NoteType>,
): NoteType {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find((item) => item.builtInKind === kind);
  if (!spec) {
    throw new Error(`Missing built-in spec for ${kind}`);
  }
  const noteTypeId = `nt_${kind}`;
  return {
    id: noteTypeId,
    collectionId: "col_1",
    name: spec.name,
    kind: "standard",
    builtInKind: spec.builtInKind,
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `${noteTypeId}_f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
      id: `${noteTypeId}_tpl_${ordinal}`,
      noteTypeId,
      name: tpl.name,
      ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("listCards — Standard Note Types & Anki-compatible front-emptiness rules", () => {
  test("Basic: generates 1 card iff Front has non-empty content (including media-only)", async () => {
    const basic = buildStandardNoteType("basic");

    const active = await listCards(basic, { fields: { Front: "Hola", Back: "Hello" } });
    expect(active).toEqual([
      {
        generationKey: "nt_basic_tpl_0",
        templateId: "nt_basic_tpl_0",
        templateName: "Card 1",
        ordinal: 0,
        deckOverrideId: null,
      },
    ]);

    expect(await listCards(basic, { fields: { Front: "", Back: "Hello" } })).toEqual([]);
    expect(
      await listCards(basic, { fields: { Front: "  <p><br>&nbsp;</p> ", Back: "Hello" } }),
    ).toEqual([]);

    const mediaOnly = await listCards(basic, {
      fields: { Front: '<img src="openstudy-media://img-1">', Back: "Diagram" },
    });
    expect(mediaOnly).toHaveLength(1);
    expect(mediaOnly[0]?.generationKey).toBe("nt_basic_tpl_0");
  });

  test("Basic (and reversed card): generates Card 1 for Front and Card 2 for Back independently", async () => {
    const reversed = buildStandardNoteType("basic_reversed");

    const both = await listCards(reversed, { fields: { Front: "犬", Back: "dog" } });
    expect(both.map((spec) => spec.generationKey)).toEqual([
      "nt_basic_reversed_tpl_0",
      "nt_basic_reversed_tpl_1",
    ]);

    const frontOnly = await listCards(reversed, { fields: { Front: "犬", Back: "" } });
    expect(frontOnly.map((spec) => spec.generationKey)).toEqual(["nt_basic_reversed_tpl_0"]);

    const backOnly = await listCards(reversed, { fields: { Front: "", Back: "dog" } });
    expect(backOnly.map((spec) => spec.generationKey)).toEqual(["nt_basic_reversed_tpl_1"]);

    expect(await listCards(reversed, { fields: { Front: "", Back: "" } })).toEqual([]);
  });

  test("Basic (optional reversed card): Card 2 requires both Add Reverse and Back to be non-empty", async () => {
    const optRev = buildStandardNoteType("basic_optional_reversed");

    const withoutFlag = await listCards(optRev, {
      fields: { Front: "猫", Back: "cat", "Add Reverse": "" },
    });
    expect(withoutFlag.map((spec) => spec.templateName)).toEqual(["Card 1"]);

    const flagWithoutBack = await listCards(optRev, {
      fields: { Front: "猫", Back: "", "Add Reverse": "y" },
    });
    expect(flagWithoutBack.map((spec) => spec.templateName)).toEqual(["Card 1"]);

    const withBoth = await listCards(optRev, {
      fields: { Front: "猫", Back: "cat", "Add Reverse": "y" },
    });
    expect(withBoth.map((spec) => spec.templateName)).toEqual(["Card 1", "Card 2"]);
  });

  test("Basic (type in the answer): generates 1 card when Front or Back is non-empty, 0 when both empty", async () => {
    const typeIn = buildStandardNoteType("basic_type_in");

    const active = await listCards(typeIn, {
      fields: { Front: "Capital of France", Back: "Paris" },
    });
    expect(active).toHaveLength(1);
    expect(active[0]?.generationKey).toBe("nt_basic_type_in_tpl_0");

    expect(await listCards(typeIn, { fields: { Front: "", Back: "" } })).toEqual([]);
  });

  test("negation-only fronts, static-only fronts, and special-field-only fronts never generate blank cards", async () => {
    const custom = buildStandardNoteType("basic", {
      cardTemplates: [
        {
          id: "tpl_negation_only",
          noteTypeId: "nt_basic",
          name: "Negation",
          ordinal: 0,
          frontTemplate: "{{^Front}}Fallback prompt{{/Front}}",
          backTemplate: "{{Back}}",
          deckOverrideId: null,
        },
        {
          id: "tpl_static_plus_negation",
          noteTypeId: "nt_basic",
          name: "StaticNeg",
          ordinal: 1,
          frontTemplate: "Static {{^Front}}Fallback{{/Front}}",
          backTemplate: "{{Back}}",
          deckOverrideId: null,
        },
        {
          id: "tpl_special_only",
          noteTypeId: "nt_basic",
          name: "SpecialOnly",
          ordinal: 2,
          frontTemplate: "{{Deck}} {{Subdeck}} {{Tags}} {{Type}} {{Card}} {{CardFlag}}",
          backTemplate: "{{Back}}",
          deckOverrideId: null,
        },
        {
          id: "tpl_negation_guarding_field",
          noteTypeId: "nt_basic",
          name: "NegGuardField",
          ordinal: 3,
          frontTemplate: "{{^Back}}{{Front}}{{/Back}}",
          backTemplate: "{{Front}}",
          deckOverrideId: "deck_override_1",
        },
      ],
    });

    // Front empty, Back empty -> 0 cards (none of the 4 should fire)
    expect(await listCards(custom, { fields: { Front: "", Back: "" } })).toEqual([]);

    // Front non-empty, Back non-empty -> still 0 cards!
    expect(await listCards(custom, { fields: { Front: "Hello", Back: "World" } })).toEqual([]);

    // Front non-empty, Back empty -> ONLY tpl_negation_guarding_field fires because {{Front}} is evaluated inside active branch
    const guarded = await listCards(custom, { fields: { Front: "Hello", Back: "" } });
    expect(guarded).toEqual([
      {
        generationKey: "tpl_negation_guarding_field",
        templateId: "tpl_negation_guarding_field",
        templateName: "NegGuardField",
        ordinal: 3,
        deckOverrideId: "deck_override_1",
      },
    ]);
  });

  test("preserves deterministic ordinal ordering even if templates array is unsorted", async () => {
    const reversed = buildStandardNoteType("basic_reversed");
    const [first, second] = reversed.cardTemplates;
    if (!first || !second) {
      throw new Error("Expected 2 templates on basic_reversed");
    }
    const swapped: NoteType = {
      ...reversed,
      cardTemplates: [second, first],
    };

    const specs = await listCards(swapped, { fields: { Front: "A", Back: "B" } });
    expect(specs.map((spec) => spec.ordinal)).toEqual([0, 1]);
    expect(specs.map((spec) => spec.templateName)).toEqual(["Card 1", "Card 2"]);
  });
});
