import { expect, test } from "bun:test";
import { buildAnkiArchiveFixture } from "./archive-fixtures";
import {
  type AnkiNotetype,
  mapAnkiNoteFields,
  mapAnkiNoteType,
  matchAnkiCardGenerations,
  matchAnkiNoteTypeSchema,
  readAnkiArchive,
} from "./index";

test("maps imported Note fields as sanitized text, preserves sandbox template code, and resolves Cards by generation", () => {
  using archive = readAnkiArchive(buildAnkiArchiveFixture({ version: 3 }));
  const [source] = archive.decoded.notetypes;
  const [note] = archive.decoded.notes;
  if (!source || !note) throw new Error("Incomplete fixture");
  const mapped = mapAnkiNoteType(
    {
      ...source,
      templates: source.templates.map((template) => ({
        ...template,
        targetDeckId: 1,
        questionFormat: "{{addon:Front}}<script>pycmd('custom')</script>",
      })),
    },
    {
      collectionId: "collection",
      now: 0,
      newId: () => crypto.randomUUID(),
      deckIds: new Map([[1, "home"]]),
    },
  );
  if (!mapped.ok) throw new Error(mapped.reason);
  expect(mapped.noteType.cardTemplates[0]).toMatchObject({
    deckOverrideId: "home",
    frontTemplate: "{{addon:Front}}<script>pycmd('custom')</script>",
  });
  expect(mapped.issues).toEqual(
    expect.arrayContaining(["Unsupported template filters", "Anki add-on hooks are unavailable"]),
  );
  const schema = matchAnkiNoteTypeSchema(source, mapped.schema, mapped.noteType);
  if (!schema) throw new Error("Missing field mapping");
  const fields = mapAnkiNoteFields(
    {
      ...note,
      fields: ["[latex]x[/latex]<script>never()</script><b>Hello</b>", "World"],
      tags: ["Marked", "keep"],
    },
    mapped.noteType,
    schema,
  );
  expect(fields).toMatchObject({
    fields: { Front: "[latex]x[/latex]<b>Hello</b>", Back: "World" },
    tags: ["keep"],
    issues: ["Compiled-on-demand LaTeX is unavailable", "Note fields were sanitized"],
  });
  if (!fields) throw new Error("Missing Note fields");
  const matches = matchAnkiCardGenerations(
    mapped.noteType,
    fields.fields,
    schema,
    archive.decoded.cards,
  );
  const templateId = mapped.noteType.cardTemplates[0]?.id;
  if (!templateId) throw new Error("Missing Card Template");
  expect([...matches.keys()]).toEqual([templateId]);
});

test("requires legacy schema agreement but can map reordered renamed fields by modern identity", () => {
  using archive = readAnkiArchive(buildAnkiArchiveFixture({ version: 1 }));
  const [legacy] = archive.decoded.notetypes;
  if (!legacy) throw new Error("Incomplete fixture");
  const modern = {
    ...legacy,
    fields: legacy.fields.map((field) => ({ ...field, id: BigInt(field.ordinal + 10) })),
  };
  const context = {
    collectionId: "collection",
    now: 0,
    newId: () => crypto.randomUUID(),
    deckIds: new Map(),
  };
  const legacyMapping = mapAnkiNoteType(legacy, context);
  const modernMapping = mapAnkiNoteType(modern, context);
  if (!legacyMapping.ok || !modernMapping.ok) throw new Error("Missing Note Type mapping");
  const reorder = (source: AnkiNotetype) => ({
    ...source,
    fields: source.fields.map((field) => ({
      ...field,
      ordinal: 1 - field.ordinal,
      name: `${field.name} renamed`,
    })),
  });
  expect(
    matchAnkiNoteTypeSchema(reorder(legacy), legacyMapping.schema, legacyMapping.noteType),
  ).toBeNull();
  expect(
    matchAnkiNoteTypeSchema(
      legacy,
      modernMapping.schema,
      modernMapping.noteType,
    )?.fieldNamesByOrdinal.get(0),
  ).toBe("Front");
  expect(
    matchAnkiNoteTypeSchema(
      modern,
      legacyMapping.schema,
      legacyMapping.noteType,
    )?.fieldNamesByOrdinal.get(0),
  ).toBe("Front");
  const mapped = matchAnkiNoteTypeSchema(
    reorder(modern),
    modernMapping.schema,
    modernMapping.noteType,
  );
  expect(mapped?.fieldNamesByOrdinal.get(0)).toBe("Back");
  expect(mapped?.fieldNamesByOrdinal.get(1)).toBe("Front");
});

test("maps only Cloze-filtered fields as Cloze Text and matches source ordinals to generated keys", () => {
  using archive = readAnkiArchive(buildAnkiArchiveFixture({ version: 1 }));
  const [standard] = archive.decoded.notetypes;
  const [sourceNote] = archive.decoded.notes;
  const [card] = archive.decoded.cards;
  if (!standard || !sourceNote || !card) throw new Error("Incomplete fixture");
  const source = {
    ...standard,
    kind: "cloze" as const,
    css: ".card {color: green}",
    templates: standard.templates.map((template) => ({
      ...template,
      questionFormat: "{{cloze:Front}}",
      answerFormat: "{{cloze:Front}}<hr>{{Back}}",
    })),
  };
  const projected = mapAnkiNoteType(source, {
    collectionId: "collection",
    now: 0,
    newId: () => crypto.randomUUID(),
    deckIds: new Map(),
  });
  if (!projected.ok) throw new Error(projected.reason);
  expect(projected.noteType.css).toBe(".card {color: green}");
  expect(projected.noteType.fields.map(({ name, kind }) => [name, kind])).toEqual([
    ["Front", "cloze_text"],
    ["Back", "rich_text"],
  ]);
  const mapping = matchAnkiNoteTypeSchema(source, projected.schema, projected.noteType);
  if (!mapping) throw new Error("Missing mapping");
  const fields = mapAnkiNoteFields(
    { ...sourceNote, fields: ["{{c1::one}} and {{c3::three}}", "{{c2::not generated}}"] },
    projected.noteType,
    mapping,
  )?.fields;
  if (!fields) throw new Error("Missing fields");
  const matches = matchAnkiCardGenerations(projected.noteType, fields, mapping, [
    card,
    { ...card, ordinal: 1 },
    { ...card, ordinal: 2 },
  ]);
  expect([...matches.keys()]).toEqual(["c1", "c3"]);
});
