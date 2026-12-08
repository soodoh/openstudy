import { randomUUID } from "node:crypto";
import { planNoteCards, sanitizeNoteFields } from "@openstudy/card-runtime";
import {
  findDuplicateNotesBySortField,
  getCollectionByUserId,
  getCollectionOverview,
  getNoteDetailById,
  getNoteTypeById,
  listActiveDeckIds,
} from "@openstudy/db";
import {
  type Collection,
  type DomainCommand,
  type DomainCommandReceipt,
  type DomainCommandResult,
  normalizeTagList,
  parseImageOcclusionPayload,
  resolveSortField,
} from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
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
  PatchDeckRequest,
  RenameDeckRequest,
  UnburyDeckRequest,
  UpdateCollectionPreferencesRequest,
  UpdateNoteRequest,
} from "./runtime-registry";

export function getUserCollectionOverview(
  ctx: CollectionContext,
  now?: number,
): CollectionQueryResult<CollectionOverviewData> {
  const overview = getCollectionOverview(ctx.database, ctx.collectionId, { now });
  if (!overview) {
    return { ok: false, status: 404, error: "Collection not found." };
  }
  return { ok: true, data: overview };
}

export function createCollectionDeck(
  ctx: CollectionContext,
  input: CreateDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  let presetId = input.presetId;
  if (!presetId) {
    const overview = getCollectionOverview(ctx.database, ctx.collectionId);
    const parentDeck = input.parentDeckId
      ? overview?.decks.find((deck) => deck.id === input.parentDeckId)
      : undefined;
    presetId = parentDeck?.presetId ?? overview?.defaultPresetId ?? "";
  }

  const deckId = input.id?.trim() || randomUUID();

  const result = ctx.run(
    {
      type: "deck.create",
      payload: {
        id: deckId,
        parentDeckId: input.parentDeckId ?? null,
        name: input.name,
        presetId,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: RenameDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const result = ctx.run(
    {
      type: "deck.rename",
      payload: {
        id: input.deckId,
        name: input.name,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: MoveDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const result = ctx.run(
    {
      type: "deck.move",
      payload: {
        id: input.deckId,
        parentDeckId: input.parentDeckId,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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

export type DeckPatchStep = "rename" | "move" | "settings";

/**
 * A Deck patch's result: the last step's receipt, or the step that failed and its domain failure.
 * It carries no HTTP status: the app and `/api/v1` map a failed step differently.
 */
export type DeckPatchOutcome =
  | { readonly ok: true; readonly receipt: DomainCommandReceipt }
  | {
      readonly ok: false;
      readonly step: DeckPatchStep;
      readonly failure: Extract<DomainCommandResult, { ok: false }>;
    };

const DECK_PATCH_OPERATION_SUFFIX: Readonly<Record<DeckPatchStep, string>> = {
  rename: "rename",
  move: "move",
  settings: "update",
};

/**
 * Renames, moves, then updates a Deck's settings (only the members present), all or nothing.
 * With more than one step and an `operationId`, the steps use `<operationId>:rename`, `:move`,
 * and `:update`, so a retry replays every step; a single step uses `operationId` as is. A
 * non-null `baseRevision` checks the first step, and each later step checks the revision the
 * previous one produced. An empty patch is the caller's error and throws.
 */
export function patchCollectionDeck(
  ctx: CollectionContext,
  input: PatchDeckRequest,
): DeckPatchOutcome {
  const id = input.deckId;
  const steps: { readonly step: DeckPatchStep; readonly command: DomainCommand }[] = [];
  if (input.name !== undefined) {
    steps.push({
      step: "rename",
      command: { type: "deck.rename", payload: { id, name: input.name } },
    });
  }
  if (input.parentDeckId !== undefined) {
    steps.push({
      step: "move",
      command: { type: "deck.move", payload: { id, parentDeckId: input.parentDeckId } },
    });
  }
  if (input.presetId !== undefined || input.overrides !== undefined) {
    steps.push({
      step: "settings",
      command: {
        type: "deck.update",
        payload: {
          id,
          ...(input.presetId !== undefined ? { presetId: input.presetId } : {}),
          ...(input.overrides !== undefined ? { overrides: input.overrides } : {}),
        },
      },
    });
  }
  if (steps.length === 0) throw new Error("A Deck patch needs at least one member.");

  return ctx.atomically((): DeckPatchOutcome => {
    let baseRevision = input.baseRevision;
    let receipt: DomainCommandReceipt | undefined;
    for (const { step, command } of steps) {
      const operationId =
        steps.length > 1 && input.operationId
          ? `${input.operationId}:${DECK_PATCH_OPERATION_SUFFIX[step]}`
          : input.operationId;
      const result = ctx.run(command, { operationId, baseRevision });
      if (!result.ok) return { ok: false, step, failure: result };
      receipt = result.receipt;
      if (baseRevision !== undefined && baseRevision !== null) {
        baseRevision = result.receipt.resultingRevision;
      }
    }
    if (!receipt) throw new Error("A Deck patch ran no step.");
    return { ok: true, receipt };
  });
}

export function unburyCollectionDeck(
  ctx: CollectionContext,
  input: UnburyDeckRequest,
): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }> {
  const result = ctx.run(
    {
      type: "deck.unbury",
      payload: {
        id: input.deckId,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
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
  ctx: CollectionContext,
  input: CheckNoteDuplicateRequest,
): CollectionQueryResult<NoteDuplicateCheckResult> {
  const noteType = getNoteTypeById(ctx.database, ctx.collectionId, input.noteTypeId);
  if (!noteType) {
    return { ok: false, status: 404, error: `Note Type "${input.noteTypeId}" not found.` };
  }

  const check = findDuplicateNotesBySortField(
    ctx.database,
    ctx.collectionId,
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
  ctx: CollectionContext,
  input: CreateStandardNoteRequest,
  options: CreateCollectionNoteOptions = {},
): Promise<CollectionMutationResult<CreateStandardNoteData>> {
  const noteType = getNoteTypeById(ctx.database, ctx.collectionId, input.noteTypeId);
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

  const activeDeckIds = listActiveDeckIds(ctx.database, ctx.collectionId);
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
    ctx.database,
    ctx.collectionId,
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

  const normalizedTags = normalizeTagList(input.tags);

  // 5. Persist Note + Cards atomically through the Collection-scoped idempotent domain command seam
  const result = ctx.run(
    {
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
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  noteId: string,
): CollectionQueryResult<NoteDetailData> {
  const detail = getNoteDetailById(ctx.database, ctx.collectionId, noteId);
  if (!detail) {
    return { ok: false, status: 404, error: `Note "${noteId}" not found.` };
  }
  return { ok: true, data: detail };
}

export function updateCollectionNote(
  ctx: CollectionContext,
  input: UpdateNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const res = ctx.run(
    {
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
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function updateCollectionPreferences(
  ctx: CollectionContext,
  input: UpdateCollectionPreferencesRequest,
): CollectionMutationResult<{ readonly collection: Collection }> {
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

  const res = ctx.run(
    {
      type: "collection.update_preferences",
      payload,
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }

  const updated = getCollectionByUserId(ctx.database, ctx.userId);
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
