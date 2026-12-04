import { randomUUID } from "node:crypto";
import { cardRuntime, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  findDuplicateNotesBySortField,
  getCollectionByUserId,
  getCollectionOverview,
  getNoteTypeById,
  listActiveDeckIds,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommandErrorCode,
  normalizeTagList,
} from "@openstudy/domain";
import type {
  CheckNoteDuplicateRequest,
  CollectionMutationResult,
  CollectionOverviewData,
  CollectionQueryResult,
  CreateDeckRequest,
  CreateStandardNoteData,
  CreateStandardNoteRequest,
  GeneratedCardSummary,
  MoveDeckRequest,
  NoteDuplicateCheckResult,
  RenameDeckRequest,
} from "./runtime-registry";

export function mapCommandErrorToHttpStatus(code: DomainCommandErrorCode): number {
  switch (code) {
    case "INVALID_COMMAND":
      return 400;
    case "FORBIDDEN":
      return 403;
    case "COLLECTION_NOT_FOUND":
    case "ENTITY_NOT_FOUND":
      return 404;
    case "STALE_BASE_REVISION":
    case "IDEMPOTENCY_CONFLICT":
    case "ENTITY_ALREADY_EXISTS":
      return 409;
    case "INVARIANT_VIOLATION":
      return 422;
  }
}

function isUserActive(database: OpenStudyDatabase, userId: string): boolean {
  const row = database.sqlite
    .query<{ disabled_at: number | null }, [string]>(
      "SELECT disabled_at FROM user WHERE id = ? LIMIT 1",
    )
    .get(userId);
  return Boolean(row && row.disabled_at === null);
}

function resolveUserCollectionId(
  database: OpenStudyDatabase,
  userId: string,
): { ok: true; collectionId: string } | { ok: false; status: number; error: string } {
  if (!isUserActive(database, userId)) {
    return { ok: false, status: 403, error: "Active User account required." };
  }
  const existing = getCollectionByUserId(database, userId);
  if (existing) {
    return { ok: true, collectionId: existing.id };
  }
  const seeded = ensureUserCollectionSeeded(database, userId);
  return { ok: true, collectionId: seeded.collectionId };
}

export function getUserCollectionOverview(
  database: OpenStudyDatabase,
  userId: string,
  now?: number,
): CollectionQueryResult<CollectionOverviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const overview = getCollectionOverview(database, resolved.collectionId, { now });
  if (!overview) {
    return { ok: false, status: 404, error: "Collection not found." };
  }
  return { ok: true, data: overview };
}

export function createCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  let presetId = input.presetId;
  if (!presetId) {
    const overview = getCollectionOverview(database, resolved.collectionId);
    presetId = overview?.defaultPresetId ?? "";
  }

  const deckId = input.id?.trim() || randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();

  const result = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "deck.create",
        payload: {
          id: deckId,
          parentDeckId: input.parentDeckId ?? null,
          name: input.name,
          presetId,
        },
      },
    },
    { actorUserId: userId },
  );

  if (!result.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(result.code),
      code: result.code,
      error: result.message,
      ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
    };
  }

  return {
    ok: true,
    status: result.receipt.replayed ? 200 : 201,
    data: { deckId: result.receipt.entityIds[0] ?? deckId },
    receipt: result.receipt,
  };
}

export function renameCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: RenameDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const result = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "deck.rename",
        payload: {
          id: input.deckId,
          name: input.name,
        },
      },
    },
    { actorUserId: userId },
  );

  if (!result.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(result.code),
      code: result.code,
      error: result.message,
      ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
    };
  }

  return {
    ok: true,
    status: 200,
    data: { deckId: input.deckId },
    receipt: result.receipt,
  };
}

export function moveCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: MoveDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const result = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "deck.move",
        payload: {
          id: input.deckId,
          parentDeckId: input.parentDeckId,
        },
      },
    },
    { actorUserId: userId },
  );

  if (!result.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(result.code),
      code: result.code,
      error: result.message,
      ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
    };
  }

  return {
    ok: true,
    status: 200,
    data: { deckId: input.deckId },
    receipt: result.receipt,
  };
}

export function checkCollectionNoteDuplicate(
  database: OpenStudyDatabase,
  userId: string,
  input: CheckNoteDuplicateRequest,
): CollectionQueryResult<NoteDuplicateCheckResult> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const noteType = getNoteTypeById(database, resolved.collectionId, input.noteTypeId);
  if (!noteType) {
    return { ok: false, status: 404, error: `Note Type "${input.noteTypeId}" not found.` };
  }

  const check = findDuplicateNotesBySortField(
    database,
    resolved.collectionId,
    noteType.id,
    input.sortFieldValue,
  );
  return { ok: true, data: check };
}

export async function createCollectionStandardNote(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateStandardNoteRequest,
): Promise<CollectionMutationResult<CreateStandardNoteData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }

  const noteType = getNoteTypeById(database, resolved.collectionId, input.noteTypeId);
  if (!noteType) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Note Type "${input.noteTypeId}" not found in Collection.`,
    };
  }

  if (noteType.kind !== "standard") {
    return {
      ok: false,
      status: 422,
      code: "INVARIANT_VIOLATION",
      error: `Note Type "${noteType.name}" is not a Standard Note Type.`,
    };
  }

  const activeDeckIds = listActiveDeckIds(database, resolved.collectionId);
  if (!activeDeckIds.has(input.deckId)) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Home Deck "${input.deckId}" not found in Collection.`,
    };
  }

  // 1. Sanitize all Note fields according to NoteType field kinds (Rich Text allowlist, Plain Text preserved)
  const sanitizedFields = sanitizeNoteFields(noteType, input.fields);

  // 2. Deterministically compute generated Cards via @openstudy/card-runtime
  const cardSpecs = await cardRuntime.listCards(noteType, { fields: sanitizedFields });
  if (cardSpecs.length === 0) {
    return {
      ok: false,
      status: 422,
      code: "INVARIANT_VIOLATION",
      error: "Cannot create a Note that generates zero Cards. Fill in the required fields first.",
    };
  }

  // 3. Compute advisory duplicate status BEFORE insert (non-blocking)
  const sortFieldDef =
    noteType.fields.find((field) => field.isSortField) ??
    [...noteType.fields].sort((a, b) => a.ordinal - b.ordinal)[0];
  const sortFieldRaw = sortFieldDef ? (sanitizedFields[sortFieldDef.name] ?? "") : "";
  const duplicateWarning = findDuplicateNotesBySortField(
    database,
    resolved.collectionId,
    noteType.id,
    sortFieldRaw,
  );

  // 4. Resolve Home Deck per generated Card (respecting optional template deckOverrideId when active)
  const generatedCards: GeneratedCardSummary[] = cardSpecs.map((spec) => {
    const effectiveDeckId =
      spec.deckOverrideId && activeDeckIds.has(spec.deckOverrideId)
        ? spec.deckOverrideId
        : input.deckId;
    return {
      id: randomUUID(),
      generationKey: spec.generationKey,
      templateName: spec.templateName,
      deckId: effectiveDeckId,
    };
  });

  const noteId = input.id?.trim() || randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();
  const normalizedTags = normalizeTagList(input.tags);

  // 5. Persist Note + Cards atomically through the Collection-scoped idempotent domain command seam
  const result = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "note.create",
        payload: {
          id: noteId,
          noteTypeId: noteType.id,
          fields: sanitizedFields,
          tags: normalizedTags,
          cards: generatedCards.map((card) => ({
            id: card.id,
            generationKey: card.generationKey,
            deckId: card.deckId,
          })),
        },
      },
    },
    { actorUserId: userId },
  );

  if (!result.ok) {
    return {
      ok: false,
      status: mapCommandErrorToHttpStatus(result.code),
      code: result.code,
      error: result.message,
      ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
    };
  }

  return {
    ok: true,
    status: result.receipt.replayed ? 200 : 201,
    data: {
      noteId: result.receipt.entityIds[0] ?? noteId,
      sanitizedFields,
      tags: normalizedTags,
      generatedCards,
      duplicateWarning,
    },
    receipt: result.receipt,
  };
}
