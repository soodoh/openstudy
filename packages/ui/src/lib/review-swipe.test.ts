import { describe, expect, test } from "bun:test";
import {
  cancelReviewSwipe,
  computeSwipeCommitThreshold,
  endReviewSwipe,
  INITIAL_REVIEW_SWIPE_STATE,
  isSwipeSuppressedElement,
  moveReviewSwipe,
  type SwipeInspectableElement,
  startReviewSwipe,
} from "./review-swipe";

describe("review-swipe state machine", () => {
  test("suppresses swipe when disabled, before reveal, during IO pan/zoom, or on suppressed targets", () => {
    expect(
      startReviewSwipe({
        pointerId: 1,
        x: 200,
        y: 300,
        enabled: false,
        isRevealed: true,
        ioPanZoomActive: false,
        isSuppressedTarget: false,
      }),
    ).toEqual(INITIAL_REVIEW_SWIPE_STATE);

    expect(
      startReviewSwipe({
        pointerId: 1,
        x: 200,
        y: 300,
        enabled: true,
        isRevealed: false,
        ioPanZoomActive: false,
        isSuppressedTarget: false,
      }),
    ).toEqual(INITIAL_REVIEW_SWIPE_STATE);

    expect(
      startReviewSwipe({
        pointerId: 1,
        x: 200,
        y: 300,
        enabled: true,
        isRevealed: true,
        ioPanZoomActive: true,
        isSuppressedTarget: false,
      }),
    ).toEqual(INITIAL_REVIEW_SWIPE_STATE);

    expect(
      startReviewSwipe({
        pointerId: 1,
        x: 200,
        y: 300,
        enabled: true,
        isRevealed: true,
        ioPanZoomActive: false,
        isSuppressedTarget: true,
      }),
    ).toEqual(INITIAL_REVIEW_SWIPE_STATE);
  });

  test("commits Swipe Right as Good (3) and Swipe Left as Again (1) with directional threshold preview", () => {
    const threshold = computeSwipeCommitThreshold(390);
    expect(threshold).toBeGreaterThanOrEqual(72);
    expect(threshold).toBeLessThanOrEqual(120);

    // Swipe Right -> Good (3)
    let state = startReviewSwipe({
      pointerId: 7,
      x: 100,
      y: 250,
      enabled: true,
      isRevealed: true,
      ioPanZoomActive: false,
      isSuppressedTarget: false,
    });
    expect(state.phase).toBe("tracking");

    // Partial horizontal drag (past activate threshold, below commit threshold)
    state = moveReviewSwipe(state, { pointerId: 7, x: 140, y: 254, containerWidth: 390 });
    expect(state.phase).toBe("dragging");
    if (state.phase === "dragging") {
      expect(state.direction).toBe("right");
      expect(state.targetRating).toBe(3);
      expect(state.willCommit).toBe(false);
      expect(state.progress).toBeGreaterThan(0);
      expect(state.progress).toBeLessThan(1);
    }

    // Drag past commit threshold
    state = moveReviewSwipe(state, {
      pointerId: 7,
      x: 100 + threshold + 20,
      y: 252,
      containerWidth: 390,
    });
    expect(state.phase).toBe("dragging");
    if (state.phase === "dragging") {
      expect(state.direction).toBe("right");
      expect(state.targetRating).toBe(3);
      expect(state.willCommit).toBe(true);
      expect(state.progress).toBe(1);
    }

    const rightCommit = endReviewSwipe(state, { pointerId: 7 });
    expect(rightCommit.committedRating).toBe(3);
    expect(rightCommit.cancelledByDragBack).toBe(false);
    expect(rightCommit.nextState).toEqual(INITIAL_REVIEW_SWIPE_STATE);

    // Swipe Left -> Again (1)
    let leftState = startReviewSwipe({
      pointerId: 9,
      x: 300,
      y: 250,
      enabled: true,
      isRevealed: true,
      ioPanZoomActive: false,
      isSuppressedTarget: false,
    });
    leftState = moveReviewSwipe(leftState, {
      pointerId: 9,
      x: 300 - (threshold + 24),
      y: 255,
      containerWidth: 390,
    });
    expect(leftState.phase).toBe("dragging");
    if (leftState.phase === "dragging") {
      expect(leftState.direction).toBe("left");
      expect(leftState.targetRating).toBe(1);
      expect(leftState.willCommit).toBe(true);
    }
    const leftCommit = endReviewSwipe(leftState, { pointerId: 9 });
    expect(leftCommit.committedRating).toBe(1);
    expect(leftCommit.cancelledByDragBack).toBe(false);
  });

  test("supports drag-back cancel after crossing commit threshold", () => {
    const threshold = computeSwipeCommitThreshold(390);

    let state = startReviewSwipe({
      pointerId: 3,
      x: 200,
      y: 250,
      enabled: true,
      isRevealed: true,
      ioPanZoomActive: false,
      isSuppressedTarget: false,
    });

    // Cross commit threshold to the left
    state = moveReviewSwipe(state, {
      pointerId: 3,
      x: 200 - (threshold + 25),
      y: 250,
      containerWidth: 390,
    });
    expect(state.phase).toBe("dragging");
    if (state.phase === "dragging") {
      expect(state.willCommit).toBe(true);
    }

    // Drag back near origin before releasing
    state = moveReviewSwipe(state, {
      pointerId: 3,
      x: 180,
      y: 250,
      containerWidth: 390,
    });
    expect(state.phase).toBe("dragging");
    if (state.phase === "dragging") {
      expect(state.willCommit).toBe(false);
    }

    const release = endReviewSwipe(state, { pointerId: 3 });
    expect(release.committedRating).toBeNull();
    expect(release.cancelledByDragBack).toBe(true);
    expect(release.nextState).toEqual(INITIAL_REVIEW_SWIPE_STATE);
  });

  test("cancels swipe tracking when user scrolls vertically or when cancelled explicitly", () => {
    let state = startReviewSwipe({
      pointerId: 4,
      x: 200,
      y: 200,
      enabled: true,
      isRevealed: true,
      ioPanZoomActive: false,
      isSuppressedTarget: false,
    });

    // Vertical scroll gesture
    state = moveReviewSwipe(state, { pointerId: 4, x: 204, y: 240, containerWidth: 390 });
    expect(state.phase).toBe("cancelled");

    // Subsequent horizontal movement for same pointer stays cancelled
    state = moveReviewSwipe(state, { pointerId: 4, x: 350, y: 240, containerWidth: 390 });
    expect(state.phase).toBe("cancelled");

    expect(endReviewSwipe(state, { pointerId: 4 }).committedRating).toBeNull();
    expect(cancelReviewSwipe()).toEqual(INITIAL_REVIEW_SWIPE_STATE);
  });

  test("detects suppressed DOM targets (editable, interactive, IO stage, horizontally scrollable)", () => {
    const makeEl = (opts: {
      tagName?: string;
      attrs?: Record<string, string>;
      isContentEditable?: boolean;
      scrollWidth?: number;
      clientWidth?: number;
      overflowX?: string;
      parent?: SwipeInspectableElement | null;
    }): SwipeInspectableElement => {
      const attrs = opts.attrs ?? {};
      return {
        tagName: (opts.tagName ?? "DIV").toUpperCase(),
        isContentEditable: Boolean(opts.isContentEditable),
        scrollWidth: opts.scrollWidth ?? 100,
        clientWidth: opts.clientWidth ?? 100,
        overflowX: opts.overflowX ?? "visible",
        parentElement: opts.parent ?? null,
        hasAttribute: (name: string) => name in attrs,
        getAttribute: (name: string) => attrs[name] ?? null,
      };
    };

    const plain = makeEl({ tagName: "P" });
    expect(isSwipeSuppressedElement(plain)).toBe(false);

    expect(isSwipeSuppressedElement(makeEl({ tagName: "INPUT" }))).toBe(true);
    expect(isSwipeSuppressedElement(makeEl({ tagName: "TEXTAREA" }))).toBe(true);
    expect(isSwipeSuppressedElement(makeEl({ tagName: "BUTTON" }))).toBe(true);
    expect(isSwipeSuppressedElement(makeEl({ isContentEditable: true }))).toBe(true);

    const ioStage = makeEl({ attrs: { "data-openstudy-io-stage": "true" } });
    const ioChild = makeEl({ tagName: "IMG", parent: ioStage });
    expect(isSwipeSuppressedElement(ioChild)).toBe(true);

    const scrollable = makeEl({ scrollWidth: 600, clientWidth: 300, overflowX: "auto" });
    const insideScrollable = makeEl({ tagName: "SPAN", parent: scrollable });
    expect(isSwipeSuppressedElement(insideScrollable)).toBe(true);

    const optOut = makeEl({ attrs: { "data-openstudy-no-swipe": "true" } });
    expect(isSwipeSuppressedElement(optOut)).toBe(true);
  });
});
