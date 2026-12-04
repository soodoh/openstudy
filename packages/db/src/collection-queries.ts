import {
  type BuiltInNoteTypeKind,
  type BuryKind,
  buildDeckTree,
  type CardQueueState,
  type CardTemplate,
  type Collection,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckOverrides,
  type DeckPreset,
  type DeckPresetConfig,
  type DeckTreeNode,
  type NoteFieldDefinition,
  type NoteType,
  type NoteTypeKind,
  normalizeSortField,
  type ReviewKind,
  type ReviewStateBeforeSnapshot,
  type StudyDay,
} from "@openstudy/domain";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import {
  computeDeckTreeCounts,
  computeStudyDay,
  type DeckCountCardInput,
  type DeckCountReviewInput,
  type DeckRollupCounts,
} from "./deck-counts";
import {
  cards,
  cardTemplates,
  collections,
  deckPresets,
  decks,
  notes,
  noteTypes,
  reviews,
  tags,
} from "./schema";

export interface DeckSummaryWithCounts extends Deck {
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly counts: DeckRollupCounts;
}

export interface CollectionOverview {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly DeckSummaryWithCounts[];
  readonly noteTypes: readonly NoteType[];
  readonly tags: readonly string[];
}

export interface DuplicateSortFieldCheck {
  readonly isDuplicate: boolean;
  readonly normalizedSortField: string;
  readonly matchingCount: number;
  readonly matchingNoteIds: readonly string[];
}

export interface GetCollectionOverviewOptions {
  readonly now?: number;
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function hydrateNoteTypesForCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
): NoteType[] {
  const typeRows = connection.db
    .select()
    .from(noteTypes)
    .where(eq(noteTypes.collectionId, collectionId))
    .orderBy(asc(noteTypes.createdAt), asc(noteTypes.name))
    .all();

  const templateRows = connection.db
    .select()
    .from(cardTemplates)
    .where(eq(cardTemplates.collectionId, collectionId))
    .orderBy(asc(cardTemplates.ordinal), asc(cardTemplates.name))
    .all();

  const templatesByTypeId = new Map<string, CardTemplate[]>();
  for (const row of templateRows) {
    const template: CardTemplate = {
      id: row.id,
      noteTypeId: row.noteTypeId,
      name: row.name,
      ordinal: row.ordinal,
      frontTemplate: row.frontTemplate,
      backTemplate: row.backTemplate,
      deckOverrideId: row.deckOverrideId,
    };
    const list = templatesByTypeId.get(row.noteTypeId);
    if (list) {
      list.push(template);
    } else {
      templatesByTypeId.set(row.noteTypeId, [template]);
    }
  }

  return typeRows.map((row) => ({
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    kind: row.kind as NoteTypeKind,
    builtInKind: (row.builtInKind as BuiltInNoteTypeKind | null) ?? null,
    css: row.css,
    fields: parseJsonSafe<NoteFieldDefinition[]>(row.fieldsJson, []).sort(
      (a, b) => a.ordinal - b.ordinal,
    ),
    cardTemplates: templatesByTypeId.get(row.id) ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export function getNoteTypeById(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteTypeId: string,
): NoteType | null {
  const row = connection.db
    .select()
    .from(noteTypes)
    .where(and(eq(noteTypes.collectionId, collectionId), eq(noteTypes.id, noteTypeId)))
    .get();
  if (!row) {
    return null;
  }

  const templateRows = connection.db
    .select()
    .from(cardTemplates)
    .where(
      and(eq(cardTemplates.collectionId, collectionId), eq(cardTemplates.noteTypeId, noteTypeId)),
    )
    .orderBy(asc(cardTemplates.ordinal), asc(cardTemplates.name))
    .all();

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
    cardTemplates: templateRows.map((tpl) => ({
      id: tpl.id,
      noteTypeId: tpl.noteTypeId,
      name: tpl.name,
      ordinal: tpl.ordinal,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: tpl.deckOverrideId,
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function flattenDeckTreeWithCounts(
  nodes: readonly DeckTreeNode<Deck>[],
  countsByDeckId: ReadonlyMap<string, DeckRollupCounts>,
  out: DeckSummaryWithCounts[],
): void {
  for (const node of nodes) {
    const counts = countsByDeckId.get(node.deck.id) ?? {
      newCount: 0,
      learnCount: 0,
      dueCount: 0,
      totalCards: 0,
    };
    out.push({
      ...node.deck,
      path: node.path,
      depth: node.depth,
      hasChildren: node.children.length > 0,
      counts,
    });
    if (node.children.length > 0) {
      flattenDeckTreeWithCounts(node.children, countsByDeckId, out);
    }
  }
}

export function getCollectionOverview(
  connection: OpenStudyDatabase,
  collectionId: string,
  options?: GetCollectionOverviewOptions,
): CollectionOverview | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const collection: Collection = {
    id: colRow.id,
    userId: colRow.userId,
    timezone: colRow.timezone,
    dayRolloverHour: colRow.dayRolloverHour,
    revision: colRow.revision,
    createdAt: colRow.createdAt,
    updatedAt: colRow.updatedAt,
  };

  const now = options?.now ?? Date.now();
  const studyDayContext = {
    timezone: collection.timezone,
    dayRolloverHour: collection.dayRolloverHour,
  };
  const studyDay = computeStudyDay(now, collection.timezone, collection.dayRolloverHour);

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .orderBy(asc(deckPresets.createdAt), asc(deckPresets.name))
    .all();

  const presets: DeckPreset[] = presetRows.map((row) => ({
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    isDefault: row.isDefault,
    config: parseJsonSafe<DeckPresetConfig>(row.configJson, DEFAULT_DECK_PRESET_CONFIG),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
  const presetsById = new Map<string, DeckPresetConfig>(
    presets.map((preset) => [preset.id, preset.config]),
  );

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();

  const activeDecks: Deck[] = deckRows.map((row) => ({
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
  }));

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();

  const deckIdByCardId = new Map<string, string>();
  const countCards: DeckCountCardInput[] = cardRows.map((row) => {
    deckIdByCardId.set(row.id, row.deckId);
    return {
      id: row.id,
      noteId: row.noteId,
      deckId: row.deckId,
      trashedAt: row.trashedAt,
      scheduling: {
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
      },
    };
  });

  const reviewRows = connection.db
    .select({
      cardId: reviews.cardId,
      kind: reviews.kind,
      cardStateBefore: reviews.cardStateBefore,
      undoneAt: reviews.undoneAt,
      stateBeforeJson: reviews.stateBeforeJson,
    })
    .from(reviews)
    .where(
      and(
        eq(reviews.collectionId, collectionId),
        eq(reviews.studyDay, studyDay),
        isNull(reviews.undoneAt),
      ),
    )
    .all();

  const reviewsToday: DeckCountReviewInput[] = reviewRows.map((row) => {
    const snapshot = parseJsonSafe<ReviewStateBeforeSnapshot | null>(row.stateBeforeJson, null);
    return {
      deckId: row.cardId ? (deckIdByCardId.get(row.cardId) ?? null) : null,
      kind: row.kind as ReviewKind,
      cardStateBefore: (row.cardStateBefore as CardQueueState | null) ?? null,
      undoneAt: row.undoneAt,
      stateBeforeScheduling: snapshot?.scheduling ?? null,
    };
  });

  const countsByDeckId = computeDeckTreeCounts({
    studyDay,
    now,
    studyDayContext,
    decks: activeDecks,
    presetsById,
    cards: countCards,
    reviewsToday,
  });

  const tree = buildDeckTree(activeDecks);
  const flatDecks: DeckSummaryWithCounts[] = [];
  flattenDeckTreeWithCounts(tree, countsByDeckId, flatDecks);

  const hydratedNoteTypes = hydrateNoteTypesForCollection(connection, collectionId);

  const tagRows = connection.db
    .select({ name: tags.name })
    .from(tags)
    .where(eq(tags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();

  const defaultPresetId = presets.find((p) => p.isDefault)?.id ?? presets[0]?.id ?? "";
  const defaultDeckId = activeDecks.find((d) => d.isDefault)?.id ?? activeDecks[0]?.id ?? "";

  return {
    collection,
    studyDay,
    defaultPresetId,
    defaultDeckId,
    presets,
    decks: flatDecks,
    noteTypes: hydratedNoteTypes,
    tags: tagRows.map((t) => t.name),
  };
}

export function listActiveDeckIds(
  connection: OpenStudyDatabase,
  collectionId: string,
): Set<string> {
  const rows = connection.db
    .select({ id: decks.id })
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  return new Set(rows.map((row) => row.id));
}

export function findDuplicateNotesBySortField(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteTypeId: string,
  rawSortFieldValue: string,
): DuplicateSortFieldCheck {
  const normalizedSortField = normalizeSortField(rawSortFieldValue);
  if (normalizedSortField.length === 0) {
    return {
      isDuplicate: false,
      normalizedSortField: "",
      matchingCount: 0,
      matchingNoteIds: [],
    };
  }

  const matching = connection.db
    .select({ id: notes.id })
    .from(notes)
    .where(
      and(
        eq(notes.collectionId, collectionId),
        eq(notes.noteTypeId, noteTypeId),
        eq(notes.sortFieldNormalized, normalizedSortField),
        isNull(notes.trashedAt),
      ),
    )
    .all();

  const matchingNoteIds = matching.map((row) => row.id);
  return {
    isDuplicate: matchingNoteIds.length > 0,
    normalizedSortField,
    matchingCount: matchingNoteIds.length,
    matchingNoteIds,
  };
}
