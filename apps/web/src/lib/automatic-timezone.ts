import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import type { AutomaticTimezonePreview } from "@openstudy/ui";
import { useCallback, useEffect, useRef, useState } from "react";

export const AUTOMATIC_TIMEZONE_NOTICE_MS = 8_000;

export type AutomaticTimezoneTrigger = "open" | "return" | "session-end";

export interface AutomaticTimezoneCheckContext {
  readonly trigger: AutomaticTimezoneTrigger;
  /**
   * True when a study session started, syncing became disabled, or the runner was disposed while
   * an async step was in flight. Calling this records the check as deferred so it runs once study
   * ends and syncing is enabled again.
   */
  readonly shouldDefer: () => boolean;
  /**
   * Non-mutating check for whether the runner is still active and outside a study session, used
   * to guard post-commit UI side effects such as `router.invalidate()`.
   */
  readonly isEligible: () => boolean;
}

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

export interface AutomaticTimezoneRunner {
  syncState(next: { readonly enabled: boolean; readonly inStudySession: boolean }): void;
  trigger(trigger: AutomaticTimezoneTrigger): void;
  isInitialized(): boolean;
  dispose(): void;
}

/**
 * Pure lifecycle state machine behind `useAutomaticTimezoneSync`: coordinates open, return, and
 * post-session deferral without dropping triggers arriving mid-flight or applying mid-session.
 */
export function createAutomaticTimezoneRunner({
  onCheck,
  onNotice,
  isVisible = () => typeof document === "undefined" || document.visibilityState === "visible",
}: {
  readonly onCheck: (context: AutomaticTimezoneCheckContext) => Promise<string | null>;
  readonly onNotice: (timezone: string) => void;
  readonly isVisible?: () => boolean;
}): AutomaticTimezoneRunner {
  let enabled = false;
  let inStudySession = false;
  let disposed = false;
  let initialized = false;
  let deferred = false;
  let deferredTrigger: AutomaticTimezoneTrigger = "return";
  let inFlight = false;

  const isEligible = (): boolean => !disposed && enabled && !inStudySession;

  const markDeferred = (trigger: AutomaticTimezoneTrigger) => {
    deferred = true;
    deferredTrigger = trigger;
  };

  const run = (trigger: AutomaticTimezoneTrigger) => {
    if (disposed) return;
    if (!enabled) {
      if (trigger === "session-end") markDeferred("session-end");
      return;
    }
    if (!isVisible()) {
      markDeferred(trigger);
      return;
    }
    if (inStudySession) {
      markDeferred(trigger === "open" ? "session-end" : trigger);
      return;
    }
    if (inFlight) {
      markDeferred(trigger);
      return;
    }
    inFlight = true;
    initialized = true;
    deferred = false;

    const shouldDefer = (): boolean => {
      if (disposed) return true;
      if (inStudySession || !enabled) {
        markDeferred(inStudySession ? "session-end" : trigger);
        return true;
      }
      return false;
    };

    void Promise.resolve()
      .then(() => onCheck({ trigger, shouldDefer, isEligible }))
      .then((updatedTimezone) => {
        if (updatedTimezone && isEligible()) {
          onNotice(updatedTimezone);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (deferred && isEligible() && isVisible()) {
          run(deferredTrigger);
        }
      });
  };

  return {
    syncState(next) {
      if (disposed) return;
      const wasStudying = inStudySession;
      enabled = next.enabled;
      inStudySession = next.inStudySession;
      if (wasStudying && !inStudySession) {
        markDeferred("session-end");
      }
      if (!enabled) return;
      if (!inStudySession && deferred) {
        run(deferredTrigger);
      } else if (!initialized) {
        run("open");
      }
    },
    trigger(kind) {
      run(kind);
    },
    isInitialized() {
      return initialized;
    },
    dispose() {
      disposed = true;
      enabled = false;
      deferred = false;
    },
  };
}

export interface UseAutomaticTimezoneSyncOptions {
  /** True once Collection state is loaded and writable for the active User. */
  readonly enabled: boolean;
  /** True while an active study session is underway; defers updates until it ends. */
  readonly inStudySession: boolean;
  /**
   * Runs when the app opens, returns from background, or finishes a study session.
   * Returns the newly applied IANA time zone when it updated, or null when unchanged.
   */
  readonly onCheck: (context: AutomaticTimezoneCheckContext) => Promise<string | null>;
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
  const onCheckRef = useRef(onCheck);
  const wasHiddenRef = useRef(false);
  const wasBlurredRef = useRef(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const runnerRef = useRef<AutomaticTimezoneRunner | null>(null);

  useEffect(() => {
    const runner = createAutomaticTimezoneRunner({
      onCheck: (context) => onCheckRef.current(context),
      onNotice: showNotice,
    });
    runnerRef.current = runner;
    return () => {
      runner.dispose();
      if (runnerRef.current === runner) {
        runnerRef.current = null;
      }
      clearNoticeTimer();
    };
  }, [clearNoticeTimer, showNotice]);

  useEffect(() => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      wasHiddenRef.current = true;
    }
    runnerRef.current?.syncState({ enabled, inStudySession });
  }, [enabled, inStudySession]);

  // Return-to-app lifecycle listeners (visibilitychange, bfcache pageshow, real window blur->focus).
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        return;
      }
      const runner = runnerRef.current;
      if (runner && (wasHiddenRef.current || !runner.isInitialized())) {
        wasHiddenRef.current = false;
        wasBlurredRef.current = false;
        runner.trigger("return");
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && document.visibilityState === "visible") {
        wasHiddenRef.current = false;
        wasBlurredRef.current = false;
        runnerRef.current?.trigger("return");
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
        runnerRef.current?.trigger("return");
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
  }, []);

  return { notice, dismissNotice };
}
