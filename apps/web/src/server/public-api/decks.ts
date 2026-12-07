import { randomUUID } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import { type DomainCommand, normalizeDeckSegment } from "@openstudy/domain";
import { createCollectionDeck } from "../collection-service";
import { executePublicApiCommand, type PublicApiCommandFailure } from "./commands";
import {
  conditionalWriteProblems,
  ifMatchParameter,
  requireIfMatch,
  runConditionalWrite,
} from "./conditional-write";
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

/** The documented mutable Deck fields. Everything else in the projection is read-only. */
interface DeckPatch {
  readonly name?: string;
  readonly parentDeckId?: string | null;
  readonly deckPresetId?: string;
}

const DECK_PATCH_FIELDS = ["name", "parentDeckId", "deckPresetId"] as const;
const DECK_READ_ONLY_FIELDS = ["id", "isDefault", "createdAt", "updatedAt"] as const;

const NAME_RULE =
  "Must be a non-empty Deck name without '::' or control characters (it names this Deck only, not its path).";
/** The `422` detail for a Deck reference that is not an active regular Deck in the Collection. */
export const MISSING_DECK = "No active regular Deck with this ID exists in this Collection.";
const MISSING_PRESET = "No Deck Preset with this ID exists in this Collection.";
const DECK_CYCLE = "A Deck cannot be moved under itself or one of its descendants.";

const PARENT_RULE = "Must be a Deck ID, or null for a top-level Deck.";
const PRESET_RULE = "Must be a Deck Preset ID.";

/** The Deck members a request sent, each validated the same way for create and patch. */
interface DeckMembers {
  readonly name?: string;
  readonly parentDeckId?: string | null;
  readonly deckPresetId?: string | null;
}

/** A nullable ID member: absent, null, or a non-empty string. */
function readIdMember(
  body: Readonly<Record<string, unknown>>,
  field: string,
  detail: string,
  errors: PublicApiValidationError[],
): string | null | undefined {
  if (!Object.hasOwn(body, field)) return undefined;
  const value = body[field];
  if (value === null || (typeof value === "string" && value.length > 0)) return value;
  errors.push({ pointer: memberPointer(field), detail });
  return undefined;
}

/** Parses the Deck members create and patch both accept, pushing one error per bad member. */
function readDeckMembers(
  body: Readonly<Record<string, unknown>>,
  errors: PublicApiValidationError[],
): DeckMembers {
  const members: { name?: string; parentDeckId?: string | null; deckPresetId?: string | null } = {};
  if (Object.hasOwn(body, "name")) {
    if (typeof body.name !== "string" || normalizeDeckSegment(body.name) === null) {
      errors.push({ pointer: memberPointer("name"), detail: NAME_RULE });
    } else {
      members.name = body.name;
    }
  }
  const parentDeckId = readIdMember(body, "parentDeckId", PARENT_RULE, errors);
  if (parentDeckId !== undefined) members.parentDeckId = parentDeckId;
  const deckPresetId = readIdMember(body, "deckPresetId", PRESET_RULE, errors);
  if (deckPresetId !== undefined) members.deckPresetId = deckPresetId;
  return members;
}

function parseDeckPatch(body: Readonly<Record<string, unknown>>): DeckPatch {
  const errors = unacceptedMemberErrors(body, DECK_PATCH_FIELDS, DECK_READ_ONLY_FIELDS);
  const { deckPresetId, ...patch } = readDeckMembers(body, errors);
  // Create's null means "the default Deck Preset"; an existing Deck always keeps one.
  if (deckPresetId === null) {
    errors.push({ pointer: memberPointer("deckPresetId"), detail: PRESET_RULE });
  }
  if (errors.length === 0 && Object.keys(patch).length === 0 && deckPresetId === undefined) {
    errors.push({
      pointer: "",
      detail: `Provide at least one of ${DECK_PATCH_FIELDS.join(", ")}.`,
    });
  }
  if (errors.length > 0) throw validationFailedProblem(errors);
  return deckPresetId ? { ...patch, deckPresetId } : patch;
}

function deckPresetExists(
  database: OpenStudyDatabase,
  collectionId: string,
  deckPresetId: string,
): boolean {
  return (
    database.sqlite
      .query<{ id: string }, [string, string]>(
        "SELECT id FROM deck_presets WHERE id = ? AND collection_id = ? LIMIT 1",
      )
      .get(deckPresetId, collectionId) !== null
  );
}

/**
 * Applies a parsed patch inside the conditional-write transaction with the same domain
 * commands as the web app (`deck.rename`, `deck.move`, `deck.update`). References resolve
 * in the caller's Collection first, so a missing, foreign, trashed, or Filtered parent and
 * an unknown Deck Preset are one `422` that discloses nothing. Any failure throws, which
 * rolls back the steps already applied.
 */
function applyDeckPatch(context: PublicApiContext, deckId: string, patch: DeckPatch): void {
  const { database, collectionId } = context;
  const referenceErrors: PublicApiValidationError[] = [];
  if (
    typeof patch.parentDeckId === "string" &&
    readDeckProjection(database, collectionId, patch.parentDeckId) === null
  ) {
    referenceErrors.push({ pointer: memberPointer("parentDeckId"), detail: MISSING_DECK });
  }
  if (
    patch.deckPresetId !== undefined &&
    !deckPresetExists(database, collectionId, patch.deckPresetId)
  ) {
    referenceErrors.push({ pointer: memberPointer("deckPresetId"), detail: MISSING_PRESET });
  }
  if (referenceErrors.length > 0) throw validationFailedProblem(referenceErrors);

  const steps: {
    readonly field: (typeof DECK_PATCH_FIELDS)[number];
    readonly command: DomainCommand;
    readonly detail: (failure: PublicApiCommandFailure) => string;
  }[] = [];
  if (patch.name !== undefined) {
    steps.push({
      field: "name",
      command: { type: "deck.rename", payload: { id: deckId, name: patch.name } },
      detail: () => NAME_RULE,
    });
  }
  if (patch.parentDeckId !== undefined) {
    steps.push({
      field: "parentDeckId",
      command: { type: "deck.move", payload: { id: deckId, parentDeckId: patch.parentDeckId } },
      detail: (failure) => (failure.code === "INVARIANT_VIOLATION" ? DECK_CYCLE : MISSING_DECK),
    });
  }
  if (patch.deckPresetId !== undefined) {
    steps.push({
      field: "deckPresetId",
      command: { type: "deck.update", payload: { id: deckId, presetId: patch.deckPresetId } },
      detail: () => MISSING_PRESET,
    });
  }
  for (const step of steps) {
    const result = executePublicApiCommand(context, step.command);
    if (!result.ok) {
      throw validationFailedProblem([
        { pointer: memberPointer(step.field), detail: step.detail(result) },
      ]);
    }
  }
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
  DeckPatch: {
    type: "object",
    description:
      "A partial update of a Deck's mutable fields. Omitted fields are unchanged. Any other member, including the read-only `id`, `isDefault`, `createdAt`, and `updatedAt`, is `422`.",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: {
        type: "string",
        minLength: 1,
        description:
          "The Deck's own name (not its path): non-empty, without `::` or control characters. Surrounding whitespace is trimmed.",
      },
      parentDeckId: {
        type: ["string", "null"],
        minLength: 1,
        description:
          "Move under this active Deck, or null to make the Deck top-level. Moving a Deck under itself or a descendant is `422`.",
      },
      deckPresetId: {
        type: "string",
        minLength: 1,
        description: "Use this Deck Preset (in the caller's Collection).",
      },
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
        minLength: 1,
        description:
          "The parent Deck's ID, or null or omitted for a top-level Deck. It must be an active regular Deck (not trashed and not a Filtered Deck).",
      },
      deckPresetId: {
        type: ["string", "null"],
        minLength: 1,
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

function parseCreateDeckBody(body: Readonly<Record<string, unknown>>): CreateDeckInput {
  const errors = unacceptedMemberErrors(body, CREATE_DECK_FIELDS, DECK_READ_ONLY_FIELDS);
  const members = readDeckMembers(body, errors);
  if (!Object.hasOwn(body, "name")) {
    errors.push({ pointer: memberPointer("name"), detail: NAME_RULE });
  }
  if (errors.length > 0) throw validationFailedProblem(errors);
  return {
    name: members.name as string,
    parentDeckId: members.parentDeckId ?? null,
    deckPresetId: members.deckPresetId ?? null,
  };
}

function referenceErrors(
  database: OpenStudyDatabase,
  collectionId: string,
  input: CreateDeckInput,
): PublicApiValidationError[] {
  const errors: PublicApiValidationError[] = [];
  if (input.parentDeckId && !readDeckProjection(database, collectionId, input.parentDeckId)) {
    errors.push({ pointer: memberPointer("parentDeckId"), detail: MISSING_DECK });
  }
  if (input.deckPresetId && !deckPresetExists(database, collectionId, input.deckPresetId)) {
    errors.push({ pointer: memberPointer("deckPresetId"), detail: MISSING_PRESET });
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
          throw validationFailedProblem([{ pointer: memberPointer("name"), detail: NAME_RULE }]);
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
    operationId: "patchDeck",
    method: "PATCH",
    path: "/decks/{id}",
    requiredScopes: ["decks:write"],
    openapi: {
      summary: "Update a Deck",
      description:
        "Partially updates a Deck's name, parent Deck, and Deck Preset with the same rules as the web app, all or nothing. `If-Match` must carry the Deck's current strong ETag; it is compared inside the write transaction, so a change made since your read is `412` and is never overwritten.\n\nChecks run in this order: `If-Match` present (`428`), body (`413`, `422`), Deck exists (`404`), ETag current (`412`), references and domain rules (`422`).",
      tags: ["Decks"],
      parameters: [deckIdParameter, ifMatchParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("DeckPatch"),
            examples: {
              rename: { value: { name: "Organelles" } },
              move: { value: { parentDeckId: null } },
              all: {
                value: {
                  name: "Organelles",
                  parentDeckId: DECK_EXAMPLE.parentDeckId,
                  deckPresetId: DECK_EXAMPLE.deckPresetId,
                },
              },
            },
          },
        },
      },
      responses: {
        ...documentResource({
          description: "The updated Deck, with its new ETag.",
          schema: schemaRef("Deck"),
          example: { ...DECK_EXAMPLE, name: "Organelles", updatedAt: "2026-03-05T08:09:10.000Z" },
        }),
        ...documentProblems(
          notFoundProblem(),
          ...conditionalWriteProblems(),
          payloadTooLargeProblem(2_097_152),
          validationFailedProblem([{ pointer: "/id", detail: '"id" is read-only.' }]),
          validationFailedProblem([{ pointer: "/parentDeckId", detail: DECK_CYCLE }]),
          validationFailedProblem([{ pointer: "/deckPresetId", detail: MISSING_PRESET }]),
        ),
      },
    },
    async handle(context) {
      const ifMatch = requireIfMatch(context.request);
      const patch = parseDeckPatch(
        await readJsonObjectBody(context.request, context.config.limits.maxApiBodyBytes),
      );
      const deckId = context.params.id ?? "";
      const read = () => readDeckProjection(context.database, context.collectionId, deckId);
      const updated = runConditionalWrite(context.database, {
        ifMatch,
        read,
        write: () => {
          applyDeckPatch(context, deckId, patch);
          return read();
        },
      });
      if (!updated) throw new Error("The patched Deck could not be read back.");
      return resourceResponse(updated);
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
          validationFailedProblem([
            { pointer: memberPointer("parentDeckId"), detail: MISSING_DECK },
          ]),
          validationFailedProblem([{ pointer: memberPointer("name"), detail: NAME_RULE }]),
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
