import {
  extractMediaAssetIdsFromImageOcclusion,
  extractMediaAssetIdsFromNote,
  resolveCardTemplateName,
  stripHtmlToPlainText,
} from "@openstudy/card-runtime";
import {
  type BrowserCardColumnKey,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserPreferences,
  type BrowserSortDirection,
  buildDeckTree,
  type CardQueueState,
  type CardTemplate,
  type Deck,
  type DeckTreeNode,
  evaluateSearchExpr,
  extractSearchFilterChips,
  HIERARCHY_DELIMITER,
  type NoteType,
  normalizeSearchText,
  parseSearchQuery,
  type ReviewRating,
  resolveDeckPath,
  SEARCH_IS_STATES,
  type SearchableCardDocument,
  type SearchableMediaFlags,
  type SearchableRatedEvent,
  type SearchDiagnostic,
  type SearchEvaluationContext,
  type SearchFilterChip,
  type SearchIsState,
  type StudyDay,
  splitHierarchyPath,
} from "@openstudy/domain";
import { computeRetrievability, resolveEffectiveDeckConfig } from "@openstudy/scheduler";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { computeStudyDay } from "./deck-counts";
import {
  mapCardRow,
  mapCardTemplateRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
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

export interface BrowserDeckFacet {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserTagFacetNode {
  readonly name: string;
  readonly fullTag: string;
  readonly depth: number;
  readonly cardCount: number;
  readonly noteCount: number;
  readonly children: readonly BrowserTagFacetNode[];
}

export interface BrowserNoteTypeFacet {
  readonly id: string;
  readonly name: string;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserSidebarFacets {
  readonly decks: readonly BrowserDeckFacet[];
  readonly tags: readonly BrowserTagFacetNode[];
  readonly untaggedCardCount: number;
  readonly untaggedNoteCount: number;
  readonly noteTypes: readonly BrowserNoteTypeFacet[];
  readonly states: Readonly<Record<SearchIsState, number>>;
}

export interface BrowserCardRow {
  readonly cardId: string;
  readonly noteId: string;
  /** Total number of active Cards belonging to this Card's parent Note across the Collection. */
  readonly noteCardCount: number;
  readonly sortField: string;
  readonly templateName: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly homeDeckId: string;
  readonly homeDeckPath: string;
  readonly state: CardQueueState;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
  readonly newPosition: number;
  readonly scheduledDays: number | null;
  readonly stability: number | null;
  readonly difficulty: number | null;
  readonly retrievability: number | null;
  readonly reps: number;
  readonly lapses: number;
  readonly suspended: boolean;
  readonly buriedUntilDay: StudyDay | null;
  readonly buryKind: "manual" | "sibling" | null;
  readonly isCurrentlyBuried: boolean;
  readonly isDue: boolean;
  readonly isFiltered: boolean;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BrowserNoteRow {
  readonly noteId: string;
  readonly primaryCardId: string | null;
  readonly sortField: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly cardCount: number;
  readonly homeDecks: readonly string[];
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface QueryCollectionBrowserOptions {
  readonly mode: BrowserMode;
  readonly query?: string;
  readonly sortBy?: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection?: BrowserSortDirection;
  readonly now?: number;
}

export interface CollectionBrowserQueryResult {
  readonly collectionId: string;
  readonly revision: number;
  readonly studyDay: StudyDay;
  readonly mode: BrowserMode;
  readonly query: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly chips: readonly SearchFilterChip[];
  readonly sortBy: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection: BrowserSortDirection;
  readonly preferences: BrowserPreferences;
  readonly totalActiveCards: number;
  readonly totalActiveNotes: number;
  readonly totalMatched: number;
  readonly cards: readonly BrowserCardRow[];
  readonly notes: readonly BrowserNoteRow[];
  readonly facets: BrowserSidebarFacets;
}

export interface SearchCardIdsEvaluationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly cardIds: readonly string[];
}

interface LoadedBrowserCardEntry {
  readonly doc: SearchableCardDocument;
  readonly row: BrowserCardRow;
  readonly deckAncestorIds: readonly string[];
}

interface LoadedBrowserDataset {
  readonly collectionId: string;
  readonly revision: number;
  readonly studyDay: StudyDay;
  readonly now: number;
  readonly preferences: BrowserPreferences;
  readonly deckTree: readonly DeckTreeNode<Deck>[];
  readonly noteTypes: readonly NoteType[];
  readonly cardEntries: readonly LoadedBrowserCardEntry[];
  readonly noteBaseById: ReadonlyMap<
    string,
    {
      readonly noteId: string;
      readonly sortField: string;
      readonly noteTypeId: string;
      readonly noteTypeName: string;
      readonly tags: readonly string[];
      readonly createdAt: number;
      readonly updatedAt: number;
    }
  >;
}

const SOUND_OR_AUDIO_HTML_PATTERN = /\[sound:|<audio\b/i;
const IMAGE_HTML_PATTERN = /<img\b/i;

function computeNoteMediaFlags(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
  mimeTypeByAssetId: ReadonlyMap<string, string>,
): SearchableMediaFlags {
  let hasMedia = false;
  let hasAudio = false;
  let hasImage = false;

  const referencedIds = extractMediaAssetIdsFromNote(noteType, fields);
  if (referencedIds.length > 0) {
    hasMedia = true;
    for (const assetId of referencedIds) {
      const mime = mimeTypeByAssetId.get(assetId)?.toLowerCase() ?? "";
      if (mime.startsWith("audio/")) {
        hasAudio = true;
      } else if (mime.startsWith("image/")) {
        hasImage = true;
      }
    }
  }

  const kindByFieldName = new Map(noteType.fields.map((field) => [field.name, field.kind]));
  for (const [name, value] of Object.entries(fields)) {
    if (!value) {
      continue;
    }
    const kind = kindByFieldName.get(name);
    if (kind === "image_occlusion") {
      if (extractMediaAssetIdsFromImageOcclusion(value).length > 0) {
        hasImage = true;
        hasMedia = true;
      }
      continue;
    }
    if (SOUND_OR_AUDIO_HTML_PATTERN.test(value)) {
      hasAudio = true;
      hasMedia = true;
    }
    if (kind !== "plain_text" && IMAGE_HTML_PATTERN.test(value)) {
      hasImage = true;
      hasMedia = true;
    }
  }

  return { hasMedia, hasAudio, hasImage };
}

function buildSearchableFieldMaps(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
): {
  readonly plainFields: Record<string, string>;
  readonly normalizedFields: Record<string, string>;
  readonly sortFieldDisplay: string;
} {
  const kindByName = new Map(noteType.fields.map((f) => [f.name, f.kind]));
  const plainFields: Record<string, string> = {};
  const normalizedFields: Record<string, string> = {};

  for (const [name, rawValue] of Object.entries(fields)) {
    const kind = kindByName.get(name);
    if (kind === "image_occlusion") {
      // Do not pollute full-text search with raw JSON schema keys
      plainFields[name] = "";
      normalizedFields[name] = "";
      continue;
    }
    const plain = kind === "plain_text" ? rawValue : stripHtmlToPlainText(rawValue);
    plainFields[name] = plain;
    normalizedFields[name] = normalizeSearchText(rawValue);
  }

  const sortedFields = [...noteType.fields].sort((a, b) => a.ordinal - b.ordinal);
  const sortFieldDef =
    sortedFields.find((f) => f.isSortField) ??
    sortedFields.find((f) => f.kind !== "image_occlusion") ??
    sortedFields[0];

  let sortFieldDisplay = "";
  if (sortFieldDef) {
    const rawSort = fields[sortFieldDef.name] ?? "";
    if (sortFieldDef.kind === "image_occlusion") {
      const headerField = sortedFields.find((f) => f.kind !== "image_occlusion");
      const rawFallback = headerField ? (fields[headerField.name] ?? "") : "";
      sortFieldDisplay = stripHtmlToPlainText(rawFallback)
        .replace(/\[sound:[^\]]*\]/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!sortFieldDisplay) {
        sortFieldDisplay = "Image Occlusion";
      }
    } else {
      sortFieldDisplay = stripHtmlToPlainText(rawSort)
        .replace(/\[sound:[^\]]*\]/gi, "")
        .replace(/\{\{c\d+::([\s\S]*?)\}\}/gi, (_full, inner: string) => {
          const splitIdx = inner.indexOf("::");
          return splitIdx === -1 ? inner : inner.slice(0, splitIdx);
        })
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  return {
    plainFields,
    normalizedFields,
    sortFieldDisplay: sortFieldDisplay || "(Empty)",
  };
}

function loadCollectionBrowserDataset(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
): LoadedBrowserDataset | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const collection = mapCollectionRow(colRow);
  const studyDay = computeStudyDay(now, collection.timezone, collection.dayRolloverHour);

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .all();
  const presetsById = new Map(presetRows.map((row) => [row.id, mapDeckPresetRow(row)]));

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const activeDecks = deckRows.map(mapDeckRow);
  const decksById = new Map(activeDecks.map((d) => [d.id, d]));
  const deckTree = buildDeckTree(activeDecks);
  const deckPathById = new Map<string, string>();
  const deckAncestorsById = new Map<string, string[]>();

  for (const deck of activeDecks) {
    deckPathById.set(deck.id, resolveDeckPath(deck.id, decksById) || deck.name);
    const chain: string[] = [deck.id];
    const visited = new Set<string>([deck.id]);
    let parentId = deck.parentDeckId;
    while (parentId && !visited.has(parentId) && decksById.has(parentId)) {
      visited.add(parentId);
      chain.push(parentId);
      parentId = decksById.get(parentId)?.parentDeckId ?? null;
    }
    deckAncestorsById.set(deck.id, chain);
  }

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
    const mapped = mapCardTemplateRow(row);
    const list = templatesByTypeId.get(row.noteTypeId);
    if (list) {
      list.push(mapped);
    } else {
      templatesByTypeId.set(row.noteTypeId, [mapped]);
    }
  }
  const hydratedNoteTypes = typeRows.map((row) =>
    mapNoteTypeRow(row, templatesByTypeId.get(row.id) ?? []),
  );
  const noteTypesById = new Map(hydratedNoteTypes.map((nt) => [nt.id, nt]));

  const assetRows = connection.db
    .select({ id: mediaAssets.id, mimeType: mediaAssets.mimeType })
    .from(mediaAssets)
    .where(eq(mediaAssets.collectionId, collectionId))
    .all();
  const mimeTypeByAssetId = new Map(assetRows.map((row) => [row.id, row.mimeType]));

  const noteRows = connection.db
    .select()
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), isNull(notes.trashedAt)))
    .all();

  const noteTagRows = connection.db
    .select({ noteId: noteTags.noteId, name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(eq(noteTags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();
  const tagsByNoteId = new Map<string, string[]>();
  for (const row of noteTagRows) {
    const list = tagsByNoteId.get(row.noteId);
    if (list) {
      list.push(row.name);
    } else {
      tagsByNoteId.set(row.noteId, [row.name]);
    }
  }

  const noteCacheById = new Map<
    string,
    {
      readonly noteId: string;
      readonly noteType: NoteType;
      readonly plainFields: Record<string, string>;
      readonly normalizedFields: Record<string, string>;
      readonly sortFieldDisplay: string;
      readonly tags: readonly string[];
      readonly media: SearchableMediaFlags;
      readonly createdAt: number;
      readonly updatedAt: number;
    }
  >();

  const noteBaseById = new Map<
    string,
    {
      readonly noteId: string;
      readonly sortField: string;
      readonly noteTypeId: string;
      readonly noteTypeName: string;
      readonly tags: readonly string[];
      readonly createdAt: number;
      readonly updatedAt: number;
    }
  >();

  for (const noteRow of noteRows) {
    const noteType = noteTypesById.get(noteRow.noteTypeId);
    if (!noteType) {
      continue;
    }
    const parsedFields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
    const { plainFields, normalizedFields, sortFieldDisplay } = buildSearchableFieldMaps(
      noteType,
      parsedFields,
    );
    const noteTagList = tagsByNoteId.get(noteRow.id) ?? [];
    const media = computeNoteMediaFlags(noteType, parsedFields, mimeTypeByAssetId);

    noteCacheById.set(noteRow.id, {
      noteId: noteRow.id,
      noteType,
      plainFields,
      normalizedFields,
      sortFieldDisplay,
      tags: noteTagList,
      media,
      createdAt: noteRow.createdAt,
      updatedAt: noteRow.updatedAt,
    });
    noteBaseById.set(noteRow.id, {
      noteId: noteRow.id,
      sortField: sortFieldDisplay,
      noteTypeId: noteType.id,
      noteTypeName: noteType.name,
      tags: noteTagList,
      createdAt: noteRow.createdAt,
      updatedAt: noteRow.updatedAt,
    });
  }

  const reviewDayRows = connection.db
    .select({ cardId: reviews.cardId, studyDay: reviews.studyDay, rating: reviews.rating })
    .from(reviews)
    .where(
      and(
        eq(reviews.collectionId, collectionId),
        isNull(reviews.undoneAt),
        isNotNull(reviews.rating),
        isNotNull(reviews.cardId),
      ),
    )
    .all();
  const ratedDaysByCardId = new Map<string, Set<StudyDay>>();
  const ratedEventsByCardId = new Map<string, SearchableRatedEvent[]>();
  for (const rev of reviewDayRows) {
    if (!rev.cardId) {
      continue;
    }
    const rating =
      rev.rating === 1 || rev.rating === 2 || rev.rating === 3 || rev.rating === 4
        ? (rev.rating as ReviewRating)
        : null;
    if (rating === null) {
      continue;
    }
    let set = ratedDaysByCardId.get(rev.cardId);
    if (!set) {
      set = new Set<StudyDay>();
      ratedDaysByCardId.set(rev.cardId, set);
    }
    set.add(rev.studyDay);

    const evList = ratedEventsByCardId.get(rev.cardId);
    const ev: SearchableRatedEvent = { studyDay: rev.studyDay, rating };
    if (evList) {
      evList.push(ev);
    } else {
      ratedEventsByCardId.set(rev.cardId, [ev]);
    }
  }

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();

  const effectivePresetByDeckId = new Map<string, ReturnType<typeof resolveEffectiveDeckConfig>>();

  const activeCardCountByNoteId = new Map<string, number>();
  for (const rawCard of cardRows) {
    if (!noteCacheById.has(rawCard.noteId) || !deckPathById.has(rawCard.deckId)) {
      continue;
    }
    activeCardCountByNoteId.set(
      rawCard.noteId,
      (activeCardCountByNoteId.get(rawCard.noteId) ?? 0) + 1,
    );
  }

  const cardEntries: LoadedBrowserCardEntry[] = [];
  for (const rawCard of cardRows) {
    const noteInfo = noteCacheById.get(rawCard.noteId);
    const homeDeckPath = deckPathById.get(rawCard.deckId);
    if (!noteInfo || !homeDeckPath) {
      continue;
    }

    const mapped = mapCardRow(rawCard);
    const templateName = resolveCardTemplateName(noteInfo.noteType, mapped.generationKey);
    const createdStudyDay = computeStudyDay(
      mapped.createdAt,
      collection.timezone,
      collection.dayRolloverHour,
    );
    const ratedDays = ratedDaysByCardId.get(mapped.id);
    const ratedStudyDays = ratedDays ? [...ratedDays] : [];

    let effectiveConfig = effectivePresetByDeckId.get(mapped.deckId);
    if (effectiveConfig === undefined) {
      effectiveConfig = resolveEffectiveDeckConfig(mapped.deckId, decksById, presetsById, studyDay);
      effectivePresetByDeckId.set(mapped.deckId, effectiveConfig);
    }
    const retrievability = effectiveConfig
      ? computeRetrievability(mapped.scheduling, effectiveConfig.preset, studyDay)
      : null;

    const isCurrentlyBuried =
      mapped.scheduling.buriedUntilDay !== null && mapped.scheduling.buriedUntilDay >= studyDay;
    const isDue =
      !mapped.scheduling.suspended &&
      !isCurrentlyBuried &&
      ((mapped.scheduling.state === "review" &&
        mapped.scheduling.dueDay !== null &&
        mapped.scheduling.dueDay <= studyDay) ||
        ((mapped.scheduling.state === "learning" || mapped.scheduling.state === "relearning") &&
          ((mapped.scheduling.dueDay !== null && mapped.scheduling.dueDay <= studyDay) ||
            (mapped.scheduling.dueAt !== null && mapped.scheduling.dueAt <= now))));

    const doc: SearchableCardDocument = {
      cardId: mapped.id,
      noteId: mapped.noteId,
      deckPath: homeDeckPath,
      noteTypeName: noteInfo.noteType.name,
      templateName,
      fields: noteInfo.plainFields,
      normalizedFields: noteInfo.normalizedFields,
      tags: noteInfo.tags,
      scheduling: mapped.scheduling,
      media: noteInfo.media,
      createdStudyDay,
      ratedStudyDays,
      ratedEvents: ratedEventsByCardId.get(mapped.id) ?? [],
    };

    const row: BrowserCardRow = {
      cardId: mapped.id,
      noteId: mapped.noteId,
      noteCardCount: activeCardCountByNoteId.get(mapped.noteId) ?? 1,
      sortField: noteInfo.sortFieldDisplay,
      templateName,
      noteTypeId: noteInfo.noteType.id,
      noteTypeName: noteInfo.noteType.name,
      homeDeckId: mapped.deckId,
      homeDeckPath,
      state: mapped.scheduling.state,
      dueAt: mapped.scheduling.dueAt,
      dueDay: mapped.scheduling.dueDay,
      newPosition: mapped.scheduling.newPosition,
      scheduledDays: mapped.scheduling.scheduledDays,
      stability: mapped.scheduling.stability,
      difficulty: mapped.scheduling.difficulty,
      retrievability,
      reps: mapped.scheduling.reps,
      lapses: mapped.scheduling.lapses,
      suspended: mapped.scheduling.suspended,
      buriedUntilDay: mapped.scheduling.buriedUntilDay,
      buryKind: mapped.scheduling.buryKind,
      isCurrentlyBuried,
      isDue,
      isFiltered: mapped.scheduling.filteredDeckId !== null,
      tags: noteInfo.tags,
      createdAt: mapped.createdAt,
      updatedAt: Math.max(mapped.updatedAt, noteInfo.updatedAt),
    };

    cardEntries.push({
      doc,
      row,
      deckAncestorIds: deckAncestorsById.get(mapped.deckId) ?? [mapped.deckId],
    });
  }

  return {
    collectionId: collection.id,
    revision: collection.revision,
    studyDay,
    now,
    preferences: collection.uiPreferences.browser,
    deckTree,
    noteTypes: hydratedNoteTypes,
    cardEntries,
    noteBaseById,
  };
}

function buildTagFacetTree(entries: readonly LoadedBrowserCardEntry[]): BrowserTagFacetNode[] {
  interface MutableTagNode {
    name: string;
    fullTag: string;
    depth: number;
    cardIds: Set<string>;
    noteIds: Set<string>;
    children: Map<string, MutableTagNode>;
  }

  const roots = new Map<string, MutableTagNode>();

  for (const entry of entries) {
    for (const rawTag of entry.row.tags) {
      const segments = splitHierarchyPath(rawTag);
      if (segments.length === 0) {
        continue;
      }
      let levelMap = roots;
      let builtPath = "";
      for (let depth = 0; depth < segments.length; depth += 1) {
        const segment = segments[depth];
        if (!segment) {
          continue;
        }
        builtPath = depth === 0 ? segment : `${builtPath}${HIERARCHY_DELIMITER}${segment}`;
        const key = segment.toLowerCase();
        let node = levelMap.get(key);
        if (!node) {
          node = {
            name: segment,
            fullTag: builtPath,
            depth,
            cardIds: new Set<string>(),
            noteIds: new Set<string>(),
            children: new Map<string, MutableTagNode>(),
          };
          levelMap.set(key, node);
        }
        node.cardIds.add(entry.row.cardId);
        node.noteIds.add(entry.row.noteId);
        levelMap = node.children;
      }
    }
  }

  function finalize(map: Map<string, MutableTagNode>): BrowserTagFacetNode[] {
    return [...map.values()]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      .map((node) => ({
        name: node.name,
        fullTag: node.fullTag,
        depth: node.depth,
        cardCount: node.cardIds.size,
        noteCount: node.noteIds.size,
        children: finalize(node.children),
      }));
  }

  return finalize(roots);
}

function computeSidebarFacets(dataset: LoadedBrowserDataset): BrowserSidebarFacets {
  const deckCardCounts = new Map<string, number>();
  const deckNoteSets = new Map<string, Set<string>>();
  const noteTypeCardCounts = new Map<string, number>();
  const noteTypeNoteSets = new Map<string, Set<string>>();
  let untaggedCardCount = 0;
  const untaggedNoteIds = new Set<string>();

  const stateCounts: Record<SearchIsState, number> = {
    new: 0,
    learn: 0,
    review: 0,
    due: 0,
    suspended: 0,
    buried: 0,
    leech: 0,
    filtered: 0,
  };

  const evalCtx: SearchEvaluationContext = {
    currentStudyDay: dataset.studyDay,
    now: dataset.now,
  };

  for (const entry of dataset.cardEntries) {
    for (const ancestorId of entry.deckAncestorIds) {
      deckCardCounts.set(ancestorId, (deckCardCounts.get(ancestorId) ?? 0) + 1);
      let noteSet = deckNoteSets.get(ancestorId);
      if (!noteSet) {
        noteSet = new Set<string>();
        deckNoteSets.set(ancestorId, noteSet);
      }
      noteSet.add(entry.row.noteId);
    }

    noteTypeCardCounts.set(
      entry.row.noteTypeId,
      (noteTypeCardCounts.get(entry.row.noteTypeId) ?? 0) + 1,
    );
    let ntNotes = noteTypeNoteSets.get(entry.row.noteTypeId);
    if (!ntNotes) {
      ntNotes = new Set<string>();
      noteTypeNoteSets.set(entry.row.noteTypeId, ntNotes);
    }
    ntNotes.add(entry.row.noteId);

    if (entry.row.tags.length === 0) {
      untaggedCardCount += 1;
      untaggedNoteIds.add(entry.row.noteId);
    }

    for (const state of SEARCH_IS_STATES) {
      if (
        evaluateSearchExpr(
          { kind: "predicate", predicate: { type: "is", state }, span: { start: 0, end: 0 } },
          entry.doc,
          evalCtx,
        )
      ) {
        stateCounts[state] += 1;
      }
    }
  }

  const deckFacets: BrowserDeckFacet[] = [];
  function flattenDecks(nodes: readonly DeckTreeNode<Deck>[]): void {
    for (const node of nodes) {
      deckFacets.push({
        id: node.deck.id,
        name: node.deck.name,
        path: node.path,
        depth: node.depth,
        hasChildren: node.children.length > 0,
        cardCount: deckCardCounts.get(node.deck.id) ?? 0,
        noteCount: deckNoteSets.get(node.deck.id)?.size ?? 0,
      });
      if (node.children.length > 0) {
        flattenDecks(node.children);
      }
    }
  }
  flattenDecks(dataset.deckTree);

  const noteTypeFacets: BrowserNoteTypeFacet[] = dataset.noteTypes.map((nt) => ({
    id: nt.id,
    name: nt.name,
    cardCount: noteTypeCardCounts.get(nt.id) ?? 0,
    noteCount: noteTypeNoteSets.get(nt.id)?.size ?? 0,
  }));

  return {
    decks: deckFacets,
    tags: buildTagFacetTree(dataset.cardEntries),
    untaggedCardCount,
    untaggedNoteCount: untaggedNoteIds.size,
    noteTypes: noteTypeFacets,
    states: stateCounts,
  };
}

function compareNullableNumbers(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function compareCardDue(a: BrowserCardRow, b: BrowserCardRow): number {
  const rank = (row: BrowserCardRow): number => {
    if (row.suspended) return 4;
    if (row.state === "learning" || row.state === "relearning") return 0;
    if (row.state === "review") return 1;
    return 2; // new
  };
  const rDiff = rank(a) - rank(b);
  if (rDiff !== 0) return rDiff;

  if (a.state === "new" && b.state === "new") {
    return a.newPosition - b.newPosition;
  }
  if (a.dueDay && b.dueDay) {
    const cmp = a.dueDay.localeCompare(b.dueDay);
    if (cmp !== 0) return cmp;
  }
  return compareNullableNumbers(a.dueAt, b.dueAt);
}

const STATE_SORT_ORDER: Readonly<Record<CardQueueState, number>> = {
  new: 0,
  learning: 1,
  relearning: 2,
  review: 3,
};

function compareCardRows(
  a: BrowserCardRow,
  b: BrowserCardRow,
  sortBy: BrowserCardColumnKey,
): number {
  switch (sortBy) {
    case "sortField":
      return a.sortField.localeCompare(b.sortField, undefined, { sensitivity: "base" });
    case "templateName":
      return a.templateName.localeCompare(b.templateName, undefined, { sensitivity: "base" });
    case "homeDeck":
      return a.homeDeckPath.localeCompare(b.homeDeckPath, undefined, { sensitivity: "base" });
    case "due":
      return compareCardDue(a, b);
    case "state": {
      const sDiff = STATE_SORT_ORDER[a.state] - STATE_SORT_ORDER[b.state];
      if (sDiff !== 0) return sDiff;
      return Number(a.suspended) - Number(b.suspended);
    }
    case "intervalStability":
      return compareNullableNumbers(a.scheduledDays ?? a.stability, b.scheduledDays ?? b.stability);
    case "lapses":
      return a.lapses - b.lapses;
    case "tags":
      return a.tags.join(" ").localeCompare(b.tags.join(" "), undefined, { sensitivity: "base" });
    case "difficulty":
      return compareNullableNumbers(a.difficulty, b.difficulty);
    case "retrievability":
      return compareNullableNumbers(a.retrievability, b.retrievability);
    case "reps":
      return a.reps - b.reps;
    case "noteType":
      return a.noteTypeName.localeCompare(b.noteTypeName, undefined, { sensitivity: "base" });
    case "createdAt":
      return a.createdAt - b.createdAt;
    case "updatedAt":
      return a.updatedAt - b.updatedAt;
    default: {
      const exhaustive: never = sortBy;
      return exhaustive;
    }
  }
}

function compareNoteRows(
  a: BrowserNoteRow,
  b: BrowserNoteRow,
  sortBy: BrowserNoteColumnKey,
): number {
  switch (sortBy) {
    case "sortField":
      return a.sortField.localeCompare(b.sortField, undefined, { sensitivity: "base" });
    case "noteType":
      return a.noteTypeName.localeCompare(b.noteTypeName, undefined, { sensitivity: "base" });
    case "cardCount":
      return a.cardCount - b.cardCount;
    case "tags":
      return a.tags.join(" ").localeCompare(b.tags.join(" "), undefined, { sensitivity: "base" });
    case "updatedAt":
      return a.updatedAt - b.updatedAt;
    case "homeDecks":
      return a.homeDecks
        .join(", ")
        .localeCompare(b.homeDecks.join(", "), undefined, { sensitivity: "base" });
    case "createdAt":
      return a.createdAt - b.createdAt;
    default: {
      const exhaustive: never = sortBy;
      return exhaustive;
    }
  }
}

/**
 * Shared Collection-scoped search seam returning active matching Card IDs.
 * Reused by both Browser and Filtered Decks (#56) so both evaluate identical queries.
 */
export function evaluateCollectionSearchCardIds(
  connection: OpenStudyDatabase,
  collectionId: string,
  query: string,
  now = Date.now(),
): SearchCardIdsEvaluationResult {
  const parsed = parseSearchQuery(query);
  if (parsed.diagnostics.length > 0) {
    return { valid: false, diagnostics: parsed.diagnostics, cardIds: [] };
  }

  const dataset = loadCollectionBrowserDataset(connection, collectionId, now);
  if (!dataset) {
    return { valid: true, diagnostics: [], cardIds: [] };
  }

  const evalCtx: SearchEvaluationContext = {
    currentStudyDay: dataset.studyDay,
    now: dataset.now,
  };

  const matchedIds: string[] = [];
  for (const entry of dataset.cardEntries) {
    if (evaluateSearchExpr(parsed.ast, entry.doc, evalCtx)) {
      matchedIds.push(entry.row.cardId);
    }
  }

  return { valid: true, diagnostics: [], cardIds: matchedIds };
}

export function queryCollectionBrowser(
  connection: OpenStudyDatabase,
  collectionId: string,
  options: QueryCollectionBrowserOptions,
): CollectionBrowserQueryResult | null {
  const now = options.now ?? Date.now();
  const dataset = loadCollectionBrowserDataset(connection, collectionId, now);
  if (!dataset) {
    return null;
  }

  const query = options.query ?? "";
  const mode = options.mode;
  const parsed = parseSearchQuery(query);
  const chips = extractSearchFilterChips(query);
  const facets = computeSidebarFacets(dataset);

  const effectiveSortBy =
    options.sortBy ??
    (mode === "cards" ? dataset.preferences.cardsSortBy : dataset.preferences.notesSortBy);
  const effectiveSortDirection =
    options.sortDirection ??
    (mode === "cards"
      ? dataset.preferences.cardsSortDirection
      : dataset.preferences.notesSortDirection);

  const activeNoteIds = new Set(dataset.cardEntries.map((entry) => entry.row.noteId));

  if (parsed.diagnostics.length > 0) {
    return {
      collectionId: dataset.collectionId,
      revision: dataset.revision,
      studyDay: dataset.studyDay,
      mode,
      query,
      valid: false,
      diagnostics: parsed.diagnostics,
      chips,
      sortBy: effectiveSortBy,
      sortDirection: effectiveSortDirection,
      preferences: dataset.preferences,
      totalActiveCards: dataset.cardEntries.length,
      totalActiveNotes: activeNoteIds.size,
      totalMatched: 0,
      cards: [],
      notes: [],
      facets,
    };
  }

  const evalCtx: SearchEvaluationContext = {
    currentStudyDay: dataset.studyDay,
    now: dataset.now,
  };

  const matchedCardEntries = dataset.cardEntries.filter((entry) =>
    evaluateSearchExpr(parsed.ast, entry.doc, evalCtx),
  );

  const dirMultiplier = effectiveSortDirection === "desc" ? -1 : 1;

  if (mode === "cards") {
    const sortKey = effectiveSortBy as BrowserCardColumnKey;
    const sortedCards = matchedCardEntries
      .map((entry) => entry.row)
      .sort((a, b) => {
        const cmp = compareCardRows(a, b, sortKey) * dirMultiplier;
        return cmp !== 0 ? cmp : a.cardId.localeCompare(b.cardId);
      });

    return {
      collectionId: dataset.collectionId,
      revision: dataset.revision,
      studyDay: dataset.studyDay,
      mode,
      query,
      valid: true,
      diagnostics: [],
      chips,
      sortBy: sortKey,
      sortDirection: effectiveSortDirection,
      preferences: dataset.preferences,
      totalActiveCards: dataset.cardEntries.length,
      totalActiveNotes: activeNoteIds.size,
      totalMatched: sortedCards.length,
      cards: sortedCards,
      notes: [],
      facets,
    };
  }

  // Notes mode: group all active Cards per Note for Notes that have >= 1 matching Card
  const matchedNoteIds = new Set(matchedCardEntries.map((entry) => entry.row.noteId));
  const cardsByNoteId = new Map<string, BrowserCardRow[]>();
  for (const entry of dataset.cardEntries) {
    if (!matchedNoteIds.has(entry.row.noteId)) {
      continue;
    }
    const list = cardsByNoteId.get(entry.row.noteId);
    if (list) {
      list.push(entry.row);
    } else {
      cardsByNoteId.set(entry.row.noteId, [entry.row]);
    }
  }

  const noteRows: BrowserNoteRow[] = [];
  for (const noteId of matchedNoteIds) {
    const base = dataset.noteBaseById.get(noteId);
    const noteCards = cardsByNoteId.get(noteId) ?? [];
    if (!base) {
      continue;
    }
    const deckSet = new Set<string>();
    let latestUpdated = base.updatedAt;
    for (const card of noteCards) {
      deckSet.add(card.homeDeckPath);
      if (card.updatedAt > latestUpdated) {
        latestUpdated = card.updatedAt;
      }
    }
    noteRows.push({
      noteId: base.noteId,
      primaryCardId: noteCards[0]?.cardId ?? null,
      sortField: base.sortField,
      noteTypeId: base.noteTypeId,
      noteTypeName: base.noteTypeName,
      cardCount: noteCards.length,
      homeDecks: [...deckSet].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
      tags: base.tags,
      createdAt: base.createdAt,
      updatedAt: latestUpdated,
    });
  }

  const noteSortKey = effectiveSortBy as BrowserNoteColumnKey;
  noteRows.sort((a, b) => {
    const cmp = compareNoteRows(a, b, noteSortKey) * dirMultiplier;
    return cmp !== 0 ? cmp : a.noteId.localeCompare(b.noteId);
  });

  return {
    collectionId: dataset.collectionId,
    revision: dataset.revision,
    studyDay: dataset.studyDay,
    mode,
    query,
    valid: true,
    diagnostics: [],
    chips,
    sortBy: noteSortKey,
    sortDirection: effectiveSortDirection,
    preferences: dataset.preferences,
    totalActiveCards: dataset.cardEntries.length,
    totalActiveNotes: activeNoteIds.size,
    totalMatched: noteRows.length,
    cards: [],
    notes: noteRows,
    facets,
  };
}
