import { randomUUID } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import { normalizeDeckSegment } from "@openstudy/domain";
import { createCollectionDeck } from "../collection-service";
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
import { payloadTooLargeProblem, readJsonObjectBody, unknownMemberErrors } from "./request-body";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of a regular Deck. References are opaque
 * OpenStudy IDs; Filtered Decks live in a separate table and are never projected.
 */
export interface DeckProjection {
  readonly id: string;
  readonly name: string;
  readonly parentDeckId: string | null;
  readonly deckPresetId: string;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface DeckProjectionRow {
  readonly id: string;
  readonly name: string;
  readonly parent_deck_id: string | null;
  readonly preset_id: string;
  readonly is_default: number;
  readonly created_at: number;
  readonly updated_at: number;
}

function toDeckProjection(row: DeckProjectionRow): DeckProjection {
  return {
    id: row.id,
    name: row.name,
    parentDeckId: row.parent_deck_id,
    deckPresetId: row.preset_id,
    isDefault: row.is_default === 1,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * Reads an active regular Deck in the Collection, or null when it is missing, trashed,
 * in another Collection, or not a regular Deck. Safe inside a write transaction, where
 * conditional writes recompute the ETag from this projection.
 */
export function readDeckProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  deckId: string,
): DeckProjection | null {
  const row = database.sqlite
    .query<DeckProjectionRow, [string, string]>(
      `SELECT id, name, parent_deck_id, preset_id, is_default, created_at, updated_at
       FROM decks WHERE id = ? AND collection_id = ? AND trashed_at IS NULL LIMIT 1`,
    )
    .get(deckId, collectionId);
  return row ? toDeckProjection(row) : null;
}

const DECK_EXAMPLE: DeckProjection = {
  id: "0f4c8f0e-6c55-4d39-9c3e-0d0f7f5b2a11",
  name: "Cells",
  parentDeckId: "7b1e2d3c-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
  deckPresetId: "5d6e7f80-91a2-4b3c-8d4e-5f6a7b8c9d0e",
  isDefault: false,
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-04T05:06:07.000Z",
};

/** `components.schemas` for Deck operations; registered in `operations.ts`. */
export const deckSchemas: PublicApiSchemaGroup = {
  DeckPage: pageSchema("Deck", "regular Decks"),
  Deck: {
    type: "object",
    description:
      "A regular Deck. Filtered Decks are not exposed. References are opaque OpenStudy IDs.",
    additionalProperties: false,
    required: ["id", "name", "parentDeckId", "deckPresetId", "isDefault", "createdAt", "updatedAt"],
    properties: {
      id: { type: "string", description: "Opaque, stable Deck ID." },
      name: { type: "string", description: "The Deck's own name (not its full path)." },
      parentDeckId: {
        type: ["string", "null"],
        description: "The parent Deck's ID, or null for a top-level Deck.",
      },
      deckPresetId: { type: "string", description: "The Deck Preset this Deck uses." },
      isDefault: { type: "boolean", description: "Whether this is the Collection's Default Deck." },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  DeckCreate: {
    type: "object",
    description:
      "A new regular Deck. References resolve within the caller's Collection. Other fields (such as `id` or `isDefault`) are rejected.",
    additionalProperties: false,
    required: ["name"],
    properties: {
      name: {
        type: "string",
        description:
          'The Deck\'s own name. Surrounding whitespace is trimmed; it must not be empty or contain "::" or control characters. Names need not be unique.',
      },
      parentDeckId: {
        type: ["string", "null"],
        description:
          "The parent Deck's ID, or null or omitted for a top-level Deck. It must be an active regular Deck (not trashed and not a Filtered Deck).",
      },
      deckPresetId: {
        type: ["string", "null"],
        description:
          "The Deck Preset to use. When null or omitted, a subdeck uses its parent's Deck Preset and a top-level Deck uses the Collection's default Deck Preset.",
      },
    },
  },
};

/** `GET /decks` filters: direct children of one Deck, only top-level Decks, or all. */
type DeckListFilters = { readonly parent: string } | { readonly topLevel: true } | null;

const DECK_LIST_QUERY: ListQuerySpec<DeckListFilters> = {
  resource: "decks",
  filterParameters: ["parent", "topLevel"],
  parseFilters({ parent, topLevel }, errors) {
    if (topLevel !== undefined && topLevel !== "true" && topLevel !== "false") {
      errors.push({ parameter: "topLevel", detail: "Must be true or false." });
    }
    if (parent === "") errors.push({ parameter: "parent", detail: "Must be a Deck ID." });
    if (parent !== undefined && topLevel === "true") {
      errors.push({ parameter: "topLevel", detail: "Cannot be combined with parent." });
    }
    if (parent) return { parent };
    return topLevel === "true" ? { topLevel: true } : null;
  },
};

function listDeckRows(
  database: OpenStudyDatabase,
  collectionId: string,
  query: ListQuery<DeckListFilters>,
): DeckProjectionRow[] {
  const conditions = ["collection_id = ?", "trashed_at IS NULL"];
  const params: (string | number)[] = [collectionId];
  const { filters } = query;
  if (filters && "parent" in filters) {
    conditions.push("parent_deck_id = ?");
    params.push(filters.parent);
  } else if (filters) {
    conditions.push("parent_deck_id IS NULL");
  }
  const after = keysetAfter(query.after);
  conditions.push(after.sql);
  params.push(...after.params, query.limit + 1);
  return database.sqlite
    .query<DeckProjectionRow, (string | number)[]>(
      `SELECT id, name, parent_deck_id, preset_id, is_default, created_at, updated_at
       FROM decks WHERE ${conditions.join(" AND ")}
       ORDER BY created_at, id LIMIT ?`,
    )
    .all(...params);
}

const listDecksOperation: PublicApiOperation = {
  operationId: "listDecks",
  method: "GET",
  path: "/decks",
  requiredScopes: ["decks:read"],
  openapi: {
    summary: "List Decks",
    description:
      "Lists the regular Decks in the Collection, oldest first. Filtered Decks and trashed Decks are never listed. `parent` returns only that Deck's direct children; a `parent` that is not an active regular Deck in this Collection (missing, trashed, in another Collection, or a Filtered Deck) matches nothing and gives an empty page, never `404`. `topLevel=true` returns only Decks without a parent.",
    tags: ["Decks"],
    parameters: [
      ...PAGINATION_PARAMETERS,
      {
        name: "parent",
        in: "query",
        required: false,
        description: "Only the direct children of this Deck ID.",
        schema: { type: "string", minLength: 1 },
      },
      {
        name: "topLevel",
        in: "query",
        required: false,
        description: "`true` lists only top-level Decks. Cannot be combined with `parent`.",
        schema: { type: "boolean", default: false },
      },
    ],
    responses: {
      ...documentJson({
        description: "One page of Decks.",
        schema: schemaRef("DeckPage"),
        example: { items: [DECK_EXAMPLE], nextCursor: null },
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
      DECK_LIST_QUERY,
    );
    const rows = listDeckRows(database, collectionId, query);
    return jsonResponse(
      query.page(rows, (row) => ({ createdAt: row.created_at, id: row.id }), toDeckProjection),
    );
  },
};

const deckIdParameter = idPathParameter("id", "The Deck ID.");

interface CreateDeckInput {
  readonly name: string;
  readonly parentDeckId: string | null;
  readonly deckPresetId: string | null;
}

const CREATE_DECK_FIELDS = ["name", "parentDeckId", "deckPresetId"] as const;
const INVALID_DECK_NAME = 'A Deck name must be non-empty text without "::" or control characters.';
const UNKNOWN_PARENT_DECK = "parentDeckId does not identify a regular Deck in this Collection.";
const UNKNOWN_DECK_PRESET = "deckPresetId does not identify a Deck Preset in this Collection.";

function optionalId(
  body: Readonly<Record<string, unknown>>,
  field: string,
  errors: PublicApiValidationError[],
): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && value.length > 0) return value;
  errors.push({ pointer: `/${field}`, detail: `${field} must be a non-empty string or null.` });
  return null;
}

function parseCreateDeckBody(body: Readonly<Record<string, unknown>>): CreateDeckInput {
  const errors: PublicApiValidationError[] = unknownMemberErrors(body, CREATE_DECK_FIELDS);
  const { name } = body;
  if (typeof name !== "string" || normalizeDeckSegment(name) === null) {
    errors.push({ pointer: "/name", detail: INVALID_DECK_NAME });
  }
  const parentDeckId = optionalId(body, "parentDeckId", errors);
  const deckPresetId = optionalId(body, "deckPresetId", errors);
  if (errors.length > 0) throw validationFailedProblem(errors);
  return { name: name as string, parentDeckId, deckPresetId };
}

function referenceErrors(
  database: OpenStudyDatabase,
  collectionId: string,
  input: CreateDeckInput,
): PublicApiValidationError[] {
  const errors: PublicApiValidationError[] = [];
  if (input.parentDeckId && !readDeckProjection(database, collectionId, input.parentDeckId)) {
    errors.push({ pointer: "/parentDeckId", detail: UNKNOWN_PARENT_DECK });
  }
  if (input.deckPresetId) {
    const preset = database.sqlite
      .query<{ id: string }, [string, string]>(
        "SELECT id FROM deck_presets WHERE id = ? AND collection_id = ? LIMIT 1",
      )
      .get(input.deckPresetId, collectionId);
    if (!preset) errors.push({ pointer: "/deckPresetId", detail: UNKNOWN_DECK_PRESET });
  }
  return errors;
}

/**
 * Creates the Deck through the same service as the web app, after resolving its
 * references inside the same transaction so a foreign, missing, trashed, or Filtered
 * reference is a `422` that never reveals which. Returns the created projection.
 */
function createDeck(
  context: PublicApiContext,
  input: CreateDeckInput,
  ids: { readonly deckId: string; readonly operationId: string },
): DeckProjection {
  const { database, collectionId, principal } = context;
  return database.sqlite
    .transaction(() => {
      const errors = referenceErrors(database, collectionId, input);
      if (errors.length > 0) throw validationFailedProblem(errors);
      const result = createCollectionDeck(database, principal.userId, {
        id: ids.deckId,
        operationId: ids.operationId,
        name: input.name,
        parentDeckId: input.parentDeckId,
        ...(input.deckPresetId ? { presetId: input.deckPresetId } : {}),
      });
      if (!result.ok) {
        if (result.code === "INVALID_COMMAND") {
          throw validationFailedProblem([{ pointer: "/name", detail: INVALID_DECK_NAME }]);
        }
        throw new Error(`Deck create failed: ${result.code ?? result.status}`);
      }
      const created = readDeckProjection(database, collectionId, result.data.deckId);
      if (!created) throw new Error("The created Deck could not be read back.");
      return created;
    })
    .immediate();
}

function deckLocation(deckId: string): string {
  return `/api/v1/decks/${encodeURIComponent(deckId)}`;
}

export const deckOperations: readonly PublicApiOperation[] = [
  listDecksOperation,
  {
    operationId: "getDeck",
    method: "GET",
    path: "/decks/{id}",
    requiredScopes: ["decks:read"],
    openapi: {
      summary: "Get a Deck",
      tags: ["Decks"],
      parameters: [deckIdParameter],
      responses: {
        ...documentResource({
          description: "The Deck.",
          schema: schemaRef("Deck"),
          example: DECK_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const deck = readDeckProjection(database, collectionId, params.id ?? "");
      if (!deck) throw notFoundProblem();
      return resourceResponse(deck);
    },
  },
  {
    operationId: "createDeck",
    method: "POST",
    path: "/decks",
    requiredScopes: ["decks:write"],
    openapi: {
      summary: "Create a Deck",
      description:
        "Creates a regular Deck with the same naming, Deck Preset default, and hierarchy rules as the web app.",
      tags: ["Decks"],
      parameters: [idempotencyKeyParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("DeckCreate"),
            examples: {
              default: { value: { name: "Cells", parentDeckId: DECK_EXAMPLE.parentDeckId } },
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
            "The created Deck, or the recorded response replayed for a retry with the same `Idempotency-Key`.",
          schema: schemaRef("Deck"),
          example: DECK_EXAMPLE,
        }),
        ...documentProblems(
          payloadTooLargeProblem(2_097_152),
          validationFailedProblem([{ pointer: "/parentDeckId", detail: UNKNOWN_PARENT_DECK }]),
          validationFailedProblem([{ pointer: "/name", detail: INVALID_DECK_NAME }]),
          ...idempotencyProblems(),
        ),
      },
    },
    async handle(context) {
      const body = await readJsonObjectBody(context.request, context.config.limits.maxApiBodyBytes);
      const input = parseCreateDeckBody(body);
      return withIdempotencyKey(
        context,
        { operation: "createDeck", request: body, reserveIds: () => ({ deckId: randomUUID() }) },
        ({ operationId, ids }) => {
          const deck = createDeck(context, input, { deckId: ids.deckId, operationId });
          return resourceResponse(deck, {
            status: 201,
            headers: { location: deckLocation(deck.id) },
          });
        },
      );
    },
  },
];
