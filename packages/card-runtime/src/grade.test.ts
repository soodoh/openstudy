import { describe, expect, test } from "bun:test";
import { type NoteType, STANDARD_BUILTIN_NOTE_TYPES } from "@openstudy/domain";
import { grade, prepare } from "./runtime";

function buildTypeInNoteType(frontFilter = "type:Back", backFilter = "type:Back"): NoteType {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find((item) => item.builtInKind === "basic_type_in");
  if (!spec) {
    throw new Error("Missing basic_type_in spec");
  }
  return {
    id: "nt_type",
    collectionId: "col_1",
    name: spec.name,
    kind: "standard",
    builtInKind: "basic_type_in",
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: [
      {
        id: "tpl_type",
        noteTypeId: "nt_type",
        name: "Card 1",
        ordinal: 0,
        frontTemplate: `{{Front}}\n\n{{${frontFilter}}}`,
        backTemplate: `{{Front}}\n\n<hr id=answer>\n\n{{${backFilter}}}`,
        deckOverrideId: null,
      },
    ],
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("grade — deterministic Type-in character-level diffing", () => {
  test("grades exact match as passed with .typeGood and injects diff into backHtml", async () => {
    const prepared = await prepare({
      noteType: buildTypeInNoteType(),
      note: { fields: { Front: "Capital of France", Back: "Paris" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "Geography" },
      seed: "seed-paris",
    });

    const result = await grade(prepared, { submittedAnswer: "  Paris  " });

    expect(result.seed).toBe("seed-paris");
    expect(result.submittedAnswer).toBe("Paris");
    expect(result.gradingResult.passed).toBe(true);
    expect(result.gradingResult.expected).toBe("Paris");
    expect(result.gradingResult.submitted).toBe("Paris");
    expect(result.gradingResult.segments).toEqual([{ kind: "good", text: "Paris" }]);
    expect(result.diffHtml).toContain('<span class="typeGood">Paris</span>');
    expect(result.diffHtml).not.toContain("typeBad");
    expect(result.diffHtml).not.toContain("typeMissed");
    expect(result.backHtml).toContain("<hr id=answer>");
    expect(result.backHtml).toContain('<span class="typeGood">Paris</span>');
  });

  test("grades substitution, deletion, and insertion with .typeGood/.typeBad/.typeMissed segments", async () => {
    const preparedCat = await prepare({
      noteType: buildTypeInNoteType(),
      note: { fields: { Front: "Feline", Back: "cat" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "Default" },
    });

    const subResult = await grade(preparedCat, { submittedAnswer: "cut" });
    expect(subResult.gradingResult.passed).toBe(false);
    expect(subResult.gradingResult.segments).toEqual([
      { kind: "good", text: "c" },
      { kind: "bad", text: "u" },
      { kind: "missed", text: "a" },
      { kind: "good", text: "t" },
    ]);
    expect(subResult.diffHtml).toContain('class="typeGood"');
    expect(subResult.diffHtml).toContain('class="typeBad"');
    expect(subResult.diffHtml).toContain('class="typeMissed"');
    expect(subResult.diffHtml).toContain('id="typearrow"');

    const preparedHello = await prepare({
      noteType: buildTypeInNoteType(),
      note: { fields: { Front: "Greeting", Back: "hello" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "Default" },
    });

    const missingResult = await grade(preparedHello, { submittedAnswer: "helo" });
    expect(missingResult.gradingResult.passed).toBe(false);
    expect(
      missingResult.gradingResult.segments?.some((s) => s.kind === "missed" && s.text === "l"),
    ).toBe(true);

    const extraResult = await grade(preparedHello, { submittedAnswer: "helloo" });
    expect(extraResult.gradingResult.passed).toBe(false);
    expect(
      extraResult.gradingResult.segments?.some((s) => s.kind === "bad" && s.text === "o"),
    ).toBe(true);
  });

  test("supports nc: (diacritic-folding) and ci: (case-insensitive) modifiers independently and together", async () => {
    // Default strict rejects missing accent and wrong case
    const strictPrepared = await prepare({
      noteType: buildTypeInNoteType("type:Back", "type:Back"),
      note: { fields: { Front: "Coffee", Back: "Café" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "French" },
    });
    expect((await grade(strictPrepared, { submittedAnswer: "Cafe" })).gradingResult.passed).toBe(
      false,
    );
    expect((await grade(strictPrepared, { submittedAnswer: "café" })).gradingResult.passed).toBe(
      false,
    );
    // NFC vs NFD canonical equivalence still passes in strict mode
    expect(
      (await grade(strictPrepared, { submittedAnswer: "Cafe\u0301" })).gradingResult.passed,
    ).toBe(true);

    // nc: folds diacritics but remains case-sensitive
    const ncPrepared = await prepare({
      noteType: buildTypeInNoteType("type:nc:Back", "type:nc:Back"),
      note: { fields: { Front: "Coffee", Back: "Café" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "French" },
    });
    expect((await grade(ncPrepared, { submittedAnswer: "Cafe" })).gradingResult.passed).toBe(true);
    expect((await grade(ncPrepared, { submittedAnswer: "cafe" })).gradingResult.passed).toBe(false);

    // ci: ignores case but remains accent-sensitive
    const ciPrepared = await prepare({
      noteType: buildTypeInNoteType("type:ci:Back", "type:ci:Back"),
      note: { fields: { Front: "Coffee", Back: "Café" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "French" },
    });
    expect((await grade(ciPrepared, { submittedAnswer: "café" })).gradingResult.passed).toBe(true);
    expect((await grade(ciPrepared, { submittedAnswer: "cafe" })).gradingResult.passed).toBe(false);

    // nc: + ci: ignores both diacritics and case
    const bothPrepared = await prepare({
      noteType: buildTypeInNoteType("type:nc:ci:Back", "type:nc:ci:Back"),
      note: { fields: { Front: "Summary", Back: "Naïve Résumé" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "French" },
    });
    const bothResult = await grade(bothPrepared, { submittedAnswer: "naive resume" });
    expect(bothResult.gradingResult.passed).toBe(true);
    expect(bothResult.gradingResult.details).toEqual({
      ignoreCase: true,
      ignoreCombining: true,
    });
  });

  test("handles empty submission and HTML-escapes special characters in diffHtml", async () => {
    const prepared = await prepare({
      noteType: buildTypeInNoteType(),
      note: { fields: { Front: "Comparison", Back: "a < b & c" }, tags: [] },
      generationKey: "tpl_type",
      deckContext: { deckPath: "CS" },
    });

    const emptyRes = await grade(prepared, { submittedAnswer: "" });
    expect(emptyRes.gradingResult.passed).toBe(false);
    expect(emptyRes.gradingResult.segments).toEqual([{ kind: "missed", text: "a < b & c" }]);
    expect(emptyRes.diffHtml).toContain("a &lt; b &amp; c");
    expect(emptyRes.diffHtml).not.toContain("< b");

    const xssRes = await grade(prepared, { submittedAnswer: "<img src=x onerror=alert(1)>" });
    expect(xssRes.gradingResult.passed).toBe(false);
    expect(xssRes.diffHtml).not.toContain("<img");
    expect(xssRes.diffHtml).toContain("&lt;");
    expect(xssRes.diffHtml).toContain("&gt;");
  });
});
