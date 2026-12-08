import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";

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

// Track active modal stack so only the topmost open modal intercepts Tab and Escape.
interface ActiveModalEntry {
  readonly token: symbol;
  readonly tryDismissOnEscape: () => boolean;
}
const activeModalStack: ActiveModalEntry[] = [];

/**
 * Attempts to dismiss the topmost open modal (e.g. when `Escape` is forwarded from inside an opaque iframe).
 */
export function dismissTopmostModalOnEscape(): boolean {
  const top = activeModalStack[activeModalStack.length - 1];
  if (!top) {
    return false;
  }
  return top.tryDismissOnEscape();
}

export interface UseModalFocusTrapOptions {
  readonly open: boolean;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly onClose?: () => void;
  readonly closeOnEscape?: boolean;
  /** Set `true` on outer dialogs that should yield Escape to nested `[role="alertdialog"]`. */
  readonly yieldToAlertDialog?: boolean;
  readonly restoreFocus?: boolean;
}

/**
 * WCAG 2.1 AA modal focus trap & focus restoration hook.
 * Saves the previously focused element on open, traps `Tab` / `Shift+Tab` inside `containerRef`,
 * dismisses the topmost modal on `Escape`, and restores focus cleanly when closed.
 */
export function useModalFocusTrap({
  open,
  containerRef,
  initialFocusRef,
  onClose,
  closeOnEscape = true,
  yieldToAlertDialog = true,
  restoreFocus = true,
}: UseModalFocusTrapOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      return;
    }

    const token = Symbol("modal-focus-trap");
    const tryDismissOnEscape = (): boolean => {
      if (!closeOnEscape || !onCloseRef.current) {
        return false;
      }
      const container = containerRef.current;
      if (yieldToAlertDialog && container) {
        const alertDialog = document.querySelector('[role="alertdialog"]');
        if (alertDialog && !alertDialog.contains(container)) {
          return false;
        }
      }
      onCloseRef.current();
      return true;
    };

    activeModalStack.push({ token, tryDismissOnEscape });

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitialTarget = () => {
      const container = containerRef.current;
      if (!container) {
        return;
      }
      if (initialFocusRef?.current && container.contains(initialFocusRef.current)) {
        initialFocusRef.current.focus();
        return;
      }
      // If something inside the modal already received focus (e.g. autoFocus input), keep it
      if (document.activeElement && container.contains(document.activeElement)) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables[0]) {
        focusables[0].focus();
      } else {
        if (!container.hasAttribute("tabindex")) {
          container.setAttribute("tabindex", "-1");
        }
        container.focus();
      }
    };

    // Move focus immediately so host keyboard events (e.g. Escape right after opening from iframe)
    // land inside the dialog right away, with rAF reinforcement for async-mounted children.
    focusInitialTarget();
    const focusTimer = window.requestAnimationFrame(focusInitialTarget);

    const handleKeyDown = (event: KeyboardEvent) => {
      // Only the topmost active modal handles Tab trapping and Escape
      if (activeModalStack[activeModalStack.length - 1]?.token !== token) {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }

      if (event.key === "Escape" && closeOnEscape) {
        if (tryDismissOnEscape()) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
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
      const idx = activeModalStack.findIndex((entry) => entry.token === token);
      if (idx !== -1) {
        activeModalStack.splice(idx, 1);
      }
      if (restoreFocus && previouslyFocused?.isConnected) {
        window.requestAnimationFrame(() => {
          if (activeModalStack.length === 0 && previouslyFocused.isConnected) {
            previouslyFocused.focus();
          }
        });
      }
    };
  }, [open, containerRef, initialFocusRef, closeOnEscape, yieldToAlertDialog, restoreFocus]);
}

// Which iframe (if any) holds focus. Shared by every `useFrameFocused` caller.
let focusedFrame: HTMLIFrameElement | null = null;
const frameFocusListeners = new Set<() => void>();
let frameFocusPoll: number | undefined;

function syncFocusedFrame(): void {
  const active = document.activeElement;
  const next = active instanceof HTMLIFrameElement ? active : null;
  if (next !== focusedFrame) {
    focusedFrame = next;
    for (const listener of frameFocusListeners) {
      listener();
    }
  }
}

function handleHostBlur(): void {
  syncFocusedFrame();
  // Moving focus from one iframe to another fires no event in the host document, so poll
  // `activeElement` until the host window has focus again.
  frameFocusPoll ??= window.setInterval(syncFocusedFrame, 100);
}

function handleHostFocus(): void {
  if (frameFocusPoll !== undefined) {
    window.clearInterval(frameFocusPoll);
    frameFocusPoll = undefined;
  }
  syncFocusedFrame();
}

function subscribeFrameFocus(listener: () => void): () => void {
  if (frameFocusListeners.size === 0) {
    window.addEventListener("blur", handleHostBlur);
    window.addEventListener("focus", handleHostFocus);
    document.addEventListener("focusin", syncFocusedFrame);
    syncFocusedFrame();
  }
  frameFocusListeners.add(listener);
  return () => {
    frameFocusListeners.delete(listener);
    if (frameFocusListeners.size === 0) {
      window.removeEventListener("blur", handleHostBlur);
      window.removeEventListener("focus", handleHostFocus);
      document.removeEventListener("focusin", syncFocusedFrame);
      handleHostFocus();
    }
  };
}

/**
 * Reports whether keyboard focus is inside the given iframe's document.
 *
 * Chromium never matches `:focus` or `:focus-within` in the host document while focus is inside
 * an opaque (sandboxed) iframe, so CSS alone cannot draw a focus indicator for it (WCAG 2.4.7).
 */
export function useFrameFocused(frameRef: RefObject<HTMLIFrameElement | null>): boolean {
  const frame = useSyncExternalStore(
    subscribeFrameFocus,
    () => focusedFrame,
    () => null,
  );
  return frame !== null && frame === frameRef.current;
}
