import type { ReviewRating } from "@openstudy/domain";
import { useState } from "react";
import type { CommandPaletteItem } from "../lib/command-palette";
import type { ThemePreference } from "../lib/theme";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewLiveAnnouncement,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
  type ActiveReviewUndoSummary,
} from "./active-review";
import { AppShell, type AppShellLinkProps, type AppShellUser } from "./app-shell";
import type { CommandPaletteDeckTarget, CommandPaletteFilteredDeckTarget } from "./command-palette";
import { DeckTree, type DeckTreeItem } from "./deck-tree";
import { ShortcutRegistryProvider } from "./shortcut-provider";
import { ThemeProvider, useTheme } from "./theme-provider";

const STORY_USER: AppShellUser = {
  id: "user-kb-1",
  name: "Alan Turing",
  email: "alan@openstudy.test",
  role: "admin",
};

const STORY_DECKS: readonly DeckTreeItem[] = [
  {
    id: "deck-bio",
    parentDeckId: null,
    name: "Biology",
    path: "Biology",
    depth: 0,
    hasChildren: true,
    counts: { newCount: 4, learnCount: 1, dueCount: 2, totalCards: 7 },
  },
  {
    id: "deck-bio-cell",
    parentDeckId: "deck-bio",
    name: "Cell Biology",
    path: "Biology::Cell Biology",
    depth: 1,
    hasChildren: false,
    counts: { newCount: 2, learnCount: 0, dueCount: 1, totalCards: 3 },
  },
  {
    id: "deck-hist",
    parentDeckId: null,
    name: "History",
    path: "History",
    depth: 0,
    hasChildren: false,
    counts: { newCount: 0, learnCount: 0, dueCount: 0, totalCards: 2 },
  },
];

const PALETTE_DECKS: readonly CommandPaletteDeckTarget[] = STORY_DECKS.map((d) => ({
  id: d.id,
  name: d.name,
  path: d.path,
  totalDue: d.counts.newCount + d.counts.learnCount + d.counts.dueCount,
}));

const PALETTE_FILTERED_DECKS: readonly CommandPaletteFilteredDeckTarget[] = [
  {
    id: "fdeck-exam",
    name: "Midterm Cram",
    reschedule: false,
    remainingCount: 15,
  },
];

const RATING_PREVIEWS: ActiveReviewRatingPreviews = {
  1: {
    rating: 1,
    label: "1m",
    intervalKind: "intraday",
    delayMs: 60_000,
    intervalDays: null,
    dueAt: Date.now() + 60_000,
    dueDay: null,
  },
  2: {
    rating: 2,
    label: "6m",
    intervalKind: "intraday",
    delayMs: 360_000,
    intervalDays: null,
    dueAt: Date.now() + 360_000,
    dueDay: null,
  },
  3: {
    rating: 3,
    label: "10m",
    intervalKind: "intraday",
    delayMs: 600_000,
    intervalDays: null,
    dueAt: Date.now() + 600_000,
    dueDay: null,
  },
  4: {
    rating: 4,
    label: "4d",
    intervalKind: "interday",
    delayMs: null,
    intervalDays: 4,
    dueAt: null,
    dueDay: "2026-04-20",
  },
};

const HINT_CARD: ActiveReviewCardFront = {
  cardId: "card-hint-1",
  noteId: "note-hint-1",
  homeDeckPath: "Biology::Cell Biology",
  noteTypeName: "Basic",
  templateName: "Card 1",
  seed: "seed-hint-1",
  frontHtml: `<div id="card-prompt">What organelle generates ATP?</div>
    <span class="openstudy-hint" data-openstudy-hint>
      <button type="button" class="hint" data-openstudy-hint-toggle aria-expanded="false">Hint 1</button>
      <span class="openstudy-hint-content" data-openstudy-hint-content hidden>Powerhouse of the cell</span>
    </span>
    <span class="openstudy-hint" data-openstudy-hint>
      <button type="button" class="hint" data-openstudy-hint-toggle aria-expanded="false">Hint 2</button>
      <span class="openstudy-hint-content" data-openstudy-hint-content hidden>Starts with M</span>
    </span>`,
  css: "",
  hasTypeIn: false,
  maxAnswerSeconds: 60,
};

const HINT_CARD_REVEAL: ActiveReviewRevealState = {
  cardId: "card-hint-1",
  backHtml: `<div id="card-prompt">What organelle generates ATP?</div>
    <hr id="answer" />
    <div id="card-answer">Mitochondria</div>`,
  backCss: "",
  attemptId: null,
  gradingResult: null,
  ratingPreviews: RATING_PREVIEWS,
};

function IntegratedShellAndStudy({ isMacOverride }: { readonly isMacOverride: boolean }) {
  const { preference, setPreference } = useTheme();
  const [activePath, setActivePath] = useState("/app/study");
  const [lastEvent, setLastEvent] = useState("none");
  const [contextualActions, setContextualActions] = useState<readonly CommandPaletteItem[]>([]);
  const [revealed, setRevealed] = useState(false);
  const [undoStack, setUndoStack] = useState<readonly ActiveReviewUndoSummary[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState<ActiveReviewLiveAnnouncement | null>(
    null,
  );

  const announce = (message: string) => {
    setLiveAnnouncement((prev) => ({
      id: (typeof prev?.id === "number" ? prev.id : 0) + 1,
      message,
    }));
  };

  const renderLink = ({ to, children, onClick, ...rest }: AppShellLinkProps) => (
    <a
      href={to}
      onClick={(event) => {
        event.preventDefault();
        setActivePath(to);
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  );

  return (
    <ShortcutRegistryProvider isMacOverride={isMacOverride}>
      <AppShell
        user={STORY_USER}
        activePath={activePath}
        distractionFree={activePath === "/app/study"}
        renderLink={renderLink}
        decks={PALETTE_DECKS}
        filteredDecks={PALETTE_FILTERED_DECKS}
        contextualActions={contextualActions}
        themePreference={preference}
        onNavigate={(to) => {
          setActivePath(to);
          setLastEvent(`nav:${to}`);
        }}
        onSelectDeck={(deckId) => {
          setLastEvent(`deck:${deckId}`);
        }}
        onSelectFilteredDeck={(filteredDeckId) => {
          setLastEvent(`filtered:${filteredDeckId}`);
        }}
        onAddNote={() => {
          setLastEvent("add-note");
        }}
        onSelectTheme={(next: ThemePreference) => {
          setPreference(next);
          setLastEvent(`theme:${next}`);
        }}
      >
        <div className="sr-only" data-testid="story-active-path">
          {activePath}
        </div>
        <div className="sr-only" data-testid="story-last-event">
          {lastEvent}
        </div>

        {activePath === "/app/study" ? (
          <ActiveReview
            deckName="Cell Biology"
            deckPath="Biology::Cell Biology"
            studyDay="2026-04-16"
            status="active"
            counts={{ newCount: 2, learnCount: 0, dueCount: 1, totalDue: 3 }}
            totalCardsInDeck={3}
            card={HINT_CARD}
            reveal={revealed ? HINT_CARD_REVEAL : null}
            nextWaitingLearningDueAt={null}
            waitingLearningCount={0}
            undoStack={undoStack}
            liveAnnouncement={liveAnnouncement}
            onExit={() => setActivePath("/app")}
            onReveal={() => {
              setRevealed(true);
              announce("Answer revealed.");
            }}
            onRate={({ rating }: { readonly rating: ReviewRating }) => {
              setUndoStack((prev) => [
                ...prev,
                { id: `u-${prev.length + 1}`, label: "Undo rating" },
              ]);
              setRevealed(false);
              announce(`Rated ${rating}. Next interval: ${RATING_PREVIEWS[rating].label}.`);
              setLastEvent(`rate:${rating}`);
            }}
            onCardAction={(action) => {
              setLastEvent(`action:${action}`);
            }}
            onSetDueDate={(payload) => {
              setUndoStack((prev) => [...prev, { id: "u-due", label: "Undo Set Due Date" }]);
              setLastEvent(`set-due:${payload.minOffsetDays}-${payload.maxOffsetDays}`);
            }}
            onResetCard={(payload) => {
              setUndoStack((prev) => [...prev, { id: "u-reset", label: "Undo Reset Card" }]);
              setLastEvent(`reset:${payload.resetCounts}`);
            }}
            onUndo={() => {
              setUndoStack((prev) => prev.slice(0, -1));
              announce("Undone.");
              setLastEvent("undo");
            }}
            onStudyEarly={() => {}}
            onOpenCardInfo={() => setLastEvent("card-info")}
            onCloseCardInfo={() => {}}
            onEditNote={() => setLastEvent("edit-note")}
            onRegisterContextualActions={setContextualActions}
          />
        ) : (
          <DeckTree
            decks={STORY_DECKS}
            onSelectDeck={(deckId) => setLastEvent(`study-deck:${deckId}`)}
            onAddNote={(deckId) => setLastEvent(`add-note:${deckId ?? "default"}`)}
          />
        )}
      </AppShell>
    </ShortcutRegistryProvider>
  );
}

export function StudyShellNonMac() {
  return (
    <ThemeProvider>
      <IntegratedShellAndStudy isMacOverride={false} />
    </ThemeProvider>
  );
}

export function StudyShellMac() {
  return (
    <ThemeProvider>
      <IntegratedShellAndStudy isMacOverride={true} />
    </ThemeProvider>
  );
}
