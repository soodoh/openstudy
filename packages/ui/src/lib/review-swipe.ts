import type { ReviewRating } from "@openstudy/domain";

export const SWIPE_ACTIVATE_THRESHOLD_PX = 14;
export const SWIPE_MIN_COMMIT_THRESHOLD_PX = 72;
export const SWIPE_MAX_COMMIT_THRESHOLD_PX = 120;
export const SWIPE_MAX_VISUAL_OFFSET_PX = 160;

export type ReviewSwipeDirection = "left" | "right";
export type ReviewSwipeRating = Extract<ReviewRating, 1 | 3>;

export type ReviewSwipeState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "tracking";
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
    }
  | {
      readonly phase: "dragging";
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
      readonly offsetX: number;
      readonly direction: ReviewSwipeDirection;
      readonly targetRating: ReviewSwipeRating;
      readonly progress: number;
      readonly willCommit: boolean;
      readonly crossedThreshold: boolean;
    }
  | {
      readonly phase: "cancelled";
      readonly pointerId: number;
    };

export const INITIAL_REVIEW_SWIPE_STATE: ReviewSwipeState = Object.freeze({ phase: "idle" });

export interface StartReviewSwipeInput {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly enabled: boolean;
  readonly isRevealed: boolean;
  readonly ioPanZoomActive: boolean;
  readonly isSuppressedTarget: boolean;
}

export interface MoveReviewSwipeInput {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly containerWidth: number;
}

export interface EndReviewSwipeResult {
  readonly nextState: ReviewSwipeState;
  readonly committedRating: ReviewSwipeRating | null;
  readonly cancelledByDragBack: boolean;
}

export interface SwipeInspectableElement {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly scrollWidth?: number;
  readonly clientWidth?: number;
  readonly overflowX?: string;
  readonly parentElement: SwipeInspectableElement | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}

const SUPPRESSED_TAG_NAMES = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "BUTTON",
  "A",
  "AUDIO",
  "VIDEO",
]);

const SUPPRESSED_ROLES = new Set(["button", "link", "slider", "textbox", "combobox", "listbox"]);

export function computeSwipeCommitThreshold(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return 96;
  }
  return Math.round(
    Math.max(
      SWIPE_MIN_COMMIT_THRESHOLD_PX,
      Math.min(SWIPE_MAX_COMMIT_THRESHOLD_PX, containerWidth * 0.25),
    ),
  );
}

function applyDragResistance(rawDx: number, threshold: number): number {
  const abs = Math.abs(rawDx);
  if (abs <= threshold) {
    return rawDx;
  }
  const extra = (abs - threshold) * 0.45;
  const clamped = Math.min(SWIPE_MAX_VISUAL_OFFSET_PX, threshold + extra);
  return rawDx < 0 ? -clamped : clamped;
}

export function startReviewSwipe(input: StartReviewSwipeInput): ReviewSwipeState {
  if (
    !input.enabled ||
    !input.isRevealed ||
    input.ioPanZoomActive ||
    input.isSuppressedTarget ||
    !Number.isFinite(input.x) ||
    !Number.isFinite(input.y)
  ) {
    return INITIAL_REVIEW_SWIPE_STATE;
  }

  return {
    phase: "tracking",
    pointerId: input.pointerId,
    startX: input.x,
    startY: input.y,
  };
}

export function moveReviewSwipe(
  state: ReviewSwipeState,
  input: MoveReviewSwipeInput,
): ReviewSwipeState {
  if (state.phase === "idle" || state.phase === "cancelled") {
    return state;
  }
  if (state.pointerId !== input.pointerId) {
    return state;
  }

  const dx = input.x - state.startX;
  const dy = input.y - state.startY;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  if (state.phase === "tracking") {
    if (absDy >= SWIPE_ACTIVATE_THRESHOLD_PX && absDy >= absDx) {
      return { phase: "cancelled", pointerId: state.pointerId };
    }
    if (absDx < SWIPE_ACTIVATE_THRESHOLD_PX || absDx <= absDy * 1.25) {
      return state;
    }
  }

  const threshold = computeSwipeCommitThreshold(input.containerWidth);
  const direction: ReviewSwipeDirection = dx < 0 ? "left" : "right";
  const targetRating: ReviewSwipeRating = direction === "left" ? 1 : 3;
  const progress = Math.max(0, Math.min(1, absDx / threshold));
  const willCommit = absDx >= threshold;
  const crossedThreshold = (state.phase === "dragging" && state.crossedThreshold) || willCommit;

  return {
    phase: "dragging",
    pointerId: state.pointerId,
    startX: state.startX,
    startY: state.startY,
    offsetX: applyDragResistance(dx, threshold),
    direction,
    targetRating,
    progress,
    willCommit,
    crossedThreshold,
  };
}

export function endReviewSwipe(
  state: ReviewSwipeState,
  input: { readonly pointerId: number },
): EndReviewSwipeResult {
  if (state.phase !== "dragging") {
    if (
      (state.phase === "tracking" || state.phase === "cancelled") &&
      state.pointerId === input.pointerId
    ) {
      return {
        nextState: INITIAL_REVIEW_SWIPE_STATE,
        committedRating: null,
        cancelledByDragBack: false,
      };
    }
    return {
      nextState: state,
      committedRating: null,
      cancelledByDragBack: false,
    };
  }

  if (state.pointerId !== input.pointerId) {
    return {
      nextState: state,
      committedRating: null,
      cancelledByDragBack: false,
    };
  }

  if (state.willCommit) {
    return {
      nextState: INITIAL_REVIEW_SWIPE_STATE,
      committedRating: state.targetRating,
      cancelledByDragBack: false,
    };
  }

  return {
    nextState: INITIAL_REVIEW_SWIPE_STATE,
    committedRating: null,
    cancelledByDragBack: state.crossedThreshold || Math.abs(state.offsetX) > 0,
  };
}

export function cancelReviewSwipe(): ReviewSwipeState {
  return INITIAL_REVIEW_SWIPE_STATE;
}

function readOverflowX(el: SwipeInspectableElement): string {
  if (typeof el.overflowX === "string") {
    return el.overflowX;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      return window.getComputedStyle(el as unknown as Element).overflowX;
    } catch {
      return "visible";
    }
  }
  return "visible";
}

/**
 * Returns true if the touched element or one of its ancestors should suppress horizontal swipe
 * gestures (editable inputs, interactive controls, Image Occlusion stages, opt-out regions, or
 * horizontally scrollable content).
 */
export function isSwipeSuppressedElement(
  target: SwipeInspectableElement | null,
  stopAt?: SwipeInspectableElement | null,
): boolean {
  let current: SwipeInspectableElement | null = target;
  while (current && current !== stopAt) {
    if (SUPPRESSED_TAG_NAMES.has(current.tagName.toUpperCase())) {
      return true;
    }
    if (current.isContentEditable) {
      return true;
    }
    const role = current.getAttribute("role");
    if (role && SUPPRESSED_ROLES.has(role.toLowerCase())) {
      return true;
    }
    if (
      current.hasAttribute("data-openstudy-io-stage") ||
      current.hasAttribute("data-openstudy-io-viewport") ||
      current.hasAttribute("data-openstudy-no-swipe")
    ) {
      return true;
    }
    if (
      typeof current.scrollWidth === "number" &&
      typeof current.clientWidth === "number" &&
      current.scrollWidth > current.clientWidth + 2
    ) {
      const overflowX = readOverflowX(current);
      if (overflowX === "auto" || overflowX === "scroll") {
        return true;
      }
    }
    current = current.parentElement;
  }
  return false;
}

export function isSwipeSuppressedDomTarget(
  target: EventTarget | null,
  stopAt?: HTMLElement | null,
): boolean {
  if (!target || typeof target !== "object" || !("nodeType" in target)) {
    return false;
  }
  const node = target as Node;
  const startEl = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  return isSwipeSuppressedElement(
    startEl as unknown as SwipeInspectableElement | null,
    stopAt as unknown as SwipeInspectableElement | null,
  );
}
