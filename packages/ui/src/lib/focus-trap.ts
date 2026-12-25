import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/**
 * Runs synchronously before paint in browser environments and falls back to `useEffect` during SSR
 * so React never emits `useLayoutEffect` server warnings.
 */
export const useIsomorphicLayoutEffect =
  typeof document !== "undefined" ? useLayoutEffect : useEffect;

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
  '[contenteditable="true"]:not([tabindex="-1"])',
].join(", ");

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (el.hidden) {
      return false;
    }
    const style = typeof window !== "undefined" ? window.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
    return true;
  });
}

export interface ModalFocusTarget {
  readonly isConnected: boolean;
  focus(): void;
}

export interface ModalFocusStackEntry {
  readonly token: symbol;
  readonly tryDismissOnEscape: () => boolean;
  readonly restoreFocus?: boolean;
  readonly previouslyFocused?: ModalFocusTarget | null;
  readonly fallbackFocus?: () => void;
}

export interface ModalFocusStackOptions {
  readonly scheduleFrame?: (callback: () => void) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly scheduleMicrotask?: (callback: () => void) => void;
}

export interface ModalFocusStack {
  push(entry: ModalFocusStackEntry): void;
  remove(token: symbol): boolean;
  isTopmost(token: symbol): boolean;
  hasOpenModal(): boolean;
  dismissTopmostOnEscape(): boolean;
  subscribeEmpty(listener: () => void): () => void;
}

function defaultScheduleFrame(callback: () => void): number {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    return window.requestAnimationFrame(callback);
  }
  return 0;
}

function defaultCancelFrame(id: number): void {
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(id);
  }
}

function defaultScheduleMicrotask(callback: () => void): void {
  queueMicrotask(callback);
}

function focusContainer(container: HTMLElement): void {
  if (!container.hasAttribute("tabindex")) {
    container.setAttribute("tabindex", "-1");
  }
  container.focus();
}

function focusLatestConnectedTarget(candidates: readonly ModalFocusTarget[]): boolean {
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const target = candidates[i];
    if (target?.isConnected) {
      target.focus();
      return true;
    }
  }
  return false;
}

/**
 * Tracks active modal dialogs, orders Escape/Tab dispatch to the topmost modal, and coordinates
 * nested microtask focus restoration and empty-stack single-frame restoration.
 */
export function createModalFocusStack(options?: ModalFocusStackOptions): ModalFocusStack {
  const scheduleFrame = options?.scheduleFrame ?? defaultScheduleFrame;
  const cancelFrame = options?.cancelFrame ?? defaultCancelFrame;
  const scheduleMicrotask = options?.scheduleMicrotask ?? defaultScheduleMicrotask;

  const entries: ModalFocusStackEntry[] = [];
  const emptyListeners = new Set<() => void>();
  const pendingRestoreTargets: ModalFocusTarget[] = [];
  let emptyFrameId: number | null = null;
  let emptyFrameSeq = 0;
  let nestedFlushScheduled = false;
  let shouldRestoreWhileOpen = false;

  const cancelPendingEmptyFrame = () => {
    if (emptyFrameId !== null) {
      cancelFrame(emptyFrameId);
      emptyFrameId = null;
    }
    emptyFrameSeq += 1;
  };

  const scheduleNestedFlush = () => {
    if (nestedFlushScheduled) {
      return;
    }
    nestedFlushScheduled = true;
    scheduleMicrotask(() => {
      nestedFlushScheduled = false;
      if (entries.length === 0) {
        return;
      }
      const shouldRestore = shouldRestoreWhileOpen;
      shouldRestoreWhileOpen = false;
      const candidates = pendingRestoreTargets.splice(0, pendingRestoreTargets.length);
      if (!shouldRestore) {
        return;
      }
      if (!focusLatestConnectedTarget(candidates)) {
        entries[entries.length - 1]?.fallbackFocus?.();
      }
    });
  };

  const scheduleEmptyFrame = () => {
    cancelPendingEmptyFrame();
    const seq = emptyFrameSeq;
    emptyFrameId = scheduleFrame(() => {
      if (seq !== emptyFrameSeq) {
        return;
      }
      emptyFrameId = null;
      if (entries.length > 0) {
        pendingRestoreTargets.length = 0;
        return;
      }
      const candidates = pendingRestoreTargets.splice(0, pendingRestoreTargets.length);
      focusLatestConnectedTarget(candidates);
      if (entries.length > 0) {
        return;
      }
      const snapshot = Array.from(emptyListeners);
      for (const listener of snapshot) {
        if (entries.length > 0) {
          break;
        }
        if (emptyListeners.has(listener)) {
          listener();
        }
      }
    });
  };

  return {
    push(entry) {
      cancelPendingEmptyFrame();
      pendingRestoreTargets.length = 0;
      shouldRestoreWhileOpen = false;
      entries.push(entry);
    },
    remove(token) {
      const idx = entries.findIndex((entry) => entry.token === token);
      if (idx === -1) {
        return false;
      }
      const wasTopmost = idx === entries.length - 1;
      const [removed] = entries.splice(idx, 1);
      if (removed && removed.restoreFocus !== false && removed.previouslyFocused) {
        pendingRestoreTargets.push(removed.previouslyFocused);
      }
      if (entries.length === 0) {
        shouldRestoreWhileOpen = false;
        scheduleEmptyFrame();
      } else {
        if (wasTopmost && removed?.restoreFocus !== false) {
          shouldRestoreWhileOpen = true;
        }
        if (shouldRestoreWhileOpen || pendingRestoreTargets.length > 0) {
          scheduleNestedFlush();
        }
      }
      return true;
    },
    isTopmost(token) {
      return entries[entries.length - 1]?.token === token;
    },
    hasOpenModal() {
      return entries.length > 0;
    },
    dismissTopmostOnEscape() {
      const top = entries[entries.length - 1];
      if (!top) {
        return false;
      }
      return top.tryDismissOnEscape();
    },
    subscribeEmpty(listener) {
      emptyListeners.add(listener);
      return () => {
        emptyListeners.delete(listener);
      };
    },
  };
}

const activeModalStack = createModalFocusStack();

/**
 * Reports whether any modal registered with `useModalFocusTrap` is currently open.
 */
export function hasOpenModal(): boolean {
  return activeModalStack.hasOpenModal();
}

/**
 * Subscribes to modal-stack-empty transitions, invoked synchronously in the same animation frame
 * right after `useModalFocusTrap` restores focus to the closed modal's connected trigger.
 */
export function subscribeModalStackEmpty(listener: () => void): () => void {
  return activeModalStack.subscribeEmpty(listener);
}

/**
 * Attempts to dismiss the topmost open modal (e.g. when `Escape` is forwarded from inside an opaque iframe).
 */
export function dismissTopmostModalOnEscape(): boolean {
  return activeModalStack.dismissTopmostOnEscape();
}

export interface UseModalFocusTrapOptions {
  readonly open: boolean;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly onClose?: () => void;
  readonly dismissible?: boolean;
  readonly closeOnEscape?: boolean;
  readonly restoreFocus?: boolean;
}

/**
 * WCAG 2.1 AA modal focus trap & focus restoration hook.
 * Saves the previously focused element on open, traps `Tab` / `Shift+Tab` inside `containerRef`,
 * absorbs and optionally dismisses the topmost modal on `Escape`, and restores focus cleanly when closed.
 */
export function useModalFocusTrap({
  open,
  containerRef,
  initialFocusRef,
  returnFocusRef,
  onClose,
  dismissible = true,
  closeOnEscape = true,
  restoreFocus = true,
}: UseModalFocusTrapOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  const closeOnEscapeRef = useRef(closeOnEscape);
  closeOnEscapeRef.current = closeOnEscape;

  const returnFocusRefRef = useRef(returnFocusRef);
  returnFocusRefRef.current = returnFocusRef;

  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!open || typeof document === "undefined") {
      previouslyFocusedRef.current = null;
      return;
    }

    const token = Symbol("modal-focus-trap");
    const tryDismissOnEscape = (): boolean => {
      if (!dismissibleRef.current || !closeOnEscapeRef.current || !onCloseRef.current) {
        return false;
      }
      onCloseRef.current();
      return true;
    };

    const containerOnOpen = containerRef.current;
    const rawTarget =
      returnFocusRefRef.current?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (
      rawTarget &&
      rawTarget !== document.body &&
      rawTarget !== document.documentElement &&
      !containerOnOpen?.contains(rawTarget)
    ) {
      previouslyFocusedRef.current = rawTarget;
    }

    activeModalStack.push({
      token,
      tryDismissOnEscape,
      restoreFocus,
      previouslyFocused: previouslyFocusedRef.current,
      fallbackFocus: () => {
        const container = containerRef.current;
        if (container?.isConnected) {
          focusContainer(container);
        }
      },
    });

    const focusInitialTarget = () => {
      // Only the topmost active modal may claim initial focus on the deferred rAF pass.
      if (!activeModalStack.isTopmost(token)) {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      if (initialFocusRef?.current && container.contains(initialFocusRef.current)) {
        initialFocusRef.current.focus();
        return;
      }
      // If a control inside the modal already received focus (e.g. autoFocus input), keep it.
      // Do not skip when focus is on the container fallback itself so async-mounted controls
      // still take focus on the rAF pass.
      if (
        document.activeElement &&
        document.activeElement !== container &&
        container.contains(document.activeElement)
      ) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables[0]) {
        focusables[0].focus();
      } else {
        focusContainer(container);
      }
    };

    // Move focus immediately so host keyboard events (e.g. Escape right after opening from iframe)
    // land inside the dialog right away, with rAF reinforcement for async-mounted children.
    focusInitialTarget();
    const focusTimer = window.requestAnimationFrame(focusInitialTarget);

    const handleKeyDown = (event: KeyboardEvent) => {
      // Only the topmost active modal handles Tab trapping and Escape
      if (!activeModalStack.isTopmost(token)) {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }

      if (event.key === "Escape") {
        tryDismissOnEscape();
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        focusContainer(container);
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = document.activeElement as HTMLElement | null;

      if (!active || !container.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey) {
        if (active === first || active === container) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener("keydown", handleKeyDown, true);
      activeModalStack.remove(token);
    };
  }, [open, containerRef, initialFocusRef, restoreFocus]);
}
