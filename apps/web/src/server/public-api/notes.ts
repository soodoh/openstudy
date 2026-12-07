import { buildSearchableFieldMaps } from "@openstudy/card-runtime";
import { getNoteTypeById, type OpenStudyDatabase } from "@openstudy/db";
import {
  canonicalizeTagKey,
  evaluateSearchExpr,
  type NoteType,
  normalizeSearchText,
  normalizeTag,
  type SearchExpr,
  type SearchPredicate,
} from "@openstudy/domain";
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
  pageSchema,
  readListQuery,
} from "./pagination";
import { notFoundProblem, validationFailedProblem } from "./problem";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of a Note. Generated Cards are referenced by ID,
 * not embedded; only active Cards are listed.
 */
export interface NoteProjection {
  readonly id: string;
  readonly noteTypeId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly cardIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface NoteRow {
  readonly id: string;
  readonly note_type_id: string;
  readonly fields_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

const NOTE_COLUMNS = "id, note_type_id, fields_json, created_at, updated_at";

function parseFields(fieldsJson: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(fieldsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value === "string") fields[name] = value;
    }
    return fields;
  } catch {
    return {};
  }
}

/** Placeholders for an `IN (...)` list of `count` values. */
function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Tag names per Note, each list in the Browser's order (by normalized name). */
function readTagNames(
  database: OpenStudyDatabase,
  collectionId: string,
  noteIds: readonly string[] | null,
): Map<string, string[]> {
  const byNoteId = new Map<string, string[]>();
  if (noteIds?.length === 0) return byNoteId;
  const rows = database.sqlite
    .query<{ note_id: string; name: string }, string[]>(
      `SELECT nt.note_id, t.name FROM note_tags nt
       JOIN tags t ON t.collection_id = nt.collection_id AND t.id = nt.tag_id
       WHERE nt.collection_id = ?${noteIds ? ` AND nt.note_id IN (${placeholders(noteIds.length)})` : ""}
       ORDER BY t.name_normalized`,
    )
    .all(collectionId, ...(noteIds ?? []));
  for (const { note_id, name } of rows) {
    const names = byNoteId.get(note_id);
    if (names) names.push(name);
    else byNoteId.set(note_id, [name]);
  }
  return byNoteId;
}

/** Active Card IDs per Note, oldest first. */
function readActiveCardIds(
  database: OpenStudyDatabase,
  collectionId: string,
  noteIds: readonly string[],
): Map<string, string[]> {
  const byNoteId = new Map<string, string[]>();
  if (noteIds.length === 0) return byNoteId;
  const rows = database.sqlite
    .query<{ id: string; note_id: string }, string[]>(
      `SELECT id, note_id FROM cards
       WHERE collection_id = ? AND note_id IN (${placeholders(noteIds.length)}) AND trashed_at IS NULL
       ORDER BY created_at, id`,
    )
    .all(collectionId, ...noteIds);
  for (const { id, note_id } of rows) {
    const ids = byNoteId.get(note_id);
    if (ids) ids.push(id);
    else byNoteId.set(note_id, [id]);
  }
  return byNoteId;
}

/** Projects Note rows, loading their Tags and active Card IDs in two queries. */
function projectNotes(
  database: OpenStudyDatabase,
  collectionId: string,
  rows: readonly NoteRow[],
  tagsByNoteId?: ReadonlyMap<string, readonly string[]>,
): NoteProjection[] {
  const noteIds = rows.map((row) => row.id);
  const tagNames = tagsByNoteId ?? readTagNames(database, collectionId, noteIds);
  const cardIds = readActiveCardIds(database, collectionId, noteIds);
  return rows.map((row) => ({
    id: row.id,
    noteTypeId: row.note_type_id,
    fields: parseFields(row.fields_json),
    tags: [...(tagNames.get(row.id) ?? [])],
    cardIds: cardIds.get(row.id) ?? [],
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

/**
 * Reads an active Note in the Collection, or null when it is missing, trashed, or in
 * another Collection. Synchronous, so it is safe inside a write transaction, where
 * conditional writes recompute the ETag from this projection.
 */
export function readNoteProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  noteId: string,
): NoteProjection | null {
  const row = database.sqlite
    .query<NoteRow, [string, string]>(
      `SELECT ${NOTE_COLUMNS} FROM notes
       WHERE id = ? AND collection_id = ? AND trashed_at IS NULL LIMIT 1`,
    )
    .get(noteId, collectionId);
  return row ? (projectNotes(database, collectionId, [row])[0] ?? null) : null;
}

export const NOTE_EXAMPLE: NoteProjection = {
  id: "3a9d5c1e-2b4f-4e6a-8c0d-1e2f3a4b5c6d",
  noteTypeId: "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
  tags: ["Capitals", "geo::asia"],
  cardIds: ["4b5c6d7e-8f90-4a1b-9c2d-3e4f5a6b7c8d"],
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-04T05:06:07.000Z",
};

/** `components.schemas` for Note operations; registered in `operations.ts`. */
export const noteSchemas: PublicApiSchemaGroup = {
  NotePage: pageSchema("Note", "active Notes"),
  Note: {
    type: "object",
    description:
      "A Note: its Note Type, field values, Tags, and the IDs of its generated Cards. References are opaque OpenStudy IDs.",
    additionalProperties: false,
    required: ["id", "noteTypeId", "fields", "tags", "cardIds", "createdAt", "updatedAt"],
    properties: {
      id: { type: "string", description: "Opaque, stable Note ID." },
      noteTypeId: { type: "string", description: "The Note Type this Note uses." },
      fields: {
        type: "object",
        description: "Field values (HTML) keyed by the Note Type's field names.",
        additionalProperties: { type: "string" },
      },
      tags: {
        type: "array",
        description:
          "The Note's Tags, ordered case-insensitively by name. Hierarchical Tags use `::` between levels.",
        items: { type: "string" },
      },
      cardIds: {
        type: "array",
        description:
          "IDs of the Note's active generated Cards, oldest first. Cards in Trash (including Orphaned Cards) are not listed.",
        items: { type: "string" },
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
};

/** `GET /notes` filters; absent ones are omitted so equivalent requests bind one cursor. */
interface NoteListFilters {
  readonly noteType?: string;
  /** The Tag's canonical key (normalized, lowercase). */
  readonly tag?: string;
  /**
   * The text as given. Search normalization is not idempotent (a decoded `&lt;b&gt;`
   * would be stripped as markup on a second pass), so it is normalized only when matched.
   */
  readonly text?: string;
}

const NOTE_LIST_QUERY: ListQuerySpec<NoteListFilters> = {
  resource: "notes",
  filterParameters: ["noteType", "tag", "text"],
  parseFilters({ noteType, tag, text }, errors) {
    const filters: { noteType?: string; tag?: string; text?: string } = {};
    if (text !== undefined) {
      if (normalizeSearchText(text) === "") {
        errors.push({ parameter: "text", detail: "Must contain searchable text." });
      } else filters.text = text;
    }
    if (noteType === "") errors.push({ parameter: "noteType", detail: "Must be a Note Type ID." });
    else if (noteType !== undefined) filters.noteType = noteType;
    if (tag !== undefined) {
      if (normalizeTag(tag) === null) {
        errors.push({
          parameter: "tag",
          detail: "Must be a Tag name; levels are separated by `::` and contain no spaces.",
        });
      } else filters.tag = canonicalizeTagKey(tag);
    }
    return filters;
  },
};

/**
 * The Collection search expression for the Tag and text filters, built as predicates
 * (never by splicing input into the search language) so the Browser's semantics apply.
 */
function noteSearchExpression(filters: NoteListFilters): SearchExpr | null {
  const predicates: SearchPredicate[] = [];
  if (filters.tag !== undefined) predicates.push({ type: "tag", tag: filters.tag });
  if (filters.text !== undefined) {
    predicates.push({ type: "text", value: filters.text, quoted: true });
  }
  if (predicates.length === 0) return null;
  const span = { start: 0, end: 0 };
  return {
    kind: "and",
    children: predicates.map((predicate) => ({ kind: "predicate", predicate, span })),
    span,
  };
}

interface NoteListRows {
  /** Up to `limit + 1` matching rows after the cursor, in list order. */
  readonly rows: readonly NoteRow[];
  /** Every Note's Tags, when the Tag filter needed them. */
  readonly tagsByNoteId?: ReadonlyMap<string, readonly string[]>;
}

function listNoteRows(
  database: OpenStudyDatabase,
  collectionId: string,
  query: ListQuery<NoteListFilters>,
  now: number,
): NoteListRows {
  const conditions = ["collection_id = ?", "trashed_at IS NULL"];
  const params: (string | number)[] = [collectionId];
  if (query.filters.noteType !== undefined) {
    conditions.push("note_type_id = ?");
    params.push(query.filters.noteType);
  }
  const after = keysetAfter(query.after);
  conditions.push(after.sql);
  params.push(...after.params);
  const sql = `SELECT ${NOTE_COLUMNS} FROM notes WHERE ${conditions.join(" AND ")}
    ORDER BY created_at, id`;

  const expression = noteSearchExpression(query.filters);
  if (!expression) {
    const rows = database.sqlite
      .query<NoteRow, (string | number)[]>(`${sql} LIMIT ?`)
      .all(...params, query.limit + 1);
    return { rows };
  }

  // Tag and text filters run the shared in-memory search over each candidate Note, as
  // the Browser does, stopping once the page (plus one row) is full.
  const tagsByNoteId =
    query.filters.tag === undefined ? undefined : readTagNames(database, collectionId, null);
  // The typed filters never read the Study Day; it only satisfies the evaluator's context.
  const context = { currentStudyDay: "", now };
  const noteTypes = new Map<string, NoteType | null>();
  const searchableFields = (row: NoteRow): Record<string, string> => {
    if (query.filters.text === undefined) return {};
    if (!noteTypes.has(row.note_type_id)) {
      noteTypes.set(row.note_type_id, getNoteTypeById(database, collectionId, row.note_type_id));
    }
    const noteType = noteTypes.get(row.note_type_id);
    return noteType
      ? buildSearchableFieldMaps(noteType, parseFields(row.fields_json)).normalizedFields
      : {};
  };
  const rows: NoteRow[] = [];
  for (const row of database.sqlite.query<NoteRow, (string | number)[]>(sql).iterate(...params)) {
    // Only the fields and Tags are read by the Tag and text predicates.
    const normalizedFields = searchableFields(row);
    const document = {
      noteTypeName: "",
      fields: normalizedFields,
      normalizedFields,
      tags: tagsByNoteId?.get(row.id) ?? [],
      media: { hasMedia: false, hasAudio: false, hasImage: false },
    };
    if (!evaluateSearchExpr(expression, document, context)) continue;
    rows.push(row);
    if (rows.length > query.limit) break;
  }
  return { rows, tagsByNoteId };
}

const listNotesOperation: PublicApiOperation = {
  operationId: "listNotes",
  method: "GET",
  path: "/notes",
  requiredScopes: ["notes:read"],
  openapi: {
    summary: "List Notes",
    description:
      "Lists the active Notes in the Collection, oldest first. Notes in Trash are never listed. Filters combine with AND and use the same matching as the Browser's search, without its query language: `noteType` is a Note Type ID, `tag` matches that Tag and its `::` descendants case-insensitively (`tag=bio` matches `Bio` and `bio::cells`, not `Biology`), and `text` is a case-insensitive substring of any field after search normalization (markup, cloze syntax, and sound tags removed, HTML entities decoded). A `noteType` that is not a Note Type in this Collection matches nothing and gives an empty page, never `404`. A Note whose Cards are all in Trash is still listed, with empty `cardIds`; the Browser, which lists Cards, does not show it.",
    tags: ["Notes"],
    parameters: [
      ...PAGINATION_PARAMETERS,
      {
        name: "noteType",
        in: "query",
        required: false,
        description: "Only Notes of this Note Type ID.",
        schema: { type: "string", minLength: 1 },
      },
      {
        name: "tag",
        in: "query",
        required: false,
        description:
          "Only Notes with this Tag or one of its descendants (levels separated by `::`), ignoring case. Levels cannot contain spaces.",
        schema: { type: "string", minLength: 1 },
      },
      {
        name: "text",
        in: "query",
        required: false,
        description:
          "Only Notes with a field containing this text, ignoring case and markup. Must contain searchable text.",
        schema: { type: "string", minLength: 1 },
      },
    ],
    responses: {
      ...documentJson({
        description: "One page of Notes.",
        schema: schemaRef("NotePage"),
        example: { items: [NOTE_EXAMPLE], nextCursor: null },
      }),
      ...documentProblems(
        validationFailedProblem([
          { parameter: "limit", detail: "Must be an integer from 1 to 100." },
          {
            parameter: "tag",
            detail: "Must be a Tag name; levels are separated by `::` and contain no spaces.",
          },
        ]),
      ),
    },
  },
  handle({ database, collectionId, request, config, now }) {
    const query = readListQuery(
      { request, collectionId, signingKey: config.secrets.getAppSigningKey() },
      NOTE_LIST_QUERY,
    );
    const { rows, tagsByNoteId } = listNoteRows(database, collectionId, query, now);
    const pageRows = rows.slice(0, query.limit);
    const projections = new Map(
      projectNotes(database, collectionId, pageRows, tagsByNoteId).map((note) => [note.id, note]),
    );
    return jsonResponse(
      query.page(
        rows,
        (row) => ({ createdAt: row.created_at, id: row.id }),
        (row) => projections.get(row.id) as NoteProjection,
      ),
    );
  },
};

const noteIdParameter = idPathParameter("id", "The Note ID.");

export const noteOperations: readonly PublicApiOperation[] = [
  listNotesOperation,
  {
    operationId: "getNote",
    method: "GET",
    path: "/notes/{id}",
    requiredScopes: ["notes:read"],
    openapi: {
      summary: "Get a Note",
      description: "A Note in Trash is `404`, the same as a missing one.",
      tags: ["Notes"],
      parameters: [noteIdParameter],
      responses: {
        ...documentResource({
          description: "The Note.",
          schema: schemaRef("Note"),
          example: NOTE_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const note = readNoteProjection(database, collectionId, params.id ?? "");
      if (!note) throw notFoundProblem();
      return resourceResponse(note);
    },
  },
];
