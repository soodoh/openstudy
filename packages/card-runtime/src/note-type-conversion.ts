import {
  type Card,
  type NoteType,
  type NoteTypeKind,
  type OrphanedCardImpactEntry,
  parseImageOcclusionPayload,
} from "@openstudy/domain";
import { listCardsSync, resolveCardTemplateName } from "./runtime";
import { sanitizeNoteFields } from "./sanitize";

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

interface ConversionMapping {
  readonly fieldMapping: Readonly<Record<string, string | null>>;
  readonly templateMapping: Readonly<Record<string, string | null>>;
}

export function imageOcclusionNoteFieldError(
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

export function validateNoteTypeConversionMapping(
  sourceNoteType: NoteType,
  targetNoteType: NoteType,
  input: ConversionMapping,
): string | null {
  const sourceFieldNameSet = new Set(sourceNoteType.fields.map((f) => f.name));
  const targetFieldNameSet = new Set(targetNoteType.fields.map((f) => f.name));
  for (const [targetFieldName, sourceFieldName] of Object.entries(input.fieldMapping)) {
    if (!targetFieldNameSet.has(targetFieldName)) {
      return `Unknown target field "${targetFieldName}" on Note Type "${targetNoteType.name}".`;
    }
    if (sourceFieldName !== null && !sourceFieldNameSet.has(sourceFieldName)) {
      return `Unknown source field "${sourceFieldName}" on Note Type "${sourceNoteType.name}".`;
    }
  }

  const sourceTemplateIdSet = new Set(sourceNoteType.cardTemplates.map((t) => t.id));
  const targetTemplateIdSet = new Set(targetNoteType.cardTemplates.map((t) => t.id));
  for (const [sourceTplId, targetTplId] of Object.entries(input.templateMapping)) {
    if (!sourceTemplateIdSet.has(sourceTplId)) {
      return `Unknown source Card Template "${sourceTplId}" on Note Type "${sourceNoteType.name}".`;
    }
    if (targetTplId !== null && !targetTemplateIdSet.has(targetTplId)) {
      return `Unknown target Card Template "${targetTplId}" on Note Type "${targetNoteType.name}".`;
    }
  }

  return null;
}

export function planNoteTypeConversion(
  sourceNoteType: NoteType,
  targetNoteType: NoteType,
  noteId: string,
  rawFields: Readonly<Record<string, string>>,
  noteCards: readonly Pick<Card, "id" | "generationKey" | "deckId" | "trashedAt">[],
  input: ConversionMapping,
) {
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

  const remapped: Record<string, string> = {};
  for (const targetField of targetNoteType.fields) {
    const sourceFieldName = Object.hasOwn(input.fieldMapping, targetField.name)
      ? (input.fieldMapping[targetField.name] ?? null)
      : null;
    remapped[targetField.name] = sourceFieldName !== null ? (rawFields[sourceFieldName] ?? "") : "";
  }

  const sanitizedFields = sanitizeNoteFields(targetNoteType, remapped);
  const ioError = imageOcclusionNoteFieldError(targetNoteType, sanitizedFields);
  if (ioError) {
    return { ok: false, code: "INVARIANT_VIOLATION", message: ioError } as const;
  }

  const expectedSpecs = listCardsSync(targetNoteType, { fields: sanitizedFields });
  const expectedByKey = new Map(expectedSpecs.map((spec) => [spec.generationKey, spec]));
  const activeCards = noteCards
    .filter((c) => c.trashedAt === null)
    .sort((a, b) => a.generationKey.localeCompare(b.generationKey));
  const trashedCards = noteCards
    .filter((c) => c.trashedAt !== null)
    .sort((a, b) => a.generationKey.localeCompare(b.generationKey));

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
          noteId: noteId,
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
            noteId: noteId,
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
          noteId: noteId,
          previousGenerationKey: mappedSourceCard.generationKey,
          nextGenerationKey: firstExpected.generationKey,
        });
      }
    }
  };

  const migrateGeneratedToStandard = () => {
    const mappedTargetId =
      primarySourceTplId !== undefined ? (input.templateMapping[primarySourceTplId] ?? null) : null;
    const firstActive = activeCards[0];
    if (mappedTargetId && expectedByKey.has(mappedTargetId) && firstActive) {
      claimedTargetKeys.add(mappedTargetId);
      migratedActiveCardIds.add(firstActive.id);
      cardMigrations.push({
        cardId: firstActive.id,
        noteId: noteId,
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
        noteId: noteId,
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
        noteId: noteId,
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
        noteId: noteId,
        previousGenerationKey: trashedCard.generationKey,
      });
    }
  }
  return {
    ok: true,
    fields: sanitizedFields,
    cardMigrations,
    trashedCollisions,
    orphanedCards,
    newCards,
  } as const;
}

export function orphanedConversionKey(
  key: string,
  cardId: string,
  claimedKeys: ReadonlySet<string>,
): string {
  return claimedKeys.has(key) ? `orphan:${key}:${cardId}` : key;
}

export function trashedConversionKey(key: string, cardId: string): string {
  return `trashed:${key}:${cardId}`;
}
