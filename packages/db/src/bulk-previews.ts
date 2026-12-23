import {
  imageOcclusionNoteFieldError,
  type PlannedCardMigration,
  type PlannedNewCardCreation,
  type PlannedOrphanedCard,
  type PlannedTrashedCardCollision,
  planNoteTypeConversion,
  sanitizeNoteFields,
  stripHtmlToPlainText,
  validateNoteTypeConversionMapping,
} from "@openstudy/card-runtime";
import {
  applyFindReplaceToNoteFields,
  compileFindReplacePattern,
  computeSortFieldNormalized,
  type NoteFieldDefinition,
  type NoteType,
  type OrphanedCardImpactEntry,
  resolveSortField,
} from "@openstudy/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  type CardReconciliationPlan,
  type NoteCardReconciliationTarget,
  planCollectionNoteCards,
} from "./card-reconciliation";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import { parseJsonSafe } from "./row-mappers";
import { cards, notes } from "./schema";

export function listActiveNoteIdsForCards(
  connection: OpenStudyDatabase,
  collectionId: string,
  cardIds: readonly string[],
): string[] {
  const uniqueCardIds = [...new Set(cardIds)];
  if (uniqueCardIds.length === 0) {
    return [];
  }
  const rows = connection.db
    .select({ noteId: cards.noteId })
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        inArray(cards.id, uniqueCardIds),
        isNull(cards.trashedAt),
      ),
    )
    .all();
  return [...new Set(rows.map((r) => r.noteId))];
}

export function listActiveCardIdsForNotes(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteIds: readonly string[],
): string[] {
  const uniqueNoteIds = [...new Set(noteIds)];
  if (uniqueNoteIds.length === 0) {
    return [];
  }
  const rows = connection.db
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        inArray(cards.noteId, uniqueNoteIds),
        isNull(cards.trashedAt),
      ),
    )
    .all();
  return rows.map((r) => r.id);
}

export interface ChangeNoteTypePlanInput {
  readonly noteIds: readonly string[];
  readonly targetNoteTypeId: string;
  readonly fieldMapping: Readonly<Record<string, string | null>>;
  readonly templateMapping: Readonly<Record<string, string | null>>;
}

export interface PlannedNoteTypeNoteUpdate {
  readonly noteId: string;
  readonly fieldsJson: string;
  readonly sortFieldNormalized: string;
}

export interface BulkChangeNoteTypePlan {
  readonly sourceNoteType: NoteType;
  readonly targetNoteType: NoteType;
  readonly totalSelectedNotes: number;
  readonly noteUpdates: readonly PlannedNoteTypeNoteUpdate[];
  readonly cardMigrations: readonly PlannedCardMigration[];
  readonly trashedCollisions: readonly PlannedTrashedCardCollision[];
  readonly orphanedCards: readonly PlannedOrphanedCard[];
  readonly newCards: readonly PlannedNewCardCreation[];
}

export type ComputeChangeNoteTypePlanResult =
  | { readonly ok: true; readonly plan: BulkChangeNoteTypePlan }
  | {
      readonly ok: false;
      readonly code: "ENTITY_NOT_FOUND" | "INVARIANT_VIOLATION";
      readonly message: string;
      readonly sourceNoteTypes?: readonly { readonly id: string; readonly name: string }[];
    };

export type BulkChangeNoteTypePreview =
  | {
      readonly compatible: true;
      readonly sourceNoteType: {
        readonly id: string;
        readonly name: string;
        readonly kind: NoteType["kind"];
        readonly fields: readonly NoteFieldDefinition[];
        readonly cardTemplates: readonly {
          readonly id: string;
          readonly name: string;
          readonly ordinal: number;
        }[];
      };
      readonly targetNoteType: {
        readonly id: string;
        readonly name: string;
        readonly kind: NoteType["kind"];
        readonly fields: readonly NoteFieldDefinition[];
        readonly cardTemplates: readonly {
          readonly id: string;
          readonly name: string;
          readonly ordinal: number;
        }[];
      };
      readonly totalSelectedNotes: number;
      readonly preservedCardCount: number;
      readonly newCardCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
    }
  | {
      readonly compatible: false;
      readonly reason: string;
      readonly sourceNoteTypes: readonly { readonly id: string; readonly name: string }[];
    };

/**
 * Computes the complete atomic plan for `note.bulk_change_note_type`, shared by both the
 * live preview endpoint and the DB command handler so ADR-0005 Orphaned Card impact preview
 * and execution never diverge.
 */
export function computeBulkChangeNoteTypePlan(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: ChangeNoteTypePlanInput,
): ComputeChangeNoteTypePlanResult {
  const uniqueNoteIds = [...new Set(input.noteIds)];
  if (uniqueNoteIds.length === 0) {
    return {
      ok: false,
      code: "INVARIANT_VIOLATION",
      message: "At least one Note must be selected.",
    };
  }

  const noteRows = connection.db
    .select({
      id: notes.id,
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
      trashedAt: notes.trashedAt,
    })
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, uniqueNoteIds)))
    .all();

  if (noteRows.length !== uniqueNoteIds.length) {
    return {
      ok: false,
      code: "ENTITY_NOT_FOUND",
      message: "One or more selected Notes were not found in this Collection.",
    };
  }

  for (const row of noteRows) {
    if (row.trashedAt !== null) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Cannot change Note Type for trashed Note "${row.id}".`,
      };
    }
  }

  const sourceNoteTypeIds = [...new Set(noteRows.map((row) => row.noteTypeId))];
  if (sourceNoteTypeIds.length > 1) {
    const resolvedTypes = sourceNoteTypeIds.map((ntId) => {
      const nt = getNoteTypeById(connection, collectionId, ntId);
      return { id: ntId, name: nt?.name ?? ntId };
    });
    return {
      ok: false,
      code: "INVARIANT_VIOLATION",
      message:
        "All selected Notes must share the same source Note Type to change Note Type in bulk.",
      sourceNoteTypes: resolvedTypes,
    };
  }

  const sourceNoteTypeId = sourceNoteTypeIds[0];
  if (!sourceNoteTypeId) {
    return {
      ok: false,
      code: "INVARIANT_VIOLATION",
      message: "No source Note Type found.",
    };
  }

  const sourceNoteType = getNoteTypeById(connection, collectionId, sourceNoteTypeId);
  if (!sourceNoteType) {
    return {
      ok: false,
      code: "ENTITY_NOT_FOUND",
      message: `Source Note Type "${sourceNoteTypeId}" not found.`,
    };
  }

  const targetNoteType = getNoteTypeById(connection, collectionId, input.targetNoteTypeId);
  if (!targetNoteType) {
    return {
      ok: false,
      code: "ENTITY_NOT_FOUND",
      message: `Target Note Type "${input.targetNoteTypeId}" not found.`,
    };
  }

  const mappingError = validateNoteTypeConversionMapping(sourceNoteType, targetNoteType, input);
  if (mappingError) return { ok: false, code: "INVARIANT_VIOLATION", message: mappingError };

  const allCardRows = connection.db
    .select({
      id: cards.id,
      noteId: cards.noteId,
      generationKey: cards.generationKey,
      deckId: cards.deckId,
      trashedAt: cards.trashedAt,
      trashReason: cards.trashReason,
    })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), inArray(cards.noteId, uniqueNoteIds)))
    .all();

  const cardsByNoteId = new Map<string, typeof allCardRows>();
  for (const row of allCardRows) {
    const list = cardsByNoteId.get(row.noteId);
    if (list) {
      list.push(row);
    } else {
      cardsByNoteId.set(row.noteId, [row]);
    }
  }

  const noteUpdates: PlannedNoteTypeNoteUpdate[] = [];
  const cardMigrations: PlannedCardMigration[] = [];
  const trashedCollisions: PlannedTrashedCardCollision[] = [];
  const orphanedCards: PlannedOrphanedCard[] = [];
  const newCards: PlannedNewCardCreation[] = [];

  for (const note of noteRows) {
    const converted = planNoteTypeConversion(
      sourceNoteType,
      targetNoteType,
      note.id,
      parseJsonSafe(note.fieldsJson, {}),
      cardsByNoteId.get(note.id) ?? [],
      input,
    );
    if (!converted.ok) return converted;
    noteUpdates.push({
      noteId: note.id,
      fieldsJson: JSON.stringify(converted.fields),
      sortFieldNormalized: computeSortFieldNormalized(targetNoteType.fields, converted.fields),
    });
    cardMigrations.push(...converted.cardMigrations);
    trashedCollisions.push(...converted.trashedCollisions);
    orphanedCards.push(...converted.orphanedCards);
    newCards.push(...converted.newCards);
  }

  return {
    ok: true,
    plan: {
      sourceNoteType,
      targetNoteType,
      totalSelectedNotes: noteRows.length,
      noteUpdates,
      cardMigrations,
      trashedCollisions,
      orphanedCards,
      newCards,
    },
  };
}

/**
 * Live ADR-0005 preview for Browser `Change Note Type` modal.
 */
export function previewBulkChangeNoteType(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: ChangeNoteTypePlanInput,
): BulkChangeNoteTypePreview | null {
  const computed = computeBulkChangeNoteTypePlan(connection, collectionId, input);
  if (!computed.ok) {
    if (computed.sourceNoteTypes) {
      return {
        compatible: false,
        reason: computed.message,
        sourceNoteTypes: computed.sourceNoteTypes,
      };
    }
    return {
      compatible: false,
      reason: computed.message,
      sourceNoteTypes: [],
    };
  }

  const { plan } = computed;
  return {
    compatible: true,
    sourceNoteType: {
      id: plan.sourceNoteType.id,
      name: plan.sourceNoteType.name,
      kind: plan.sourceNoteType.kind,
      fields: plan.sourceNoteType.fields,
      cardTemplates: plan.sourceNoteType.cardTemplates.map((t) => ({
        id: t.id,
        name: t.name,
        ordinal: t.ordinal,
      })),
    },
    targetNoteType: {
      id: plan.targetNoteType.id,
      name: plan.targetNoteType.name,
      kind: plan.targetNoteType.kind,
      fields: plan.targetNoteType.fields,
      cardTemplates: plan.targetNoteType.cardTemplates.map((t) => ({
        id: t.id,
        name: t.name,
        ordinal: t.ordinal,
      })),
    },
    totalSelectedNotes: plan.totalSelectedNotes,
    preservedCardCount: plan.cardMigrations.length,
    newCardCount: plan.newCards.length,
    orphanedCardCount: plan.orphanedCards.length,
    orphanedCards: plan.orphanedCards.map(({ impact }) => impact),
  };
}

export interface FindReplacePreviewInput {
  readonly noteIds: readonly string[];
  readonly find: string;
  readonly replace: string;
  readonly fieldName: string | null;
  readonly useRegex: boolean;
  readonly caseSensitive: boolean;
}

export interface FindReplacePreviewSample {
  readonly noteId: string;
  readonly sortField: string;
  readonly fieldName: string;
  readonly before: string;
  readonly after: string;
  readonly matchCount: number;
}

export type BulkFindReplacePreview =
  | {
      readonly ok: true;
      readonly totalSelectedNotes: number;
      readonly affectedNoteCount: number;
      readonly totalMatchCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
      readonly availableFields: readonly string[];
      readonly samples: readonly FindReplacePreviewSample[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly availableFields: readonly string[];
    };

export interface PlannedFindReplaceNoteUpdate {
  readonly noteId: string;
  /** The stored values the update replaces. */
  readonly previousFieldsJson: string;
  readonly fieldsJson: string;
  readonly sortFieldNormalized: string;
}

export interface BulkFindReplacePlan {
  readonly totalSelectedNotes: number;
  readonly affectedNoteCount: number;
  readonly totalMatchCount: number;
  readonly availableFields: readonly string[];
  readonly samples: readonly FindReplacePreviewSample[];
  readonly noteUpdates: readonly PlannedFindReplaceNoteUpdate[];
  readonly cardPlan: CardReconciliationPlan;
}

export type ComputeFindReplacePlanResult =
  | { readonly ok: true; readonly plan: BulkFindReplacePlan }
  | {
      readonly ok: false;
      readonly code: "ENTITY_NOT_FOUND" | "INVARIANT_VIOLATION";
      readonly message: string;
      readonly availableFields: readonly string[];
    };

const MAX_FIND_REPLACE_PREVIEW_SAMPLES = 25;

/**
 * Computes the complete atomic plan for `note.bulk_find_replace`, shared by both the
 * live preview endpoint and the DB command handler so validation, field sanitization,
 * and ADR-0005 Orphaned Card impact never diverge.
 */
export function computeBulkFindReplacePlan(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: FindReplacePreviewInput,
): ComputeFindReplacePlanResult {
  const uniqueNoteIds = [...new Set(input.noteIds)];
  if (uniqueNoteIds.length === 0) {
    return {
      ok: false,
      code: "INVARIANT_VIOLATION",
      message: "Select at least one Note.",
      availableFields: [],
    };
  }

  const noteRows = connection.db
    .select({
      id: notes.id,
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
      trashedAt: notes.trashedAt,
    })
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, uniqueNoteIds)))
    .all();

  if (noteRows.length !== uniqueNoteIds.length) {
    return {
      ok: false,
      code: "ENTITY_NOT_FOUND",
      message: "One or more selected Notes were not found in this Collection.",
      availableFields: [],
    };
  }

  for (const row of noteRows) {
    if (row.trashedAt !== null) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Cannot run Find & Replace on trashed Note "${row.id}".`,
        availableFields: [],
      };
    }
  }

  const noteTypeCache = new Map<string, NoteType>();
  const availableFieldsSet = new Set<string>();
  for (const row of noteRows) {
    let nt = noteTypeCache.get(row.noteTypeId);
    if (!nt) {
      const loaded = getNoteTypeById(connection, collectionId, row.noteTypeId);
      if (loaded) {
        nt = loaded;
        noteTypeCache.set(row.noteTypeId, loaded);
      }
    }
    if (nt) {
      for (const field of nt.fields) {
        if (field.kind !== "image_occlusion") {
          availableFieldsSet.add(field.name);
        }
      }
    }
  }
  const availableFields = [...availableFieldsSet].sort((a, b) => a.localeCompare(b));

  const compiledRes = compileFindReplacePattern({
    find: input.find,
    useRegex: input.useRegex,
    caseSensitive: input.caseSensitive,
  });
  if (!compiledRes.ok) {
    return {
      ok: false,
      code: "INVARIANT_VIOLATION",
      message: compiledRes.error,
      availableFields,
    };
  }

  let affectedNoteCount = 0;
  let totalMatchCount = 0;
  const samples: FindReplacePreviewSample[] = [];
  const noteUpdates: PlannedFindReplaceNoteUpdate[] = [];
  const changedTargets: NoteCardReconciliationTarget[] = [];

  for (const noteRow of noteRows) {
    const noteType = noteTypeCache.get(noteRow.noteTypeId);
    if (!noteType) {
      continue;
    }
    const rawFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
    const applied = applyFindReplaceToNoteFields({
      fields: rawFields,
      fieldDefinitions: noteType.fields,
      compiled: compiledRes.pattern,
      replace: input.replace,
      fieldName: input.fieldName,
    });

    if (applied.totalMatches === 0) {
      continue;
    }

    totalMatchCount += applied.totalMatches;
    const sanitizedFields = sanitizeNoteFields(noteType, applied.nextFields);

    if (samples.length < MAX_FIND_REPLACE_PREVIEW_SAMPLES) {
      const sortFieldDef = resolveSortField(noteType.fields);
      const sortFieldDisplay =
        stripHtmlToPlainText(rawFields[sortFieldDef?.name ?? ""] ?? "").trim() || "(Empty)";
      for (const change of applied.fieldChanges) {
        if (samples.length < MAX_FIND_REPLACE_PREVIEW_SAMPLES) {
          samples.push({
            noteId: noteRow.id,
            sortField: sortFieldDisplay,
            fieldName: change.fieldName,
            before: change.before,
            after: sanitizedFields[change.fieldName] ?? change.after,
            matchCount: change.matchCount,
          });
        }
      }
    }

    if (applied.changed) {
      const ioError = imageOcclusionNoteFieldError(noteType, sanitizedFields);
      if (ioError) {
        return {
          ok: false,
          code: "INVARIANT_VIOLATION",
          message: ioError,
          availableFields,
        };
      }
      affectedNoteCount += 1;
      noteUpdates.push({
        noteId: noteRow.id,
        previousFieldsJson: noteRow.fieldsJson,
        fieldsJson: JSON.stringify(sanitizedFields),
        sortFieldNormalized: computeSortFieldNormalized(noteType.fields, sanitizedFields),
      });
      changedTargets.push({
        noteId: noteRow.id,
        noteType,
        fields: sanitizedFields,
        noteActive: true,
      });
    }
  }

  const cardPlan = planCollectionNoteCards({ connection, collectionId }, changedTargets);

  return {
    ok: true,
    plan: {
      totalSelectedNotes: noteRows.length,
      affectedNoteCount,
      totalMatchCount,
      availableFields,
      samples,
      noteUpdates,
      cardPlan,
    },
  };
}

/**
 * Live match preview for Browser `Find & Replace` modal (plain text or regex, field scope,
 * case sensitivity, plus ADR-0005 Orphaned Card impact preview).
 */
export function previewBulkFindReplace(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: FindReplacePreviewInput,
): BulkFindReplacePreview {
  const computed = computeBulkFindReplacePlan(connection, collectionId, input);
  if (!computed.ok) {
    return {
      ok: false,
      error: computed.message,
      availableFields: computed.availableFields,
    };
  }

  const { plan } = computed;
  return {
    ok: true,
    totalSelectedNotes: plan.totalSelectedNotes,
    affectedNoteCount: plan.affectedNoteCount,
    totalMatchCount: plan.totalMatchCount,
    orphanedCardCount: plan.cardPlan.orphans.length,
    orphanedCards: plan.cardPlan.orphans,
    availableFields: plan.availableFields,
    samples: plan.samples,
  };
}
