import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import type { AutomaticTimezonePreview } from "@openstudy/ui";
import { useCallback, useEffect, useRef, useState } from "react";

export const AUTOMATIC_TIMEZONE_NOTICE_MS = 8_000;

export type AutomaticTimezoneTrigger = "open" | "return" | "session-end";

/**
 * Resolves the zone Automatic mode will use for Settings without moving the Study Day backwards.
 */
export function resolveAutomaticTimezonePreview({
  currentTimezone,
  detectedTimezone,
  dayRolloverHour,
  now = Date.now(),
}: {
  readonly currentTimezone: string;
  readonly detectedTimezone: string | null;
  readonly dayRolloverHour: number;
  readonly now?: number;
}): AutomaticTimezonePreview {
  const decision = decideAutomaticTimezoneChange(
    now,
    { timezone: currentTimezone, dayRolloverHour },
    detectedTimezone,
  );
  switch (decision.status) {
    case "apply":
      return { timezone: decision.timezone };
    case "wait":
      return { timezone: currentTimezone, waitingFor: decision.timezone };
    case "unchanged":
    case "invalid":
      return { timezone: currentTimezone };
    default: {
      const exhaustive: never = decision;
      throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
    }
  }
}

export interface UseAutomaticTimezoneSyncOptions {
  /** True once Collection state is loaded and writable. */
  readonly enabled: boolean;
  /** True while an active study session is underway; defers updates until it ends. */
  readonly inStudySession: boolean;
  /**
   * Runs when the app opens, returns from background, or finishes a study session.
   * Returns the newly applied IANA time zone when it updated, or null when unchanged.
   */
  readonly onCheck: (trigger: AutomaticTimezoneTrigger) => Promise<string | null>;
}

export interface AutomaticTimezoneNoticeState {
  readonly notice: string | null;
  readonly dismissNotice: () => void;
}

/**
 * Drives Automatic time zone checks strictly on app open, return to foreground, or study session
 * end (ADR-0015). Never polls and never reacts to Collection pulls or overview updates, so an
 * untouched background tab on another device cannot switch the zone back.
 */
export function useAutomaticTimezoneSync({
  enabled,
  inStudySession,
  onCheck,
}: UseAutomaticTimezoneSyncOptions): AutomaticTimezoneNoticeState {
  const [notice, setNotice] = useState<string | null>(null);
  const enabledRef = useRef(enabled);
  const inStudySessionRef = useRef(inStudySession);
  const onCheckRef = useRef(onCheck);
  const initializedRef = useRef(false);
  const wasHiddenRef = useRef(false);
  const wasBlurredRef = useRef(false);
  const deferredRef = useRef(false);
  const inFlightRef = useRef(false);
  const prevInStudySessionRef = useRef(inStudySession);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  enabledRef.current = enabled;
  inStudySessionRef.current = inStudySession;
  onCheckRef.current = onCheck;

  const clearNoticeTimer = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  const dismissNotice = useCallback(() => {
    clearNoticeTimer();
    setNotice(null);
  }, [clearNoticeTimer]);

  const showNotice = useCallback(
    (timezone: string) => {
      clearNoticeTimer();
      setNotice(`Time zone updated to ${timezone}.`);
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        setNotice(null);
      }, AUTOMATIC_TIMEZONE_NOTICE_MS);
    },
    [clearNoticeTimer],
  );

  const runCheck = useCallback(
    (trigger: AutomaticTimezoneTrigger) => {
      if (!enabledRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        wasHiddenRef.current = true;
        return;
      }
      if (inStudySessionRef.current) {
        deferredRef.current = true;
        return;
      }
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      initializedRef.current = true;
      deferredRef.current = false;
      void onCheckRef
        .current(trigger)
        .then((updatedTimezone) => {
          if (updatedTimezone) {
            showNotice(updatedTimezone);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlightRef.current = false;
        });
    },
    [showNotice],
  );

  // Initial open check once enabled (waits for visibility if opened in a background tab).
  useEffect(() => {
    if (!enabled || initializedRef.current) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      wasHiddenRef.current = true;
      return;
    }
    runCheck("open");
  }, [enabled, runCheck]);

  // Apply deferred or mid-session zone changes once a study session ends (and once enabled).
  useEffect(() => {
    const wasStudying = prevInStudySessionRef.current;
    prevInStudySessionRef.current = inStudySession;
    if (wasStudying && !inStudySession) {
      deferredRef.current = true;
    }
    if (enabled && !inStudySession && deferredRef.current) {
      runCheck("session-end");
    }
  }, [enabled, inStudySession, runCheck]);

  // Return-to-app lifecycle listeners (visibilitychange, bfcache pageshow, real window blur->focus).
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        return;
      }
      if (wasHiddenRef.current || !initializedRef.current) {
        wasHiddenRef.current = false;
        wasBlurredRef.current = false;
        runCheck("return");
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && document.visibilityState === "visible") {
        wasHiddenRef.current = false;
        wasBlurredRef.current = false;
        runCheck("return");
      }
    };

    const handleBlur = () => {
      // Moving focus into the CardStage iframe does not leave the app.
      if (document.activeElement?.tagName !== "IFRAME") {
        wasBlurredRef.current = true;
      }
    };

    const handleFocus = () => {
      if (wasBlurredRef.current && document.visibilityState === "visible") {
        wasBlurredRef.current = false;
        runCheck("return");
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
    };
  }, [runCheck]);

  useEffect(() => clearNoticeTimer, [clearNoticeTimer]);

  return { notice, dismissNotice };
}
