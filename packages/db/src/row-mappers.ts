import {
  type BuiltInNoteTypeKind,
  type BuryKind,
  type Card,
  type CardQueueState,
  type CardTemplate,
  type CardTrashReason,
  type Collection,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  type Deck,
  type DeckOverrides,
  type DeckPreset,
  type DeckPresetConfig,
  type FilteredDeck,
  type FilteredDeckCramDelays,
  type FilteredDeckFilter,
  type MediaAsset,
  type Note,
  type NoteFieldDefinition,
  type NoteType,
  type NoteTypeKind,
  normalizeCollectionUiPreferences,
  type Review,
  type ReviewKind,
  type ReviewRating,
  type ReviewStateBeforeSnapshot,
  type SchedulingState,
} from "@openstudy/domain";
import type {
  cards,
  cardTemplates,
  collections,
  deckPresets,
  decks,
  filteredDecks,
  mediaAssets,
  notes,
  noteTypes,
  reviews,
} from "./schema";

export function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapCollectionRow(row: typeof collections.$inferSelect): Collection {
  return {
    id: row.id,
    userId: row.userId,
    timezone: row.timezone,
    timezoneAutomatic: row.timezoneAutomatic,
    dayRolloverHour: row.dayRolloverHour,
    trashRetentionDays: row.trashRetentionDays,
    unusedMediaCleanupEnabled: row.unusedMediaCleanupEnabled,
    unusedMediaCleanupHour: row.unusedMediaCleanupHour,
    unusedMediaGraceHours: row.unusedMediaGraceHours,
    uiPreferences: normalizeCollectionUiPreferences(
      parseJsonSafe<unknown>(row.uiPreferencesJson, {}),
    ),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapDeckPresetRow(row: typeof deckPresets.$inferSelect): DeckPreset {
  return {
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    isDefault: row.isDefault,
    config: parseJsonSafe<DeckPresetConfig>(row.configJson, DEFAULT_DECK_PRESET_CONFIG),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapDeckRow(row: typeof decks.$inferSelect): Deck {
  return {
    id: row.id,
    collectionId: row.collectionId,
    parentDeckId: row.parentDeckId,
    name: row.name,
    presetId: row.presetId,
    isDefault: row.isDefault,
    overrides: parseJsonSafe<DeckOverrides>(row.overridesJson, {}),
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapFilteredDeckRow(row: typeof filteredDecks.$inferSelect): FilteredDeck {
  return {
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    filters: parseJsonSafe<FilteredDeckFilter[]>(row.filtersJson, []),
    reschedule: row.reschedule,
    cramDelays: parseJsonSafe<FilteredDeckCramDelays>(
      row.cramDelaysJson,
      DEFAULT_FILTERED_DECK_CRAM_DELAYS,
    ),
    lastBuiltAt: row.lastBuiltAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapCardSchedulingRow(row: typeof cards.$inferSelect): SchedulingState {
  return {
    state: row.state as CardQueueState,
    dueAt: row.dueAt,
    dueDay: row.dueDay,
    newPosition: row.newPosition,
    stepIndex: row.stepIndex,
    stability: row.stability,
    difficulty: row.difficulty,
    reps: row.reps,
    lapses: row.lapses,
    scheduledDays: row.scheduledDays,
    lastReviewAt: row.lastReviewAt,
    lastReviewStudyDay: row.lastReviewStudyDay,
    suspended: row.suspended,
    buriedUntilDay: row.buriedUntilDay,
    buryKind: (row.buryKind as BuryKind | null) ?? null,
    filteredDeckId: row.filteredDeckId,
    filteredOrder: row.filteredOrder,
    filteredCramDueAt: row.filteredCramDueAt,
  };
}

export function mapNoteRow(row: typeof notes.$inferSelect, tags: readonly string[]): Note {
  const { fieldsJson, ...note } = row;
  return { ...note, fields: parseJsonSafe<Record<string, string>>(fieldsJson, {}), tags };
}

export function mapCardRow(row: typeof cards.$inferSelect): Card {
  return {
    id: row.id,
    collectionId: row.collectionId,
    noteId: row.noteId,
    generationKey: row.generationKey,
    deckId: row.deckId,
    scheduling: mapCardSchedulingRow(row),
    trashedAt: row.trashedAt,
    trashReason: (row.trashReason as CardTrashReason | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapCardTemplateRow(row: typeof cardTemplates.$inferSelect): CardTemplate {
  return {
    id: row.id,
    noteTypeId: row.noteTypeId,
    name: row.name,
    ordinal: row.ordinal,
    frontTemplate: row.frontTemplate,
    backTemplate: row.backTemplate,
    deckOverrideId: row.deckOverrideId,
  };
}

export function mapNoteTypeRow(
  row: typeof noteTypes.$inferSelect,
  templates: readonly CardTemplate[],
): NoteType {
  return {
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    kind: row.kind as NoteTypeKind,
    builtInKind: (row.builtInKind as BuiltInNoteTypeKind | null) ?? null,
    css: row.css,
    fields: parseJsonSafe<NoteFieldDefinition[]>(row.fieldsJson, []).sort(
      (a, b) => a.ordinal - b.ordinal,
    ),
    cardTemplates: templates,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapReviewRow(row: typeof reviews.$inferSelect): Review {
  return {
    id: row.id,
    collectionId: row.collectionId,
    cardId: row.cardId,
    attemptId: row.attemptId,
    reviewedAt: row.reviewedAt,
    studyDay: row.studyDay,
    kind: row.kind as ReviewKind,
    rating: (row.rating as ReviewRating | null) ?? null,
    durationMs: row.durationMs,
    cardStateBefore: (row.cardStateBefore as CardQueueState | null) ?? null,
    scheduledDaysBefore: row.scheduledDaysBefore,
    elapsedDays: row.elapsedDays,
    undoneAt: row.undoneAt,
    stateBefore: parseJsonSafe<ReviewStateBeforeSnapshot | null>(row.stateBeforeJson, null),
  };
}

export function mapMediaAssetRow(row: typeof mediaAssets.$inferSelect): MediaAsset {
  return {
    id: row.id,
    collectionId: row.collectionId,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    isStaticTemplateAsset: row.isStaticTemplateAsset,
    createdAt: row.createdAt,
  };
}
