import type { OpenStudyDatabase } from "@openstudy/db";
import {
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiOperation } from "./operation";
import { notFoundProblem } from "./problem";
import { resourceResponse } from "./responses";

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

const deckIdParameter = idPathParameter("id", "The Deck ID.");

export const deckOperations: readonly PublicApiOperation[] = [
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
