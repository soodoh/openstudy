import {
  type BrowserCardColumnKey,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserPreferences,
  type BrowserSortDirection,
  type Card,
  createInitialSchedulingState,
  DEFAULT_BROWSER_PREFERENCES,
  evaluateSearchExpr,
  extractSearchFilterChips,
  type NoteType,
  parseSearchQuery,
  type SearchableCardDocument,
} from "@openstudy/domain";
import { useCallback, useMemo, useState } from "react";
import type {
  BrowserCardRowItem,
  BrowserNoteDetailSnapshot,
  BrowserNoteRowItem,
  BrowserSidebarFacets,
} from "./browser-types";
import type { CardInfoDetails } from "./card-scheduling-info-panel";
import { CollectionBrowser } from "./collection-browser";

const BASIC_NOTE_TYPE: NoteType = {
  id: "nt-basic",
  collectionId: "col-1",
  name: "Basic",
  kind: "standard",
  builtInKind: "basic",
  css: "",
  fields: [
    {
      id: "f-front",
      name: "Front",
      kind: "rich_text",
      ordinal: 0,
      sticky: false,
      rtl: false,
      isSortField: true,
    },
    { id: "f-back", name: "Back", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
  ],
  cardTemplates: [
    {
      id: "tpl-basic-1",
      noteTypeId: "nt-basic",
      name: "Card 1",
      ordinal: 0,
      frontTemplate: "{{Front}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const REVERSED_NOTE_TYPE: NoteType = {
  id: "nt-rev",
  collectionId: "col-1",
  name: "Basic (and reversed card)",
  kind: "standard",
  builtInKind: "basic_reversed",
  css: "",
  fields: [
    {
      id: "f-r-front",
      name: "Front",
      kind: "rich_text",
      ordinal: 0,
      sticky: false,
      rtl: false,
      isSortField: true,
    },
    { id: "f-r-back", name: "Back", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
  ],
  cardTemplates: [
    {
      id: "tpl-rev-1",
      noteTypeId: "nt-rev",
      name: "Card 1",
      ordinal: 0,
      frontTemplate: "{{Front}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
      deckOverrideId: null,
    },
    {
      id: "tpl-rev-2",
      noteTypeId: "nt-rev",
      name: "Card 2",
      ordinal: 1,
      frontTemplate: "{{Back}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Front}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const EVAL_CTX = {
  currentStudyDay: "2026-07-10",
  now: Date.UTC(2026, 6, 10, 12, 0, 0),
};

interface StoryCardEntry {
  readonly doc: SearchableCardDocument;
  readonly row: BrowserCardRowItem;
}

const INITIAL_ENTRIES: readonly StoryCardEntry[] = [
  {
    doc: {
      cardId: "card-mito-1",
      noteId: "note-mito",
      deckPath: "Science::Biology",
      noteTypeName: "Basic",
      templateName: "Card 1",
      fields: { Front: "Mitochondria", Back: "Powerhouse of the cell" },
      tags: ["science::biology", "leech"],
      scheduling: {
        ...createInitialSchedulingState(1),
        state: "review",
        dueDay: "2026-07-10",
        scheduledDays: 24,
        stability: 28.4,
        difficulty: 6.1,
        reps: 14,
        lapses: 3,
        lastReviewStudyDay: "2026-07-09",
      },
      media: { hasMedia: true, hasAudio: true, hasImage: false },
      createdStudyDay: "2026-07-01",
      ratedStudyDays: ["2026-07-10"],
    },
    row: {
      cardId: "card-mito-1",
      noteId: "note-mito",
      sortField: "Mitochondria",
      templateName: "Card 1",
      noteTypeId: "nt-basic",
      noteTypeName: "Basic",
      homeDeckId: "deck-bio",
      homeDeckPath: "Science::Biology",
      state: "review",
      dueAt: null,
      dueDay: "2026-07-10",
      newPosition: 1,
      scheduledDays: 24,
      stability: 28.4,
      difficulty: 6.1,
      retrievability: 0.91,
      reps: 14,
      lapses: 3,
      suspended: false,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: true,
      isFiltered: false,
      tags: ["science::biology", "leech"],
      createdAt: Date.UTC(2026, 6, 1),
      updatedAt: Date.UTC(2026, 6, 9),
    },
  },
  {
    doc: {
      cardId: "card-chloro-1",
      noteId: "note-chloro",
      deckPath: "Science",
      noteTypeName: "Basic (and reversed card)",
      templateName: "Card 1",
      fields: { Front: "Chloroplast", Back: "Photosynthesis" },
      tags: ["science::plants"],
      scheduling: { ...createInitialSchedulingState(2), state: "new" },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-07-10",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-chloro-1",
      noteId: "note-chloro",
      sortField: "Chloroplast",
      templateName: "Card 1",
      noteTypeId: "nt-rev",
      noteTypeName: "Basic (and reversed card)",
      homeDeckId: "deck-sci",
      homeDeckPath: "Science",
      state: "new",
      dueAt: null,
      dueDay: null,
      newPosition: 2,
      scheduledDays: null,
      stability: null,
      difficulty: null,
      retrievability: null,
      reps: 0,
      lapses: 0,
      suspended: false,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: false,
      isFiltered: false,
      tags: ["science::plants"],
      createdAt: Date.UTC(2026, 6, 10),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
  {
    doc: {
      cardId: "card-chloro-2",
      noteId: "note-chloro",
      deckPath: "Science",
      noteTypeName: "Basic (and reversed card)",
      templateName: "Card 2",
      fields: { Front: "Chloroplast", Back: "Photosynthesis" },
      tags: ["science::plants"],
      scheduling: {
        ...createInitialSchedulingState(3),
        state: "review",
        suspended: true,
        dueDay: "2026-07-12",
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-07-10",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-chloro-2",
      noteId: "note-chloro",
      sortField: "Chloroplast",
      templateName: "Card 2",
      noteTypeId: "nt-rev",
      noteTypeName: "Basic (and reversed card)",
      homeDeckId: "deck-sci",
      homeDeckPath: "Science",
      state: "review",
      dueAt: null,
      dueDay: "2026-07-12",
      newPosition: 3,
      scheduledDays: 5,
      stability: 5.5,
      difficulty: 5.0,
      retrievability: 0.94,
      reps: 2,
      lapses: 0,
      suspended: true,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: false,
      isFiltered: false,
      tags: ["science::plants"],
      createdAt: Date.UTC(2026, 6, 10),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
];

const FACETS: BrowserSidebarFacets = {
  decks: [
    {
      id: "deck-sci",
      name: "Science",
      path: "Science",
      depth: 0,
      hasChildren: true,
      cardCount: 3,
      noteCount: 2,
    },
    {
      id: "deck-bio",
      name: "Biology",
      path: "Science::Biology",
      depth: 1,
      hasChildren: false,
      cardCount: 1,
      noteCount: 1,
    },
  ],
  tags: [
    {
      name: "science",
      fullTag: "science",
      depth: 0,
      cardCount: 3,
      noteCount: 2,
      children: [
        {
          name: "biology",
          fullTag: "science::biology",
          depth: 1,
          cardCount: 1,
          noteCount: 1,
          children: [],
        },
        {
          name: "plants",
          fullTag: "science::plants",
          depth: 1,
          cardCount: 2,
          noteCount: 1,
          children: [],
        },
      ],
    },
    { name: "leech", fullTag: "leech", depth: 0, cardCount: 1, noteCount: 1, children: [] },
  ],
  untaggedCardCount: 0,
  untaggedNoteCount: 0,
  noteTypes: [
    { id: "nt-basic", name: "Basic", cardCount: 1, noteCount: 1 },
    { id: "nt-rev", name: "Basic (and reversed card)", cardCount: 2, noteCount: 1 },
  ],
  states: {
    new: 1,
    learn: 0,
    review: 2,
    due: 1,
    suspended: 1,
    buried: 0,
    leech: 1,
    filtered: 0,
  },
};

export function InteractiveBrowser() {
  const [mode, setMode] = useState<BrowserMode>("cards");
  const [query, setQuery] = useState("");
  const [preferences, setPreferences] = useState<BrowserPreferences>(DEFAULT_BROWSER_PREFERENCES);
  const [sortBy, setSortBy] = useState<BrowserCardColumnKey | BrowserNoteColumnKey>("sortField");
  const [sortDirection, setSortDirection] = useState<BrowserSortDirection>("asc");
  const [noteFieldsById, setNoteFieldsById] = useState<Record<string, Record<string, string>>>({
    "note-mito": { Front: "<p>Mitochondria</p>", Back: "<p>Powerhouse of the cell</p>" },
    "note-chloro": { Front: "<p>Chloroplast</p>", Back: "<p>Photosynthesis</p>" },
  });
  const [lastPrefPatch, setLastPrefPatch] = useState<string>("none");

  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const chips = useMemo(() => extractSearchFilterChips(query), [query]);
  const valid = parsed.diagnostics.length === 0;

  const matchedCards = useMemo(() => {
    if (!valid) return [];
    const list = INITIAL_ENTRIES.filter((entry) =>
      evaluateSearchExpr(parsed.ast, entry.doc, EVAL_CTX),
    ).map((entry) => {
      const updatedFront = noteFieldsById[entry.row.noteId]?.Front?.replace(/<[^>]+>/g, "").trim();
      return updatedFront ? { ...entry.row, sortField: updatedFront } : entry.row;
    });
    const mult = sortDirection === "desc" ? -1 : 1;
    return [...list].sort((a, b) => a.sortField.localeCompare(b.sortField) * mult);
  }, [parsed, valid, noteFieldsById, sortDirection]);

  const matchedNotes = useMemo<BrowserNoteRowItem[]>(() => {
    if (!valid) return [];
    const byNote = new Map<string, BrowserCardRowItem[]>();
    for (const card of matchedCards) {
      const arr = byNote.get(card.noteId);
      if (arr) arr.push(card);
      else byNote.set(card.noteId, [card]);
    }
    return [...byNote.entries()].map(([noteId, noteCards]) => ({
      noteId,
      primaryCardId: noteCards[0]?.cardId ?? null,
      sortField: noteCards[0]?.sortField ?? "(Empty)",
      noteTypeId: noteCards[0]?.noteTypeId ?? "nt-basic",
      noteTypeName: noteCards[0]?.noteTypeName ?? "Basic",
      cardCount: noteCards.length,
      homeDecks: [...new Set(noteCards.map((c) => c.homeDeckPath))],
      tags: noteCards[0]?.tags ?? [],
      createdAt: noteCards[0]?.createdAt ?? 0,
      updatedAt: noteCards[0]?.updatedAt ?? 0,
    }));
  }, [matchedCards, valid]);

  const onLoadNoteDetail = useCallback(
    async (noteId: string): Promise<BrowserNoteDetailSnapshot> => {
      const isChloro = noteId === "note-chloro";
      const nt = isChloro ? REVERSED_NOTE_TYPE : BASIC_NOTE_TYPE;
      const cards: Card[] = INITIAL_ENTRIES.filter((e) => e.row.noteId === noteId).map((e) => ({
        id: e.row.cardId,
        collectionId: "col-1",
        noteId,
        generationKey: isChloro
          ? e.row.templateName === "Card 1"
            ? "tpl-rev-1"
            : "tpl-rev-2"
          : "tpl-basic-1",
        deckId: e.row.homeDeckId,
        scheduling: e.doc.scheduling,
        trashedAt: null,
        trashReason: null,
        createdAt: e.row.createdAt,
        updatedAt: e.row.updatedAt,
      }));
      return {
        revision: 3,
        note: {
          id: noteId,
          collectionId: "col-1",
          noteTypeId: nt.id,
          fields: noteFieldsById[noteId] ?? { Front: "", Back: "" },
          sortFieldNormalized: "",
          tags: INITIAL_ENTRIES.find((e) => e.row.noteId === noteId)?.row.tags ?? [],
          trashedAt: null,
          createdAt: Date.UTC(2026, 6, 1),
          updatedAt: Date.UTC(2026, 6, 9),
        },
        noteType: nt,
        cards,
      };
    },
    [noteFieldsById],
  );

  const onLoadCardInfo = useCallback(async (cardId: string): Promise<CardInfoDetails> => {
    const entry = INITIAL_ENTRIES.find((e) => e.row.cardId === cardId) ?? INITIAL_ENTRIES[0];
    if (!entry) {
      throw new Error("Missing story Card entry");
    }
    return {
      cardId: entry.row.cardId,
      noteId: entry.row.noteId,
      homeDeckPath: entry.row.homeDeckPath,
      noteTypeName: entry.row.noteTypeName,
      templateName: entry.row.templateName,
      tags: entry.row.tags,
      scheduling: entry.doc.scheduling,
      retrievability: entry.row.retrievability,
      createdAt: entry.row.createdAt,
      reviews: [
        {
          id: "rev-1",
          reviewedAt: Date.UTC(2026, 6, 10, 10, 0),
          studyDay: "2026-07-10",
          kind: "rescheduled",
          rating: null,
          durationMs: 0,
          cardStateBefore: "review",
          scheduledDaysBefore: 20,
          elapsedDays: 20,
          undoneAt: null,
          attemptId: null,
        },
        {
          id: "rev-2",
          reviewedAt: Date.UTC(2026, 6, 9, 10, 0),
          studyDay: "2026-07-09",
          kind: "cram",
          rating: 3,
          durationMs: 2500,
          cardStateBefore: "review",
          scheduledDaysBefore: 14,
          elapsedDays: 14,
          undoneAt: Date.UTC(2026, 6, 9, 10, 1),
          attemptId: null,
        },
        {
          id: "rev-3",
          reviewedAt: Date.UTC(2026, 6, 8, 9, 0),
          studyDay: "2026-07-08",
          kind: "manual",
          rating: null,
          durationMs: 0,
          cardStateBefore: "review",
          scheduledDaysBefore: 10,
          elapsedDays: 10,
          undoneAt: null,
          attemptId: null,
        },
      ],
    };
  }, []);

  return (
    <div className="p-4">
      <output
        data-testid="browser-story-last-pref"
        className="mb-2 block font-mono text-xs text-muted-foreground"
      >
        {lastPrefPatch}
      </output>
      <CollectionBrowser
        mode={mode}
        query={query}
        valid={valid}
        diagnostics={parsed.diagnostics}
        chips={chips}
        sortBy={sortBy}
        sortDirection={sortDirection}
        preferences={preferences}
        totalActiveCards={INITIAL_ENTRIES.length}
        totalActiveNotes={2}
        totalMatched={mode === "cards" ? matchedCards.length : matchedNotes.length}
        cards={matchedCards}
        notes={matchedNotes}
        facets={FACETS}
        onModeChange={(nextMode) => {
          setMode(nextMode);
          setSortBy(nextMode === "cards" ? preferences.cardsSortBy : preferences.notesSortBy);
          setSortDirection(
            nextMode === "cards" ? preferences.cardsSortDirection : preferences.notesSortDirection,
          );
        }}
        onQueryChange={setQuery}
        onSortChange={(col, dir) => {
          setSortBy(col);
          setSortDirection(dir);
          const patch =
            mode === "cards"
              ? { cardsSortBy: col as BrowserCardColumnKey, cardsSortDirection: dir }
              : { notesSortBy: col as BrowserNoteColumnKey, notesSortDirection: dir };
          setPreferences((prev) => ({ ...prev, ...patch }));
          setLastPrefPatch(JSON.stringify(patch));
        }}
        onPreferencesChange={(patch) => {
          setPreferences((prev) => ({ ...prev, ...patch }));
          setLastPrefPatch(JSON.stringify(patch));
        }}
        inspector={{
          decks: [
            { id: "deck-sci", name: "Science", path: "Science" },
            { id: "deck-bio", name: "Biology", path: "Science::Biology" },
          ],
          existingTags: ["science::biology", "science::plants", "leech"],
          onLoadNoteDetail,
          onLoadCardInfo,
          onSaveNote: async (noteId, payload) => {
            setNoteFieldsById((prev) => ({ ...prev, [noteId]: { ...payload.fields } }));
            const updatedDetail = await onLoadNoteDetail(noteId);
            return {
              status: "saved",
              noteId,
              cardCount: updatedDetail.cards.length,
              updatedDetail: {
                ...updatedDetail,
                revision: updatedDetail.revision + 1,
                note: { ...updatedDetail.note, fields: { ...payload.fields }, tags: payload.tags },
              },
            };
          },
        }}
      />
    </div>
  );
}

const LARGE_CARDS: readonly BrowserCardRowItem[] = Array.from({ length: 400 }, (_, idx) => ({
  cardId: `vcard-${idx + 1}`,
  noteId: `vnote-${idx + 1}`,
  sortField: `Virtualized Term #${String(idx + 1).padStart(3, "0")}`,
  templateName: "Card 1",
  noteTypeId: "nt-basic",
  noteTypeName: "Basic",
  homeDeckId: "deck-sci",
  homeDeckPath: "Science",
  state: idx % 2 === 0 ? "review" : "new",
  dueAt: null,
  dueDay: idx % 2 === 0 ? "2026-07-10" : null,
  newPosition: idx + 1,
  scheduledDays: idx % 2 === 0 ? 15 : null,
  stability: idx % 2 === 0 ? 18.5 : null,
  difficulty: idx % 2 === 0 ? 5.2 : null,
  retrievability: idx % 2 === 0 ? 0.92 : null,
  reps: idx % 2 === 0 ? 4 : 0,
  lapses: 0,
  suspended: false,
  buriedUntilDay: null,
  buryKind: null,
  isCurrentlyBuried: false,
  isDue: idx % 2 === 0,
  isFiltered: false,
  tags: ["bulk"],
  createdAt: Date.UTC(2026, 6, 1),
  updatedAt: Date.UTC(2026, 6, 10),
}));

export function VirtualizedLargeBrowser() {
  return (
    <div className="p-4">
      <CollectionBrowser
        mode="cards"
        query=""
        valid={true}
        diagnostics={[]}
        chips={[]}
        sortBy="sortField"
        sortDirection="asc"
        preferences={DEFAULT_BROWSER_PREFERENCES}
        totalActiveCards={LARGE_CARDS.length}
        totalActiveNotes={LARGE_CARDS.length}
        totalMatched={LARGE_CARDS.length}
        cards={LARGE_CARDS}
        notes={[]}
        facets={FACETS}
        onModeChange={() => {}}
        onQueryChange={() => {}}
        onSortChange={() => {}}
        onPreferencesChange={() => {}}
        inspector={{
          decks: [{ id: "deck-sci", name: "Science", path: "Science" }],
          existingTags: ["bulk"],
          onLoadNoteDetail: async (noteId) => ({
            revision: 1,
            note: {
              id: noteId,
              collectionId: "col-1",
              noteTypeId: "nt-basic",
              fields: { Front: noteId, Back: "Back" },
              sortFieldNormalized: noteId,
              tags: ["bulk"],
              trashedAt: null,
              createdAt: 0,
              updatedAt: 0,
            },
            noteType: BASIC_NOTE_TYPE,
            cards: [],
          }),
          onLoadCardInfo: async (cardId) => ({
            cardId,
            noteId: "vnote-1",
            homeDeckPath: "Science",
            noteTypeName: "Basic",
            templateName: "Card 1",
            tags: ["bulk"],
            scheduling: createInitialSchedulingState(1),
            retrievability: null,
            createdAt: 0,
            reviews: [],
          }),
          onSaveNote: async (noteId) => ({ status: "saved", noteId, cardCount: 1 }),
        }}
      />
    </div>
  );
}
