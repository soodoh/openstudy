import type { AudioCue } from "@openstudy/card-runtime";
import type { AttemptGradingResult, ReviewRating, StudyDay } from "@openstudy/domain";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BLUETOOTH_KEEP_AWAKE_EVENT,
  BLUETOOTH_KEEP_AWAKE_STORAGE_KEY,
  type BluetoothKeepAwakeController,
  createBluetoothKeepAwakeController,
  readStoredBluetoothKeepAwake,
} from "../lib/bluetooth-keep-awake";
import type { CommandPaletteItem } from "../lib/command-palette";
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
import { formatPrimaryShortcutLabel } from "../lib/shortcuts";
import { cn } from "../lib/utils";
import { subscribeVisualViewportMetrics, type VisualViewportMetrics } from "../lib/visual-viewport";
import { AudioPlayerDock, type AudioPlayerDockHandle } from "./audio-player-dock";
import { Button } from "./button";
import { type CardInfoDetails, CardInfoDialog } from "./card-info-dialog";
import {
  CardStage,
  type CardStageHandle,
  type CardStageHintRevealedEvent,
  type CardStageIoInteractionEvent,
  type CardStageMediaErrorEvent,
  type CardStageSwipeGestureEvent,
} from "./card-stage";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  EditIcon,
  MoreHorizontalIcon,
  PlusIcon,
  TrashIcon,
  UndoIcon,
} from "./icons";
import { ResetCardsDialog, type ResetCardsDialogSubmitPayload } from "./reset-cards-dialog";
import { SetDueDateDialog, type SetDueDateDialogSubmitPayload } from "./set-due-date-dialog";
import { type ShortcutBindingSpec, useMacPlatform, useShortcutBindings } from "./shortcut-provider";

export type ActiveReviewStatus = "active" | "waiting_learning" | "caught_up";

export type ActiveReviewCardAction =
  | "bury_card"
  | "bury_note"
  | "suspend_card"
  | "suspend_note"
  | "trash_note";

export interface ActiveReviewCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalDue: number;
}

export interface ActiveReviewCardFront {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly seed: string;
  readonly frontHtml: string;
  readonly css: string;
  readonly frontAudio?: readonly AudioCue[];
  readonly hasTypeIn: boolean;
  readonly maxAnswerSeconds: number;
}

export interface ActiveReviewRatingPreview {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly intervalKind: "intraday" | "interday" | "exit";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
}

export type ActiveReviewRatingPreviews = Readonly<Record<ReviewRating, ActiveReviewRatingPreview>>;

export interface ActiveReviewRevealState {
  readonly cardId: string;
  readonly backHtml: string;
  readonly backCss: string;
  readonly backAudio?: readonly AudioCue[];
  readonly attemptId: string | null;
  readonly gradingResult: AttemptGradingResult | null;
  readonly ratingPreviews: ActiveReviewRatingPreviews;
}

export interface ActiveReviewUndoSummary {
  readonly id: string;
  readonly label: string;
}

export interface ActiveReviewToast {
  readonly id: string;
  readonly message: string;
  readonly tone: "info" | "warning" | "error";
  readonly canUndo?: boolean;
}

export interface ActiveReviewProps {
  readonly deckName: string;
  readonly deckPath: string;
  readonly filteredDeckMode?: "reschedule" | "cram" | null;
  readonly studyDay?: StudyDay;
  readonly status: ActiveReviewStatus;
  readonly counts: ActiveReviewCounts;
  readonly totalCardsInDeck: number;
  readonly card: ActiveReviewCardFront | null;
  readonly reveal: ActiveReviewRevealState | null;
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCount: number;
  readonly studyEarly?: boolean;
  readonly busy?: boolean;
  readonly undoStack: readonly ActiveReviewUndoSummary[];
  readonly toast?: ActiveReviewToast | null;
  readonly liveAnnouncement?: string | null;
  readonly showRemainingCounts?: boolean;
  readonly showNextIntervals?: boolean;
  readonly defaultShowReviewTimer?: boolean;
  readonly swipeGesturesEnabled?: boolean;
  readonly wakeLockEnabled?: boolean;
  readonly cardInfoOpen?: boolean;
  readonly cardInfo?: CardInfoDetails | null;
  readonly cardInfoLoading?: boolean;
  readonly cardInfoError?: string | null;
  readonly editNoteOpen?: boolean;
  readonly allowedMediaOrigin?: string | null;
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly bluetoothKeepAwake?: boolean;
  readonly defaultAutoplayAudio?: boolean;
  readonly onExit: () => void;
  readonly onReveal: (input: {
    readonly cardId: string;
    readonly submittedAnswer?: string;
  }) => Promise<void> | void;
  readonly onRate: (input: {
    readonly cardId: string;
    readonly rating: ReviewRating;
    readonly durationMs: number;
    readonly attemptId: string | null;
  }) => Promise<void> | void;
  readonly onCardAction: (action: ActiveReviewCardAction) => Promise<void> | void;
  readonly onSetDueDate?: (payload: SetDueDateDialogSubmitPayload) => Promise<void> | void;
  readonly onResetCard?: (payload: ResetCardsDialogSubmitPayload) => Promise<void> | void;
  readonly onUndo: () => Promise<void> | void;
  readonly onStudyEarly: () => Promise<void> | void;
  readonly onWaitingDueReached?: () => Promise<void> | void;
  readonly onOpenCardInfo: () => void;
  readonly onCloseCardInfo: () => void;
  readonly onEditNote?: () => void;
  readonly onDismissToast?: () => void;
  readonly onAddNote?: () => void;
  readonly onMediaError?: (event: CardStageMediaErrorEvent) => void;
  readonly onRegisterContextualActions?: (actions: readonly CommandPaletteItem[]) => void;
  /** Optional custom view rendered in place of the default caught-up card (e.g. Deck Overview / All caught up). */
  readonly caughtUpContent?: ReactNode;
}

interface RatingButtonConfig {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly keyHint: string;
  readonly toneClass: string;
}

const RATING_BUTTONS: readonly RatingButtonConfig[] = [
  {
    rating: 1,
    label: "Again",
    keyHint: "1",
    toneClass: "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20",
  },
  {
    rating: 2,
    label: "Hard",
    keyHint: "2",
    toneClass:
      "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300",
  },
  {
    rating: 3,
    label: "Good",
    keyHint: "3",
    toneClass:
      "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300",
  },
  {
    rating: 4,
    label: "Easy",
    keyHint: "4",
    toneClass: "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20",
  },
];

function formatTimerClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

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
  const topUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;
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

  // Defensive teardown on unmount so no AudioContext ever leaks outside study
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
      stageLandmarkRef.current?.focus();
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
  // Again -> Hard -> Good -> Easy.
  useEffect(() => {
    if (isRevealed && !cardInfoOpen && !editNoteOpen && !setDueDateOpen && !resetCardOpen) {
      (revealedFocusRef.current ?? stageLandmarkRef.current)?.focus();
    }
  }, [isRevealed, cardInfoOpen, editNoteOpen, setDueDateOpen, resetCardOpen]);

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

  const isActiveCardAvailable = status === "active" && Boolean(card) && !editNoteOpen;

  const studyShortcutBindings = useMemo<readonly ShortcutBindingSpec[]>(
    () => [
      {
        id: "global.escape",
        handler: () => {
          if (menuOpen) {
            setMenuOpen(false);
            return true;
          }
          return false;
        },
        options: { priority: 60, enabled: menuOpen },
      },
      {
        id: "review.card_info",
        handler: () => {
          if (cardInfoOpen) {
            onCloseCardInfo();
            return true;
          }
          if (!isActiveCardAvailable) {
            return false;
          }
          onOpenCardInfo();
          return true;
        },
        options: { allowInDialog: cardInfoOpen, enabled: cardInfoOpen || isActiveCardAvailable },
      },
      {
        id: "review.undo",
        handler: () => {
          if (busy || undoStack.length === 0 || editNoteOpen) {
            return false;
          }
          void onUndo();
          return true;
        },
      },
      {
        id: "review.trash_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("trash_note");
          return true;
        },
      },
      {
        id: "review.set_due_date",
        handler: () => {
          if (!isActiveCardAvailable || busy || !onSetDueDate) {
            return false;
          }
          setMenuOpen(false);
          setSetDueDateOpen(true);
          return true;
        },
      },
      {
        id: "review.reset_card",
        handler: () => {
          if (!isActiveCardAvailable || busy || !onResetCard) {
            return false;
          }
          setMenuOpen(false);
          setResetCardOpen(true);
          return true;
        },
      },
      {
        id: "review.edit_note",
        handler: () => {
          if (!isActiveCardAvailable || busy || !onEditNote) {
            return false;
          }
          setMenuOpen(false);
          onEditNote();
          return true;
        },
      },
      {
        id: "review.reveal_hint",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          cardStageRef.current?.revealNextHint();
          return true;
        },
      },
      {
        id: "review.toggle_io_masks",
        handler: () => {
          // Only consume `G` when an Image Occlusion back face is active;
          // otherwise decline so Global `g d` / `g b` / `g s` / `g y` / `g t` chords work cleanly.
          if (!isActiveCardAvailable || !hasIoStageOnBack) {
            return false;
          }
          cardStageRef.current?.toggleIoMasks();
          return true;
        },
      },
      {
        id: "review.play_pause_audio",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          audioDockRef.current?.togglePlayPause();
          return true;
        },
      },
      {
        id: "review.replay_audio",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          audioDockRef.current?.replay();
          return true;
        },
      },
      {
        id: "review.bury_card",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("bury_card");
          return true;
        },
      },
      {
        id: "review.bury_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("bury_note");
          return true;
        },
      },
      {
        id: "review.suspend_card",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("suspend_card");
          return true;
        },
      },
      {
        id: "review.suspend_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("suspend_note");
          return true;
        },
      },
      {
        id: "review.show_or_good",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          if (!isRevealed) {
            triggerReveal();
          } else {
            triggerRate(3);
          }
          return true;
        },
      },
      {
        id: "review.rate_again",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(1);
          return true;
        },
      },
      {
        id: "review.rate_hard",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(2);
          return true;
        },
      },
      {
        id: "review.rate_good",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(3);
          return true;
        },
      },
      {
        id: "review.rate_easy",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(4);
          return true;
        },
      },
    ],
    [
      menuOpen,
      cardInfoOpen,
      onCloseCardInfo,
      isActiveCardAvailable,
      onOpenCardInfo,
      busy,
      undoStack.length,
      editNoteOpen,
      onUndo,
      onCardAction,
      onSetDueDate,
      onResetCard,
      onEditNote,
      hasIoStageOnBack,
      isRevealed,
      triggerReveal,
      triggerRate,
    ],
  );

  const { dispatchExternalShortcut } = useShortcutBindings(studyShortcutBindings, true);

  // Keep latest callbacks in refs so publishing contextual Command Palette actions never triggers render loops
  const contextualCallbacksRef = useRef({
    onRegisterContextualActions,
    triggerReveal,
    triggerRate,
    onEditNote,
    onOpenCardInfo,
    onCardAction,
    onUndo,
  });
  contextualCallbacksRef.current = {
    onRegisterContextualActions,
    triggerReveal,
    triggerRate,
    onEditNote,
    onOpenCardInfo,
    onCardAction,
    onUndo,
  };

  const hasContextualRegistry = Boolean(onRegisterContextualActions);
  const hasEditNoteHandler = Boolean(onEditNote);
  const hasSetDueDateHandler = Boolean(onSetDueDate);
  const hasResetCardHandler = Boolean(onResetCard);
  const topUndoId = topUndo?.id ?? null;
  const topUndoLabel = topUndo?.label ?? null;
  const activeCardId = card?.cardId ?? null;

  // Publish live contextual study actions to the Command Palette while Active Review is mounted
  useEffect(() => {
    const register = contextualCallbacksRef.current.onRegisterContextualActions;
    if (!hasContextualRegistry || !register) {
      return;
    }
    const actions: CommandPaletteItem[] = [];
    if (status === "active" && activeCardId) {
      actions.push({
        id: "study.show-or-good",
        group: "study",
        label: isRevealed ? "Rate Good" : "Show Answer",
        subtitle: deckPath,
        shortcutId: "review.show_or_good",
        disabled: busy,
        onSelect: () => {
          if (!isRevealed) {
            contextualCallbacksRef.current.triggerReveal();
          } else {
            contextualCallbacksRef.current.triggerRate(3);
          }
        },
      });
      if (hasHintOnActiveFace) {
        actions.push({
          id: "study.reveal-hint",
          group: "study",
          label: "Reveal next hint",
          subtitle: "Show next hidden hint on Card",
          shortcutId: "review.reveal_hint",
          onSelect: () => cardStageRef.current?.revealNextHint(),
        });
      }
      if (hasIoStageOnBack) {
        actions.push({
          id: "study.toggle-io-masks",
          group: "study",
          label: "Toggle Image Occlusion masks",
          subtitle: "Peek behind masks on this Card",
          shortcutId: "review.toggle_io_masks",
          onSelect: () => cardStageRef.current?.toggleIoMasks(),
        });
      }
      if (hasEditNoteHandler) {
        actions.push({
          id: "study.edit-note",
          group: "study",
          label: "Edit Note",
          subtitle: "Edit active Note without leaving review",
          shortcutId: "review.edit_note",
          disabled: busy,
          onSelect: () => contextualCallbacksRef.current.onEditNote?.(),
        });
      }
      actions.push({
        id: "study.card-info",
        group: "study",
        label: "Card Info",
        subtitle: "Inspect FSRS Scheduling State & Review history",
        shortcutId: "review.card_info",
        onSelect: () => contextualCallbacksRef.current.onOpenCardInfo(),
      });
      if (hasSetDueDateHandler) {
        actions.push({
          id: "study.set-due-date",
          group: "study",
          label: "Set Due Date…",
          subtitle: "Manually schedule this Card",
          shortcutId: "review.set_due_date",
          disabled: busy,
          onSelect: () => setSetDueDateOpen(true),
        });
      }
      if (hasResetCardHandler) {
        actions.push({
          id: "study.reset-card",
          group: "study",
          label: "Reset / Forget Card…",
          subtitle: "Reset Card to New while preserving Reviews",
          shortcutId: "review.reset_card",
          disabled: busy,
          onSelect: () => setResetCardOpen(true),
        });
      }
      actions.push(
        {
          id: "study.bury-card",
          group: "study",
          label: "Bury Card",
          subtitle: "Hide Card until next Study Day",
          shortcutId: "review.bury_card",
          disabled: busy,
          onSelect: () => void contextualCallbacksRef.current.onCardAction("bury_card"),
        },
        {
          id: "study.suspend-card",
          group: "study",
          label: "Suspend Card",
          subtitle: "Remove Card from study queue until unsuspended",
          shortcutId: "review.suspend_card",
          disabled: busy,
          onSelect: () => void contextualCallbacksRef.current.onCardAction("suspend_card"),
        },
      );
    }
    if (topUndoId && topUndoLabel) {
      actions.push({
        id: "study.undo",
        group: "study",
        label: topUndoLabel,
        subtitle: "Undo last study action",
        shortcutId: "review.undo",
        disabled: busy,
        onSelect: () => void contextualCallbacksRef.current.onUndo(),
      });
    }
    register(actions);
  }, [
    hasContextualRegistry,
    status,
    activeCardId,
    isRevealed,
    deckPath,
    busy,
    hasHintOnActiveFace,
    hasIoStageOnBack,
    hasEditNoteHandler,
    hasSetDueDateHandler,
    hasResetCardHandler,
    topUndoId,
    topUndoLabel,
  ]);

  useEffect(() => {
    return () => {
      contextualCallbacksRef.current.onRegisterContextualActions?.([]);
    };
  }, []);

  const effectiveLiveAnnouncement = liveAnnouncement || internalLiveStatus || "";
  const setDueDateHint = formatPrimaryShortcutLabel("review.set_due_date", isMac);
  const resetCardHint = formatPrimaryShortcutLabel("review.reset_card", isMac);
  const trashNoteHint = formatPrimaryShortcutLabel("review.trash_note", isMac);

  const toastBanner = toast ? (
    <div
      role={toast.tone === "info" ? "status" : "alert"}
      aria-live={toast.tone === "info" ? "polite" : "assertive"}
      data-testid="study-toast"
      data-toast-tone={toast.tone}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-xs",
        toast.tone === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
        toast.tone === "warning" &&
          "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
        toast.tone === "info" && "border-border bg-card text-card-foreground",
      )}
    >
      <div className="flex items-center gap-2">
        {toast.tone !== "info" ? <AlertTriangleIcon className="h-4 w-4 shrink-0" /> : null}
        <span>{toast.message}</span>
      </div>
      <div className="flex items-center gap-2">
        {toast.canUndo && undoStack.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void onUndo()}
            className="min-h-11 min-w-11"
          >
            Undo
          </Button>
        ) : null}
        {onDismissToast ? (
          <button
            type="button"
            onClick={onDismissToast}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 py-1 text-xs font-medium opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  ) : null;

  // Clean "All caught up" / Deck overview state
  if (status === "caught_up") {
    if (caughtUpContent) {
      return (
        <div className="mx-auto max-w-3xl space-y-4">
          <div className="sr-only" role="status" aria-live="polite">
            {liveAnnouncement ?? ""}
          </div>
          {toastBanner}
          {caughtUpContent}
        </div>
      );
    }

    return (
      <section aria-labelledby="study-caught-up-heading" className="mx-auto max-w-2xl space-y-5">
        <div className="sr-only" role="status" aria-live="polite">
          {liveAnnouncement ?? ""}
        </div>

        {toastBanner}

        <div className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xs sm:p-8">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <CheckCircleIcon className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                All caught up
              </p>
              <h1
                id="study-caught-up-heading"
                className="mt-0.5 truncate text-2xl font-semibold tracking-tight"
              >
                {deckPath || deckName || "All caught up"}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {totalCardsInDeck > 0
                  ? `No due Cards remaining in this Deck right now (${totalCardsInDeck} total ${totalCardsInDeck === 1 ? "Card" : "Cards"}).`
                  : "This Deck has no Cards yet. Add a Note to begin studying."}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={handleExitStudy}>
              <ArrowLeftIcon className="h-4 w-4" />
              <span>Back to Decks</span>
            </Button>

            {onAddNote ? (
              <Button type="button" className="min-h-11" onClick={onAddNote}>
                <PlusIcon className="h-4 w-4" />
                <span>Add Note</span>
              </Button>
            ) : null}

            {topUndo ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                title={topUndo.label}
                aria-label={topUndo.label}
                onClick={() => void onUndo()}
                className="min-h-11"
              >
                <UndoIcon className="h-4 w-4" />
                <span>Undo</span>
              </Button>
            ) : null}
          </div>
        </div>
      </section>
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

      {/* Distraction-free top bar */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-border bg-background/95 backdrop-blur-xs">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-3 sm:px-5">
          {/* Left: Exit + Deck path */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label="Exit study"
              onClick={handleExitStudy}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowLeftIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Decks</span>
            </button>
            <h1
              className="min-w-0 truncate text-sm font-semibold tracking-tight sm:text-base"
              title={deckPath}
            >
              {deckPath}
            </h1>
            {filteredDeckMode ? (
              <span
                data-testid="study-filtered-mode-pill"
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                  filteredDeckMode === "reschedule"
                    ? "bg-primary/15 text-primary"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                )}
              >
                {filteredDeckMode === "reschedule" ? "Filtered · Reschedule" : "Filtered · Cram"}
              </span>
            ) : null}
          </div>

          {/* Right: Remaining counts, opt-in timer, Undo, and overflow menu */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            {showRemainingCounts ? (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1 font-mono text-xs tabular-nums sm:text-sm">
                <span className="sr-only">
                  Remaining card counts: {counts.newCount} new, {counts.learnCount} learn,{" "}
                  {counts.dueCount} due
                </span>
                <span
                  data-testid="study-count-new"
                  title="New cards remaining"
                  className={cn(
                    "font-semibold",
                    counts.newCount > 0 ? "text-primary" : "text-muted-foreground/60",
                  )}
                >
                  {counts.newCount}
                </span>
                <span className="text-border" aria-hidden="true">
                  /
                </span>
                <span
                  data-testid="study-count-learn"
                  title="Learning cards remaining"
                  className={cn(
                    "font-semibold",
                    counts.learnCount > 0 ? "text-destructive" : "text-muted-foreground/60",
                  )}
                >
                  {counts.learnCount}
                </span>
                <span className="text-border" aria-hidden="true">
                  /
                </span>
                <span
                  data-testid="study-count-due"
                  title="Due review cards remaining"
                  className={cn(
                    "font-semibold",
                    counts.dueCount > 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground/60",
                  )}
                >
                  {counts.dueCount}
                </span>
              </div>
            ) : null}

            {status === "active" && showReviewTimer ? (
              <span
                data-testid="study-elapsed-timer"
                title={`Elapsed time (capped at ${card?.maxAnswerSeconds ?? 60}s)`}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground"
              >
                <ClockIcon className="h-3.5 w-3.5" />
                <span>{formatTimerClock(elapsedSeconds)}</span>
              </span>
            ) : null}

            {status === "active" && card && onEditNote ? (
              <button
                type="button"
                disabled={busy}
                title="Edit Note (E)"
                aria-label="Edit Note"
                data-testid="study-edit-note-button"
                onClick={() => {
                  setMenuOpen(false);
                  onEditNote();
                }}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
              >
                <EditIcon className="h-4 w-4" />
                <span className="hidden sm:inline">Edit</span>
              </button>
            ) : null}

            <button
              type="button"
              disabled={busy || !topUndo}
              title={topUndo ? topUndo.label : "Nothing to undo"}
              aria-label={topUndo ? topUndo.label : "Undo"}
              data-testid="study-undo-button"
              onClick={() => void onUndo()}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              <UndoIcon className="h-4 w-4" />
            </button>

            {status === "active" && card ? (
              <div className="relative" ref={menuContainerRef}>
                <button
                  type="button"
                  aria-label="Card actions"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  disabled={busy}
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MoreHorizontalIcon className="h-4 w-4" />
                </button>

                {menuOpen ? (
                  <div
                    role="menu"
                    aria-label="Card study actions"
                    className="absolute right-0 top-12 z-40 w-52 rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg"
                  >
                    {onEditNote ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            onEditNote();
                          }}
                          className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="inline-flex items-center gap-2">
                            <EditIcon className="h-3.5 w-3.5" />
                            <span>Edit Note</span>
                          </span>
                          <kbd className="font-mono text-xs text-muted-foreground">E</kbd>
                        </button>
                        <div className="my-1 border-t border-border" />
                      </>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onCardAction("bury_card");
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>Bury Card</span>
                      <kbd className="font-mono text-xs text-muted-foreground">-</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onCardAction("bury_note");
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>Bury Note</span>
                      <kbd className="font-mono text-xs text-muted-foreground">=</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onCardAction("suspend_card");
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>Suspend Card</span>
                      <kbd className="font-mono text-xs text-muted-foreground">@</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onCardAction("suspend_note");
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>Suspend Note</span>
                      <kbd className="font-mono text-xs text-muted-foreground">!</kbd>
                    </button>
                    {onSetDueDate || onResetCard ? (
                      <>
                        <div className="my-1 border-t border-border" />
                        {onSetDueDate ? (
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="study-menu-set-due-date"
                            onClick={() => {
                              setMenuOpen(false);
                              setSetDueDateOpen(true);
                            }}
                            className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span>Set Due Date…</span>
                            <kbd className="font-mono text-xs text-muted-foreground">
                              {setDueDateHint}
                            </kbd>
                          </button>
                        ) : null}
                        {onResetCard ? (
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="study-menu-reset-card"
                            onClick={() => {
                              setMenuOpen(false);
                              setResetCardOpen(true);
                            }}
                            className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span>Reset Card…</span>
                            <kbd className="font-mono text-xs text-muted-foreground">
                              {resetCardHint}
                            </kbd>
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenCardInfo();
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>Card Info</span>
                      <kbd className="font-mono text-xs text-muted-foreground">I</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setShowReviewTimer((prev) => !prev);
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span>{showReviewTimer ? "Hide timer" : "Show timer"}</span>
                    </button>
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onCardAction("trash_note");
                      }}
                      className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="inline-flex items-center gap-2">
                        <TrashIcon className="h-3.5 w-3.5" />
                        <span>Delete to Trash</span>
                      </span>
                      <kbd className="font-mono text-xs opacity-75">{trashNoteHint}</kbd>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {/* Main centered reading column (~720px max-width) */}
      <div
        className={cn(
          "mx-auto flex w-full max-w-[720px] min-h-0 flex-1 flex-col gap-4 px-4 py-5 sm:px-6 sm:py-8",
          keyboardOpen && "overflow-y-auto py-3",
        )}
      >
        {toastBanner}

        {status === "waiting_learning" ? (
          <section
            aria-labelledby="waiting-learning-heading"
            data-testid="study-waiting-learning"
            className="my-auto rounded-2xl border border-border bg-card p-6 text-center text-card-foreground shadow-xs sm:p-8"
          >
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <ClockIcon className="h-6 w-6" />
            </div>
            <h2 id="waiting-learning-heading" className="mt-4 text-xl font-semibold tracking-tight">
              Learning {waitingLearningCount === 1 ? "Card" : "Cards"} Coming Up
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {waitingLearningCount}{" "}
              {waitingLearningCount === 1
                ? "intraday learning Card is"
                : "intraday learning Cards are"}{" "}
              scheduled outside your learn-ahead window.
            </p>
            <p
              data-testid="waiting-countdown"
              className="mt-4 font-mono text-3xl font-semibold tabular-nums"
            >
              {formatTimerClock(waitingRemainingSeconds)}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Button
                type="button"
                disabled={busy}
                onClick={() => void onStudyEarly()}
                className="min-h-12 px-5"
              >
                Study learning cards early
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleExitStudy}
                className="min-h-12"
              >
                Back to Decks
              </Button>
            </div>
          </section>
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

            {swipeState.phase === "dragging" ? (
              <div
                data-testid="study-swipe-preview"
                data-swipe-direction={swipeState.direction}
                data-swipe-will-commit={swipeState.willCommit ? "true" : "false"}
                className={cn(
                  "pointer-events-none absolute inset-x-0 top-2 z-20 flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-semibold shadow-md backdrop-blur-xs transition-colors",
                  swipeState.direction === "left"
                    ? swipeState.willCommit
                      ? "border-destructive bg-destructive/95 text-destructive-foreground"
                      : "border-destructive/50 bg-card/95 text-destructive"
                    : swipeState.willCommit
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-emerald-600/50 bg-card/95 text-emerald-700 dark:text-emerald-300",
                )}
              >
                <span>
                  {swipeState.direction === "left"
                    ? swipeState.willCommit
                      ? "← Release to rate Again"
                      : "← Swipe further for Again (drag back to cancel)"
                    : swipeState.willCommit
                      ? "Release to rate Good →"
                      : "Swipe further for Good → (drag back to cancel)"}
                </span>
                <span className="font-mono text-xs tabular-nums">
                  {Math.round(swipeState.progress * 100)}%
                </span>
              </div>
            ) : null}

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
        <footer
          data-testid="study-action-dock"
          className="sticky bottom-0 z-20 shrink-0 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xs"
        >
          <div className="mx-auto max-w-[720px] space-y-2.5 px-4 py-3 sm:px-6 sm:py-4">
            {activeAudioCues.length > 0 ? (
              <AudioPlayerDock
                ref={audioDockRef}
                cues={activeAudioCues}
                faceKey={activeAudioFaceKey}
                mediaUrls={mediaUrls}
                autoplay
                autoplayMuted={autoplayMuted}
                onAutoplayMutedChange={setAutoplayMuted}
              />
            ) : null}
            {!isRevealed ? (
              <div className="flex justify-center">
                <Button
                  type="button"
                  disabled={busy}
                  data-testid="study-reveal-button"
                  onClick={() => triggerReveal(card.hasTypeIn ? typedAnswer : undefined)}
                  className="min-h-12 w-full text-base sm:max-w-sm"
                >
                  {card.hasTypeIn ? "Submit Answer" : "Show Answer"}
                </Button>
              </div>
            ) : reveal ? (
              <div>
                <div
                  ref={revealedFocusRef}
                  tabIndex={-1}
                  data-testid="study-revealed-focus-anchor"
                  className="sr-only outline-none"
                />
                <fieldset className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-4 sm:gap-3">
                  <legend className="sr-only">Rate your recall</legend>
                  {RATING_BUTTONS.map((btn) => {
                    const preview = reveal.ratingPreviews[btn.rating];
                    return (
                      <button
                        key={btn.rating}
                        type="button"
                        disabled={busy}
                        data-testid={`rate-button-${btn.rating}`}
                        onClick={() => triggerRate(btn.rating)}
                        className={cn(
                          "flex min-h-12 flex-col items-center justify-center rounded-xl border px-3 py-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                          btn.toneClass,
                        )}
                      >
                        <span className="flex items-center gap-1.5 text-sm font-semibold">
                          <span>{btn.label}</span>
                          <kbd className="hidden rounded border border-current/25 px-1 font-mono text-[10px] opacity-75 sm:inline">
                            {btn.keyHint}
                          </kbd>
                        </span>
                        {showNextIntervals ? (
                          <span
                            data-testid={`rate-interval-${btn.rating}`}
                            className="mt-0.5 font-mono text-xs opacity-85"
                          >
                            {preview.label}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </fieldset>
              </div>
            ) : null}
          </div>
        </footer>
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
