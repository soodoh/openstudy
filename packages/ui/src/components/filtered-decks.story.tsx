import {
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  type DeckPreset,
  type FilteredDeckFilter,
} from "@openstudy/domain";
import { useState } from "react";
import { ActiveReview, type ActiveReviewRevealState } from "./active-review";
import { Button } from "./button";
import { type CustomStudyDeckOption, CustomStudyDialog } from "./custom-study-dialog";
import {
  FilteredDeckBuilderDialog,
  type FilteredDeckBuilderPreview,
} from "./filtered-deck-builder-dialog";
import { type FilteredDeckSectionItem, FilteredDecksSection } from "./filtered-decks-section";

const TODAY = "2026-07-10";

const SAMPLE_PRESET: DeckPreset = {
  id: "preset-default",
  collectionId: "col-1",
  name: "Default",
  isDefault: true,
  config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 20, reviewsPerDay: 100 },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const SAMPLE_DECKS: readonly CustomStudyDeckOption[] = [
  {
    id: "d-bio",
    name: "Biology",
    path: "Science::Biology",
    presetId: "preset-default",
    overrides: {},
  },
  {
    id: "d-chem",
    name: "Chemistry",
    path: "Science::Chemistry",
    presetId: "preset-default",
    overrides: {},
  },
];

async function mockPreview(
  filters: readonly FilteredDeckFilter[],
): Promise<FilteredDeckBuilderPreview> {
  const perFilter = filters.map((f, idx) => ({
    search: f.search,
    valid: true,
    diagnostics: [],
    rawMatchedCount: idx === 0 ? 12 : 5,
    eligibleCount: idx === 0 ? 9 : 4,
    selectedCount: Math.min(f.limit, idx === 0 ? 9 : 4),
  }));
  return {
    valid: true,
    filters: perFilter,
    totalSelectedCount: perFilter.reduce((sum, item) => sum + item.selectedCount, 0),
  };
}

export function FilteredDecksLifecycleStory() {
  const [filteredDecks, setFilteredDecks] = useState<FilteredDeckSectionItem[]>([
    {
      id: "fd-1",
      collectionId: "col-1",
      name: "Biology Due",
      filters: [{ search: "deck:Science::Biology is:due", limit: 50, order: "order_due" }],
      reschedule: true,
      cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      lastBuiltAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      counts: { newCount: 0, learnCount: 1, dueCount: 4, totalDue: 5 },
      totalCards: 5,
    },
  ]);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editing, setEditing] = useState<FilteredDeckSectionItem | null>(null);
  const [lastAction, setLastAction] = useState("none");

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div data-testid="story-last-action" className="font-mono text-xs text-muted-foreground">
        {lastAction}
      </div>
      <FilteredDecksSection
        filteredDecks={filteredDecks}
        onNewFilteredDeck={() => {
          setEditing(null);
          setBuilderOpen(true);
        }}
        onStudyFilteredDeck={(id) => setLastAction(`study:${id}`)}
        onRebuildFilteredDeck={(id) => {
          setFilteredDecks((prev) =>
            prev.map((fd) =>
              fd.id === id
                ? {
                    ...fd,
                    counts: { newCount: 0, learnCount: 1, dueCount: 6, totalDue: 7 },
                    totalCards: 7,
                    waitingLearningCount: 0,
                  }
                : fd,
            ),
          );
          setLastAction(`rebuild:${id}`);
        }}
        onEmptyFilteredDeck={(id) => {
          setFilteredDecks((prev) =>
            prev.map((fd) =>
              fd.id === id
                ? {
                    ...fd,
                    counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
                    totalCards: 0,
                    waitingLearningCount: 0,
                  }
                : fd,
            ),
          );
          setLastAction(`empty:${id}`);
        }}
        onEditFilteredDeck={(fd) => {
          setEditing(fd);
          setBuilderOpen(true);
        }}
        onDeleteFilteredDeck={(id) => {
          setFilteredDecks((prev) => prev.filter((fd) => fd.id !== id));
          setLastAction(`delete:${id}`);
        }}
      />

      <FilteredDeckBuilderDialog
        open={builderOpen}
        mode={editing ? "edit" : "create"}
        initialFilteredDeck={editing}
        onPreview={mockPreview}
        onClose={() => setBuilderOpen(false)}
        onSubmit={async (payload) => {
          if (payload.filteredDeckId) {
            setFilteredDecks((prev) =>
              prev.map((fd) =>
                fd.id === payload.filteredDeckId
                  ? {
                      ...fd,
                      name: payload.name,
                      filters: payload.filters,
                      reschedule: payload.reschedule,
                      cramDelays: payload.cramDelays,
                    }
                  : fd,
              ),
            );
            setLastAction(`edit:${payload.filteredDeckId}:${payload.name}`);
          } else {
            const newId = `fd-${filteredDecks.length + 1}`;
            setFilteredDecks((prev) => [
              ...prev,
              {
                id: newId,
                collectionId: "col-1",
                name: payload.name,
                filters: payload.filters,
                reschedule: payload.reschedule,
                cramDelays: payload.cramDelays,
                lastBuiltAt: Date.now(),
                createdAt: Date.now(),
                updatedAt: Date.now(),
                counts: { newCount: 3, learnCount: 0, dueCount: 10, totalDue: 13 },
                totalCards: 13,
              },
            ]);
            setLastAction(
              `create:${newId}:${payload.reschedule ? "reschedule" : "cram"}:${payload.filters.length}`,
            );
          }
        }}
      />
    </div>
  );
}

export function CustomStudyPresetsStory() {
  const [open, setOpen] = useState(true);
  const [lastResult, setLastResult] = useState("none");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div
        data-testid="custom-study-story-result"
        className="font-mono text-xs text-muted-foreground"
      >
        {lastResult}
      </div>
      <Button type="button" onClick={() => setOpen(true)}>
        Open Custom Study
      </Button>
      <CustomStudyDialog
        open={open}
        decks={SAMPLE_DECKS}
        presets={[SAMPLE_PRESET]}
        existingFilteredDecks={[
          {
            id: "fd-existing",
            collectionId: "col-1",
            name: "Custom Study: Biology",
            filters: [{ search: "deck:Science::Biology is:due", limit: 100, order: "order_due" }],
            reschedule: true,
            cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
            lastBuiltAt: 1_700_000_000_000,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
          },
        ]}
        existingTags={["exam", "science::cell", "leech"]}
        currentStudyDay={TODAY}
        initialDeckId="d-bio"
        onPreview={mockPreview}
        onClose={() => setOpen(false)}
        onIncreaseTodayLimits={async (payload) => {
          setLastResult(`limits:${payload.deckId}:${payload.newPerDay}:${payload.reviewsPerDay}`);
        }}
        onCreateOrRebuildFilteredDeck={async (payload) => {
          setLastResult(
            `fd:${payload.rebuildFilteredDeckId ?? "new"}:${payload.reschedule ? "reschedule" : "cram"}:${payload.filters[0]?.search ?? ""}`,
          );
        }}
      />
    </div>
  );
}

export function FilteredCramActiveReviewStory() {
  const [revealed, setRevealed] = useState(false);
  const [lastRated, setLastRated] = useState("none");

  const revealState: ActiveReviewRevealState = {
    cardId: "c-1",
    backHtml: "<div><strong>Mitochondria</strong> produce ATP.</div>",
    backCss: "",
    attemptId: null,
    gradingResult: null,
    ratingPreviews: {
      1: {
        rating: 1,
        label: "2m",
        intervalKind: "intraday",
        delayMs: 120_000,
        intervalDays: null,
        dueAt: null,
        dueDay: null,
      },
      2: {
        rating: 2,
        label: "6m",
        intervalKind: "intraday",
        delayMs: 360_000,
        intervalDays: null,
        dueAt: null,
        dueDay: null,
      },
      3: {
        rating: 3,
        label: "12m",
        intervalKind: "intraday",
        delayMs: 720_000,
        intervalDays: null,
        dueAt: null,
        dueDay: null,
      },
      4: {
        rating: 4,
        label: "Exit",
        intervalKind: "exit",
        delayMs: null,
        intervalDays: null,
        dueAt: null,
        dueDay: null,
      },
    },
  };

  return (
    <div>
      <div data-testid="cram-story-last-rated" className="sr-only">
        {lastRated}
      </div>
      <ActiveReview
        deckName="Quick Bio Cram"
        deckPath="Quick Bio Cram"
        filteredDeckMode="cram"
        status="active"
        counts={{ newCount: 0, learnCount: 1, dueCount: 2, totalDue: 3 }}
        totalCardsInDeck={3}
        card={{
          cardId: "c-1",
          noteId: "n-1",
          homeDeckPath: "Science::Biology",
          noteTypeName: "Basic",
          templateName: "Card 1",
          seed: "c-1:0",
          frontHtml: "<div>What organelle synthesizes ATP?</div>",
          css: "",
          hasTypeIn: false,
          maxAnswerSeconds: 60,
        }}
        reveal={revealed ? revealState : null}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={() => setLastRated("exit")}
        onReveal={() => setRevealed(true)}
        onRate={({ rating }) => setLastRated(`rate:${rating}`)}
        onCardAction={() => undefined}
        onUndo={() => undefined}
        onStudyEarly={() => undefined}
        onOpenCardInfo={() => undefined}
        onCloseCardInfo={() => undefined}
      />
    </div>
  );
}

export function HeldFilteredDeckStory() {
  const [filteredDecks, setFilteredDecks] = useState<FilteredDeckSectionItem[]>([
    {
      id: "fd-held",
      collectionId: "col-1",
      name: "Held Only",
      filters: [{ search: "tag:fd-match", limit: 10, order: "order_due" }],
      reschedule: true,
      cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      lastBuiltAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
      totalCards: 1,
      waitingLearningCount: 0,
    },
    {
      id: "fd-waiting",
      collectionId: "col-1",
      name: "Waiting Only",
      filters: [{ search: "tag:fd-waiting", limit: 10, order: "order_due" }],
      reschedule: true,
      cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      lastBuiltAt: 1_700_000_000_000,
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_001_000,
      counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
      totalCards: 1,
      waitingLearningCount: 1,
    },
    {
      id: "fd-mixed",
      collectionId: "col-1",
      name: "Mixed Held",
      filters: [{ search: "tag:fd-mixed", limit: 10, order: "order_due" }],
      reschedule: true,
      cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      lastBuiltAt: 1_700_000_000_000,
      createdAt: 1_700_000_002_000,
      updatedAt: 1_700_000_002_000,
      counts: { newCount: 0, learnCount: 1, dueCount: 0, totalDue: 1 },
      totalCards: 3,
      waitingLearningCount: 1,
    },
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <FilteredDecksSection
        filteredDecks={filteredDecks}
        onNewFilteredDeck={() => undefined}
        onStudyFilteredDeck={() => undefined}
        onRebuildFilteredDeck={() => undefined}
        onEmptyFilteredDeck={(id) => {
          setFilteredDecks((prev) =>
            prev.map((fd) =>
              fd.id === id
                ? {
                    ...fd,
                    counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
                    totalCards: 0,
                    waitingLearningCount: 0,
                  }
                : fd,
            ),
          );
        }}
        onEditFilteredDeck={() => undefined}
        onDeleteFilteredDeck={(id) => {
          setFilteredDecks((prev) => prev.filter((fd) => fd.id !== id));
        }}
      />
    </div>
  );
}
