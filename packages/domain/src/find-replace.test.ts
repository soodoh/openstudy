import { describe, expect, it } from "bun:test";
import { applyFindReplaceToNoteFields, compileFindReplacePattern } from "./find-replace";
import type { NoteFieldDefinition } from "./models";

const SAMPLE_FIELDS: readonly NoteFieldDefinition[] = [
  {
    id: "f-front",
    name: "Front",
    ordinal: 0,
    kind: "rich_text",
    sticky: false,
    rtl: false,
    isSortField: true,
  },
  {
    id: "f-back",
    name: "Back",
    ordinal: 1,
    kind: "rich_text",
    sticky: false,
    rtl: false,
    isSortField: false,
  },
  {
    id: "f-io",
    name: "Image",
    ordinal: 2,
    kind: "image_occlusion",
    sticky: false,
    rtl: false,
    isSortField: false,
  },
];

describe("compileFindReplacePattern & applyFindReplaceToNoteFields", () => {
  it("performs plain-text case-insensitive & case-sensitive replacements treating $1/$& literally", () => {
    const compiled = compileFindReplacePattern({
      find: "cell",
      useRegex: false,
      caseSensitive: false,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const result = applyFindReplaceToNoteFields({
      fields: {
        Front: "Cell membrane and cell wall",
        Back: "Found in plant cells",
        Image: '{"label":"cell"}',
      },
      fieldDefinitions: SAMPLE_FIELDS,
      compiled: compiled.pattern,
      replace: "$1-unit",
      fieldName: null,
    });

    expect(result.changed).toBe(true);
    expect(result.totalMatches).toBe(3);
    expect(result.nextFields.Front).toBe("$1-unit membrane and $1-unit wall");
    expect(result.nextFields.Back).toBe("Found in plant $1-units");
    // Image Occlusion fields are never corrupted in All Fields mode
    expect(result.nextFields.Image).toBe('{"label":"cell"}');
    expect(result.fieldChanges.map((c) => c.fieldName)).toEqual(["Front", "Back"]);
  });

  it("scopes replacement to a single field when fieldName is specified and respects caseSensitive", () => {
    const compiled = compileFindReplacePattern({
      find: "Cell",
      useRegex: false,
      caseSensitive: true,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const result = applyFindReplaceToNoteFields({
      fields: {
        Front: "Cell membrane and cell wall",
        Back: "Cell powerhouse",
      },
      fieldDefinitions: SAMPLE_FIELDS,
      compiled: compiled.pattern,
      replace: "Organelle",
      fieldName: "Front",
    });

    expect(result.changed).toBe(true);
    expect(result.totalMatches).toBe(1);
    expect(result.nextFields.Front).toBe("Organelle membrane and cell wall");
    expect(result.nextFields.Back).toBe("Cell powerhouse");
  });

  it("supports regex capture groups and rejects invalid regex syntax cleanly", () => {
    const bad = compileFindReplacePattern({
      find: "(unclosed",
      useRegex: true,
      caseSensitive: false,
    });
    expect(bad.ok).toBe(false);

    const empty = compileFindReplacePattern({
      find: "",
      useRegex: false,
      caseSensitive: false,
    });
    expect(empty.ok).toBe(false);

    const compiled = compileFindReplacePattern({
      find: "\\b(ATP|GTP)\\b",
      useRegex: true,
      caseSensitive: true,
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const result = applyFindReplaceToNoteFields({
      fields: {
        Front: "Generates ATP and gtp",
        Back: "Hydrolyzes GTP",
      },
      fieldDefinitions: SAMPLE_FIELDS,
      compiled: compiled.pattern,
      replace: "<b>$1</b>",
      fieldName: null,
    });

    expect(result.totalMatches).toBe(2);
    expect(result.nextFields.Front).toBe("Generates <b>ATP</b> and gtp");
    expect(result.nextFields.Back).toBe("Hydrolyzes <b>GTP</b>");
  });
});
