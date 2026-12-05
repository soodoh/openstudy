import { describe, expect, test } from "bun:test";
import { diagnoseCardTemplate } from "./index";

describe("@openstudy/card-runtime template diagnostics", () => {
  const standardFields = [
    { name: "Front", kind: "rich_text" as const },
    { name: "Back", kind: "rich_text" as const },
    { name: "Extra", kind: "plain_text" as const },
  ];

  test("returns zero diagnostics for a clean Standard template with special fields and filters", () => {
    const diagnostics = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-1",
        name: "Card 1",
        frontTemplate:
          "{{#Front}}<div>{{Front}}</div>{{/Front}}<div>{{Deck}} · {{Tags}} · {{hint:Extra}}</div>",
        backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}{{^Extra}}No extra{{/Extra}}",
      },
      sampleFields: { Front: "Hello", Back: "World", Extra: "" },
    });

    expect(diagnostics).toEqual([]);
  });

  test("reports unknown field references on Front and Back (including inside sections and filters)", () => {
    const diagnostics = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-1",
        name: "Card 1",
        frontTemplate: "{{Front}} {{MissingFront}} {{#GhostSection}}x{{/GhostSection}}",
        backTemplate: "{{FrontSide}}<hr id=answer>{{type:MissingBack}}",
      },
      sampleFields: { Front: "Hi", Back: "There" },
    });

    const unknown = diagnostics.filter((d) => d.code === "unknown_field");
    expect(unknown.map((d) => ({ side: d.side, fieldName: d.fieldName }))).toEqual([
      { side: "front", fieldName: "MissingFront" },
      { side: "front", fieldName: "GhostSection" },
      { side: "back", fieldName: "MissingBack" },
    ]);
  });

  test("reports unclosed, unmatched, and mismatched Mustache sections and unclosed tags", () => {
    const diagnostics = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-1",
        name: "Card 1",
        frontTemplate: "{{/Orphan}} {{#Front}}Hello {{Unclosed",
        backTemplate: "{{FrontSide}}{{#Extra}}Note{{/Wrong}}",
      },
    });

    expect(
      diagnostics.some((d) => d.code === "unmatched_closing_section" && d.side === "front"),
    ).toBe(true);
    expect(diagnostics.some((d) => d.code === "unclosed_section" && d.side === "front")).toBe(true);
    expect(diagnostics.some((d) => d.code === "unclosed_tag" && d.side === "front")).toBe(true);
    expect(
      diagnostics.some((d) => d.code === "mismatched_closing_section" && d.side === "back"),
    ).toBe(true);
    expect(diagnostics.some((d) => d.code === "unclosed_section" && d.side === "back")).toBe(true);
  });

  test("warns on empty fronts, negation-only fronts, and FrontSide on Front", () => {
    const emptyFront = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-empty",
        name: "Empty",
        frontTemplate: "   ",
        backTemplate: "{{Back}}",
      },
    });
    expect(emptyFront.some((d) => d.code === "empty_front" && d.side === "front")).toBe(true);

    const negationOnly = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-neg",
        name: "Negation",
        frontTemplate: "{{^Front}}Static fallback{{/Front}} {{FrontSide}}",
        backTemplate: "{{Back}}",
      },
    });
    expect(negationOnly.some((d) => d.code === "empty_front")).toBe(true);
    expect(negationOnly.some((d) => d.code === "front_side_on_front")).toBe(true);

    const sampleEmpty = diagnoseCardTemplate({
      noteTypeKind: "standard",
      fields: standardFields,
      template: {
        id: "tpl-opt",
        name: "Optional Reverse",
        frontTemplate: "{{#Extra}}{{Back}}{{/Extra}}",
        backTemplate: "{{FrontSide}}<hr id=answer>{{Front}}",
      },
      sampleFields: { Front: "Q", Back: "A", Extra: "" },
    });
    expect(sampleEmpty.some((d) => d.code === "empty_front")).toBe(true);
  });

  test("validates Cloze ordinal sections ({{#c1}}) and warns when Cloze front lacks a cloze filter", () => {
    const clozeFields = [
      { name: "Text", kind: "cloze_text" as const },
      { name: "Back Extra", kind: "rich_text" as const },
    ];

    const validCloze = diagnoseCardTemplate({
      noteTypeKind: "cloze",
      fields: clozeFields,
      template: {
        id: "tpl-cloze",
        name: "Cloze",
        frontTemplate: "{{cloze:Text}}{{#c1}}<p>Hint 1</p>{{/c1}}",
        backTemplate: "{{cloze:Text}}<br>{{Back Extra}}",
      },
      sampleFields: { Text: "Water is {{c1::H2O}}", "Back Extra": "Chemistry" },
    });
    expect(validCloze).toEqual([]);

    const missingFilter = diagnoseCardTemplate({
      noteTypeKind: "cloze",
      fields: clozeFields,
      template: {
        id: "tpl-cloze",
        name: "Cloze",
        frontTemplate: "{{Text}}",
        backTemplate: "{{Text}}<br>{{Back Extra}}",
      },
    });
    expect(missingFilter.some((d) => d.code === "missing_cloze_filter")).toBe(true);
  });
});
