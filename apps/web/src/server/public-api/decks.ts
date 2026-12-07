import type { OpenStudyDatabase } from "@openstudy/db";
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

export const deckOperations: readonly PublicApiOperation[] = [
  {
    operationId: "getDeck",
    method: "GET",
    path: "/decks/{id}",
    requiredScopes: ["decks:read"],
    handle({ database, collectionId, params }) {
      const deck = readDeckProjection(database, collectionId, params.id ?? "");
      if (!deck) throw notFoundProblem();
      return resourceResponse(deck);
    },
  },
];
