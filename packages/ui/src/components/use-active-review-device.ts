import type { ReviewRating } from "@openstudy/domain";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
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
  moveReviewSwipe,
  type ReviewSwipeState,
  startReviewSwipe,
} from "../lib/review-swipe";
import {
  createScreenWakeLockController,
  type ScreenWakeLockController,
  type ScreenWakeLockState,
} from "../lib/screen-wake-lock";
import { subscribeVisualViewportMetrics, type VisualViewportMetrics } from "../lib/visual-viewport";
import type { ActiveReviewStatus } from "./active-review-types";
import type {
  CardStageHandle,
  CardStageIoInteractionEvent,
  CardStageSwipeGestureEvent,
} from "./card-stage";

export interface UseActiveReviewDeviceInput {
  readonly status: ActiveReviewStatus;
  readonly hasActiveCard: boolean;
  readonly hasTypeIn: boolean;
  readonly isRevealed: boolean;
  readonly busy: boolean;
  readonly swipeGesturesEnabled: boolean;
  readonly wakeLockEnabled: boolean;
  readonly bluetoothKeepAwake?: boolean;
  readonly modalOrMenuOpen: boolean;
  readonly stageLandmarkRef: RefObject<HTMLDivElement | null>;
  readonly cardStageRef: RefObject<CardStageHandle | null>;
  readonly onCommitRating: (rating: ReviewRating) => void;
  readonly onLiveStatus: (message: string) => void;
}

export function useActiveReviewDevice({
  status,
  hasActiveCard,
  hasTypeIn,
  isRevealed,
  busy,
  swipeGesturesEnabled,
  wakeLockEnabled,
  bluetoothKeepAwake,
  modalOrMenuOpen,
  stageLandmarkRef,
  cardStageRef,
  onCommitRating,
  onLiveStatus,
}: UseActiveReviewDeviceInput) {
  const [storedKeepAwake, setStoredKeepAwake] = useState(false);
  const [wakeLockState, setWakeLockState] = useState<ScreenWakeLockState>("idle");
  const [ioPanZoomActive, setIoPanZoomActive] = useState(false);
  const [swipeState, setSwipeState] = useState<ReviewSwipeState>(INITIAL_REVIEW_SWIPE_STATE);
  const [visualViewportMetrics, setVisualViewportMetrics] = useState<VisualViewportMetrics | null>(
    null,
  );

  const keepAwakeControllerRef = useRef<BluetoothKeepAwakeController | null>(null);
  const wakeLockControllerRef = useRef<ScreenWakeLockController | null>(null);
  const swipeStateRef = useRef<ReviewSwipeState>(INITIAL_REVIEW_SWIPE_STATE);

  const updateSwipeState = useCallback((next: ReviewSwipeState) => {
    swipeStateRef.current = next;
    setSwipeState(next);
  }, []);

  const effectiveBluetoothKeepAwake =
    bluetoothKeepAwake !== undefined ? bluetoothKeepAwake : storedKeepAwake;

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

  // Acquire and release Screen Wake Lock around active study sessions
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
    if (visualViewportMetrics?.keyboardOpen && hasTypeIn && !isRevealed) {
      cardStageRef.current?.scrollTypeInputIntoView();
    }
  }, [visualViewportMetrics?.keyboardOpen, hasTypeIn, isRevealed, cardStageRef]);

  const swipeInteractiveAllowed =
    swipeGesturesEnabled &&
    status === "active" &&
    hasActiveCard &&
    isRevealed &&
    !busy &&
    !ioPanZoomActive &&
    !modalOrMenuOpen;

  // Cancel any in-progress swipe if swipe eligibility drops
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
  }, [stageLandmarkRef]);

  const handleSwipeStart = useCallback(
    (input: {
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
      readonly isSuppressedTarget: boolean;
    }): boolean => {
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
      return next.phase === "tracking";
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
        onCommitRating(result.committedRating);
      } else if (result.cancelledByDragBack) {
        onLiveStatus("Swipe cancelled.");
      }
    },
    [onCommitRating, onLiveStatus, updateSwipeState],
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

  const resetCardInteractionState = useCallback(() => {
    setIoPanZoomActive(false);
    updateSwipeState(cancelReviewSwipe());
  }, [updateSwipeState]);

  const stopDeviceControllers = useCallback(() => {
    void keepAwakeControllerRef.current?.stop();
    void wakeLockControllerRef.current?.stop();
  }, []);

  const cancelActiveSwipe = useCallback(() => {
    updateSwipeState(cancelReviewSwipe());
  }, [updateSwipeState]);

  return {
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
  };
}
