import type { OpenStudyDatabase } from "@openstudy/db";
import type { NoteFieldKind, NoteTypeKind } from "@openstudy/domain";
import {
  documentJson,
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiOperation } from "./operation";
import {
  keysetAfter,
  type ListQuery,
  type ListQuerySpec,
  PAGINATION_PARAMETERS,
  type Page,
  pageSchema,
  readListQuery,
} from "./pagination";
import { notFoundProblem, validationFailedProblem } from "./problem";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of a Note Type: its fields (Notes key their
 * `fields` by field name), its Card Templates, and its runtime kind. Note Types are
 * read-only in `/api/v1`.
 */
export interface NoteTypeProjection {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly builtInKind: string | null;
  readonly css: string;
  readonly fields: readonly NoteTypeFieldProjection[];
  readonly cardTemplates: readonly CardTemplateProjection[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface NoteTypeFieldProjection {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteFieldKind;
  readonly ordinal: number;
  readonly isSortField: boolean;
}

export interface CardTemplateProjection {
  readonly id: string;
  readonly name: string;
  readonly ordinal: number;
  readonly frontTemplate: string;
  readonly backTemplate: string;
  readonly deckOverrideId: string | null;
}

interface NoteTypeRow {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly built_in_kind: string | null;
  readonly css: string;
  readonly fields_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface CardTemplateRow {
  readonly id: string;
  readonly note_type_id: string;
  readonly name: string;
  readonly ordinal: number;
  readonly front_template: string;
  readonly back_template: string;
  readonly deck_override_id: string | null;
}

const NOTE_TYPE_COLUMNS = "id, name, kind, built_in_kind, css, fields_json, created_at, updated_at";

interface StoredField {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteFieldKind;
  readonly ordinal: number;
  readonly isSortField?: boolean;
}

/** Picks the public members of each stored field definition, in ordinal order. */
function toFieldProjections(fieldsJson: string): NoteTypeFieldProjection[] {
  const fields = JSON.parse(fieldsJson) as StoredField[];
  return fields
    .map((field) => ({
      id: field.id,
      name: field.name,
      kind: field.kind,
      ordinal: field.ordinal,
      isSortField: field.isSortField === true,
    }))
    .sort((a, b) => a.ordinal - b.ordinal);
}

function toCardTemplateProjection(row: CardTemplateRow): CardTemplateProjection {
  return {
    id: row.id,
    name: row.name,
    ordinal: row.ordinal,
    frontTemplate: row.front_template,
    backTemplate: row.back_template,
    deckOverrideId: row.deck_override_id,
  };
}

function toNoteTypeProjection(
  row: NoteTypeRow,
  templates: readonly CardTemplateRow[],
): NoteTypeProjection {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    builtInKind: row.built_in_kind,
    css: row.css,
    fields: toFieldProjections(row.fields_json),
    cardTemplates: templates.map(toCardTemplateProjection),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Reads the Card Templates of the given Note Types, grouped by Note Type, in ordinal order. */
function readCardTemplateRows(
  database: OpenStudyDatabase,
  collectionId: string,
  noteTypeIds: readonly string[],
): Map<string, CardTemplateRow[]> {
  const byNoteType = new Map<string, CardTemplateRow[]>();
  if (noteTypeIds.length === 0) return byNoteType;
  const rows = database.sqlite
    .query<CardTemplateRow, string[]>(
      `SELECT id, note_type_id, name, ordinal, front_template, back_template, deck_override_id
       FROM card_templates
       WHERE collection_id = ? AND note_type_id IN (${noteTypeIds.map(() => "?").join(", ")})
       ORDER BY ordinal, id`,
    )
    .all(collectionId, ...noteTypeIds);
  for (const row of rows) {
    byNoteType.set(row.note_type_id, [...(byNoteType.get(row.note_type_id) ?? []), row]);
  }
  return byNoteType;
}

/** Reads a Note Type in the Collection, or null when it is missing or in another Collection. */
export function readNoteTypeProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  noteTypeId: string,
): NoteTypeProjection | null {
  const row = database.sqlite
    .query<NoteTypeRow, [string, string]>(
      `SELECT ${NOTE_TYPE_COLUMNS} FROM note_types WHERE id = ? AND collection_id = ? LIMIT 1`,
    )
    .get(noteTypeId, collectionId);
  if (!row) return null;
  const templates = readCardTemplateRows(database, collectionId, [row.id]);
  return toNoteTypeProjection(row, templates.get(row.id) ?? []);
}

const NOTE_TYPE_EXAMPLE: NoteTypeProjection = {
  id: "3a9d2c1b-7e6f-4a5b-9c8d-1e2f3a4b5c6d",
  name: "Vocabulary",
  kind: "standard",
  builtInKind: null,
  css: ".card { font-size: 22px; }",
  fields: [
    {
      id: "8c7b6a59-4d3e-4f21-a0b9-c8d7e6f5a4b3",
      name: "Term",
      kind: "rich_text",
      ordinal: 0,
      isSortField: true,
    },
    {
      id: "1f2e3d4c-5b6a-4798-8a7b-6c5d4e3f2a1b",
      name: "Definition",
      kind: "rich_text",
      ordinal: 1,
      isSortField: false,
    },
  ],
  cardTemplates: [
    {
      id: "9e8d7c6b-5a49-4382-b1a0-f9e8d7c6b5a4",
      name: "Recognize",
      ordinal: 0,
      frontTemplate: "{{Term}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
      deckOverrideId: null,
    },
  ],
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-04T05:06:07.000Z",
};

const READ_ONLY_NOTE =
  "Note Types are read-only in `/api/v1`: `POST`, `PATCH`, `PUT`, and `DELETE` on Note Type paths return `405 method_not_allowed` with `Allow: GET`. Manage Note Types in the OpenStudy app.";

/** `components.schemas` for Note Type operations; registered in `operations.ts`. */
export const noteTypeSchemas: PublicApiSchemaGroup = {
  NoteTypePage: pageSchema("NoteType", "Note Types"),
  NoteType: {
    type: "object",
    description:
      "A Note Type: the fields its Notes fill in, the Card Templates that generate Cards, and its runtime kind. References are opaque OpenStudy IDs.",
    additionalProperties: false,
    required: [
      "id",
      "name",
      "kind",
      "builtInKind",
      "css",
      "fields",
      "cardTemplates",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string", description: "Opaque, stable Note Type ID." },
      name: { type: "string" },
      kind: {
        type: "string",
        enum: ["standard", "cloze", "image_occlusion", "programmable"],
        description:
          "The runtime kind, which decides how Cards are generated: one Card per Card Template (`standard`), one per cloze number (`cloze`), one per occlusion group (`image_occlusion`), or by a program (`programmable`).",
      },
      builtInKind: {
        type: ["string", "null"],
        enum: [
          "basic",
          "basic_reversed",
          "basic_optional_reversed",
          "basic_type_in",
          "cloze",
          "image_occlusion",
          null,
        ],
        description: "Which built-in Note Type this is, or null for a custom Note Type.",
      },
      css: { type: "string", description: "Styling shared by the Card Templates." },
      fields: {
        type: "array",
        description: "The fields in ordinal order.",
        items: schemaRef("NoteTypeField"),
      },
      cardTemplates: {
        type: "array",
        description: "The Card Templates in ordinal order.",
        items: schemaRef("CardTemplate"),
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  NoteTypeField: {
    type: "object",
    description: "One field of a Note Type.",
    additionalProperties: false,
    required: ["id", "name", "kind", "ordinal", "isSortField"],
    properties: {
      id: { type: "string", description: "Opaque, stable field ID." },
      name: {
        type: "string",
        description: "The field name. A Note's `fields` object is keyed by this name.",
      },
      kind: {
        type: "string",
        enum: ["rich_text", "plain_text", "cloze_text", "image_occlusion"],
      },
      ordinal: { type: "integer", minimum: 0 },
      isSortField: {
        type: "boolean",
        description: "Whether this field sorts Notes and detects duplicates.",
      },
    },
  },
  CardTemplate: {
    type: "object",
    description: "A Card Template of a Note Type.",
    additionalProperties: false,
    required: ["id", "name", "ordinal", "frontTemplate", "backTemplate", "deckOverrideId"],
    properties: {
      id: { type: "string", description: "Opaque, stable Card Template ID." },
      name: { type: "string" },
      ordinal: { type: "integer", minimum: 0 },
      frontTemplate: { type: "string" },
      backTemplate: { type: "string" },
      deckOverrideId: {
        type: ["string", "null"],
        description:
          "The Deck that new Cards from this template are placed in instead of the Note's Deck, or null.",
      },
    },
  },
};

/** `GET /note-types` takes no filters: Collections hold few Note Types. */
const NOTE_TYPE_LIST_QUERY: ListQuerySpec<null> = {
  resource: "note-types",
  filterParameters: [],
  parseFilters: () => null,
};

function listNoteTypes(
  database: OpenStudyDatabase,
  collectionId: string,
  query: ListQuery<null>,
): Page<NoteTypeProjection> {
  const after = keysetAfter(query.after);
  const rows = database.sqlite
    .query<NoteTypeRow, (string | number)[]>(
      `SELECT ${NOTE_TYPE_COLUMNS} FROM note_types
       WHERE collection_id = ? AND ${after.sql}
       ORDER BY created_at, id LIMIT ?`,
    )
    .all(collectionId, ...after.params, query.limit + 1);
  const pageIds = rows.slice(0, query.limit).map((row) => row.id);
  const templates = readCardTemplateRows(database, collectionId, pageIds);
  return query.page(
    rows,
    (row) => ({ createdAt: row.created_at, id: row.id }),
    (row) => toNoteTypeProjection(row, templates.get(row.id) ?? []),
  );
}

const noteTypeIdParameter = idPathParameter("id", "The Note Type ID.");

export const noteTypeOperations: readonly PublicApiOperation[] = [
  {
    operationId: "listNoteTypes",
    method: "GET",
    path: "/note-types",
    requiredScopes: ["note-types:read"],
    openapi: {
      summary: "List Note Types",
      description: `Lists the Collection's Note Types, built-in and custom, oldest first, each with its fields and Card Templates. ${READ_ONLY_NOTE}`,
      tags: ["Note Types"],
      parameters: [...PAGINATION_PARAMETERS],
      responses: {
        ...documentJson({
          description: "One page of Note Types.",
          schema: schemaRef("NoteTypePage"),
          example: { items: [NOTE_TYPE_EXAMPLE], nextCursor: null },
        }),
        ...documentProblems(
          validationFailedProblem([
            { parameter: "limit", detail: "Must be an integer from 1 to 100." },
          ]),
        ),
      },
    },
    handle({ database, collectionId, request, config }) {
      const query = readListQuery(
        { request, collectionId, signingKey: config.secrets.getAppSigningKey() },
        NOTE_TYPE_LIST_QUERY,
      );
      return jsonResponse(listNoteTypes(database, collectionId, query));
    },
  },
  {
    operationId: "getNoteType",
    method: "GET",
    path: "/note-types/{id}",
    requiredScopes: ["note-types:read"],
    openapi: {
      summary: "Get a Note Type",
      description: READ_ONLY_NOTE,
      tags: ["Note Types"],
      parameters: [noteTypeIdParameter],
      responses: {
        ...documentResource({
          description: "The Note Type.",
          schema: schemaRef("NoteType"),
          example: NOTE_TYPE_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const noteType = readNoteTypeProjection(database, collectionId, params.id ?? "");
      if (!noteType) throw notFoundProblem();
      return resourceResponse(noteType);
    },
  },
];
