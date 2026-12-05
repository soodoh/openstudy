import type { AudioCue } from "@openstudy/card-runtime";
import type { ReviewRating } from "@openstudy/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BLUETOOTH_KEEP_AWAKE_EVENT,
  BLUETOOTH_KEEP_AWAKE_STORAGE_KEY,
  type BluetoothKeepAwakeController,
  createBluetoothKeepAwakeController,
  readStoredBluetoothKeepAwake,
} from "../lib/bluetooth-keep-awake";
import {
  cancelReviewSwipe,
  endReviewSwipe,
  INITIAL_REVIEW_SWIPE_STATE,
  isSwipeSuppressedDomTarget,
  moveReviewSwipe,
  type ReviewSwipeState,
  startReviewSwipe,
} from "../lib/review-swipe";
import {
  createScreenWakeLockController,
  type ScreenWakeLockController,
  type ScreenWakeLockState,
} from "../lib/screen-wake-lock";
import { cn } from "../lib/utils";
import { subscribeVisualViewportMetrics, type VisualViewportMetrics } from "../lib/visual-viewport";
import {
  ActiveReviewCaughtUp,
  ActiveReviewDock,
  ActiveReviewSwipeOverlay,
  ActiveReviewToastBanner,
  ActiveReviewWaitingLearning,
} from "./active-review-dock";
import { ActiveReviewHeader } from "./active-review-header";
import type { ActiveReviewProps } from "./active-review-types";
import type { AudioPlayerDockHandle } from "./audio-player-dock";
import { CardInfoDialog } from "./card-info-dialog";
import {
  CardStage,
  type CardStageBackRenderedEvent,
  type CardStageHandle,
  type CardStageHintRevealedEvent,
  type CardStageIoInteractionEvent,
  type CardStageMediaErrorEvent,
  type CardStageSwipeGestureEvent,
} from "./card-stage";
import { ResetCardsDialog } from "./reset-cards-dialog";
import { SetDueDateDialog } from "./set-due-date-dialog";
import { useMacPlatform } from "./shortcut-provider";
import { useActiveReviewShortcuts } from "./use-active-review-shortcuts";

export type {
  ActiveReviewCardAction,
  ActiveReviewCardFront,
  ActiveReviewCounts,
  ActiveReviewProps,
  ActiveReviewRatingPreview,
  ActiveReviewRatingPreviews,
  ActiveReviewRevealState,
  ActiveReviewStatus,
  ActiveReviewToast,
  ActiveReviewUndoSummary,
} from "./active-review-types";

export function ActiveReview({
  deckName,
  deckPath,
  filteredDeckMode = null,
  studyDay,
  status,
  counts,
  totalCardsInDeck,
  card,
  reveal,
  nextWaitingLearningDueAt,
  waitingLearningCount,
  studyEarly = false,
  busy = false,
  undoStack,
  toast = null,
  liveAnnouncement = null,
  showRemainingCounts = true,
  showNextIntervals = true,
  defaultShowReviewTimer = false,
  swipeGesturesEnabled = false,
  wakeLockEnabled = true,
  cardInfoOpen = false,
  cardInfo = null,
  cardInfoLoading = false,
  cardInfoError = null,
  editNoteOpen = false,
  allowedMediaOrigin = null,
  mediaUrls,
  bluetoothKeepAwake,
  defaultAutoplayAudio = true,
  onExit,
  onReveal,
  onRate,
  onCardAction,
  onSetDueDate,
  onResetCard,
  onUndo,
  onStudyEarly,
  onWaitingDueReached,
  onOpenCardInfo,
  onCloseCardInfo,
  onEditNote,
  onDismissToast,
  onAddNote,
  onMediaError,
  onRegisterContextualActions,
  caughtUpContent,
}: ActiveReviewProps) {
  const isMac = useMacPlatform();
  const [menuOpen, setMenuOpen] = useState(false);
  const [setDueDateOpen, setSetDueDateOpen] = useState(false);
  const [resetCardOpen, setResetCardOpen] = useState(false);
  const [showReviewTimer, setShowReviewTimer] = useState(defaultShowReviewTimer);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [typedAnswer, setTypedAnswer] = useState("");
  const [internalLiveStatus, setInternalLiveStatus] = useState<string | null>(null);
  const [internalMediaAlert, setInternalMediaAlert] = useState<string | null>(null);
  const [waitingRemainingSeconds, setWaitingRemainingSeconds] = useState<number>(() =>
    nextWaitingLearningDueAt !== null
      ? Math.max(0, Math.ceil((nextWaitingLearningDueAt - Date.now()) / 1_000))
      : 0,
  );

  const [autoplayMuted, setAutoplayMuted] = useState(!defaultAutoplayAudio);
  const [storedKeepAwake, setStoredKeepAwake] = useState(false);
  const [wakeLockState, setWakeLockState] = useState<ScreenWakeLockState>("idle");
  const [ioPanZoomActive, setIoPanZoomActive] = useState(false);
  const [swipeState, setSwipeState] = useState<ReviewSwipeState>(INITIAL_REVIEW_SWIPE_STATE);
  const [visualViewportMetrics, setVisualViewportMetrics] = useState<VisualViewportMetrics | null>(
    null,
  );

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const stageLandmarkRef = useRef<HTMLDivElement | null>(null);
  const revealedFocusRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const answerScrollRafRef = useRef<number | null>(null);
  const cardStageRef = useRef<CardStageHandle | null>(null);
  const audioDockRef = useRef<AudioPlayerDockHandle | null>(null);
  const keepAwakeControllerRef = useRef<BluetoothKeepAwakeController | null>(null);
  const wakeLockControllerRef = useRef<ScreenWakeLockController | null>(null);
  const swipeStateRef = useRef<ReviewSwipeState>(INITIAL_REVIEW_SWIPE_STATE);
  const cardStartedAtRef = useRef<number>(Date.now());
  const typedAnswerRef = useRef<string>("");
  const waitingTriggeredForDueAtRef = useRef<number | null>(null);

  const updateSwipeState = useCallback((next: ReviewSwipeState) => {
    swipeStateRef.current = next;
    setSwipeState(next);
  }, []);

  // Sync review timer visibility whenever the persisted preference prop updates
  useEffect(() => {
    setShowReviewTimer(defaultShowReviewTimer);
  }, [defaultShowReviewTimer]);

  const isRevealed = Boolean(card && reveal && reveal.cardId === card.cardId);
  const topUndo = undoStack.length > 0 ? (undoStack[undoStack.length - 1] ?? null) : null;
  const effectiveBluetoothKeepAwake =
    bluetoothKeepAwake !== undefined ? bluetoothKeepAwake : storedKeepAwake;
  const hasIoStageOnBack = Boolean(
    isRevealed && reveal?.backHtml.includes("data-openstudy-io-stage"),
  );
  const hasHintOnActiveFace = Boolean(
    card &&
      (isRevealed && reveal ? reveal.backHtml : card.frontHtml).includes("data-openstudy-hint"),
  );

  const activeAudioCues = useMemo<readonly AudioCue[]>(() => {
    if (status !== "active" || !card) {
      return [];
    }
    if (isRevealed && reveal) {
      return reveal.backAudio ?? [];
    }
    return card.frontAudio ?? [];
  }, [status, card, isRevealed, reveal]);

  const activeAudioFaceKey = card
    ? `${card.cardId}:${card.seed}:${isRevealed ? "back" : "front"}`
    : "";

  // Hydrate persisted Bluetooth keep-awake preference client-side when uncontrolled
  useEffect(() => {
    if (bluetoothKeepAwake !== undefined) {
      return;
    }
    setStoredKeepAwake(readStoredBluetoothKeepAwake());

    const handleCustom = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") {
        setStoredKeepAwake(detail);
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === BLUETOOTH_KEEP_AWAKE_STORAGE_KEY) {
        setStoredKeepAwake(readStoredBluetoothKeepAwake());
      }
    };
    window.addEventListener(BLUETOOTH_KEEP_AWAKE_EVENT, handleCustom);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(BLUETOOTH_KEEP_AWAKE_EVENT, handleCustom);
      window.removeEventListener("storage", handleStorage);
    };
  }, [bluetoothKeepAwake]);

  // Initialize and tear down Web Audio API Bluetooth headphone keep-awake cleanly around study
  useEffect(() => {
    const shouldKeepAwake =
      effectiveBluetoothKeepAwake && (status === "active" || status === "waiting_learning");

    if (!shouldKeepAwake) {
      void keepAwakeControllerRef.current?.stop();
      return;
    }

    if (!keepAwakeControllerRef.current) {
      keepAwakeControllerRef.current = createBluetoothKeepAwakeController();
    }
    const controller = keepAwakeControllerRef.current;
    void controller.start();

    return () => {
      void controller.stop();
    };
  }, [effectiveBluetoothKeepAwake, status]);

  useEffect(() => {
    return () => {
      void keepAwakeControllerRef.current?.stop();
      keepAwakeControllerRef.current = null;
    };
  }, []);

  // Acquire and release Screen Wake Lock around active study sessions (respects Settings opt-out & visibilitychange)
  useEffect(() => {
    const shouldHoldWakeLock =
      wakeLockEnabled && (status === "active" || status === "waiting_learning");

    if (!shouldHoldWakeLock) {
      void wakeLockControllerRef.current?.stop();
      return;
    }

    if (!wakeLockControllerRef.current) {
      const controller = createScreenWakeLockController({
        onStateChange: (nextState) => setWakeLockState(nextState),
      });
      wakeLockControllerRef.current = controller;
      setWakeLockState(controller.state);
    }
    const controller = wakeLockControllerRef.current;
    void controller.start();

    return () => {
      void controller.stop();
    };
  }, [wakeLockEnabled, status]);

  useEffect(() => {
    return () => {
      void wakeLockControllerRef.current?.stop();
      wakeLockControllerRef.current = null;
    };
  }, []);

  // Track window.visualViewport resize/scroll so Type-in inputs & Submit Answer remain visible above software keyboards
  useEffect(() => {
    if (status !== "active" && status !== "waiting_learning") {
      setVisualViewportMetrics(null);
      return;
    }
    return subscribeVisualViewportMetrics((metrics) => {
      setVisualViewportMetrics(metrics);
    });
  }, [status]);

  // Keep Type-in input scrolled cleanly into view when software keyboard opens
  useEffect(() => {
    if (visualViewportMetrics?.keyboardOpen && card?.hasTypeIn && !isRevealed) {
      cardStageRef.current?.scrollTypeInputIntoView();
    }
  }, [visualViewportMetrics?.keyboardOpen, card?.hasTypeIn, isRevealed]);

  // Reset per-card elapsed timer, typed input, swipe state, IO zoom state, and deterministic focus whenever a Card loads
  const activeCardIdentity = card ? `${card.cardId}:${card.seed}` : null;
  const prevCardIdentityRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevCardIdentityRef.current === activeCardIdentity) {
      return;
    }
    prevCardIdentityRef.current = activeCardIdentity;
    cardStartedAtRef.current = Date.now();
    setElapsedSeconds(0);
    setTypedAnswer("");
    typedAnswerRef.current = "";
    setMenuOpen(false);
    setInternalMediaAlert(null);
    setIoPanZoomActive(false);
    updateSwipeState(cancelReviewSwipe());

    if (
      status === "active" &&
      card &&
      !card.hasTypeIn &&
      !cardInfoOpen &&
      !editNoteOpen &&
      !setDueDateOpen &&
      !resetCardOpen
    ) {
      stageLandmarkRef.current?.focus({ preventScroll: true });
    }
  }, [
    activeCardIdentity,
    status,
    card,
    cardInfoOpen,
    editNoteOpen,
    setDueDateOpen,
    resetCardOpen,
    updateSwipeState,
  ]);

  // On Reveal, place focus on the non-interactive anchor right before the rating dock
  // so focus stays OFF individual rating buttons (Space -> Good) and Tab immediately traverses
  // Again -> Hard -> Good -> Easy. Use preventScroll so host scrolling to #answer is not disrupted.
  useEffect(() => {
    if (isRevealed && !cardInfoOpen && !editNoteOpen && !setDueDateOpen && !resetCardOpen) {
      (revealedFocusRef.current ?? stageLandmarkRef.current)?.focus({ preventScroll: true });
    }
  }, [isRevealed, cardInfoOpen, editNoteOpen, setDueDateOpen, resetCardOpen]);

  // Cancel any pending answer-anchor scroll frame on card change or unmount
  useEffect(() => {
    void activeCardIdentity;
    return () => {
      if (answerScrollRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(answerScrollRafRef.current);
        answerScrollRafRef.current = null;
      }
    };
  }, [activeCardIdentity]);

  // Tick opt-in elapsed timer every second while a card is active
  useEffect(() => {
    if (status !== "active" || !card || !showReviewTimer) {
      return;
    }
    const intervalId = window.setInterval(() => {
      const secs = Math.floor((Date.now() - cardStartedAtRef.current) / 1_000);
      setElapsedSeconds(Math.min(secs, card.maxAnswerSeconds));
    }, 500);
    return () => window.clearInterval(intervalId);
  }, [status, card, showReviewTimer]);

  // Live learn-ahead countdown timer when waiting for intraday learning cards
  useEffect(() => {
    if (status !== "waiting_learning" || nextWaitingLearningDueAt === null) {
      waitingTriggeredForDueAtRef.current = null;
      return;
    }

    const updateRemaining = () => {
      const remaining = Math.max(0, Math.ceil((nextWaitingLearningDueAt - Date.now()) / 1_000));
      setWaitingRemainingSeconds(remaining);
      if (remaining === 0 && waitingTriggeredForDueAtRef.current !== nextWaitingLearningDueAt) {
        waitingTriggeredForDueAtRef.current = nextWaitingLearningDueAt;
        void onWaitingDueReached?.();
      }
    };

    updateRemaining();
    const timer = window.setInterval(updateRemaining, 1_000);
    return () => window.clearInterval(timer);
  }, [status, nextWaitingLearningDueAt, onWaitingDueReached]);

  // Close overflow menu on outside click (Escape is handled via central shortcut registry)
  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [menuOpen]);

  const handleExitStudy = useCallback(() => {
    audioDockRef.current?.stop();
    void keepAwakeControllerRef.current?.stop();
    void wakeLockControllerRef.current?.stop();
    onExit();
  }, [onExit]);

  const triggerReveal = useCallback(
    (explicitSubmission?: string) => {
      if (!card || isRevealed || busy) {
        return;
      }
      audioDockRef.current?.stop();
      if (card.hasTypeIn) {
        const value =
          explicitSubmission !== undefined ? explicitSubmission : typedAnswerRef.current;
        void onReveal({ cardId: card.cardId, submittedAnswer: value });
      } else {
        void onReveal({ cardId: card.cardId });
      }
    },
    [card, isRevealed, busy, onReveal],
  );

  const triggerRate = useCallback(
    (rating: ReviewRating) => {
      if (!card || !isRevealed || !reveal || busy) {
        return;
      }
      audioDockRef.current?.stop();
      const rawDurationMs = Math.max(0, Date.now() - cardStartedAtRef.current);
      void onRate({
        cardId: card.cardId,
        rating,
        durationMs: rawDurationMs,
        attemptId: reveal.attemptId,
      });
    },
    [card, isRevealed, reveal, busy, onRate],
  );

  const handleHintRevealed = useCallback((event: CardStageHintRevealedEvent) => {
    setInternalLiveStatus(
      event.remainingHidden > 0
        ? `Revealed ${event.label}. ${event.remainingHidden} ${event.remainingHidden === 1 ? "hint" : "hints"} remaining.`
        : `Revealed ${event.label}.`,
    );
  }, []);

  const handleBackRendered = useCallback((event: CardStageBackRenderedEvent) => {
    if (!event.hasAnswerAnchor || event.answerOffsetTop === null || typeof window === "undefined") {
      return;
    }

    if (answerScrollRafRef.current !== null) {
      window.cancelAnimationFrame(answerScrollRafRef.current);
    }

    const answerOffsetTop = event.answerOffsetTop;
    answerScrollRafRef.current = window.requestAnimationFrame(() => {
      answerScrollRafRef.current = null;
      const iframe = stageLandmarkRef.current?.querySelector("iframe");
      if (!iframe) {
        return;
      }

      const prefersReducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = prefersReducedMotion ? "auto" : "smooth";
      const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 56;
      const headerOffset = headerHeight + 16;
      const iframeRect = iframe.getBoundingClientRect();

      let scrollContainer: HTMLElement | null = iframe.parentElement;
      while (scrollContainer && scrollContainer !== document.documentElement) {
        const style = window.getComputedStyle(scrollContainer);
        const overflowY = style.overflowY;
        if (
          (overflowY === "auto" || overflowY === "scroll") &&
          scrollContainer.scrollHeight > scrollContainer.clientHeight + 1
        ) {
          break;
        }
        scrollContainer = scrollContainer.parentElement;
      }

      if (scrollContainer && scrollContainer !== document.documentElement) {
        const containerRect = scrollContainer.getBoundingClientRect();
        const targetTop = Math.max(
          0,
          scrollContainer.scrollTop +
            (iframeRect.top - containerRect.top) +
            answerOffsetTop -
            headerOffset,
        );
        scrollContainer.scrollTo({ top: targetTop, behavior });
      } else {
        const targetTop = Math.max(
          0,
          window.scrollY + iframeRect.top + answerOffsetTop - headerOffset,
        );
        window.scrollTo({ top: targetTop, behavior });
      }
    });
  }, []);

  const handleCardMediaError = useCallback(
    (event: CardStageMediaErrorEvent) => {
      setInternalMediaAlert(
        `Missing or unreadable Card ${event.tagName.toLowerCase()} media asset.`,
      );
      onMediaError?.(event);
    },
    [onMediaError],
  );

  const swipeInteractiveAllowed =
    swipeGesturesEnabled &&
    status === "active" &&
    Boolean(card) &&
    isRevealed &&
    !busy &&
    !ioPanZoomActive &&
    !cardInfoOpen &&
    !editNoteOpen &&
    !setDueDateOpen &&
    !resetCardOpen &&
    !menuOpen;

  // Cancel any in-progress swipe if swipe eligibility drops (e.g. IO zoom starts, modal opens, or card flips)
  useEffect(() => {
    if (!swipeInteractiveAllowed && swipeStateRef.current.phase !== "idle") {
      updateSwipeState(cancelReviewSwipe());
    }
  }, [swipeInteractiveAllowed, updateSwipeState]);

  const getSwipeContainerWidth = useCallback(() => {
    const rect = stageLandmarkRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0) {
      return rect.width;
    }
    return typeof window !== "undefined" ? window.innerWidth : 390;
  }, []);

  const handleSwipeStart = useCallback(
    (input: {
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
      readonly isSuppressedTarget: boolean;
    }) => {
      const next = startReviewSwipe({
        pointerId: input.pointerId,
        x: input.x,
        y: input.y,
        enabled: swipeInteractiveAllowed,
        isRevealed,
        ioPanZoomActive,
        isSuppressedTarget: input.isSuppressedTarget,
      });
      updateSwipeState(next);
    },
    [swipeInteractiveAllowed, isRevealed, ioPanZoomActive, updateSwipeState],
  );

  const handleSwipeMove = useCallback(
    (input: { readonly pointerId: number; readonly x: number; readonly y: number }) => {
      const current = swipeStateRef.current;
      if (current.phase === "idle" || current.phase === "cancelled") {
        return;
      }
      const next = moveReviewSwipe(current, {
        pointerId: input.pointerId,
        x: input.x,
        y: input.y,
        containerWidth: getSwipeContainerWidth(),
      });
      updateSwipeState(next);
    },
    [getSwipeContainerWidth, updateSwipeState],
  );

  const handleSwipeEnd = useCallback(
    (pointerId: number) => {
      const current = swipeStateRef.current;
      if (current.phase === "idle") {
        return;
      }
      const result = endReviewSwipe(current, { pointerId });
      updateSwipeState(result.nextState);
      if (result.committedRating !== null) {
        triggerRate(result.committedRating);
      } else if (result.cancelledByDragBack) {
        setInternalLiveStatus("Swipe cancelled.");
      }
    },
    [triggerRate, updateSwipeState],
  );

  const handleIframeSwipeGesture = useCallback(
    (event: CardStageSwipeGestureEvent) => {
      if (event.phase === "start") {
        handleSwipeStart({
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          isSuppressedTarget: false,
        });
      } else if (event.phase === "move") {
        handleSwipeMove({
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
        });
      } else if (event.phase === "end") {
        handleSwipeEnd(event.pointerId);
      } else {
        updateSwipeState(cancelReviewSwipe());
      }
    },
    [handleSwipeStart, handleSwipeMove, handleSwipeEnd, updateSwipeState],
  );

  const handleIoInteractionChange = useCallback(
    (event: CardStageIoInteractionEvent) => {
      const active = event.zoomed || event.panning;
      setIoPanZoomActive(active);
      if (active && swipeStateRef.current.phase !== "idle") {
        updateSwipeState(cancelReviewSwipe());
      }
    },
    [updateSwipeState],
  );

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const openSetDueDate = useCallback(() => setSetDueDateOpen(true), []);
  const openResetCard = useCallback(() => setResetCardOpen(true), []);

  const { dispatchExternalShortcut } = useActiveReviewShortcuts({
    status,
    activeCardId: card?.cardId ?? null,
    deckPath,
    isRevealed,
    busy,
    menuOpen,
    cardInfoOpen,
    editNoteOpen,
    hasHintOnActiveFace,
    hasIoStageOnBack,
    undoCount: undoStack.length,
    topUndo,
    cardStageRef,
    audioDockRef,
    onCloseMenu: closeMenu,
    onOpenSetDueDate: openSetDueDate,
    onOpenResetCard: openResetCard,
    onOpenCardInfo,
    onCloseCardInfo,
    onEditNote,
    hasSetDueDateHandler: Boolean(onSetDueDate),
    hasResetCardHandler: Boolean(onResetCard),
    onCardAction,
    onUndo,
    triggerReveal,
    triggerRate,
    onRegisterContextualActions,
  });

  const effectiveLiveAnnouncement = liveAnnouncement || internalLiveStatus || "";

  const toastBanner = (
    <ActiveReviewToastBanner
      toast={toast}
      canUndo={undoStack.length > 0}
      busy={busy}
      onUndo={() => void onUndo()}
      onDismiss={onDismissToast}
    />
  );

  // Clean "All caught up" / Deck overview state
  if (status === "caught_up") {
    return (
      <ActiveReviewCaughtUp
        deckName={deckName}
        deckPath={deckPath}
        totalCardsInDeck={totalCardsInDeck}
        busy={busy}
        topUndo={topUndo}
        liveAnnouncement={liveAnnouncement}
        toastBanner={toastBanner}
        caughtUpContent={caughtUpContent}
        onExit={handleExitStudy}
        onAddNote={onAddNote}
        onUndo={() => void onUndo()}
      />
    );
  }

  const keyboardOpen = Boolean(visualViewportMetrics?.keyboardOpen);
  const keyboardPinnedStyle =
    keyboardOpen && visualViewportMetrics
      ? {
          height: `${visualViewportMetrics.viewportHeight}px`,
          minHeight: 0,
          maxHeight: `${visualViewportMetrics.viewportHeight}px`,
          transform:
            visualViewportMetrics.offsetTop > 0
              ? `translateY(${visualViewportMetrics.offsetTop}px)`
              : undefined,
        }
      : undefined;

  // Distraction-free Active Review & Learn-Ahead Waiting layout
  return (
    <div
      data-bluetooth-keep-awake={effectiveBluetoothKeepAwake ? "on" : "off"}
      data-screen-wake-lock={wakeLockState}
      data-swipe-gestures={swipeGesturesEnabled ? "on" : "off"}
      data-visual-viewport-keyboard={keyboardOpen ? "open" : "closed"}
      data-visual-viewport-height={
        visualViewportMetrics ? String(visualViewportMetrics.viewportHeight) : undefined
      }
      style={keyboardPinnedStyle}
      className={cn(
        "flex flex-col bg-background text-foreground",
        keyboardOpen ? "overflow-hidden" : "min-h-dvh",
      )}
    >
      {/* Polite live region for reveal, Type-in diff, rating, hint, and undo announcements */}
      <div className="sr-only" role="status" aria-live="polite" data-testid="study-live-status">
        {effectiveLiveAnnouncement}
      </div>
      {internalMediaAlert ? (
        <div role="alert" aria-live="assertive" data-testid="study-media-alert" className="sr-only">
          {internalMediaAlert}
        </div>
      ) : null}

      <ActiveReviewHeader
        headerRef={headerRef}
        menuContainerRef={menuContainerRef}
        deckPath={deckPath}
        filteredDeckMode={filteredDeckMode}
        status={status}
        card={card}
        counts={counts}
        showRemainingCounts={showRemainingCounts}
        showReviewTimer={showReviewTimer}
        elapsedSeconds={elapsedSeconds}
        busy={busy}
        topUndo={topUndo}
        menuOpen={menuOpen}
        isMac={isMac}
        hasSetDueDate={Boolean(onSetDueDate)}
        hasResetCard={Boolean(onResetCard)}
        onExit={handleExitStudy}
        onEditNote={onEditNote}
        onUndo={() => void onUndo()}
        onToggleMenu={() => setMenuOpen((prev) => !prev)}
        onCloseMenu={closeMenu}
        onCardAction={(action) => void onCardAction(action)}
        onOpenSetDueDate={openSetDueDate}
        onOpenResetCard={openResetCard}
        onOpenCardInfo={onOpenCardInfo}
        onToggleReviewTimer={() => setShowReviewTimer((prev) => !prev)}
      />

      {/* Main centered reading column (~720px max-width) */}
      <div
        className={cn(
          "mx-auto flex w-full max-w-[720px] min-h-0 flex-1 flex-col gap-4 px-4 py-5 sm:px-6 sm:py-8",
          keyboardOpen && "overflow-y-auto py-3",
        )}
      >
        {toastBanner}

        {status === "waiting_learning" ? (
          <ActiveReviewWaitingLearning
            waitingLearningCount={waitingLearningCount}
            waitingRemainingSeconds={waitingRemainingSeconds}
            busy={busy}
            onStudyEarly={() => void onStudyEarly()}
            onExit={handleExitStudy}
          />
        ) : card ? (
          <div
            ref={stageLandmarkRef}
            tabIndex={-1}
            data-testid="study-card-stage-landmark"
            data-swipe-eligible={swipeInteractiveAllowed ? "true" : "false"}
            onPointerDown={(event) => {
              if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
                return;
              }
              handleSwipeStart({
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                isSuppressedTarget: isSwipeSuppressedDomTarget(
                  event.target,
                  stageLandmarkRef.current,
                ),
              });
            }}
            onPointerMove={(event) => {
              handleSwipeMove({
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              });
            }}
            onPointerUp={(event) => {
              handleSwipeEnd(event.pointerId);
            }}
            onPointerCancel={() => {
              updateSwipeState(cancelReviewSwipe());
            }}
            className={cn(
              "relative flex flex-1 flex-col gap-3 outline-none",
              swipeInteractiveAllowed && "touch-pan-y select-none",
            )}
          >
            {studyEarly ? (
              <p className="text-center text-xs font-medium text-muted-foreground">
                Studying learning cards early
              </p>
            ) : null}

            <ActiveReviewSwipeOverlay swipeState={swipeState} />

            <div
              data-testid="study-swipe-surface"
              style={
                swipeState.phase === "dragging"
                  ? { transform: `translate3d(${Math.round(swipeState.offsetX)}px, 0, 0)` }
                  : undefined
              }
              className="transition-transform duration-100 motion-reduce:transition-none"
            >
              <CardStage
                ref={cardStageRef}
                cardKey={`${card.cardId}:${card.seed}`}
                side={isRevealed ? "back" : "front"}
                frontHtml={card.frontHtml}
                backHtml={isRevealed && reveal ? reveal.backHtml : null}
                css={card.css}
                backCss={isRevealed && reveal ? reveal.backCss : undefined}
                allowedMediaOrigin={allowedMediaOrigin}
                mediaUrls={mediaUrls}
                autoFocusTypeInput={card.hasTypeIn && !isRevealed}
                swipeGesturesEnabled={swipeGesturesEnabled}
                minHeight={keyboardOpen ? 120 : 220}
                onTypeInputChange={(value) => {
                  typedAnswerRef.current = value;
                  setTypedAnswer(value);
                }}
                onTypeSubmit={(value) => {
                  typedAnswerRef.current = value;
                  setTypedAnswer(value);
                  triggerReveal(value);
                }}
                onShortcut={(event) => {
                  dispatchExternalShortcut(event);
                }}
                onPlayAudio={({ index }) => {
                  audioDockRef.current?.playIndex(index);
                }}
                onBackRendered={handleBackRendered}
                onHintRevealed={handleHintRevealed}
                onMediaError={handleCardMediaError}
                onIoInteractionChange={handleIoInteractionChange}
                onSwipeGesture={handleIframeSwipeGesture}
              />
            </div>

            {swipeInteractiveAllowed && swipeState.phase === "idle" ? (
              <p
                data-testid="study-swipe-hint"
                className="text-center text-xs text-muted-foreground"
              >
                Swipe left for Again · Swipe right for Good
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Sticky bottom action dock (with docked Audio/TTS bar directly above when active face has cues) */}
      {status === "active" && card ? (
        <ActiveReviewDock
          card={card}
          isRevealed={isRevealed}
          reveal={reveal}
          busy={busy}
          typedAnswer={typedAnswer}
          showNextIntervals={showNextIntervals}
          activeAudioCues={activeAudioCues}
          activeAudioFaceKey={activeAudioFaceKey}
          mediaUrls={mediaUrls}
          autoplayMuted={autoplayMuted}
          onAutoplayMutedChange={setAutoplayMuted}
          audioDockRef={audioDockRef}
          revealedFocusRef={revealedFocusRef}
          onTriggerReveal={triggerReveal}
          onTriggerRate={triggerRate}
        />
      ) : null}

      <CardInfoDialog
        open={cardInfoOpen}
        loading={cardInfoLoading}
        error={cardInfoError}
        info={cardInfo}
        onClose={onCloseCardInfo}
      />

      {onSetDueDate ? (
        <SetDueDateDialog
          open={setDueDateOpen}
          cardCount={1}
          currentStudyDay={studyDay}
          busy={busy}
          onClose={() => setSetDueDateOpen(false)}
          onConfirm={async (payload) => {
            await onSetDueDate(payload);
            setSetDueDateOpen(false);
          }}
        />
      ) : null}

      {onResetCard ? (
        <ResetCardsDialog
          open={resetCardOpen}
          cardCount={1}
          busy={busy}
          onClose={() => setResetCardOpen(false)}
          onConfirm={async (payload) => {
            await onResetCard(payload);
            setResetCardOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
