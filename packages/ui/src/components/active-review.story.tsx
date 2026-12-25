import { gradeTypeInAnswer } from "@openstudy/card-runtime";
import { createInitialSchedulingState, type ReviewRating } from "@openstudy/domain";
import { useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardAction,
  type ActiveReviewCardFront,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
  type ActiveReviewStatus,
  type ActiveReviewToast,
  type ActiveReviewUndoSummary,
} from "./active-review";
import type { CardInfoDetails } from "./card-info-dialog";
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
    delayMs: 330_000,
    intervalDays: null,
    dueAt: Date.now() + 330_000,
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

const TYPE_IN_CARD: ActiveReviewCardFront = {
  cardId: "card-type-1",
  noteId: "note-type-1",
  homeDeckPath: "Languages::French",
  noteTypeName: "Basic (type in the answer)",
  templateName: "Card 1",
  seed: "card-type-1:0",
  frontHtml:
    '<div class="prompt">Capital of France</div><div class="openstudy-type-box"><input id="typeans" type="text" data-openstudy-type-input autocomplete="off" /></div>',
  css: ".prompt { font-size: 22px; font-weight: 600; }",
  hasTypeIn: true,
  maxAnswerSeconds: 60,
};

const BASIC_CARD: ActiveReviewCardFront = {
  cardId: "card-basic-2",
  noteId: "note-basic-2",
  homeDeckPath: "Languages::French",
  noteTypeName: "Basic",
  templateName: "Card 1",
  seed: "card-basic-2:0",
  frontHtml: '<div class="prompt">Capital of Japan</div>',
  css: ".prompt { font-size: 22px; font-weight: 600; }",
  hasTypeIn: false,
  maxAnswerSeconds: 60,
};

const SAMPLE_CARD_INFO: CardInfoDetails = {
  cardId: "card-basic-2",
  noteId: "note-basic-2",
  homeDeckPath: "Languages::French",
  noteTypeName: "Basic",
  templateName: "Card 1",
  tags: ["geo::asia", "leech"],
  scheduling: {
    ...createInitialSchedulingState(1),
    state: "review",
    dueDay: "2026-06-15",
    stability: 12.4,
    difficulty: 5.3,
    reps: 6,
    lapses: 2,
    scheduledDays: 10,
    lastReviewStudyDay: "2026-06-05",
  },
  retrievability: 0.91,
  createdAt: Date.UTC(2026, 4, 1, 10, 0, 0),
  reviews: [
    {
      id: "rev-2",
      reviewedAt: Date.UTC(2026, 5, 15, 10, 5, 0),
      studyDay: "2026-06-15",
      kind: "review",
      rating: 3,
      durationMs: 3200,
      cardStateBefore: "review",
      scheduledDaysBefore: 10,
      elapsedDays: 10,
      undoneAt: null,
      attemptId: "att-1",
    },
    {
      id: "rev-1",
      reviewedAt: Date.UTC(2026, 5, 15, 10, 4, 0),
      studyDay: "2026-06-15",
      kind: "manual",
      rating: 1,
      durationMs: 5400,
      cardStateBefore: "review",
      scheduledDaysBefore: 10,
      elapsedDays: 10,
      undoneAt: Date.UTC(2026, 5, 15, 10, 4, 30),
      attemptId: null,
    },
  ],
};

export function InteractiveStudyFlow() {
  const [queueIndex, setQueueIndex] = useState(0);
  const [reveal, setReveal] = useState<ActiveReviewRevealState | null>(null);
  const [undoStack, setUndoStack] = useState<
    Array<ActiveReviewUndoSummary & { readonly prevIndex: number }>
  >([]);
  const [toast, setToast] = useState<ActiveReviewToast | null>(null);
  const [cardInfoOpen, setCardInfoOpen] = useState(false);
  const [lastActionLog, setLastActionLog] = useState<string>("idle");
  const [exited, setExited] = useState(false);

  const cards = [TYPE_IN_CARD, BASIC_CARD];
  const activeCard = queueIndex < cards.length ? (cards[queueIndex] ?? null) : null;
  const status: ActiveReviewStatus = activeCard ? "active" : "caught_up";

  const handleReveal = ({
    cardId,
    submittedAnswer,
  }: {
    readonly cardId: string;
    readonly submittedAnswer?: string;
  }) => {
    if (cardId === TYPE_IN_CARD.cardId) {
      const graded = gradeTypeInAnswer(
        {
          fieldName: "Back",
          expectedAnswer: "Paris",
          ignoreCase: false,
          ignoreCombining: false,
        },
        submittedAnswer ?? "",
      );
      setReveal({
        cardId,
        backHtml: `<div class="prompt">Capital of France</div><hr id="answer"><div class="openstudy-type-result">${graded.diffHtml}</div><div class="answer">Paris</div>`,
        backCss: TYPE_IN_CARD.css,
        attemptId: "att-demo-1",
        gradingResult: graded.gradingResult,
        ratingPreviews: SAMPLE_PREVIEWS,
      });
      setLastActionLog(`revealed:${cardId}:${graded.gradingResult.passed ? "pass" : "diff"}`);
    } else {
      setReveal({
        cardId,
        backHtml: '<div class="prompt">Capital of Japan</div><hr id="answer"><div>Tokyo</div>',
        backCss: BASIC_CARD.css,
        attemptId: null,
        gradingResult: null,
        ratingPreviews: SAMPLE_PREVIEWS,
      });
      setLastActionLog(`revealed:${cardId}`);
    }
  };

  const handleRate = ({
    cardId,
    rating,
  }: {
    readonly cardId: string;
    readonly rating: ReviewRating;
  }) => {
    const labelMap: Record<ReviewRating, string> = {
      1: "Again",
      2: "Hard",
      3: "Good",
      4: "Easy",
    };
    const prevIndex = queueIndex;
    setUndoStack((prev) => [
      ...prev,
      { id: `u-${prev.length + 1}`, label: `Undo rating (${labelMap[rating]})`, prevIndex },
    ]);
    setReveal(null);
    setQueueIndex((idx) => idx + 1);
    setLastActionLog(`rated:${cardId}:${rating}`);
    if (rating === 1) {
      setToast({
        id: `leech-${Date.now()}`,
        message: "Card tagged as Leech and suspended.",
        tone: "warning",
        canUndo: true,
      });
    } else {
      setToast(null);
    }
  };

  const handleAction = (action: ActiveReviewCardAction) => {
    const prevIndex = queueIndex;
    setUndoStack((prev) => [
      ...prev,
      { id: `u-${prev.length + 1}`, label: `Undo ${action}`, prevIndex },
    ]);
    setReveal(null);
    setQueueIndex((idx) => idx + 1);
    setLastActionLog(`action:${action}`);
    setToast({
      id: `act-${Date.now()}`,
      message: `Applied ${action}.`,
      tone: "info",
      canUndo: true,
    });
  };

  const handleUndo = () => {
    const top = undoStack[undoStack.length - 1];
    if (!top) return;
    setUndoStack((prev) => prev.slice(0, -1));
    setQueueIndex(top.prevIndex);
    setReveal(null);
    setToast(null);
    setLastActionLog(`undone:${top.label}`);
  };

  return (
    <ThemeProvider>
      <div>
        <span className="sr-only" data-testid="story-action-log">
          {exited ? "exited" : lastActionLog}
        </span>
        <ActiveReview
          deckName="French"
          deckPath="Languages::French"
          studyDay="2026-06-15"
          status={status}
          counts={{
            newCount: Math.max(0, cards.length - queueIndex),
            learnCount: 0,
            dueCount: 0,
            totalDue: Math.max(0, cards.length - queueIndex),
          }}
          totalCardsInDeck={cards.length}
          card={activeCard}
          reveal={reveal}
          nextWaitingLearningDueAt={null}
          waitingLearningCount={0}
          undoStack={undoStack}
          toast={toast}
          cardInfoOpen={cardInfoOpen}
          cardInfo={SAMPLE_CARD_INFO}
          onExit={() => setExited(true)}
          onReveal={handleReveal}
          onRate={handleRate}
          onCardAction={handleAction}
          onSetDueDate={(payload) => {
            const prevIndex = queueIndex;
            setUndoStack((prev) => [
              ...prev,
              { id: `u-${prev.length + 1}`, label: "Undo Set Due Date", prevIndex },
            ]);
            setReveal(null);
            setQueueIndex((idx) => idx + 1);
            setLastActionLog(
              `set_due_date:${payload.minOffsetDays}-${payload.maxOffsetDays}:${payload.updateInterval}`,
            );
            setToast({
              id: `due-${Date.now()}`,
              message: "Updated Card due date.",
              tone: "info",
              canUndo: true,
            });
          }}
          onResetCard={(payload) => {
            const prevIndex = queueIndex;
            setUndoStack((prev) => [
              ...prev,
              { id: `u-${prev.length + 1}`, label: "Undo Reset Card", prevIndex },
            ]);
            setReveal(null);
            setQueueIndex((idx) => idx + 1);
            setLastActionLog(`reset_card:${payload.restoreNewPosition}:${payload.resetCounts}`);
            setToast({
              id: `reset-${Date.now()}`,
              message: "Reset Card to New.",
              tone: "info",
              canUndo: true,
            });
          }}
          onUndo={handleUndo}
          onStudyEarly={() => {}}
          onOpenCardInfo={() => setCardInfoOpen(true)}
          onCloseCardInfo={() => setCardInfoOpen(false)}
          onDismissToast={() => setToast(null)}
        />
      </div>
    </ThemeProvider>
  );
}

export function WaitingLearningScreen() {
  const [earlyStarted, setEarlyStarted] = useState(false);

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Japanese"
        deckPath="Languages::Japanese"
        status={earlyStarted ? "active" : "waiting_learning"}
        counts={{
          newCount: 0,
          learnCount: earlyStarted ? 1 : 0,
          dueCount: 0,
          totalDue: earlyStarted ? 1 : 0,
        }}
        totalCardsInDeck={1}
        card={earlyStarted ? BASIC_CARD : null}
        reveal={null}
        nextWaitingLearningDueAt={Date.now() + 25 * 60_000}
        waitingLearningCount={1}
        studyEarly={earlyStarted}
        undoStack={[]}
        onExit={() => {}}
        onReveal={() => {}}
        onRate={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onStudyEarly={() => setEarlyStarted(true)}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function TallAnswerAnchorScroll() {
  const [revealed, setRevealed] = useState(false);

  const tallFrontHtml = `<div class="front-block">
    <h2>Long Clinical Vignette</h2>
    ${Array.from(
      { length: 24 },
      (_, idx) =>
        `<p style="margin: 18px 0; line-height: 1.6;">Paragraph ${idx + 1}: Detailed context paragraph to make the front face taller than a single viewport before revealing the answer anchor.</p>`,
    ).join("")}
  </div>`;

  const tallBackHtml = `${tallFrontHtml}
  <hr id="answer" />
  <div id="answer-section" style="padding: 24px 0 1200px;">
    <h3>Diagnosis &amp; Explanation</h3>
    <p>This answer section sits below the #answer anchor and should be scrolled into view upon reveal.</p>
  </div>`;

  const card: ActiveReviewCardFront = {
    cardId: "card-tall-1",
    noteId: "note-tall-1",
    homeDeckPath: "Medicine",
    noteTypeName: "Basic",
    templateName: "Card 1",
    seed: "card-tall-1:0",
    frontHtml: tallFrontHtml,
    css: ".card { font-family: sans-serif; padding: 16px; }",
    frontAudio: [],
    hasTypeIn: false,
    maxAnswerSeconds: 60,
  };

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Medicine"
        deckPath="Medicine"
        status="active"
        counts={{ newCount: 1, learnCount: 0, dueCount: 0, totalDue: 1 }}
        totalCardsInDeck={1}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        card={card}
        reveal={
          revealed
            ? {
                cardId: card.cardId,
                backHtml: tallBackHtml,
                backCss: card.css,
                backAudio: [],
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={[]}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => {}}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function ClozeRevealFocus() {
  const [revealed, setRevealed] = useState(false);

  const card: ActiveReviewCardFront = {
    cardId: "card-cloze-focus-1",
    noteId: "note-cloze-focus-1",
    homeDeckPath: "Biology",
    noteTypeName: "Cloze",
    templateName: "Cloze",
    seed: "card-cloze-focus-1:0",
    frontHtml:
      'The powerhouse of the cell is the <span class="cloze" data-ordinal="1">[organelle]</span>.',
    css: ".cloze { font-weight: 700; }",
    frontAudio: [],
    hasTypeIn: false,
    maxAnswerSeconds: 60,
  };

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Biology"
        deckPath="Biology"
        status="active"
        counts={{ newCount: 1, learnCount: 0, dueCount: 0, totalDue: 1 }}
        totalCardsInDeck={1}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        card={card}
        reveal={
          revealed
            ? {
                cardId: card.cardId,
                backHtml:
                  'The powerhouse of the cell is the <span class="cloze" data-ordinal="1">mitochondria</span>.<br>\nProduces ATP.',
                backCss: card.css,
                backAudio: [],
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={[]}
        liveAnnouncement={revealed ? "Answer revealed." : null}
        liveAnnouncementKey={revealed ? 1 : null}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => {}}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function HiddenAnswerRevealFocus() {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const items: ReadonlyArray<{
    readonly card: ActiveReviewCardFront;
    readonly backHtml: string;
  }> = [
    {
      card: {
        cardId: "card-hidden-hr-1",
        noteId: "note-hidden-hr-1",
        homeDeckPath: "Custom",
        noteTypeName: "Custom",
        templateName: "Card 1",
        seed: "card-hidden-hr-1:0",
        frontHtml: "<div>Prompt with hidden separator</div>",
        css: "#answer { display: none; }",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml: '<div>Prompt with hidden separator</div><hr id="answer">Plain text back',
    },
    {
      card: {
        cardId: "card-hidden-sibling-2",
        noteId: "note-hidden-sibling-2",
        homeDeckPath: "Custom",
        noteTypeName: "Custom",
        templateName: "Card 1",
        seed: "card-hidden-sibling-2:0",
        frontHtml: "<div>Prompt with hidden sibling</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml:
        '<div>Prompt with hidden sibling</div><hr id="answer"><div style="display:none">Hidden</div><div id="visible-answer">Visible answer</div>',
    },
  ];

  const active = items[index] ?? null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Custom"
        deckPath="Custom"
        status={active ? "active" : "caught_up"}
        counts={{
          newCount: Math.max(0, items.length - index),
          learnCount: 0,
          dueCount: 0,
          totalDue: Math.max(0, items.length - index),
        }}
        totalCardsInDeck={items.length}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        card={active?.card ?? null}
        reveal={
          active && revealed
            ? {
                cardId: active.card.cardId,
                backHtml: active.backHtml,
                backCss: active.card.css,
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={[]}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => {
          setRevealed(false);
          setIndex((i) => i + 1);
        }}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function ImageOcclusionNoExtrasRevealFocus() {
  const [revealed, setRevealed] = useState(false);

  const ioMarkup = (side: "front" | "back") =>
    `<div class="openstudy-io-stage" data-openstudy-io-stage data-openstudy-io-asset-id="io-img-1" data-openstudy-io-side="${side}" data-openstudy-io-reveal-mode="hide-all-guess-one" data-openstudy-io-active-group="g1" data-openstudy-io-masks-toggled="false" data-openstudy-io-zoom="1"><div class="openstudy-io-viewport" data-openstudy-io-viewport><div class="openstudy-io-canvas" data-openstudy-io-canvas><svg viewBox="0 0 120 80" width="120" height="80" aria-label="Diagram"><rect width="120" height="80" fill="#cbd5e1"></rect></svg></div></div></div>`;

  const card: ActiveReviewCardFront = {
    cardId: "card-io-focus-1",
    noteId: "note-io-focus-1",
    homeDeckPath: "Anatomy",
    noteTypeName: "Image Occlusion",
    templateName: "Image Occlusion",
    seed: "card-io-focus-1:0",
    frontHtml: ioMarkup("front"),
    css: "",
    hasTypeIn: false,
    maxAnswerSeconds: 60,
  };

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Anatomy"
        deckPath="Anatomy"
        status="active"
        counts={{ newCount: 1, learnCount: 0, dueCount: 0, totalDue: 1 }}
        totalCardsInDeck={1}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        card={card}
        reveal={
          revealed
            ? {
                cardId: card.cardId,
                backHtml: `${ioMarkup("back")}\n<hr id="answer">\n`,
                backCss: "",
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={[]}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => {}}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function RepeatedUndoLiveRegion() {
  const [undoStack, setUndoStack] = useState<readonly ActiveReviewUndoSummary[]>([
    { id: "u-1", label: "Undo rating (Good)" },
    { id: "u-2", label: "Undo rating (Good)" },
  ]);
  const [announcement, setAnnouncement] = useState<{
    readonly id: number;
    readonly message: string;
  } | null>(null);

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Languages::French"
        deckPath="Languages::French"
        status="active"
        counts={{
          newCount: Math.max(0, 2 - undoStack.length),
          learnCount: 0,
          dueCount: 0,
          totalDue: 1,
        }}
        totalCardsInDeck={2}
        card={BASIC_CARD}
        reveal={null}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={undoStack}
        liveAnnouncement={announcement?.message ?? null}
        liveAnnouncementKey={announcement?.id ?? null}
        onExit={() => {}}
        onReveal={() => {}}
        onRate={() => {}}
        onCardAction={() => {}}
        onUndo={() => {
          setUndoStack((prev) => prev.slice(0, -1));
          setAnnouncement((prev) => ({
            id: (prev?.id ?? 0) + 1,
            message: "Good rating undone.",
          }));
        }}
        onStudyEarly={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

const SAMPLE_BACK_IMAGE_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60'%3E%3Crect width='120' height='60' fill='%230f766e'/%3E%3C/svg%3E";

export function BareMediaBackRevealFocus() {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const items: ReadonlyArray<{
    readonly card: ActiveReviewCardFront;
    readonly backHtml: string;
  }> = [
    {
      card: {
        cardId: "card-bare-img-1",
        noteId: "note-bare-img-1",
        homeDeckPath: "Media",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-bare-img-1:0",
        frontHtml: "<div>Bare image answer prompt</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml: `<div>Bare image answer prompt</div><hr id="answer"><img id="back-image" src="${SAMPLE_BACK_IMAGE_URI}" alt="Cell diagram" width="120" height="60">`,
    },
    {
      card: {
        cardId: "card-bare-img-caption-2",
        noteId: "note-bare-img-caption-2",
        homeDeckPath: "Media",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-bare-img-caption-2:0",
        frontHtml: "<div>Image with caption prompt</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml: `<div>Image with caption prompt</div><hr id="answer"><img id="back-image-caption" src="${SAMPLE_BACK_IMAGE_URI}" alt="Diagram" width="120" height="60"><div>Caption text</div>`,
    },
    {
      card: {
        cardId: "card-bare-svg-3",
        noteId: "note-bare-svg-3",
        homeDeckPath: "Media",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-bare-svg-3:0",
        frontHtml: "<div>Bare SVG answer prompt</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml:
        '<div>Bare SVG answer prompt</div><hr id="answer"><svg id="back-svg" viewBox="0 0 80 40" width="80" height="40" aria-label="Triangle"><polygon points="40,4 76,36 4,36" fill="#0f766e"/></svg>',
    },
    {
      card: {
        cardId: "card-bare-video-4",
        noteId: "note-bare-video-4",
        homeDeckPath: "Media",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-bare-video-4:0",
        frontHtml: "<div>Bare video answer prompt</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml:
        '<div>Bare video answer prompt</div><hr id="answer"><video id="back-video" width="120" height="80"></video>',
    },
  ];

  const active = items[index] ?? null;

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Media"
        deckPath="Media"
        status={active ? "active" : "caught_up"}
        counts={{
          newCount: Math.max(0, items.length - index),
          learnCount: 0,
          dueCount: 0,
          totalDue: Math.max(0, items.length - index),
        }}
        totalCardsInDeck={items.length}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        card={active?.card ?? null}
        reveal={
          active && revealed
            ? {
                cardId: active.card.cardId,
                backHtml: active.backHtml,
                backCss: "",
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={[]}
        onExit={() => {}}
        onReveal={() => setRevealed(true)}
        onRate={() => {
          setRevealed(false);
          setIndex((i) => i + 1);
        }}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}

export function HintThenClearAnnouncementLiveRegion() {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [undoStack, setUndoStack] = useState<readonly ActiveReviewUndoSummary[]>([]);
  const [announcement, setAnnouncement] = useState<{
    readonly id: number;
    readonly message: string;
  } | null>(null);

  const items: ReadonlyArray<{
    readonly card: ActiveReviewCardFront;
    readonly backHtml: string;
  }> = [
    {
      card: {
        cardId: "card-hint-clear-1",
        noteId: "note-hint-clear-1",
        homeDeckPath: "Astronomy",
        noteTypeName: "Basic With Hint",
        templateName: "Card 1",
        seed: "card-hint-clear-1:0",
        frontHtml:
          '<div>Largest planet</div><span class="openstudy-hint" data-openstudy-hint><button type="button" class="hint" data-openstudy-hint-toggle aria-expanded="false">Hint 1</button><span class="openstudy-hint-content" data-openstudy-hint-content hidden>Roman king of gods</span></span>',
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml: '<div>Largest planet</div><hr id="answer"><div>Jupiter</div>',
    },
    {
      card: {
        cardId: "card-hint-clear-2",
        noteId: "note-hint-clear-2",
        homeDeckPath: "Astronomy",
        noteTypeName: "Basic",
        templateName: "Card 1",
        seed: "card-hint-clear-2:0",
        frontHtml: "<div>Red planet</div>",
        css: "",
        hasTypeIn: false,
        maxAnswerSeconds: 60,
      },
      backHtml: '<div>Red planet</div><hr id="answer"><div>Mars</div>',
    },
  ];

  const active = items[index] ?? null;

  const clearAnnouncement = () => {
    setAnnouncement((prev) => (prev ? { id: prev.id, message: "" } : { id: 0, message: "" }));
  };

  const announce = (message: string) => {
    setAnnouncement((prev) => ({ id: (prev?.id ?? 0) + 1, message }));
  };

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Astronomy"
        deckPath="Astronomy"
        status={active ? "active" : "caught_up"}
        counts={{
          newCount: Math.max(0, items.length - index),
          learnCount: 0,
          dueCount: 0,
          totalDue: Math.max(0, items.length - index),
        }}
        totalCardsInDeck={items.length}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        busy={busy}
        card={active?.card ?? null}
        reveal={
          active && revealed
            ? {
                cardId: active.card.cardId,
                backHtml: active.backHtml,
                backCss: "",
                attemptId: null,
                gradingResult: null,
                ratingPreviews: SAMPLE_PREVIEWS,
              }
            : null
        }
        undoStack={undoStack}
        liveAnnouncement={announcement?.message ?? null}
        liveAnnouncementKey={announcement?.id ?? null}
        onExit={() => {}}
        onReveal={async () => {
          clearAnnouncement();
          setBusy(true);
          await new Promise((resolve) => setTimeout(resolve, 25));
          setRevealed(true);
          announce("Answer revealed.");
          setBusy(false);
        }}
        onRate={async () => {
          clearAnnouncement();
          setBusy(true);
          await new Promise((resolve) => setTimeout(resolve, 25));
          setUndoStack((prev) => [
            ...prev,
            { id: `u-${prev.length + 1}`, label: "Undo rating (Good)" },
          ]);
          setRevealed(false);
          setIndex((i) => i + 1);
          announce("Rated Good. Next interval: 10m.");
          setBusy(false);
        }}
        onStudyEarly={() => {}}
        onCardAction={() => {}}
        onUndo={async () => {
          clearAnnouncement();
          setBusy(true);
          await new Promise((resolve) => setTimeout(resolve, 25));
          setUndoStack((prev) => prev.slice(0, -1));
          setRevealed(false);
          setIndex((i) => Math.max(0, i - 1));
          announce("Good rating undone.");
          setBusy(false);
        }}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
      />
    </ThemeProvider>
  );
}
