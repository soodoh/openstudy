import {
  listCardsSync,
  resolveCardTemplateName,
  sanitizeNoteFields,
  stripHtmlToPlainText,
} from "@openstudy/card-runtime";
import {
  applyFindReplaceToNoteFields,
  compileFindReplacePattern,
  type NoteFieldDefinition,
  type NoteType,
  type NoteTypeKind,
  type OrphanedCardImpactEntry,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import { resolveSortFieldNormalized } from "./commands/shared";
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

export interface PlannedCardMigration {
  readonly cardId: string;
  readonly noteId: string;
  readonly previousGenerationKey: string;
  readonly nextGenerationKey: string;
}

export interface PlannedNewCardCreation {
  readonly noteId: string;
  readonly generationKey: string;
  readonly deckOverrideId: string | null;
  readonly siblingDeckIds: readonly string[];
}

export interface PlannedTrashedCardCollision {
  readonly cardId: string;
  readonly noteId: string;
  readonly previousGenerationKey: string;
}

export interface BulkChangeNoteTypePlan {
  readonly sourceNoteType: NoteType;
  readonly targetNoteType: NoteType;
  readonly totalSelectedNotes: number;
  readonly noteUpdates: readonly PlannedNoteTypeNoteUpdate[];
  readonly cardMigrations: readonly PlannedCardMigration[];
  readonly trashedCollisions: readonly PlannedTrashedCardCollision[];
  readonly orphanedCards: readonly OrphanedCardImpactEntry[];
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

function validateImageOcclusionFieldsForNote(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
): string | null {
  for (const field of noteType.fields) {
    if (field.kind !== "image_occlusion") {
      continue;
    }
    const rawValue = fields[field.name] ?? "";
    if (!rawValue.trim()) {
      continue;
    }
    const check = parseImageOcclusionPayload(rawValue);
    if (!check.ok) {
      const firstIssue = check.issues[0];
      return `Invalid Image Occlusion payload in field "${field.name}": ${firstIssue ? `${firstIssue.path ? `${firstIssue.path}: ` : ""}${firstIssue.message}` : "malformed payload."}`;
    }
  }
  return null;
}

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

  const sourceFieldNameSet = new Set(sourceNoteType.fields.map((f) => f.name));
  const targetFieldNameSet = new Set(targetNoteType.fields.map((f) => f.name));
  for (const [targetFieldName, sourceFieldName] of Object.entries(input.fieldMapping)) {
    if (!targetFieldNameSet.has(targetFieldName)) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Unknown target field "${targetFieldName}" on Note Type "${targetNoteType.name}".`,
      };
    }
    if (sourceFieldName !== null && !sourceFieldNameSet.has(sourceFieldName)) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Unknown source field "${sourceFieldName}" on Note Type "${sourceNoteType.name}".`,
      };
    }
  }

  const sourceTemplateIdSet = new Set(sourceNoteType.cardTemplates.map((t) => t.id));
  const targetTemplateIdSet = new Set(targetNoteType.cardTemplates.map((t) => t.id));
  for (const [sourceTplId, targetTplId] of Object.entries(input.templateMapping)) {
    if (!sourceTemplateIdSet.has(sourceTplId)) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Unknown source Card Template "${sourceTplId}" on Note Type "${sourceNoteType.name}".`,
      };
    }
    if (targetTplId !== null && !targetTemplateIdSet.has(targetTplId)) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: `Unknown target Card Template "${targetTplId}" on Note Type "${targetNoteType.name}".`,
      };
    }
  }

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
  const orphanedCards: OrphanedCardImpactEntry[] = [];
  const newCards: PlannedNewCardCreation[] = [];

  const primarySourceTplId = [...sourceNoteType.cardTemplates].sort(
    (a, b) => a.ordinal - b.ordinal,
  )[0]?.id;
  const primaryTargetTplId = [...targetNoteType.cardTemplates].sort(
    (a, b) => a.ordinal - b.ordinal,
  )[0]?.id;

  for (const noteRow of noteRows) {
    const rawFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
    const remapped: Record<string, string> = {};
    for (const targetField of targetNoteType.fields) {
      const sourceFieldName = Object.hasOwn(input.fieldMapping, targetField.name)
        ? (input.fieldMapping[targetField.name] ?? null)
        : null;
      remapped[targetField.name] =
        sourceFieldName !== null ? (rawFields[sourceFieldName] ?? "") : "";
    }

    const sanitizedFields = sanitizeNoteFields(targetNoteType, remapped);
    const ioError = validateImageOcclusionFieldsForNote(targetNoteType, sanitizedFields);
    if (ioError) {
      return { ok: false, code: "INVARIANT_VIOLATION", message: ioError };
    }

    const sortFieldNormalized = resolveSortFieldNormalized(targetNoteType.fields, sanitizedFields);
    noteUpdates.push({
      noteId: noteRow.id,
      fieldsJson: JSON.stringify(sanitizedFields),
      sortFieldNormalized,
    });

    const expectedSpecs = listCardsSync(targetNoteType, { fields: sanitizedFields });
    const expectedByKey = new Map(expectedSpecs.map((spec) => [spec.generationKey, spec]));
    const noteCards = cardsByNoteId.get(noteRow.id) ?? [];
    const activeCards = noteCards
      .filter((c) => c.trashedAt === null)
      .sort((a, b) => a.generationKey.localeCompare(b.generationKey));
    const trashedCards = noteCards.filter((c) => c.trashedAt !== null);

    const siblingDeckIds = [
      ...activeCards.map((c) => c.deckId),
      ...trashedCards.map((c) => c.deckId),
    ];

    const claimedTargetKeys = new Set<string>();
    const migratedActiveCardIds = new Set<string>();

    const migrateStandardToStandard = () => {
      for (const activeCard of activeCards) {
        const mappedTargetId = input.templateMapping[activeCard.generationKey] ?? null;
        if (
          mappedTargetId !== null &&
          expectedByKey.has(mappedTargetId) &&
          !claimedTargetKeys.has(mappedTargetId)
        ) {
          claimedTargetKeys.add(mappedTargetId);
          migratedActiveCardIds.add(activeCard.id);
          cardMigrations.push({
            cardId: activeCard.id,
            noteId: noteRow.id,
            previousGenerationKey: activeCard.generationKey,
            nextGenerationKey: mappedTargetId,
          });
        }
      }
    };

    const migrateSameGeneratedKind = () => {
      const primaryUnmapped =
        primarySourceTplId !== undefined &&
        Object.hasOwn(input.templateMapping, primarySourceTplId) &&
        input.templateMapping[primarySourceTplId] === null;
      if (!primaryUnmapped) {
        for (const activeCard of activeCards) {
          if (
            expectedByKey.has(activeCard.generationKey) &&
            !claimedTargetKeys.has(activeCard.generationKey)
          ) {
            claimedTargetKeys.add(activeCard.generationKey);
            migratedActiveCardIds.add(activeCard.id);
            cardMigrations.push({
              cardId: activeCard.id,
              noteId: noteRow.id,
              previousGenerationKey: activeCard.generationKey,
              nextGenerationKey: activeCard.generationKey,
            });
          }
        }
      }
    };

    const migrateStandardToGenerated = () => {
      const firstExpected = expectedSpecs[0];
      if (firstExpected && primaryTargetTplId) {
        const mappedSourceCard = activeCards.find(
          (card) => input.templateMapping[card.generationKey] === primaryTargetTplId,
        );
        if (mappedSourceCard) {
          claimedTargetKeys.add(firstExpected.generationKey);
          migratedActiveCardIds.add(mappedSourceCard.id);
          cardMigrations.push({
            cardId: mappedSourceCard.id,
            noteId: noteRow.id,
            previousGenerationKey: mappedSourceCard.generationKey,
            nextGenerationKey: firstExpected.generationKey,
          });
        }
      }
    };

    const migrateGeneratedToStandard = () => {
      const mappedTargetId =
        primarySourceTplId !== undefined
          ? (input.templateMapping[primarySourceTplId] ?? null)
          : null;
      const firstActive = activeCards[0];
      if (mappedTargetId && expectedByKey.has(mappedTargetId) && firstActive) {
        claimedTargetKeys.add(mappedTargetId);
        migratedActiveCardIds.add(firstActive.id);
        cardMigrations.push({
          cardId: firstActive.id,
          noteId: noteRow.id,
          previousGenerationKey: firstActive.generationKey,
          nextGenerationKey: mappedTargetId,
        });
      }
    };

    const sourceKind: NoteTypeKind = sourceNoteType.kind;
    const targetKind: NoteTypeKind = targetNoteType.kind;
    switch (sourceKind) {
      case "standard":
        switch (targetKind) {
          case "standard":
            migrateStandardToStandard();
            break;
          case "cloze":
          case "image_occlusion":
            migrateStandardToGenerated();
            break;
          case "programmable":
            break;
          default: {
            const exhaustive: never = targetKind;
            throw new Error(`Unhandled target NoteTypeKind: ${String(exhaustive)}`);
          }
        }
        break;
      case "cloze":
        switch (targetKind) {
          case "standard":
            migrateGeneratedToStandard();
            break;
          case "cloze":
            migrateSameGeneratedKind();
            break;
          case "image_occlusion":
          case "programmable":
            break;
          default: {
            const exhaustive: never = targetKind;
            throw new Error(`Unhandled target NoteTypeKind: ${String(exhaustive)}`);
          }
        }
        break;
      case "image_occlusion":
        switch (targetKind) {
          case "standard":
            migrateGeneratedToStandard();
            break;
          case "image_occlusion":
            migrateSameGeneratedKind();
            break;
          case "cloze":
          case "programmable":
            break;
          default: {
            const exhaustive: never = targetKind;
            throw new Error(`Unhandled target NoteTypeKind: ${String(exhaustive)}`);
          }
        }
        break;
      case "programmable":
        break;
      default: {
        const exhaustive: never = sourceKind;
        throw new Error(`Unhandled source NoteTypeKind: ${String(exhaustive)}`);
      }
    }

    // Any active Card not migrated becomes an Orphaned Card (ADR-0005)
    for (const activeCard of activeCards) {
      if (!migratedActiveCardIds.has(activeCard.id)) {
        orphanedCards.push({
          cardId: activeCard.id,
          noteId: noteRow.id,
          generationKey: activeCard.generationKey,
          templateName: resolveCardTemplateName(sourceNoteType, activeCard.generationKey),
          deckId: activeCard.deckId,
        });
      }
    }

    // Any expected target Card not satisfied by a migrated Card will be created as New
    const newlyNeededKeys = new Set<string>();
    for (const spec of expectedSpecs) {
      if (!claimedTargetKeys.has(spec.generationKey)) {
        newlyNeededKeys.add(spec.generationKey);
        newCards.push({
          noteId: noteRow.id,
          generationKey: spec.generationKey,
          deckOverrideId: spec.deckOverrideId,
          siblingDeckIds,
        });
      }
    }

    // Detect any already-trashed Cards on this Note whose generationKey would collide with a target key
    for (const trashedCard of trashedCards) {
      if (
        claimedTargetKeys.has(trashedCard.generationKey) ||
        newlyNeededKeys.has(trashedCard.generationKey)
      ) {
        trashedCollisions.push({
          cardId: trashedCard.id,
          noteId: noteRow.id,
          previousGenerationKey: trashedCard.generationKey,
        });
      }
    }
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
    orphanedCards: plan.orphanedCards,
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

const MAX_FIND_REPLACE_PREVIEW_SAMPLES = 25;

/**
 * Live match preview for Browser `Find & Replace` modal (plain text or regex, field scope,
 * case sensitivity, plus ADR-0005 Orphaned Card impact preview).
 */
export function previewBulkFindReplace(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: FindReplacePreviewInput,
): BulkFindReplacePreview {
  const uniqueNoteIds = [...new Set(input.noteIds)];
  if (uniqueNoteIds.length === 0) {
    return { ok: false, error: "Select at least one Note.", availableFields: [] };
  }

  const noteRows = connection.db
    .select({
      id: notes.id,
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
      sortFieldNormalized: notes.sortFieldNormalized,
    })
    .from(notes)
    .where(
      and(
        eq(notes.collectionId, collectionId),
        inArray(notes.id, uniqueNoteIds),
        isNull(notes.trashedAt),
      ),
    )
    .all();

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
      error: compiledRes.error,
      availableFields,
    };
  }

  const activeCardRows =
    noteRows.length > 0
      ? connection.db
          .select({
            id: cards.id,
            noteId: cards.noteId,
            generationKey: cards.generationKey,
            deckId: cards.deckId,
          })
          .from(cards)
          .where(
            and(
              eq(cards.collectionId, collectionId),
              inArray(
                cards.noteId,
                noteRows.map((n) => n.id),
              ),
              isNull(cards.trashedAt),
            ),
          )
          .all()
      : [];

  const activeCardsByNoteId = new Map<string, typeof activeCardRows>();
  for (const cardRow of activeCardRows) {
    const list = activeCardsByNoteId.get(cardRow.noteId);
    if (list) {
      list.push(cardRow);
    } else {
      activeCardsByNoteId.set(cardRow.noteId, [cardRow]);
    }
  }

  let affectedNoteCount = 0;
  let totalMatchCount = 0;
  const samples: FindReplacePreviewSample[] = [];
  const orphanedCards: OrphanedCardImpactEntry[] = [];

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
    const sanitized = sanitizeNoteFields(noteType, applied.nextFields);
    if (applied.changed) {
      affectedNoteCount += 1;
    }

    const sortFieldDef =
      noteType.fields.find((f) => f.isSortField) ??
      [...noteType.fields].sort((a, b) => a.ordinal - b.ordinal)[0];
    const sortFieldDisplay =
      stripHtmlToPlainText(rawFields[sortFieldDef?.name ?? ""] ?? "").trim() || "(Empty)";

    for (const change of applied.fieldChanges) {
      if (samples.length < MAX_FIND_REPLACE_PREVIEW_SAMPLES) {
        samples.push({
          noteId: noteRow.id,
          sortField: sortFieldDisplay,
          fieldName: change.fieldName,
          before: change.before,
          after: sanitized[change.fieldName] ?? change.after,
          matchCount: change.matchCount,
        });
      }
    }

    if (applied.changed) {
      const kind: NoteTypeKind = noteType.kind;
      switch (kind) {
        case "standard":
        case "cloze":
        case "image_occlusion": {
          const expectedSpecs = listCardsSync(noteType, { fields: sanitized });
          const expectedKeys = new Set(expectedSpecs.map((spec) => spec.generationKey));
          for (const activeCard of activeCardsByNoteId.get(noteRow.id) ?? []) {
            if (!expectedKeys.has(activeCard.generationKey)) {
              orphanedCards.push({
                cardId: activeCard.id,
                noteId: noteRow.id,
                generationKey: activeCard.generationKey,
                templateName: resolveCardTemplateName(noteType, activeCard.generationKey),
                deckId: activeCard.deckId,
              });
            }
          }
          break;
        }
        case "programmable":
          break;
        default: {
          const exhaustive: never = kind;
          throw new Error(`Unhandled NoteTypeKind: ${String(exhaustive)}`);
        }
      }
    }
  }

  return {
    ok: true,
    totalSelectedNotes: noteRows.length,
    affectedNoteCount,
    totalMatchCount,
    orphanedCardCount: orphanedCards.length,
    orphanedCards,
    availableFields,
    samples,
  };
}
