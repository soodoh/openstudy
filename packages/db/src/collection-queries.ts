import { extractMediaAssetIdsFromNoteType } from "@openstudy/card-runtime";
import {
  buildDeckTree,
  type Card,
  type CardQueueState,
  type CardTemplate,
  type Collection,
  type Deck,
  type DeckPreset,
  type DeckTreeNode,
  type ExamDeadline,
  type MediaAsset,
  type Note,
  type NoteType,
  normalizeSortField,
  type ReviewKind,
  type ReviewStateBeforeSnapshot,
  type StudyDay,
} from "@openstudy/domain";
import {
  computeDeckExamDeadlineMetrics,
  type ExamDeadlineDeckMetrics,
  isImportedInterdayLearningReview,
  resolveInheritedExamDeadline,
} from "@openstudy/scheduler";
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import {
  computeDeckTreeCounts,
  computeStudyDay,
  computeSubtreeBuriedCounts,
  type DeckCountCardInput,
  type DeckCountReviewInput,
  type DeckRollupCounts,
} from "./deck-counts";
import { type FilteredDeckSummary, listFilteredDeckSummaries } from "./filtered-deck-queries";
import {
  mapCardRow,
  mapCardSchedulingRow,
  mapCardTemplateRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapMediaAssetRow,
  mapNoteTypeRow,
  parseJsonSafe,
} from "./row-mappers";
import {
  cards,
  cardTemplates,
  collections,
  deckPresets,
  decks,
  mediaAssets,
  notes,
  noteTags,
  noteTypes,
  reviews,
  tags,
} from "./schema";

export interface InheritedExamDeadlineInfo {
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly sourceDeckPath: string;
}

export interface DeckExamDeadlineStatus extends ExamDeadlineDeckMetrics {
  readonly sourceDeckPath: string;
}

export interface UpcomingExamDeadlineSummary {
  readonly deckId: string;
  readonly deckName: string;
  readonly deckPath: string;
  readonly examDeadline: ExamDeadline;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
  readonly todayDueTotal: number;
}

export interface DeckSummaryWithCounts extends Deck {
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly counts: DeckRollupCounts;
  readonly buriedCount: number;
  readonly examDeadlineStatus: DeckExamDeadlineStatus | null;
  readonly inheritedExamDeadline: InheritedExamDeadlineInfo | null;
}

export interface CollectionOverview {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly DeckSummaryWithCounts[];
  readonly filteredDecks: readonly FilteredDeckSummary[];
  readonly upcomingExamDeadlines: readonly UpcomingExamDeadlineSummary[];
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

export function hydrateNoteTypesForCollection(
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
    const template = mapCardTemplateRow(row);
    const list = templatesByTypeId.get(row.noteTypeId);
    if (list) {
      list.push(template);
    } else {
      templatesByTypeId.set(row.noteTypeId, [template]);
    }
  }

  return typeRows.map((row) => mapNoteTypeRow(row, templatesByTypeId.get(row.id) ?? []));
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

  return mapNoteTypeRow(row, templateRows.map(mapCardTemplateRow));
}

function collectDeckPaths(nodes: readonly DeckTreeNode<Deck>[], out: Map<string, string>): void {
  for (const node of nodes) {
    out.set(node.deck.id, node.path);
    if (node.children.length > 0) {
      collectDeckPaths(node.children, out);
    }
  }
}

function flattenDeckTreeWithCounts(
  nodes: readonly DeckTreeNode<Deck>[],
  countsByDeckId: ReadonlyMap<string, DeckRollupCounts>,
  buriedCountsByDeckId: ReadonlyMap<string, number>,
  examMetricsByDeckId: ReadonlyMap<string, ExamDeadlineDeckMetrics>,
  decksById: ReadonlyMap<string, Deck>,
  deckPathsById: ReadonlyMap<string, string>,
  out: DeckSummaryWithCounts[],
): void {
  for (const node of nodes) {
    const counts = countsByDeckId.get(node.deck.id) ?? {
      newCount: 0,
      learnCount: 0,
      dueCount: 0,
      totalCards: 0,
    };
    const metric = examMetricsByDeckId.get(node.deck.id) ?? null;
    const examDeadlineStatus: DeckExamDeadlineStatus | null = metric
      ? {
          ...metric,
          sourceDeckPath: deckPathsById.get(metric.sourceDeckId) ?? node.path,
        }
      : null;

    const inherited = resolveInheritedExamDeadline(node.deck.id, decksById);
    const inheritedExamDeadline: InheritedExamDeadlineInfo | null = inherited
      ? {
          examDeadline: inherited.examDeadline,
          sourceDeckId: inherited.sourceDeckId,
          sourceDeckPath: deckPathsById.get(inherited.sourceDeckId) ?? inherited.sourceDeckId,
        }
      : null;

    out.push({
      ...node.deck,
      path: node.path,
      depth: node.depth,
      hasChildren: node.children.length > 0,
      counts,
      buriedCount: buriedCountsByDeckId.get(node.deck.id) ?? 0,
      examDeadlineStatus,
      inheritedExamDeadline,
    });
    if (node.children.length > 0) {
      flattenDeckTreeWithCounts(
        node.children,
        countsByDeckId,
        buriedCountsByDeckId,
        examMetricsByDeckId,
        decksById,
        deckPathsById,
        out,
      );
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

  const collection = mapCollectionRow(colRow);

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

  const presets: DeckPreset[] = presetRows.map(mapDeckPresetRow);
  const presetsById = new Map(presets.map((preset) => [preset.id, preset.config]));

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();

  const activeDecks: Deck[] = deckRows.map(mapDeckRow);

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
      scheduling: mapCardSchedulingRow(row),
    };
  });

  const reviewRows = connection.db
    .select({
      cardId: reviews.cardId,
      kind: reviews.kind,
      cardStateBefore: reviews.cardStateBefore,
      undoneAt: reviews.undoneAt,
      stateBeforeJson: reviews.stateBeforeJson,
      scheduledDaysBefore: reviews.scheduledDaysBefore,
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
      isInterdayLearn: row.stateBeforeJson === null && isImportedInterdayLearningReview(row),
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

  const buriedCountsByDeckId = computeSubtreeBuriedCounts(activeDecks, countCards, studyDay);
  const examMetricsByDeckId = computeDeckExamDeadlineMetrics({
    decks: activeDecks,
    presets,
    cards: countCards.map((c) => ({
      id: c.id,
      noteId: c.noteId ?? `note-${c.id}`,
      deckId: c.deckId,
      scheduling: c.scheduling,
      trashedAt: c.trashedAt,
    })),
    now,
    studyDayContext,
  });

  const tree = buildDeckTree(activeDecks);
  const deckPathsById = new Map<string, string>();
  collectDeckPaths(tree, deckPathsById);
  const activeDecksById = new Map(activeDecks.map((d) => [d.id, d]));

  const flatDecks: DeckSummaryWithCounts[] = [];
  flattenDeckTreeWithCounts(
    tree,
    countsByDeckId,
    buriedCountsByDeckId,
    examMetricsByDeckId,
    activeDecksById,
    deckPathsById,
    flatDecks,
  );

  // Upcoming Exam Deadlines strip: active future own deadlines, sorted soonest targetDate first
  const upcomingExamDeadlines: UpcomingExamDeadlineSummary[] = [];
  for (const deck of flatDecks) {
    const status = deck.examDeadlineStatus;
    if (!status || status.isInherited || !status.isActiveFuture) {
      continue;
    }
    upcomingExamDeadlines.push({
      deckId: deck.id,
      deckName: deck.name,
      deckPath: deck.path,
      examDeadline: status.examDeadline,
      daysUntilTarget: status.daysUntilTarget,
      marginDate: status.marginDate,
      paceDays: status.paceDays,
      remainingNewCount: status.remainingNewCount,
      remainingDueCount: status.remainingDueCount,
      backlogCount: status.backlogCount,
      requiredDailyPace: status.requiredDailyPace,
      requiredNewPerDay: status.requiredNewPerDay,
      effectiveNewPerDay: status.effectiveNewPerDay,
      lowNewPerDayWarning: status.lowNewPerDayWarning,
      todayDueTotal: deck.counts.newCount + deck.counts.learnCount + deck.counts.dueCount,
    });
  }
  upcomingExamDeadlines.sort((a, b) => {
    if (a.examDeadline.targetDate !== b.examDeadline.targetDate) {
      return a.examDeadline.targetDate < b.examDeadline.targetDate ? -1 : 1;
    }
    return a.deckPath.localeCompare(b.deckPath);
  });

  const hydratedNoteTypes = hydrateNoteTypesForCollection(connection, collectionId);

  const tagRows = connection.db
    .select({ name: tags.name })
    .from(tags)
    .where(eq(tags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();

  const defaultPresetId = presets.find((p) => p.isDefault)?.id ?? presets[0]?.id ?? "";
  const defaultDeckId = activeDecks.find((d) => d.isDefault)?.id ?? activeDecks[0]?.id ?? "";
  const filteredDeckSummaries = listFilteredDeckSummaries(connection, collectionId, now);

  return {
    collection,
    studyDay,
    defaultPresetId,
    defaultDeckId,
    presets,
    decks: flatDecks,
    filteredDecks: filteredDeckSummaries,
    upcomingExamDeadlines,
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
  excludeNoteId?: string,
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

  const conditions = [
    eq(notes.collectionId, collectionId),
    eq(notes.noteTypeId, noteTypeId),
    eq(notes.sortFieldNormalized, normalizedSortField),
    isNull(notes.trashedAt),
  ];
  if (excludeNoteId) {
    conditions.push(ne(notes.id, excludeNoteId));
  }

  const matching = connection.db
    .select({ id: notes.id })
    .from(notes)
    .where(and(...conditions))
    .all();

  const matchingNoteIds = matching.map((row) => row.id);
  return {
    isDuplicate: matchingNoteIds.length > 0,
    normalizedSortField,
    matchingCount: matchingNoteIds.length,
    matchingNoteIds,
  };
}

export interface NoteDetail {
  readonly revision: number;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly cards: readonly Card[];
}

export function getNoteDetailById(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteId: string,
): NoteDetail | null {
  const colRow = connection.db
    .select({ revision: collections.revision })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const noteRow = connection.db
    .select()
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), eq(notes.id, noteId)))
    .get();
  if (!noteRow) {
    return null;
  }

  const noteType = getNoteTypeById(connection, collectionId, noteRow.noteTypeId);
  if (!noteType) {
    return null;
  }

  const tagRows = connection.db
    .select({ name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(and(eq(noteTags.collectionId, collectionId), eq(noteTags.noteId, noteId)))
    .orderBy(asc(tags.nameNormalized))
    .all();

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, noteId)))
    .orderBy(asc(cards.createdAt), asc(cards.id))
    .all();

  return {
    revision: colRow.revision,
    note: {
      id: noteRow.id,
      collectionId: noteRow.collectionId,
      noteTypeId: noteRow.noteTypeId,
      fields: parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {}),
      sortFieldNormalized: noteRow.sortFieldNormalized,
      tags: tagRows.map((row) => row.name),
      trashedAt: noteRow.trashedAt,
      createdAt: noteRow.createdAt,
      updatedAt: noteRow.updatedAt,
    },
    noteType,
    cards: cardRows.map(mapCardRow),
  };
}

export interface NoteTypePreviewSampleNote {
  readonly id: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly deckPath: string;
}

export interface NoteTypeUsageSummary {
  readonly noteTypeId: string;
  readonly activeNoteCount: number;
  readonly trashedNoteCount: number;
  readonly activeCardCount: number;
  readonly sampleNotes: readonly NoteTypePreviewSampleNote[];
}

export interface NoteTypeActiveDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface NoteTypesOverview {
  readonly collectionId: string;
  readonly revision: number;
  readonly noteTypes: readonly NoteType[];
  readonly usageByNoteTypeId: Readonly<Record<string, NoteTypeUsageSummary>>;
  readonly activeDecks: readonly NoteTypeActiveDeckOption[];
  readonly staticMediaAssets: readonly MediaAsset[];
}

function flattenActiveDeckOptions(
  nodes: readonly DeckTreeNode<Deck>[],
  out: NoteTypeActiveDeckOption[],
): void {
  for (const node of nodes) {
    out.push({
      id: node.deck.id,
      name: node.deck.name,
      path: node.path,
      isDefault: node.deck.isDefault,
    });
    if (node.children.length > 0) {
      flattenActiveDeckOptions(node.children, out);
    }
  }
}

const MAX_SAMPLE_NOTES_PER_NOTE_TYPE = 5;

export function getNoteTypesOverview(
  connection: OpenStudyDatabase,
  collectionId: string,
): NoteTypesOverview | null {
  const colRow = connection.db
    .select({ id: collections.id, revision: collections.revision })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const hydratedNoteTypes = hydrateNoteTypesForCollection(connection, collectionId);

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const activeDeckList = deckRows.map(mapDeckRow);
  const deckTree = buildDeckTree(activeDeckList);
  const activeDecks: NoteTypeActiveDeckOption[] = [];
  flattenActiveDeckOptions(deckTree, activeDecks);
  const deckPathById = new Map(activeDecks.map((deck) => [deck.id, deck.path]));

  const noteRows = connection.db
    .select({
      id: notes.id,
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
      trashedAt: notes.trashedAt,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .where(eq(notes.collectionId, collectionId))
    .orderBy(desc(notes.updatedAt), desc(notes.id))
    .all();

  const cardRows = connection.db
    .select({
      noteId: cards.noteId,
      deckId: cards.deckId,
      trashedAt: cards.trashedAt,
    })
    .from(cards)
    .where(eq(cards.collectionId, collectionId))
    .all();

  const activeCardCountByNoteId = new Map<string, number>();
  const firstActiveDeckIdByNoteId = new Map<string, string>();
  for (const cardRow of cardRows) {
    if (cardRow.trashedAt === null) {
      activeCardCountByNoteId.set(
        cardRow.noteId,
        (activeCardCountByNoteId.get(cardRow.noteId) ?? 0) + 1,
      );
      if (!firstActiveDeckIdByNoteId.has(cardRow.noteId)) {
        firstActiveDeckIdByNoteId.set(cardRow.noteId, cardRow.deckId);
      }
    }
  }

  const tagRows = connection.db
    .select({ noteId: noteTags.noteId, name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(eq(noteTags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();
  const tagsByNoteId = new Map<string, string[]>();
  for (const row of tagRows) {
    const list = tagsByNoteId.get(row.noteId);
    if (list) {
      list.push(row.name);
    } else {
      tagsByNoteId.set(row.noteId, [row.name]);
    }
  }

  const usageByNoteTypeId: Record<
    string,
    {
      noteTypeId: string;
      activeNoteCount: number;
      trashedNoteCount: number;
      activeCardCount: number;
      sampleNotes: NoteTypePreviewSampleNote[];
    }
  > = {};

  for (const nt of hydratedNoteTypes) {
    usageByNoteTypeId[nt.id] = {
      noteTypeId: nt.id,
      activeNoteCount: 0,
      trashedNoteCount: 0,
      activeCardCount: 0,
      sampleNotes: [],
    };
  }

  const defaultDeckPath =
    activeDecks.find((d) => d.isDefault)?.path ?? activeDecks[0]?.path ?? "Default";

  for (const noteRow of noteRows) {
    const bucket = usageByNoteTypeId[noteRow.noteTypeId];
    if (!bucket) {
      continue;
    }
    if (noteRow.trashedAt === null) {
      bucket.activeNoteCount += 1;
      bucket.activeCardCount += activeCardCountByNoteId.get(noteRow.id) ?? 0;
      if (bucket.sampleNotes.length < MAX_SAMPLE_NOTES_PER_NOTE_TYPE) {
        const deckId = firstActiveDeckIdByNoteId.get(noteRow.id);
        bucket.sampleNotes.push({
          id: noteRow.id,
          fields: parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {}),
          tags: tagsByNoteId.get(noteRow.id) ?? [],
          deckPath: (deckId ? deckPathById.get(deckId) : undefined) ?? defaultDeckPath,
        });
      }
    } else {
      bucket.trashedNoteCount += 1;
    }
  }

  // Collect static template Media Assets plus any Media Asset referenced by any Note Type
  const referencedByNoteTypes = new Set<string>();
  for (const nt of hydratedNoteTypes) {
    for (const assetId of extractMediaAssetIdsFromNoteType(nt)) {
      referencedByNoteTypes.add(assetId);
    }
  }

  const assetRows = connection.db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.collectionId, collectionId))
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .all();

  const staticMediaAssets = assetRows
    .filter((row) => row.isStaticTemplateAsset || referencedByNoteTypes.has(row.id))
    .map(mapMediaAssetRow);

  return {
    collectionId: colRow.id,
    revision: colRow.revision,
    noteTypes: hydratedNoteTypes,
    usageByNoteTypeId,
    activeDecks,
    staticMediaAssets,
  };
}
