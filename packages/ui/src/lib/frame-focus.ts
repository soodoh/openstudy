import { type RefObject, useSyncExternalStore } from "react";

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

function handleHostFocusOut(): void {
  // When an iframe blurs to <body>, Chromium fires window `focus` while `document.activeElement`
  // is still the iframe; re-sync on a microtask once `focusout` has cleared it.
  queueMicrotask(syncFocusedFrame);
}

function subscribeFrameFocus(listener: () => void): () => void {
  if (frameFocusListeners.size === 0) {
    window.addEventListener("blur", handleHostBlur);
    window.addEventListener("focus", handleHostFocus);
    document.addEventListener("focusin", syncFocusedFrame);
    document.addEventListener("focusout", handleHostFocusOut);
    syncFocusedFrame();
  }
  frameFocusListeners.add(listener);
  return () => {
    frameFocusListeners.delete(listener);
    if (frameFocusListeners.size === 0) {
      window.removeEventListener("blur", handleHostBlur);
      window.removeEventListener("focus", handleHostFocus);
      document.removeEventListener("focusin", syncFocusedFrame);
      document.removeEventListener("focusout", handleHostFocusOut);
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
