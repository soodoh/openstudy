import { parseClozeGenerationKey } from "@openstudy/card-runtime";
import type { OpenStudyDatabase } from "@openstudy/db";
import { executePublicApiCommand } from "./commands";
import {
  conditionalWriteProblems,
  ifMatchParameter,
  requireIfMatch,
  runConditionalWrite,
} from "./conditional-write";
import { readDeckProjection } from "./decks";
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
import { notFoundProblem, validationFailedProblem } from "./problem";
import {
  memberPointer,
  payloadTooLargeProblem,
  readJsonObjectBody,
  unacceptedMemberErrors,
} from "./request-body";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of an active Card. Its generating identity is
 * the Card Template plus, for cloze and Image Occlusion Note Types, the cloze ordinal or
 * the Occlusion Group. Scheduling State and Filtered Deck membership are not projected:
 * `homeDeckId` stays the Home Deck while a Filtered Deck temporarily holds the Card.
 */
export interface CardProjection {
  readonly id: string;
  readonly noteId: string;
  readonly homeDeckId: string;
  readonly cardTemplateId: string;
  readonly clozeOrdinal: number | null;
  readonly occlusionGroupId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface CardProjectionRow {
  readonly id: string;
  readonly note_id: string;
  readonly deck_id: string;
  readonly generation_key: string;
  readonly note_type_kind: string;
  /** The lowest-ordinal Card Template; set only for cloze and Image Occlusion Note Types. */
  readonly primary_template_id: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

/**
 * Selects `CardProjectionRow` columns for active Cards (`c`) of active Notes (`n`).
 * Callers append conditions with `AND`. `cardsIndex` pins the planner to an index of
 * `cards` where SQLite, which has no ANALYZE statistics here, would choose a worse one.
 */
const cardProjectionSelect = (cardsIndex?: string) => `
  SELECT c.id, c.note_id, c.deck_id, c.generation_key, c.created_at, c.updated_at,
    nt.kind AS note_type_kind,
    CASE WHEN nt.kind IN ('cloze', 'image_occlusion') THEN (
      SELECT ct.id FROM card_templates ct
      WHERE ct.collection_id = nt.collection_id AND ct.note_type_id = nt.id
      ORDER BY ct.ordinal, ct.id LIMIT 1
    ) END AS primary_template_id
  FROM cards c${cardsIndex ? ` INDEXED BY ${cardsIndex}` : ""}
  JOIN notes n ON n.collection_id = c.collection_id AND n.id = c.note_id
  JOIN note_types nt ON nt.collection_id = n.collection_id AND nt.id = n.note_type_id
  WHERE c.collection_id = ? AND c.trashed_at IS NULL AND n.trashed_at IS NULL`;

/**
 * Maps a Card's generation key to its public identity: a standard Card's key is its
 * Card Template ID; cloze (`c<ordinal>`) and Image Occlusion (Occlusion Group ID) Cards
 * are all rendered by the Note Type's primary Card Template.
 */
function toCardProjection(row: CardProjectionRow): CardProjection {
  const isCloze = row.note_type_kind === "cloze";
  const isImageOcclusion = row.note_type_kind === "image_occlusion";
  return {
    id: row.id,
    noteId: row.note_id,
    homeDeckId: row.deck_id,
    cardTemplateId: row.primary_template_id ?? row.generation_key,
    clozeOrdinal: isCloze ? parseClozeGenerationKey(row.generation_key) : null,
    occlusionGroupId: isImageOcclusion ? row.generation_key : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * Reads an active Card in the Collection, or null when it is missing, trashed (including
 * Orphaned Cards), in another Collection, or its Note is trashed. A synchronous read, so
 * conditional writes can recompute the ETag from it inside their write transaction.
 */
export function readCardProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  cardId: string,
): CardProjection | null {
  const row = database.sqlite
    .query<CardProjectionRow, [string, string]>(`${cardProjectionSelect()} AND c.id = ? LIMIT 1`)
    .get(collectionId, cardId);
  return row ? toCardProjection(row) : null;
}

const CARD_EXAMPLE: CardProjection = {
  id: "3a9d1c2e-5f60-4b7a-8c9d-0e1f2a3b4c5d",
  noteId: "8e7d6c5b-4a39-4281-9f0e-d1c2b3a4f5e6",
  homeDeckId: "0f4c8f0e-6c55-4d39-9c3e-0d0f7f5b2a11",
  cardTemplateId: "2b3c4d5e-6f70-4812-9a3b-4c5d6e7f8091",
  clozeOrdinal: 2,
  occlusionGroupId: null,
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-05T08:00:00.000Z",
};

/** `components.schemas` for Card operations; registered in `operations.ts`. */
export const cardSchemas: PublicApiSchemaGroup = {
  CardPage: pageSchema("Card", "active Cards"),
  CardPatch: {
    type: "object",
    description:
      "The only writable Card field. Any other member, including the Card's read-only fields, is `422`.",
    additionalProperties: false,
    required: ["homeDeckId"],
    properties: {
      homeDeckId: {
        type: "string",
        minLength: 1,
        description: "An active regular Deck in this Collection; never a Filtered Deck.",
      },
    },
  },
  Card: {
    type: "object",
    description:
      "An active Card generated from a Note. Scheduling State is not exposed and no API operation writes it. A Card temporarily in a Filtered Deck still reports its Home Deck; Filtered Deck membership is not exposed.",
    additionalProperties: false,
    required: [
      "id",
      "noteId",
      "homeDeckId",
      "cardTemplateId",
      "clozeOrdinal",
      "occlusionGroupId",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      id: { type: "string", description: "Opaque, stable Card ID." },
      noteId: { type: "string", description: "The Note that generated this Card." },
      homeDeckId: {
        type: "string",
        description: "The Card's Home Deck, even while a Filtered Deck temporarily holds it.",
      },
      cardTemplateId: {
        type: "string",
        description:
          "The Card Template of the Note's Note Type that renders this Card. Cloze and Image Occlusion Cards all use the Note Type's first Card Template.",
      },
      clozeOrdinal: {
        type: ["integer", "null"],
        minimum: 1,
        description:
          "The cloze number that generates this Card; null unless the Note Type is cloze.",
      },
      occlusionGroupId: {
        type: ["string", "null"],
        description:
          "The Occlusion Group that generates this Card; null unless the Note Type is Image Occlusion.",
      },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: {
        type: "string",
        format: "date-time",
        description: "Changes whenever the Card changes, including through study.",
      },
    },
  },
};

/** `GET /cards` filters; both may be combined. Null when neither is given. */
type CardListFilters = { readonly note?: string; readonly homeDeck?: string } | null;

const CARD_LIST_QUERY: ListQuerySpec<CardListFilters> = {
  resource: "cards",
  filterParameters: ["note", "homeDeck"],
  parseFilters({ note, homeDeck }, errors) {
    if (note === "") errors.push({ parameter: "note", detail: "Must be a Note ID." });
    if (homeDeck === "") errors.push({ parameter: "homeDeck", detail: "Must be a Deck ID." });
    if (!note && !homeDeck) return null;
    return { ...(note ? { note } : {}), ...(homeDeck ? { homeDeck } : {}) };
  },
};

function listCardRows(
  database: OpenStudyDatabase,
  collectionId: string,
  query: ListQuery<CardListFilters>,
): CardProjectionRow[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [collectionId];
  if (query.filters?.note !== undefined) {
    conditions.push("c.note_id = ?");
    params.push(query.filters.note);
  }
  // The Home Deck is `deck_id`; `filtered_deck_id` is only temporary Filtered Deck membership.
  if (query.filters?.homeDeck !== undefined) {
    conditions.push("c.deck_id = ?");
    params.push(query.filters.homeDeck);
  }
  const after = keysetAfter(query.after, { createdAt: "c.created_at", id: "c.id" });
  conditions.push(after.sql);
  params.push(...after.params, query.limit + 1);
  return database.sqlite
    .query<CardProjectionRow, (string | number)[]>(
      // Without the hint, a `note` filter walks every active Card in `(created_at, id)`
      // order; a Note has only a few Cards, so its index plus a small sort is cheaper.
      `${cardProjectionSelect(query.filters?.note !== undefined ? "cards_collection_note_idx" : undefined)}
       AND ${conditions.join(" AND ")}
       ORDER BY c.created_at, c.id LIMIT ?`,
    )
    .all(...params);
}

const listCardsOperation: PublicApiOperation = {
  operationId: "listCards",
  method: "GET",
  path: "/cards",
  requiredScopes: ["cards:read"],
  openapi: {
    summary: "List Cards",
    description:
      "Lists the active Cards in the Collection, oldest first. Cards in Trash, including Orphaned Cards, are never listed. `note` and `homeDeck` may be combined; a Card matches when it satisfies every given filter. `homeDeck` matches the Card's Home Deck, so a Card temporarily in a Filtered Deck is still listed under its Home Deck, and a Filtered Deck ID matches nothing. A filter ID that is not in this Collection (missing, trashed, or in another Collection) matches nothing and gives an empty page, never `404`.",
    tags: ["Cards"],
    parameters: [
      ...PAGINATION_PARAMETERS,
      {
        name: "note",
        in: "query",
        required: false,
        description: "Only Cards generated from this Note ID.",
        schema: { type: "string", minLength: 1 },
      },
      {
        name: "homeDeck",
        in: "query",
        required: false,
        description: "Only Cards whose Home Deck is this Deck ID (subdecks are not included).",
        schema: { type: "string", minLength: 1 },
      },
    ],
    responses: {
      ...documentJson({
        description: "One page of Cards.",
        schema: schemaRef("CardPage"),
        example: { items: [CARD_EXAMPLE], nextCursor: null },
      }),
      ...documentProblems(
        validationFailedProblem([{ parameter: "note", detail: "Must be a Note ID." }]),
      ),
    },
  },
  handle({ database, collectionId, request, config }) {
    const query = readListQuery(
      { request, collectionId, signingKey: config.secrets.getAppSigningKey() },
      CARD_LIST_QUERY,
    );
    const rows = listCardRows(database, collectionId, query);
    return jsonResponse(
      query.page(rows, (row) => ({ createdAt: row.created_at, id: row.id }), toCardProjection),
    );
  },
};

const cardIdParameter = idPathParameter("id", "The Card ID.");

/** The only writable Card field. Everything else in the projection is read-only. */
const CARD_PATCH_FIELDS = ["homeDeckId"] as const;
const CARD_READ_ONLY_FIELDS = [
  "id",
  "noteId",
  "cardTemplateId",
  "clozeOrdinal",
  "occlusionGroupId",
  "createdAt",
  "updatedAt",
] as const;

const HOME_DECK_RULE = "Must be a Deck ID.";
const MISSING_HOME_DECK = "No active regular Deck with this ID exists in this Collection.";

/** Validates a Card patch body; returns the requested Home Deck ID or throws `422`. */
function parseCardPatch(body: Readonly<Record<string, unknown>>): string {
  const errors = unacceptedMemberErrors(body, CARD_PATCH_FIELDS, CARD_READ_ONLY_FIELDS);
  const { homeDeckId } = body;
  if (!Object.hasOwn(body, "homeDeckId")) {
    if (errors.length === 0) errors.push({ pointer: "", detail: "Provide homeDeckId." });
  } else if (typeof homeDeckId !== "string" || homeDeckId.length === 0) {
    errors.push({ pointer: memberPointer("homeDeckId"), detail: HOME_DECK_RULE });
  }
  if (errors.length > 0) throw validationFailedProblem(errors);
  return homeDeckId as string;
}

/**
 * Moves one Card to another regular Home Deck with the same command as the Browser's
 * Change Home Deck. Runs inside the conditional write, so the Deck is resolved in the same
 * transaction: a missing, trashed, Filtered, or other Collection's Deck is one `422`.
 */
function changeHomeDeck(context: PublicApiContext, cardId: string, homeDeckId: string): void {
  const missing = validationFailedProblem([
    { pointer: memberPointer("homeDeckId"), detail: MISSING_HOME_DECK },
  ]);
  if (!readDeckProjection(context.database, context.collectionId, homeDeckId)) throw missing;
  const result = executePublicApiCommand(context, {
    type: "card.bulk_change_home_deck",
    payload: { cardIds: [cardId], targetDeckId: homeDeckId },
  });
  if (!result.ok) throw new Error(`Card Home Deck change failed with ${result.code}.`);
}

export const cardOperations: readonly PublicApiOperation[] = [
  listCardsOperation,
  {
    operationId: "getCard",
    method: "GET",
    path: "/cards/{id}",
    requiredScopes: ["cards:read"],
    openapi: {
      summary: "Get a Card",
      description:
        "Returns an active Card. A missing Card, a Card in Trash (including an Orphaned Card), and a Card in another Collection all give the same `404`.",
      tags: ["Cards"],
      parameters: [cardIdParameter],
      responses: {
        ...documentResource({
          description: "The Card.",
          schema: schemaRef("Card"),
          example: CARD_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const card = readCardProjection(database, collectionId, params.id ?? "");
      if (!card) throw notFoundProblem();
      return resourceResponse(card);
    },
  },
  {
    operationId: "patchCard",
    method: "PATCH",
    path: "/cards/{id}",
    requiredScopes: ["cards:write"],
    openapi: {
      summary: "Change a Card's Home Deck",
      description:
        "Moves an active Card to another regular Home Deck, the same as Change Home Deck in the Browser. `homeDeckId` is the only writable field: a Card's content comes from its Note, and Scheduling State, suspension, and ratings are not writable through the API. The Card's Sibling Cards keep their Home Decks. A Card temporarily in a Filtered Deck stays there; its Home Deck is where it returns.\n\nChecks run in this order: `If-Match` present (`428`), body (`413`, `422`), Card exists (`404`), ETag current (`412`), Home Deck (`422`). A missing, trashed, Filtered, or other Collection's Deck gives the same `422`. The ETag changes whenever the Card changes, including through study, so a Card studied after your read is `412`.",
      tags: ["Cards"],
      parameters: [cardIdParameter, ifMatchParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("CardPatch"),
            examples: { move: { value: { homeDeckId: CARD_EXAMPLE.homeDeckId } } },
          },
        },
      },
      responses: {
        ...documentResource({
          description: "The updated Card, with its new ETag.",
          schema: schemaRef("Card"),
          example: { ...CARD_EXAMPLE, updatedAt: "2026-03-05T08:09:10.000Z" },
        }),
        ...documentProblems(
          notFoundProblem(),
          ...conditionalWriteProblems(),
          payloadTooLargeProblem(2_097_152),
          validationFailedProblem([{ pointer: "/noteId", detail: '"noteId" is read-only.' }]),
          validationFailedProblem([
            { pointer: memberPointer("homeDeckId"), detail: MISSING_HOME_DECK },
          ]),
        ),
      },
    },
    async handle(context) {
      const ifMatch = requireIfMatch(context.request);
      const homeDeckId = parseCardPatch(
        await readJsonObjectBody(context.request, context.config.limits.maxApiBodyBytes),
      );
      const cardId = context.params.id ?? "";
      const read = () => readCardProjection(context.database, context.collectionId, cardId);
      const updated = runConditionalWrite(context.database, {
        ifMatch,
        read,
        write: () => {
          changeHomeDeck(context, cardId, homeDeckId);
          return read();
        },
      });
      if (!updated) throw new Error("The patched Card could not be read back.");
      return resourceResponse(updated);
    },
  },
  {
    operationId: "trashCard",
    method: "DELETE",
    path: "/cards/{id}",
    requiredScopes: ["cards:delete"],
    openapi: {
      summary: "Move a Card to Trash",
      description:
        "Moves one active Card to Trash, the same as deleting a single Card in the web app. Its Note and Sibling Cards stay active. The Card can be restored from the web Trash with its Scheduling State intact until Trash retention purges it. `cards:write` does not grant this operation.\n\nChecks run in this order: `If-Match` present (`428`), Card exists (`404`), ETag current (`412`). A Card already in Trash is `404`.",
      tags: ["Cards"],
      parameters: [cardIdParameter, ifMatchParameter],
      responses: {
        "204": { description: "The Card is in Trash." },
        ...documentProblems(notFoundProblem(), ...conditionalWriteProblems()),
      },
    },
    handle(context) {
      const ifMatch = requireIfMatch(context.request);
      const cardId = context.params.id ?? "";
      runConditionalWrite(context.database, {
        ifMatch,
        read: () => readCardProjection(context.database, context.collectionId, cardId),
        write: () => {
          const result = executePublicApiCommand(context, {
            type: "card.trash",
            payload: { id: cardId },
          });
          if (!result.ok) throw new Error(`Card Trash failed with ${result.code}.`);
        },
      });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    },
  },
];
