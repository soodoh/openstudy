import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface VirtualWindowInput {
  readonly totalCount: number;
  readonly itemHeight: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number;
}

export interface VirtualWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerHeight: number;
  readonly bottomSpacerHeight: number;
  readonly totalHeight: number;
}

export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const { totalCount, itemHeight, scrollTop, viewportHeight, overscan = 6 } = input;
  if (totalCount <= 0 || itemHeight <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
    };
  }

  const totalHeight = totalCount * itemHeight;
  const effectiveViewport = Math.max(viewportHeight, itemHeight);
  const clampedScrollTop = Math.max(
    0,
    Math.min(scrollTop, Math.max(0, totalHeight - effectiveViewport)),
  );
  const firstVisible = Math.floor(clampedScrollTop / itemHeight);
  const visibleCount = Math.ceil(effectiveViewport / itemHeight);

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(totalCount, firstVisible + visibleCount + overscan);
  const topSpacerHeight = startIndex * itemHeight;
  const bottomSpacerHeight = Math.max(0, (totalCount - endIndex) * itemHeight);

  return {
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    totalHeight,
  };
}

export interface UseVirtualListOptions {
  readonly totalCount: number;
  readonly itemHeight: number;
  readonly overscan?: number;
  readonly defaultViewportHeight?: number;
}

export interface UseVirtualListResult<TElement extends HTMLElement> {
  readonly containerRef: RefObject<TElement | null>;
  readonly window: VirtualWindow;
  readonly onScroll: () => void;
  readonly scrollToIndex: (index: number) => void;
}

export function useVirtualList<TElement extends HTMLElement = HTMLDivElement>({
  totalCount,
  itemHeight,
  overscan = 8,
  defaultViewportHeight = 520,
}: UseVirtualListOptions): UseVirtualListResult<TElement> {
  const containerRef = useRef<TElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(defaultViewportHeight);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const measure = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
      }
    };
    measure();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => measure());
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, []);

  // Clamp scroll offset if result count shrinks drastically
  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const maxScroll = Math.max(0, totalCount * itemHeight - viewportHeight);
    if (el.scrollTop > maxScroll) {
      el.scrollTop = maxScroll;
      setScrollTop(maxScroll);
    }
  }, [totalCount, itemHeight, viewportHeight]);

  const onScroll = useCallback(() => {
    const el = containerRef.current;
    if (el) {
      setScrollTop(el.scrollTop);
    }
  }, []);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = containerRef.current;
      if (!el || index < 0 || index >= totalCount) {
        return;
      }
      const itemTop = index * itemHeight;
      const itemBottom = itemTop + itemHeight;
      if (itemTop < el.scrollTop) {
        el.scrollTop = itemTop;
        setScrollTop(itemTop);
      } else if (itemBottom > el.scrollTop + el.clientHeight) {
        const nextTop = Math.max(0, itemBottom - el.clientHeight);
        el.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    },
    [itemHeight, totalCount],
  );

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow({
        totalCount,
        itemHeight,
        scrollTop,
        viewportHeight,
        overscan,
      }),
    [totalCount, itemHeight, scrollTop, viewportHeight, overscan],
  );

  return {
    containerRef,
    window: virtualWindow,
    onScroll,
    scrollToIndex,
  };
}
