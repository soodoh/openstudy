import { createHash, randomUUID } from "node:crypto";
import { buildSearchableFieldMaps, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  findMissingNoteMediaAssetIds,
  getNoteTypeById,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  canonicalizeTagKey,
  evaluateSearchExpr,
  type NoteType,
  normalizeSearchText,
  normalizeTag,
  type SearchExpr,
  type SearchPredicate,
} from "@openstudy/domain";
import { createCollectionNote } from "../collection-service";
import { readDeckProjection } from "./decks";
import { idempotencyKeyParameter, idempotencyProblems, withIdempotencyKey } from "./idempotency";
import {
  documentJson,
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiContext, PublicApiOperation } from "./operation";
import {
  keysetAfter,
  type ListQuery,
  type ListQuerySpec,
  PAGINATION_PARAMETERS,
  pageSchema,
  readListQuery,
} from "./pagination";
import { notFoundProblem, type PublicApiValidationError, validationFailedProblem } from "./problem";
import {
  memberPointer,
  payloadTooLargeProblem,
  readJsonObjectBody,
  unacceptedMemberErrors,
} from "./request-body";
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
  NoteCreate: {
    type: "object",
    description:
      "A new Note. References resolve within the caller's Collection. Other members (such as `id` or `cardIds`) are rejected.",
    additionalProperties: false,
    required: ["noteTypeId", "homeDeckId", "fields"],
    properties: {
      noteTypeId: {
        type: "string",
        minLength: 1,
        description:
          "The Note Type to use. Standard, Cloze, and Image Occlusion Note Types are supported.",
      },
      homeDeckId: {
        type: "string",
        minLength: 1,
        description:
          "The initial Home Deck for the generated Cards. It must be an active regular Deck (not trashed and not a Filtered Deck). A Card whose Card Template overrides its Deck with an active Deck goes there instead, as in the web app.",
      },
      fields: {
        type: "object",
        description:
          "Field values keyed by the Note Type's field names; omitted fields are empty. Rich Text and Cloze Text fields are sanitized exactly as in the web app. `openstudy-media://<id>` references must name Media Assets in the Collection.",
        additionalProperties: { type: "string" },
      },
      tags: {
        type: "array",
        description:
          "Tags to add. Hierarchical Tags use `::` between levels, and levels cannot contain spaces. Duplicates (ignoring case) are added once.",
        items: { type: "string" },
      },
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

interface CreateNoteInput {
  readonly noteTypeId: string;
  readonly homeDeckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
}

const CREATE_NOTE_FIELDS = ["noteTypeId", "homeDeckId", "fields", "tags"] as const;
const NOTE_READ_ONLY_FIELDS = ["id", "cardIds", "createdAt", "updatedAt"] as const;
const MISSING_NOTE_TYPE = "No Note Type with this ID exists in this Collection.";
const UNSUPPORTED_NOTE_TYPE = "Notes of this Note Type cannot be created yet.";
const MISSING_HOME_DECK = "No active Deck with this ID exists in this Collection.";
const UNKNOWN_NOTE_FIELD = "Not a field of this Note Type.";
const MISSING_MEDIA = "References a Media Asset that is not in this Collection.";
const TAG_RULE = "Must be a Tag name; levels are separated by `::` and contain no spaces.";
const NO_CARDS =
  "The fields must generate at least one Card: fill in the fields the Card Templates need, add a cloze deletion such as {{c1::answer}} to a Cloze Note, or give an Image Occlusion Note a valid payload with at least one shape.";

function fieldPointer(name: string): string {
  return `/fields${memberPointer(name)}`;
}

function requiredId(
  body: Readonly<Record<string, unknown>>,
  member: string,
  errors: PublicApiValidationError[],
): string {
  const value = body[member];
  if (typeof value === "string" && value.length > 0) return value;
  errors.push({ pointer: memberPointer(member), detail: `${member} must be a non-empty string.` });
  return "";
}

function parseCreateNoteBody(body: Readonly<Record<string, unknown>>): CreateNoteInput {
  const errors = unacceptedMemberErrors(body, CREATE_NOTE_FIELDS, NOTE_READ_ONLY_FIELDS);
  const noteTypeId = requiredId(body, "noteTypeId", errors);
  const homeDeckId = requiredId(body, "homeDeckId", errors);

  const fields: Record<string, string> = {};
  const rawFields = body.fields;
  if (typeof rawFields !== "object" || rawFields === null || Array.isArray(rawFields)) {
    errors.push({ pointer: "/fields", detail: "fields must be an object of strings." });
  } else {
    for (const [name, value] of Object.entries(rawFields)) {
      if (typeof value === "string") fields[name] = value;
      else errors.push({ pointer: fieldPointer(name), detail: "Field values must be strings." });
    }
  }

  const tags: string[] = [];
  const rawTags = body.tags ?? [];
  if (!Array.isArray(rawTags)) {
    errors.push({ pointer: "/tags", detail: "tags must be an array of Tag names." });
  } else {
    rawTags.forEach((tag: unknown, index) => {
      if (typeof tag === "string" && normalizeTag(tag) !== null) tags.push(tag);
      else errors.push({ pointer: `/tags/${index}`, detail: TAG_RULE });
    });
  }

  if (errors.length > 0) throw validationFailedProblem(errors);
  return { noteTypeId, homeDeckId, fields, tags };
}

/**
 * Resolves the Note Type, Home Deck, field names, and Media Asset references in the
 * Collection. A missing reference and one in another Collection give the same error.
 */
function referenceErrors(
  database: OpenStudyDatabase,
  collectionId: string,
  input: CreateNoteInput,
): PublicApiValidationError[] {
  const errors: PublicApiValidationError[] = [];
  if (!readDeckProjection(database, collectionId, input.homeDeckId)) {
    errors.push({ pointer: memberPointer("homeDeckId"), detail: MISSING_HOME_DECK });
  }
  const noteType = getNoteTypeById(database, collectionId, input.noteTypeId);
  if (!noteType) {
    errors.push({ pointer: memberPointer("noteTypeId"), detail: MISSING_NOTE_TYPE });
    return errors;
  }
  if (noteType.kind === "programmable") {
    errors.push({ pointer: memberPointer("noteTypeId"), detail: UNSUPPORTED_NOTE_TYPE });
  }
  const fieldNames = new Set(noteType.fields.map((field) => field.name));
  const sanitized = sanitizeNoteFields(noteType, input.fields);
  for (const [name, value] of Object.entries(sanitized)) {
    if (!fieldNames.has(name)) {
      errors.push({ pointer: fieldPointer(name), detail: UNKNOWN_NOTE_FIELD });
    } else if (
      findMissingNoteMediaAssetIds(database, collectionId, noteType, { [name]: value }).length
    ) {
      errors.push({ pointer: fieldPointer(name), detail: MISSING_MEDIA });
    }
  }
  return errors;
}

/**
 * A generated Card's ID, derived from its Note's ID and generation key so a retry that
 * resumes a reserved Note ID chooses the same Card IDs and replays the command receipt.
 * Formatted as an RFC 9562 version 8 UUID.
 */
function generatedCardId(noteId: string, generationKey: string): string {
  const hex = createHash("sha256")
    .update(`openstudy:card\u0000${noteId}\u0000${generationKey}`, "utf8")
    .digest("hex");
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/**
 * Creates the Note through the same service as the web app, which sanitizes fields and
 * generates Cards with the shared authoring rules. References are resolved first so they
 * are `422`s that never reveal whether an ID exists in another Collection; the domain
 * command re-checks them when it writes.
 */
async function createNote(
  context: PublicApiContext,
  input: CreateNoteInput,
  ids: { readonly noteId: string; readonly operationId: string },
): Promise<NoteProjection> {
  const { database, collectionId, principal } = context;
  const errors = referenceErrors(database, collectionId, input);
  if (errors.length > 0) throw validationFailedProblem(errors);
  const result = await createCollectionNote(
    database,
    principal.userId,
    {
      id: ids.noteId,
      operationId: ids.operationId,
      noteTypeId: input.noteTypeId,
      deckId: input.homeDeckId,
      fields: input.fields,
      tags: input.tags,
    },
    { cardId: (generationKey) => generatedCardId(ids.noteId, generationKey) },
  );
  if (!result.ok) {
    // A reference may have changed since it was resolved; report it the same way.
    const changed = referenceErrors(database, collectionId, input);
    if (changed.length > 0) throw validationFailedProblem(changed);
    // The shared authoring rules rejected the fields (domain messages are not API text).
    if (result.code === "INVARIANT_VIOLATION") {
      throw validationFailedProblem([{ pointer: "/fields", detail: NO_CARDS }]);
    }
    throw new Error(`Note create failed: ${result.code ?? result.status}`);
  }
  const created = readNoteProjection(database, collectionId, result.data.noteId);
  if (!created) throw new Error("The created Note could not be read back.");
  return created;
}

function noteLocation(noteId: string): string {
  return `/api/v1/notes/${encodeURIComponent(noteId)}`;
}

const createNoteOperation: PublicApiOperation = {
  operationId: "createNote",
  method: "POST",
  path: "/notes",
  requiredScopes: ["notes:write"],
  openapi: {
    summary: "Create a Note",
    description:
      "Creates a Note and its generated Cards with the same authoring rules as the web app: fields are sanitized, Cards are generated from the Note Type, and input that generates no Cards is rejected. `notes:write` is enough; creating the generated Cards does not need `cards:write`.\n\nA missing Note Type or Home Deck and one in another Collection give the same `422`, as do a missing Media Asset and one in another Collection.",
    tags: ["Notes"],
    parameters: [idempotencyKeyParameter],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: schemaRef("NoteCreate"),
          examples: {
            basic: {
              summary: "A Basic Note with Tags",
              value: {
                noteTypeId: NOTE_EXAMPLE.noteTypeId,
                homeDeckId: "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918",
                fields: NOTE_EXAMPLE.fields,
                tags: NOTE_EXAMPLE.tags,
              },
            },
            cloze: {
              summary: "A Cloze Note (one Card per cloze number)",
              value: {
                noteTypeId: "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d",
                homeDeckId: "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918",
                fields: { Text: "{{c1::Tokyo}} is the capital of {{c2::Japan}}" },
              },
            },
            media: {
              summary: "A field that shows an uploaded Media Asset",
              value: {
                noteTypeId: NOTE_EXAMPLE.noteTypeId,
                homeDeckId: "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918",
                fields: {
                  Front:
                    'Where is Tokyo? <img src="openstudy-media://5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9">',
                  Back: "Japan",
                },
              },
            },
          },
        },
      },
    },
    responses: {
      ...documentResource({
        status: 201,
        location: true,
        optionalHeaders: ["Idempotent-Replayed"],
        description:
          "The created Note with its generated Card IDs, or the recorded response replayed for a retry with the same `Idempotency-Key`.",
        schema: schemaRef("Note"),
        example: NOTE_EXAMPLE,
      }),
      ...documentProblems(
        payloadTooLargeProblem(2_097_152),
        validationFailedProblem([{ pointer: "/homeDeckId", detail: MISSING_HOME_DECK }]),
        validationFailedProblem([{ pointer: "/fields/Extra", detail: UNKNOWN_NOTE_FIELD }]),
        validationFailedProblem([{ pointer: "/fields/Front", detail: MISSING_MEDIA }]),
        validationFailedProblem([{ pointer: "/fields", detail: NO_CARDS }]),
        ...idempotencyProblems(),
      ),
    },
  },
  async handle(context) {
    const body = await readJsonObjectBody(context.request, context.config.limits.maxApiBodyBytes);
    const input = parseCreateNoteBody(body);
    return withIdempotencyKey(
      context,
      { operation: "createNote", request: body, reserveIds: () => ({ noteId: randomUUID() }) },
      async ({ operationId, ids }) => {
        const note = await createNote(context, input, { noteId: ids.noteId, operationId });
        return resourceResponse(note, {
          status: 201,
          headers: { location: noteLocation(note.id) },
        });
      },
    );
  },
};

const noteIdParameter = idPathParameter("id", "The Note ID.");

export const noteOperations: readonly PublicApiOperation[] = [
  listNotesOperation,
  createNoteOperation,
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
