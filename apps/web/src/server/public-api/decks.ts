import type { OpenStudyDatabase } from "@openstudy/db";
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
];
