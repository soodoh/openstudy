import { randomUUID } from "node:crypto";
import { planNoteCards, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  executeCollectionCommand,
  findDuplicateNotesBySortField,
  getCollectionByUserId,
  getCollectionOverview,
  getNoteDetailById,
  getNoteTypeById,
  listActiveDeckIds,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  type Collection,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  normalizeTagList,
  parseImageOcclusionPayload,
  resolveSortField,
} from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
import { mapCommandFailure } from "./route-helpers";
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
  NoteDetailData,
  NoteDuplicateCheckResult,
  RenameDeckRequest,
  UnburyDeckRequest,
  UpdateCollectionPreferencesRequest,
  UpdateNoteRequest,
} from "./runtime-registry";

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
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  let presetId = input.presetId;
  if (!presetId) {
    const overview = getCollectionOverview(database, resolved.collectionId);
    const parentDeck = input.parentDeckId
      ? overview?.decks.find((deck) => deck.id === input.parentDeckId)
      : undefined;
    presetId = parentDeck?.presetId ?? overview?.defaultPresetId ?? "";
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
    return mapCommandFailure(result);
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
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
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
    return mapCommandFailure(result);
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
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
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
    return mapCommandFailure(result);
  }

  return {
    ok: true,
    status: 200,
    data: { deckId: input.deckId },
    receipt: result.receipt,
  };
}

export function unburyCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: UnburyDeckRequest,
): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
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
        type: "deck.unbury",
        payload: {
          id: input.deckId,
        },
      },
    },
    { actorUserId: userId, now: input.now },
  );

  if (!result.ok) {
    return mapCommandFailure(result);
  }

  return {
    ok: true,
    status: 200,
    data: { unburiedCardIds: result.receipt.entityIds },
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
    input.excludeNoteId,
  );
  return { ok: true, data: check };
}

export interface CreateCollectionNoteOptions {
  /**
   * Chooses each generated Card's ID from its generation key (random by default). A caller
   * that retries with the same Note ID and `operationId` must choose the same Card IDs so
   * the command receipt replays instead of conflicting.
   */
  readonly cardId?: (generationKey: string) => string;
}

export async function createCollectionNote(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateStandardNoteRequest,
  options: CreateCollectionNoteOptions = {},
): Promise<CollectionMutationResult<CreateStandardNoteData>> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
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

  if (
    noteType.kind !== "standard" &&
    noteType.kind !== "cloze" &&
    noteType.kind !== "image_occlusion"
  ) {
    return {
      ok: false,
      status: 422,
      code: "INVARIANT_VIOLATION",
      error: `Note Type "${noteType.name}" (${noteType.kind}) is not yet supported for Note creation.`,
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

  // 1. Sanitize all Note fields according to NoteType field kinds (Rich Text / Cloze Text allowlist, Plain Text preserved)
  const sanitizedFields = sanitizeNoteFields(noteType, input.fields);

  // 1b. Validate structured Image Occlusion payloads when present
  for (const field of noteType.fields) {
    if (field.kind !== "image_occlusion") {
      continue;
    }
    const rawValue = sanitizedFields[field.name] ?? "";
    if (!rawValue.trim()) {
      continue;
    }
    const check = parseImageOcclusionPayload(rawValue);
    if (!check.ok) {
      const firstIssue = check.issues[0];
      return {
        ok: false,
        status: 422,
        code: "INVARIANT_VIOLATION",
        error: `Invalid Image Occlusion payload in field "${field.name}": ${firstIssue ? `${firstIssue.path ? `${firstIssue.path}: ` : ""}${firstIssue.message}` : "malformed payload."}`,
      };
    }
  }

  // 2. Deterministically compute generated Cards via @openstudy/card-runtime
  const noteId = input.id?.trim() || randomUUID();
  const cardPlan = planNoteCards({
    noteId,
    noteType,
    fields: sanitizedFields,
    existingCards: [],
    noteActive: true,
    decks: { activeIds: activeDeckIds, defaultDeckId: null },
    preferredDeckId: input.deckId,
  });
  const cardSpecs = cardPlan.specs;
  if (cardSpecs.length === 0) {
    return {
      ok: false,
      status: 422,
      code: "INVARIANT_VIOLATION",
      error:
        noteType.kind === "cloze"
          ? "Cannot create a Cloze Note with zero cloze deletions. Wrap at least one answer with {{c1::...}}."
          : noteType.kind === "image_occlusion"
            ? "Cannot create an Image Occlusion Note with zero occlusion shapes. Upload a base image and draw at least one mask shape."
            : "Cannot create a Note that generates zero Cards. Fill in the required fields first.",
    };
  }

  // 3. Compute advisory duplicate status BEFORE insert (non-blocking)
  const sortFieldDef = resolveSortField(noteType.fields);
  const sortFieldRaw = sortFieldDef ? (sanitizedFields[sortFieldDef.name] ?? "") : "";
  const duplicateWarning = findDuplicateNotesBySortField(
    database,
    resolved.collectionId,
    noteType.id,
    sortFieldRaw,
  );

  // 4. Resolve Home Deck per generated Card (respecting optional template deckOverrideId when active)
  const generatedCards: GeneratedCardSummary[] = cardPlan.create.map(({ spec, deckId }) => ({
    id: options.cardId?.(spec.generationKey) ?? randomUUID(),
    generationKey: spec.generationKey,
    templateName: spec.templateName,
    // The preferred Deck is active, so the plan always resolves one.
    deckId: deckId ?? input.deckId,
  }));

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
    return mapCommandFailure(result);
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

export function getUserNoteDetail(
  database: OpenStudyDatabase,
  userId: string,
  noteId: string,
): CollectionQueryResult<NoteDetailData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const detail = getNoteDetailById(database, resolved.collectionId, noteId);
  if (!detail) {
    return { ok: false, status: 404, error: `Note "${noteId}" not found.` };
  }
  return { ok: true, data: detail };
}

export function updateCollectionNote(
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "note.update",
        payload: {
          id: input.noteId,
          ...(input.fields !== undefined ? { fields: input.fields } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.defaultDeckId !== undefined ? { defaultDeckId: input.defaultDeckId } : {}),
          ...(input.confirmOrphanCards !== undefined
            ? { confirmOrphanCards: input.confirmOrphanCards }
            : {}),
        },
      },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function updateCollectionPreferences(
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateCollectionPreferencesRequest,
): CollectionMutationResult<{ readonly collection: Collection }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const payload = {
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
    ...(input.dayRolloverHour !== undefined ? { dayRolloverHour: input.dayRolloverHour } : {}),
    ...(input.trashRetentionDays !== undefined
      ? { trashRetentionDays: input.trashRetentionDays }
      : {}),
    ...(input.unusedMediaCleanupEnabled !== undefined
      ? { unusedMediaCleanupEnabled: input.unusedMediaCleanupEnabled }
      : {}),
    ...(input.unusedMediaCleanupHour !== undefined
      ? { unusedMediaCleanupHour: input.unusedMediaCleanupHour }
      : {}),
    ...(input.unusedMediaGraceHours !== undefined
      ? { unusedMediaGraceHours: input.unusedMediaGraceHours }
      : {}),
    ...(input.uiPreferences !== undefined ? { uiPreferences: input.uiPreferences } : {}),
  };

  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "collection.update_preferences",
        payload,
      },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }

  const updated = getCollectionByUserId(database, userId);
  if (!updated) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  return {
    ok: true,
    status: 200,
    data: { collection: updated },
    receipt: res.receipt,
  };
}
