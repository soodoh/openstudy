import type { AudioCue } from "@openstudy/card-runtime";
import type { ReviewRating } from "@openstudy/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isSwipeSuppressedDomTarget } from "../lib/review-swipe";
import { cn } from "../lib/utils";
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
  type CardStageMediaErrorEvent,
} from "./card-stage";
import { ResetCardsDialog } from "./reset-cards-dialog";
import { SetDueDateDialog } from "./set-due-date-dialog";
import { useMacPlatform } from "./shortcut-provider";
import { useActiveReviewDevice } from "./use-active-review-device";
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
  liveAnnouncementKey = null,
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

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const stageLandmarkRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const answerScrollRafRef = useRef<number | null>(null);
  const cardStageRef = useRef<CardStageHandle | null>(null);
  const audioDockRef = useRef<AudioPlayerDockHandle | null>(null);
  const cardStartedAtRef = useRef<number>(Date.now());
  const typedAnswerRef = useRef<string>("");
  const waitingTriggeredForDueAtRef = useRef<number | null>(null);

  // Sync review timer visibility whenever the persisted preference prop updates
  useEffect(() => {
    setShowReviewTimer(defaultShowReviewTimer);
  }, [defaultShowReviewTimer]);

  const isRevealed = Boolean(card && reveal && reveal.cardId === card.cardId);
  const topUndo = undoStack.length > 0 ? (undoStack[undoStack.length - 1] ?? null) : null;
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

  const modalOrMenuOpen =
    cardInfoOpen || editNoteOpen || setDueDateOpen || resetCardOpen || menuOpen;

  const {
    effectiveBluetoothKeepAwake,
    wakeLockState,
    visualViewportMetrics,
    swipeState,
    swipeInteractiveAllowed,
    handleSwipeStart,
    handleSwipeMove,
    handleSwipeEnd,
    handleIframeSwipeGesture,
    handleIoInteractionChange,
    resetCardInteractionState,
    stopDeviceControllers,
    cancelActiveSwipe,
  } = useActiveReviewDevice({
    status,
    hasActiveCard: Boolean(card),
    hasTypeIn: Boolean(card?.hasTypeIn),
    isRevealed,
    busy,
    swipeGesturesEnabled,
    wakeLockEnabled,
    bluetoothKeepAwake,
    modalOrMenuOpen,
    stageLandmarkRef,
    cardStageRef,
    onCommitRating: triggerRate,
    onLiveStatus: setInternalLiveStatus,
  });

  // Reset per-card elapsed timer, typed input, swipe state, and IO zoom state whenever a Card loads.
  // CardStage moves reading focus directly into the opaque iframe (#qa on Front, #typeans for Type-in)
  // so screen readers land on the question instead of announcing the host landmark.
  const activeCardIdentity = card ? `${card.cardId}:${card.seed}` : null;
  const hasTypeIn = Boolean(card?.hasTypeIn);
  const prevCardIdentityRef = useRef<string | null>(null);
  const prevModalOrMenuOpenRef = useRef(modalOrMenuOpen);
  const restoreReadingFocusRafRef = useRef<number | null>(null);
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
    setInternalLiveStatus(null);
    setInternalMediaAlert(null);
    resetCardInteractionState();
  }, [activeCardIdentity, resetCardInteractionState]);

  // Clear stale internal announcements (hint reveals, cancelled swipes) once the host takes over
  // or explicitly clears the polite live region.
  useEffect(() => {
    if (liveAnnouncement !== null || liveAnnouncementKey !== null) {
      setInternalLiveStatus(null);
    }
  }, [liveAnnouncement, liveAnnouncementKey]);

  // Restore silent reading focus inside the Card iframe when a study modal or menu closes without
  // returning focus to a specific host control (e.g. a dialog opened from the unmounted Card
  // actions menu leaves activeElement on <body>, or shortcut-opened dialogs return to the iframe).
  useEffect(() => {
    const wasOpen = prevModalOrMenuOpenRef.current;
    prevModalOrMenuOpenRef.current = modalOrMenuOpen;

    if (restoreReadingFocusRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(restoreReadingFocusRafRef.current);
      restoreReadingFocusRafRef.current = null;
    }

    if (
      !wasOpen ||
      modalOrMenuOpen ||
      status !== "active" ||
      !activeCardIdentity ||
      (!isRevealed && hasTypeIn) ||
      typeof window === "undefined"
    ) {
      return;
    }

    // Run after useModalFocusTrap's rAF focus restoration so mounted host triggers (such as the
    // header Edit Note button or a rating button) retain focus.
    restoreReadingFocusRafRef.current = window.requestAnimationFrame(() => {
      restoreReadingFocusRafRef.current = null;
      const active = document.activeElement;
      const iframe = stageLandmarkRef.current?.querySelector("iframe") ?? null;
      if (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (iframe !== null && active === iframe)
      ) {
        cardStageRef.current?.focusReadingTarget();
      }
    });
  }, [modalOrMenuOpen, status, activeCardIdentity, isRevealed, hasTypeIn]);

  useEffect(() => {
    return () => {
      if (restoreReadingFocusRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(restoreReadingFocusRafRef.current);
        restoreReadingFocusRafRef.current = null;
      }
    };
  }, []);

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
    stopDeviceControllers();
    onExit();
  }, [onExit, stopDeviceControllers]);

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

  const effectiveLiveAnnouncement =
    status === "caught_up"
      ? (liveAnnouncement ?? "")
      : (liveAnnouncement ?? internalLiveStatus ?? "");

  const toastBanner = (
    <ActiveReviewToastBanner
      toast={toast}
      canUndo={undoStack.length > 0}
      busy={busy}
      onUndo={() => void onUndo()}
      onDismiss={onDismissToast}
    />
  );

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

  // Keep a single polite live region mounted across active, waiting_learning, and caught_up
  // transitions so announcements are never dropped by mounting a live region together with its text.
  return (
    <>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="study-live-status"
      >
        <span key={liveAnnouncementKey ?? "default"}>{effectiveLiveAnnouncement}</span>
      </div>
      {status === "caught_up" ? (
        <ActiveReviewCaughtUp
          deckName={deckName}
          deckPath={deckPath}
          totalCardsInDeck={totalCardsInDeck}
          busy={busy}
          topUndo={topUndo}
          toastBanner={toastBanner}
          caughtUpContent={caughtUpContent}
          onExit={handleExitStudy}
          onAddNote={onAddNote}
          onUndo={() => void onUndo()}
        />
      ) : (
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
          {internalMediaAlert ? (
            <div
              role="alert"
              aria-live="assertive"
              data-testid="study-media-alert"
              className="sr-only"
            >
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
                  const tracking = handleSwipeStart({
                    pointerId: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    isSuppressedTarget: isSwipeSuppressedDomTarget(
                      event.target,
                      stageLandmarkRef.current,
                    ),
                  });
                  // Keep a swipe that starts on the host stage here even if the pointer crosses into
                  // the card iframe, which would otherwise receive the remaining moves and the release.
                  if (tracking) {
                    try {
                      event.currentTarget.setPointerCapture(event.pointerId);
                    } catch {
                      // Synthetic or already-released pointers cannot be captured.
                    }
                  }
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
                  cancelActiveSwipe();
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
                    autoFocusFront={!card.hasTypeIn && !isRevealed && !modalOrMenuOpen}
                    focusAnswerOnReveal={!modalOrMenuOpen}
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
      )}
    </>
  );
}
