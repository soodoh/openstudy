import {
  DEFAULT_STUDY_PREFERENCES,
  type ReviewRating,
  type StudyPreferences,
  type StudyPreferencesPatch,
} from "@openstudy/domain";
import { useEffect, useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
} from "./active-review";
import { StudyPreferencesSettingsCard } from "./study-preferences-settings-card";
import { ThemeProvider } from "./theme-provider";

const SAMPLE_PREVIEWS: ActiveReviewRatingPreviews = {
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
    dueDay: "2026-06-19",
  },
};

const BASIC_MOBILE_CARD: ActiveReviewCardFront = {
  cardId: "mobile-basic-1",
  noteId: "note-mobile-1",
  homeDeckPath: "Medicine::Anatomy",
  noteTypeName: "Basic",
  templateName: "Card 1",
  seed: "mobile-basic-1:0",
  frontHtml: '<div class="prompt">Which cranial nerve mediates vision?</div>',
  css: ".prompt { font-size: 20px; font-weight: 600; padding: 12px 0; }",
  hasTypeIn: false,
  maxAnswerSeconds: 60,
};

const TYPE_IN_MOBILE_CARD: ActiveReviewCardFront = {
  cardId: "mobile-typein-1",
  noteId: "note-mobile-2",
  homeDeckPath: "Medicine::Anatomy",
  noteTypeName: "Basic (type in the answer)",
  templateName: "Card 1",
  seed: "mobile-typein-1:0",
  frontHtml:
    '<div class="prompt">Capital of France</div><div class="openstudy-type-box"><input id="typeans" type="text" data-openstudy-type-input autocomplete="off" /></div>',
  css: ".prompt { font-size: 20px; font-weight: 600; }",
  hasTypeIn: true,
  maxAnswerSeconds: 60,
};

const IO_BASE_SVG_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='200' viewBox='0 0 320 200'%3E%3Crect width='320' height='200' fill='%23dbeafe'/%3E%3Ctext x='160' y='105' text-anchor='middle' font-size='22' fill='%231e3a8a'%3EAnatomy Diagram%3C/text%3E%3C/svg%3E";

const IO_STAGE_HTML = `
<div class="openstudy-io-stage" data-openstudy-io-stage="true" data-openstudy-io-asset-id="io-demo-1" data-openstudy-io-side="back" data-openstudy-io-reveal-mode="hide-all-guess-one" data-openstudy-io-masks-toggled="false">
  <div class="openstudy-io-controls">
    <div class="openstudy-io-zoom-group">
      <button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-out>-</button>
      <span class="openstudy-io-zoom-label" data-openstudy-io-zoom-label>100%</span>
      <button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-in>+</button>
      <button type="button" class="openstudy-io-btn" data-openstudy-io-zoom-reset>Reset</button>
    </div>
    <button type="button" class="openstudy-io-btn openstudy-io-toggle-btn" data-openstudy-io-toggle-masks aria-pressed="false">Toggle Masks</button>
  </div>
  <div class="openstudy-io-viewport" data-openstudy-io-viewport style="height: 180px;">
    <div class="openstudy-io-canvas" data-openstudy-io-canvas style="width: 320px; height: 180px;">
      <img class="openstudy-io-image" src="${IO_BASE_SVG_DATA_URI}" alt="Anatomy Diagram" />
      <svg class="openstudy-io-overlay" data-openstudy-io-overlay viewBox="0 0 320 200">
        <rect class="openstudy-io-mask openstudy-io-mask-target" data-io-shape-id="s1" data-io-group-id="g1" data-io-role="target" data-io-visible="false" x="40" y="50" width="120" height="60" />
      </svg>
    </div>
  </div>
</div>`;

const IO_MOBILE_CARD: ActiveReviewCardFront = {
  cardId: "mobile-io-1",
  noteId: "note-mobile-3",
  homeDeckPath: "Medicine::Anatomy",
  noteTypeName: "Image Occlusion",
  templateName: "Occlusion 1",
  seed: "mobile-io-1:0",
  frontHtml: IO_STAGE_HTML.replace(
    'data-openstudy-io-side="back"',
    'data-openstudy-io-side="front"',
  ),
  css: "",
  hasTypeIn: false,
  maxAnswerSeconds: 60,
};

export function StudyPreferencesSettingsDemo() {
  const [prefs, setPrefs] = useState<StudyPreferences>(DEFAULT_STUDY_PREFERENCES);
  const [status, setStatus] = useState<string | null>(null);

  const handleChange = (patch: StudyPreferencesPatch) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
    setStatus("Study preferences saved.");
  };

  return (
    <ThemeProvider>
      <div className="mx-auto max-w-2xl space-y-4 p-4">
        <StudyPreferencesSettingsCard
          preferences={prefs}
          statusMessage={status}
          onChange={handleChange}
        />
        <pre
          data-testid="prefs-json"
          className="rounded-lg border border-border bg-muted p-3 text-xs"
        >
          {JSON.stringify(prefs)}
        </pre>
      </div>
    </ThemeProvider>
  );
}

export function MobileActiveReviewErgonomics() {
  const [prefs, setPrefs] = useState<StudyPreferences>({
    ...DEFAULT_STUDY_PREFERENCES,
    swipeGesturesEnabled: false,
  });
  const [cardKind, setCardKind] = useState<"basic" | "typein" | "io">("basic");
  const [revealed, setRevealed] = useState(false);
  const [ratedLog, setRatedLog] = useState<string[]>([]);
  const [exited, setExited] = useState(false);

  const activeCard =
    cardKind === "basic"
      ? BASIC_MOBILE_CARD
      : cardKind === "typein"
        ? TYPE_IN_MOBILE_CARD
        : IO_MOBILE_CARD;

  const revealState: ActiveReviewRevealState | null = revealed
    ? {
        cardId: activeCard.cardId,
        backHtml:
          cardKind === "io"
            ? IO_STAGE_HTML
            : cardKind === "typein"
              ? '<div class="prompt">Capital of France</div><hr id="answer"><div>Paris</div>'
              : '<div class="prompt">Which cranial nerve mediates vision?</div><hr id="answer"><div class="answer">CN II (Optic nerve)</div>',
        backCss: activeCard.css,
        attemptId: null,
        gradingResult: null,
        ratingPreviews: SAMPLE_PREVIEWS,
      }
    : null;

  return (
    <ThemeProvider>
      <div>
        <div
          data-testid="mobile-ergonomics-toolbar"
          className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/40 p-2 text-xs"
        >
          <button
            type="button"
            data-testid="story-select-basic"
            onClick={() => {
              setCardKind("basic");
              setRevealed(false);
            }}
            className="rounded border border-border bg-background px-2 py-1"
          >
            Basic
          </button>
          <button
            type="button"
            data-testid="story-select-typein"
            onClick={() => {
              setCardKind("typein");
              setRevealed(false);
            }}
            className="rounded border border-border bg-background px-2 py-1"
          >
            Type-in
          </button>
          <button
            type="button"
            data-testid="story-select-io"
            onClick={() => {
              setCardKind("io");
              setRevealed(false);
            }}
            className="rounded border border-border bg-background px-2 py-1"
          >
            IO
          </button>
          <button
            type="button"
            data-testid="story-toggle-counts"
            onClick={() => setPrefs((p) => ({ ...p, showRemainingCounts: !p.showRemainingCounts }))}
            className="rounded border border-border bg-background px-2 py-1"
          >
            Counts:{String(prefs.showRemainingCounts)}
          </button>
          <button
            type="button"
            data-testid="story-toggle-intervals"
            onClick={() => setPrefs((p) => ({ ...p, showNextIntervals: !p.showNextIntervals }))}
            className="rounded border border-border bg-background px-2 py-1"
          >
            Intervals:{String(prefs.showNextIntervals)}
          </button>
          <button
            type="button"
            data-testid="story-toggle-timer"
            onClick={() => setPrefs((p) => ({ ...p, showReviewTimer: !p.showReviewTimer }))}
            className="rounded border border-border bg-background px-2 py-1"
          >
            Timer:{String(prefs.showReviewTimer)}
          </button>
          <button
            type="button"
            data-testid="story-toggle-swipe"
            onClick={() =>
              setPrefs((p) => ({ ...p, swipeGesturesEnabled: !p.swipeGesturesEnabled }))
            }
            className="rounded border border-border bg-background px-2 py-1"
          >
            Swipe:{String(prefs.swipeGesturesEnabled)}
          </button>
          <button
            type="button"
            data-testid="story-toggle-wakelock"
            onClick={() => setPrefs((p) => ({ ...p, wakeLockEnabled: !p.wakeLockEnabled }))}
            className="rounded border border-border bg-background px-2 py-1"
          >
            WakeLock:{String(prefs.wakeLockEnabled)}
          </button>
          <span data-testid="story-rated-log" className="font-mono">
            {ratedLog.join(",") || "none"}
          </span>
        </div>

        {exited ? (
          <div data-testid="story-exited-view" className="p-6 text-sm">
            Exited study
          </div>
        ) : (
          <ActiveReview
            deckName="Anatomy"
            deckPath="Medicine::Anatomy"
            status="active"
            counts={{ newCount: 3, learnCount: 1, dueCount: 4, totalDue: 8 }}
            totalCardsInDeck={12}
            card={activeCard}
            reveal={revealState}
            nextWaitingLearningDueAt={null}
            waitingLearningCount={0}
            undoStack={[]}
            showRemainingCounts={prefs.showRemainingCounts}
            showNextIntervals={prefs.showNextIntervals}
            defaultShowReviewTimer={prefs.showReviewTimer}
            swipeGesturesEnabled={prefs.swipeGesturesEnabled}
            wakeLockEnabled={prefs.wakeLockEnabled}
            onExit={() => setExited(true)}
            onReveal={() => setRevealed(true)}
            onRate={({ rating }: { readonly rating: ReviewRating }) => {
              setRatedLog((prev) => [...prev, String(rating)]);
              setRevealed(false);
            }}
            onCardAction={() => {}}
            onUndo={() => {}}
            onStudyEarly={() => {}}
            onOpenCardInfo={() => {}}
            onCloseCardInfo={() => {}}
          />
        )}
      </div>
    </ThemeProvider>
  );
}

export interface MobileActiveReviewVisualProps {
  readonly cardKind?: "basic" | "typein";
  readonly initialRevealed?: boolean;
  readonly showRemainingCounts?: boolean;
  readonly showNextIntervals?: boolean;
  readonly showReviewTimer?: boolean;
  readonly swipeGesturesEnabled?: boolean;
}

export function MobileActiveReviewVisual({
  cardKind = "basic",
  initialRevealed = false,
  showRemainingCounts = true,
  showNextIntervals = true,
  showReviewTimer = false,
  swipeGesturesEnabled = false,
}: MobileActiveReviewVisualProps) {
  const [revealed, setRevealed] = useState(initialRevealed);

  useEffect(() => {
    setRevealed(initialRevealed);
  }, [initialRevealed]);

  const activeCard = cardKind === "typein" ? TYPE_IN_MOBILE_CARD : BASIC_MOBILE_CARD;
  const revealState: ActiveReviewRevealState | null = revealed
    ? {
        cardId: activeCard.cardId,
        backHtml:
          cardKind === "typein"
            ? '<div class="prompt">Capital of France</div><hr id="answer"><div class="answer">Paris</div>'
            : '<div class="prompt">Which cranial nerve mediates vision?</div><hr id="answer"><div class="answer">CN II (Optic nerve)</div>',
        backCss: activeCard.css,
        attemptId: null,
        gradingResult: null,
        ratingPreviews: SAMPLE_PREVIEWS,
      }
    : null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Anatomy"
        deckPath="Medicine::Anatomy"
        status="active"
        counts={{ newCount: 3, learnCount: 1, dueCount: 4, totalDue: 8 }}
        totalCardsInDeck={12}
        card={activeCard}
        reveal={revealState}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[{ id: "undo-1", label: "Undo rating (Good)" }]}
        showRemainingCounts={showRemainingCounts}
        showNextIntervals={showNextIntervals}
        defaultShowReviewTimer={showReviewTimer}
        swipeGesturesEnabled={swipeGesturesEnabled}
        wakeLockEnabled={false}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => setRevealed(false)}
        onCardAction={() => {}}
        onUndo={() => {}}
        onStudyEarly={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function MobileStudyPreferencesVisual() {
  const [prefs, setPrefs] = useState<StudyPreferences>(DEFAULT_STUDY_PREFERENCES);
  const [status, setStatus] = useState<string | null>(null);

  return (
    <ThemeProvider>
      <div className="min-h-dvh bg-background p-4 text-foreground">
        <StudyPreferencesSettingsCard
          preferences={prefs}
          statusMessage={status}
          onChange={(patch) => {
            setPrefs((prev) => ({ ...prev, ...patch }));
            setStatus("Study preferences saved.");
          }}
        />
      </div>
    </ThemeProvider>
  );
}
