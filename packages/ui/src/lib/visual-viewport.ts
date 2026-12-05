export const KEYBOARD_OPEN_THRESHOLD_PX = 80;

export interface VisualViewportMetrics {
  readonly viewportHeight: number;
  readonly offsetTop: number;
  readonly keyboardInsetPx: number;
  readonly keyboardOpen: boolean;
}

export interface VisualViewportLike {
  readonly height: number;
  readonly offsetTop: number;
  addEventListener(type: "resize" | "scroll", listener: () => void): void;
  removeEventListener(type: "resize" | "scroll", listener: () => void): void;
}

export interface VisualViewportWindowLike {
  readonly innerHeight: number;
  readonly visualViewport?: VisualViewportLike | null;
  addEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "resize", listener: () => void): void;
}

export function computeVisualViewportMetrics(input: {
  readonly layoutHeight: number;
  readonly viewportHeight: number;
  readonly offsetTop: number;
}): VisualViewportMetrics {
  const layoutHeight =
    Number.isFinite(input.layoutHeight) && input.layoutHeight > 0 ? input.layoutHeight : 0;
  const viewportHeight =
    Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
      ? Math.round(input.viewportHeight)
      : Math.round(layoutHeight);
  const offsetTop =
    Number.isFinite(input.offsetTop) && input.offsetTop > 0 ? Math.round(input.offsetTop) : 0;

  const rawInset = layoutHeight > 0 ? layoutHeight - (viewportHeight + offsetTop) : 0;
  const keyboardInsetPx = Math.max(0, Math.round(rawInset));
  const keyboardOpen = keyboardInsetPx >= KEYBOARD_OPEN_THRESHOLD_PX;

  return {
    viewportHeight,
    offsetTop,
    keyboardInsetPx,
    keyboardOpen,
  };
}

export function readVisualViewportMetrics(
  win?: VisualViewportWindowLike | null,
): VisualViewportMetrics | null {
  const target =
    win !== undefined
      ? win
      : typeof window !== "undefined"
        ? (window as unknown as VisualViewportWindowLike)
        : null;
  if (!target) {
    return null;
  }

  const vv = target.visualViewport ?? null;
  return computeVisualViewportMetrics({
    layoutHeight: target.innerHeight,
    viewportHeight: vv ? vv.height : target.innerHeight,
    offsetTop: vv ? vv.offsetTop : 0,
  });
}

export function subscribeVisualViewportMetrics(
  onChange: (metrics: VisualViewportMetrics) => void,
  win?: VisualViewportWindowLike | null,
): () => void {
  const target =
    win !== undefined
      ? win
      : typeof window !== "undefined"
        ? (window as unknown as VisualViewportWindowLike)
        : null;
  if (!target) {
    return () => {};
  }

  const emit = () => {
    const metrics = readVisualViewportMetrics(target);
    if (metrics) {
      onChange(metrics);
    }
  };

  emit();

  const vv = target.visualViewport ?? null;
  target.addEventListener("resize", emit);
  if (vv) {
    vv.addEventListener("resize", emit);
    vv.addEventListener("scroll", emit);
  }

  return () => {
    target.removeEventListener("resize", emit);
    if (vv) {
      vv.removeEventListener("resize", emit);
      vv.removeEventListener("scroll", emit);
    }
  };
}
