import {
  type BrowserCardColumnKey,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserPreferences,
  type BrowserSortDirection,
  type Card,
  createInitialSchedulingState,
  DEFAULT_BROWSER_PREFERENCES,
  DEFAULT_CLOZE_CARD_CSS,
  DEFAULT_STANDARD_CARD_CSS,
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
import { ThemeProvider } from "./theme-provider";

const STUDY_DAY = "2026-07-10";
const EVAL_CTX = {
  currentStudyDay: STUDY_DAY,
  now: Date.UTC(2026, 6, 10, 12, 0, 0),
};

const BASIC_NOTE_TYPE: NoteType = {
  id: "nt-basic",
  collectionId: "col-visual",
  name: "Basic",
  kind: "standard",
  builtInKind: "basic",
  css: DEFAULT_STANDARD_CARD_CSS,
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
      backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const REVERSED_NOTE_TYPE: NoteType = {
  id: "nt-rev",
  collectionId: "col-visual",
  name: "Basic (and reversed card)",
  kind: "standard",
  builtInKind: "basic_reversed",
  css: DEFAULT_STANDARD_CARD_CSS,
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
      backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
      deckOverrideId: null,
    },
    {
      id: "tpl-rev-2",
      noteTypeId: "nt-rev",
      name: "Card 2",
      ordinal: 1,
      frontTemplate: "{{Back}}",
      backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const CLOZE_NOTE_TYPE: NoteType = {
  id: "nt-cloze",
  collectionId: "col-visual",
  name: "Cloze",
  kind: "cloze",
  builtInKind: "cloze",
  css: DEFAULT_CLOZE_CARD_CSS,
  fields: [
    {
      id: "f-c-text",
      name: "Text",
      kind: "cloze_text",
      ordinal: 0,
      sticky: false,
      rtl: false,
      isSortField: true,
    },
    {
      id: "f-c-extra",
      name: "Back Extra",
      kind: "rich_text",
      ordinal: 1,
      sticky: false,
      rtl: false,
    },
  ],
  cardTemplates: [
    {
      id: "tpl-cloze-1",
      noteTypeId: "nt-cloze",
      name: "Cloze",
      ordinal: 0,
      frontTemplate: "{{cloze:Text}}",
      backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
      deckOverrideId: null,
    },
  ],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

interface VisualBrowserEntry {
  readonly doc: SearchableCardDocument;
  readonly row: BrowserCardRowItem;
}

const ENTRIES: readonly VisualBrowserEntry[] = [
  {
    doc: {
      cardId: "card-atp-1",
      noteId: "note-atp",
      deckPath: "Science::Biology",
      noteTypeName: "Cloze",
      templateName: "Cloze 1",
      fields: {
        Text: "{{c1::ATP synthase}} drives oxidative phosphorylation",
        "Back Extra": "Inner mitochondrial membrane",
      },
      tags: ["science::biology", "exam"],
      scheduling: {
        ...createInitialSchedulingState(1),
        state: "learning",
        stepIndex: 1,
        dueAt: Date.UTC(2026, 6, 10, 12, 15),
        reps: 1,
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-07-08",
      ratedStudyDays: ["2026-07-10"],
    },
    row: {
      cardId: "card-atp-1",
      noteId: "note-atp",
      noteCardCount: 1,
      sortField: "ATP synthase drives oxidative phosphorylation",
      templateName: "Cloze 1",
      noteTypeId: "nt-cloze",
      noteTypeName: "Cloze",
      homeDeckId: "deck-bio",
      homeDeckPath: "Science::Biology",
      state: "learning",
      dueAt: Date.UTC(2026, 6, 10, 12, 15),
      dueDay: null,
      newPosition: 1,
      scheduledDays: null,
      stability: 1.8,
      difficulty: 5.4,
      retrievability: 0.99,
      reps: 1,
      lapses: 0,
      suspended: false,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: false,
      isFiltered: false,
      tags: ["science::biology", "exam"],
      createdAt: Date.UTC(2026, 6, 8),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
  {
    doc: {
      cardId: "card-mito-1",
      noteId: "note-mito",
      deckPath: "Science::Biology",
      noteTypeName: "Basic",
      templateName: "Card 1",
      fields: { Front: "Mitochondria", Back: "Powerhouse generating ATP" },
      tags: ["science::biology", "leech"],
      scheduling: {
        ...createInitialSchedulingState(2),
        state: "review",
        dueDay: "2026-07-10",
        scheduledDays: 24,
        stability: 28.4,
        difficulty: 6.1,
        reps: 14,
        lapses: 3,
        lastReviewStudyDay: "2026-06-16",
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-06-01",
      ratedStudyDays: ["2026-07-10"],
    },
    row: {
      cardId: "card-mito-1",
      noteId: "note-mito",
      noteCardCount: 1,
      sortField: "Mitochondria",
      templateName: "Card 1",
      noteTypeId: "nt-basic",
      noteTypeName: "Basic",
      homeDeckId: "deck-bio",
      homeDeckPath: "Science::Biology",
      state: "review",
      dueAt: null,
      dueDay: "2026-07-10",
      newPosition: 2,
      scheduledDays: 24,
      stability: 28.4,
      difficulty: 6.1,
      retrievability: 0.9,
      reps: 14,
      lapses: 3,
      suspended: false,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: true,
      isFiltered: false,
      tags: ["science::biology", "leech"],
      createdAt: Date.UTC(2026, 5, 1),
      updatedAt: Date.UTC(2026, 6, 9),
    },
  },
  {
    doc: {
      cardId: "card-covalent-1",
      noteId: "note-covalent",
      deckPath: "Science::Chemistry",
      noteTypeName: "Basic",
      templateName: "Card 1",
      fields: { Front: "Covalent Bond", Back: "Shared electron pair between atoms" },
      tags: ["science::chemistry"],
      scheduling: {
        ...createInitialSchedulingState(3),
        state: "review",
        dueDay: "2026-07-11",
        scheduledDays: 10,
        stability: 11.2,
        difficulty: 4.8,
        reps: 5,
        lapses: 0,
        buriedUntilDay: "2026-07-10",
        buryKind: "sibling",
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-06-20",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-covalent-1",
      noteId: "note-covalent",
      noteCardCount: 1,
      sortField: "Covalent Bond",
      templateName: "Card 1",
      noteTypeId: "nt-basic",
      noteTypeName: "Basic",
      homeDeckId: "deck-chem",
      homeDeckPath: "Science::Chemistry",
      state: "review",
      dueAt: null,
      dueDay: "2026-07-11",
      newPosition: 3,
      scheduledDays: 10,
      stability: 11.2,
      difficulty: 4.8,
      retrievability: 0.93,
      reps: 5,
      lapses: 0,
      suspended: false,
      buriedUntilDay: "2026-07-10",
      buryKind: "sibling",
      isCurrentlyBuried: true,
      isDue: false,
      isFiltered: false,
      tags: ["science::chemistry"],
      createdAt: Date.UTC(2026, 5, 20),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
  {
    doc: {
      cardId: "card-chloro-1",
      noteId: "note-chloro",
      deckPath: "Science::Biology",
      noteTypeName: "Basic (and reversed card)",
      templateName: "Card 1",
      fields: { Front: "Chloroplast", Back: "Organelle driving photosynthesis" },
      tags: ["science::plants", "exam"],
      scheduling: { ...createInitialSchedulingState(4), state: "new" },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-07-10",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-chloro-1",
      noteId: "note-chloro",
      noteCardCount: 2,
      sortField: "Chloroplast",
      templateName: "Card 1",
      noteTypeId: "nt-rev",
      noteTypeName: "Basic (and reversed card)",
      homeDeckId: "deck-bio",
      homeDeckPath: "Science::Biology",
      state: "new",
      dueAt: null,
      dueDay: null,
      newPosition: 4,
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
      tags: ["science::plants", "exam"],
      createdAt: Date.UTC(2026, 6, 10),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
  {
    doc: {
      cardId: "card-chloro-2",
      noteId: "note-chloro",
      deckPath: "Science::Biology",
      noteTypeName: "Basic (and reversed card)",
      templateName: "Card 2",
      fields: { Front: "Chloroplast", Back: "Organelle driving photosynthesis" },
      tags: ["science::plants", "exam"],
      scheduling: {
        ...createInitialSchedulingState(5),
        state: "review",
        suspended: true,
        dueDay: "2026-07-14",
        scheduledDays: 7,
        stability: 8.5,
        difficulty: 5.0,
        reps: 2,
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-07-10",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-chloro-2",
      noteId: "note-chloro",
      noteCardCount: 2,
      sortField: "Chloroplast",
      templateName: "Card 2",
      noteTypeId: "nt-rev",
      noteTypeName: "Basic (and reversed card)",
      homeDeckId: "deck-bio",
      homeDeckPath: "Science::Biology",
      state: "review",
      dueAt: null,
      dueDay: "2026-07-14",
      newPosition: 5,
      scheduledDays: 7,
      stability: 8.5,
      difficulty: 5.0,
      retrievability: 0.95,
      reps: 2,
      lapses: 0,
      suspended: true,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: false,
      isFiltered: false,
      tags: ["science::plants", "exam"],
      createdAt: Date.UTC(2026, 6, 10),
      updatedAt: Date.UTC(2026, 6, 10),
    },
  },
  {
    doc: {
      cardId: "card-archived-1",
      noteId: "note-archived",
      deckPath: "Science::Chemistry",
      noteTypeName: "Basic",
      templateName: "Card 1",
      fields: { Front: "Phlogiston Theory", Back: "Superseded combustion hypothesis" },
      tags: ["science::chemistry", "archived"],
      scheduling: {
        ...createInitialSchedulingState(6),
        state: "review",
        suspended: true,
        dueDay: "2026-08-01",
      },
      media: { hasMedia: false, hasAudio: false, hasImage: false },
      createdStudyDay: "2026-06-01",
      ratedStudyDays: [],
    },
    row: {
      cardId: "card-archived-1",
      noteId: "note-archived",
      noteCardCount: 1,
      sortField: "Phlogiston Theory",
      templateName: "Card 1",
      noteTypeId: "nt-basic",
      noteTypeName: "Basic",
      homeDeckId: "deck-chem",
      homeDeckPath: "Science::Chemistry",
      state: "review",
      dueAt: null,
      dueDay: "2026-08-01",
      newPosition: 6,
      scheduledDays: 30,
      stability: 32.0,
      difficulty: 4.2,
      retrievability: 0.96,
      reps: 6,
      lapses: 0,
      suspended: true,
      buriedUntilDay: null,
      buryKind: null,
      isCurrentlyBuried: false,
      isDue: false,
      isFiltered: false,
      tags: ["science::chemistry", "archived"],
      createdAt: Date.UTC(2026, 5, 1),
      updatedAt: Date.UTC(2026, 5, 15),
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
      cardCount: 6,
      noteCount: 5,
    },
    {
      id: "deck-bio",
      name: "Biology",
      path: "Science::Biology",
      depth: 1,
      hasChildren: false,
      cardCount: 4,
      noteCount: 3,
    },
    {
      id: "deck-chem",
      name: "Chemistry",
      path: "Science::Chemistry",
      depth: 1,
      hasChildren: false,
      cardCount: 2,
      noteCount: 2,
    },
  ],
  tags: [
    { name: "archived", fullTag: "archived", depth: 0, cardCount: 1, noteCount: 1, children: [] },
    { name: "exam", fullTag: "exam", depth: 0, cardCount: 3, noteCount: 2, children: [] },
    { name: "leech", fullTag: "leech", depth: 0, cardCount: 1, noteCount: 1, children: [] },
    {
      name: "science",
      fullTag: "science",
      depth: 0,
      cardCount: 6,
      noteCount: 5,
      children: [
        {
          name: "biology",
          fullTag: "science::biology",
          depth: 1,
          cardCount: 2,
          noteCount: 2,
          children: [],
        },
        {
          name: "chemistry",
          fullTag: "science::chemistry",
          depth: 1,
          cardCount: 2,
          noteCount: 2,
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
  ],
  untaggedCardCount: 0,
  untaggedNoteCount: 0,
  noteTypes: [
    { id: "nt-basic", name: "Basic", cardCount: 3, noteCount: 3 },
    { id: "nt-rev", name: "Basic (and reversed card)", cardCount: 2, noteCount: 1 },
    { id: "nt-cloze", name: "Cloze", cardCount: 1, noteCount: 1 },
  ],
  states: {
    new: 1,
    learn: 1,
    review: 4,
    due: 1,
    suspended: 2,
    buried: 1,
    leech: 1,
    filtered: 0,
  },
};

const NOTE_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "note-mito": {
    Front: "<p><strong>Mitochondria</strong></p>",
    Back: "<p>Powerhouse generating <strong>ATP</strong> via cellular respiration</p>",
  },
  "note-chloro": {
    Front: "<p>Chloroplast</p>",
    Back: "<p>Organelle driving photosynthesis</p>",
  },
  "note-atp": {
    Text: "<p>{{c1::ATP synthase}} drives oxidative phosphorylation</p>",
    "Back Extra": "<p>Inner mitochondrial membrane</p>",
  },
  "note-covalent": {
    Front: "<p>Covalent Bond</p>",
    Back: "<p>Shared electron pair between atoms</p>",
  },
  "note-archived": {
    Front: "<p>Phlogiston Theory</p>",
    Back: "<p>Superseded combustion hypothesis</p>",
  },
};

export function CollectionBrowserVisual() {
  const [mode, setMode] = useState<BrowserMode>("cards");
  const [query, setQuery] = useState("deck:Science -tag:archived");
  const [preferences, setPreferences] = useState<BrowserPreferences>(DEFAULT_BROWSER_PREFERENCES);
  const [sortBy, setSortBy] = useState<BrowserCardColumnKey | BrowserNoteColumnKey>("due");
  const [sortDirection, setSortDirection] = useState<BrowserSortDirection>("asc");

  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const chips = useMemo(() => extractSearchFilterChips(query), [query]);
  const valid = parsed.diagnostics.length === 0;

  const matchedCards = useMemo(
    () =>
      valid
        ? ENTRIES.filter((entry) => evaluateSearchExpr(parsed.ast, entry.doc, EVAL_CTX)).map(
            (entry) => entry.row,
          )
        : [],
    [parsed, valid],
  );

  const matchedNotes = useMemo<readonly BrowserNoteRowItem[]>(() => {
    if (!valid) return [];
    const byNote = new Map<string, BrowserCardRowItem[]>();
    for (const card of matchedCards) {
      const list = byNote.get(card.noteId);
      if (list) list.push(card);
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
      const nt =
        noteId === "note-chloro"
          ? REVERSED_NOTE_TYPE
          : noteId === "note-atp"
            ? CLOZE_NOTE_TYPE
            : BASIC_NOTE_TYPE;
      const cards: Card[] = ENTRIES.filter((e) => e.row.noteId === noteId).map((e) => ({
        id: e.row.cardId,
        collectionId: "col-visual",
        noteId,
        generationKey:
          nt.id === "nt-rev"
            ? e.row.templateName === "Card 1"
              ? "tpl-rev-1"
              : "tpl-rev-2"
            : nt.id === "nt-cloze"
              ? "cloze:1"
              : "tpl-basic-1",
        deckId: e.row.homeDeckId,
        scheduling: e.doc.scheduling,
        trashedAt: null,
        trashReason: null,
        createdAt: e.row.createdAt,
        updatedAt: e.row.updatedAt,
      }));
      return {
        revision: 4,
        note: {
          id: noteId,
          collectionId: "col-visual",
          noteTypeId: nt.id,
          fields: NOTE_FIELDS[noteId] ?? { Front: "", Back: "" },
          sortFieldNormalized: "",
          tags: ENTRIES.find((e) => e.row.noteId === noteId)?.row.tags ?? [],
          trashedAt: null,
          createdAt: Date.UTC(2026, 5, 1),
          updatedAt: Date.UTC(2026, 6, 9),
        },
        noteType: nt,
        cards,
      };
    },
    [],
  );

  const onLoadCardInfo = useCallback(async (cardId: string): Promise<CardInfoDetails> => {
    const entry = ENTRIES.find((e) => e.row.cardId === cardId) ?? ENTRIES[1];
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
        {
          id: "rev-4",
          reviewedAt: Date.UTC(2026, 5, 16, 8, 30),
          studyDay: "2026-06-16",
          kind: "review",
          rating: 3,
          durationMs: 3200,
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
    <ThemeProvider>
      <div className="min-h-screen bg-background p-4 text-foreground">
        <CollectionBrowser
          mode={mode}
          query={query}
          studyDay={STUDY_DAY}
          valid={valid}
          diagnostics={parsed.diagnostics}
          chips={chips}
          sortBy={sortBy}
          sortDirection={sortDirection}
          preferences={preferences}
          totalActiveCards={ENTRIES.length}
          totalActiveNotes={new Set(ENTRIES.map((e) => e.row.noteId)).size}
          totalMatched={mode === "cards" ? matchedCards.length : matchedNotes.length}
          cards={matchedCards}
          notes={matchedNotes}
          facets={FACETS}
          onModeChange={setMode}
          onQueryChange={setQuery}
          onSortChange={(col, dir) => {
            setSortBy(col);
            setSortDirection(dir);
          }}
          onPreferencesChange={(patch) => setPreferences((prev) => ({ ...prev, ...patch }))}
          onSaveAsFilteredDeck={() => {}}
          inspector={{
            decks: FACETS.decks.map((d) => ({ id: d.id, name: d.name, path: d.path })),
            existingTags: [
              "archived",
              "exam",
              "leech",
              "science::biology",
              "science::chemistry",
              "science::plants",
            ],
            onLoadNoteDetail,
            onLoadCardInfo,
            onSaveNote: async (currentDetail) => ({
              status: "saved",
              noteId: currentDetail.note.id,
              cardCount: 1,
            }),
          }}
        />
      </div>
    </ThemeProvider>
  );
}
