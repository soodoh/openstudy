import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import { detectBrowserTimezone } from "@openstudy/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CollectionOverviewData } from "../server/runtime-registry";
import { createOperationId as defaultCreateOperationId } from "./operation-id";

export const AUTOMATIC_TIMEZONE_NOTICE_MS = 8_000;

export type AutomaticTimezoneTrigger = "open" | "return" | "session-end";

export type AutomaticTimezoneFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface AutomaticTimezoneRunner {
  syncState(next: { readonly enabled: boolean; readonly inStudySession: boolean }): void;
  trigger(trigger: AutomaticTimezoneTrigger): void;
  isInitialized(): boolean;
  dispose(): void;
}

export interface AutomaticTimezoneNoticeState {
  readonly notice: string | null;
  readonly dismissNotice: () => void;
}

export interface AutomaticTimezoneRunnerOptions {
  /** Atomic check (no async pre-commit phase); returns applied IANA zone or null. */
  readonly onCheck: () => Promise<string | null>;
  readonly onNotice: (timezone: string) => void;
  readonly isVisible?: () => boolean;
}

export interface OnlineAutomaticTimezoneRunnerOptions {
  readonly userId: string;
  readonly getOverview: () => CollectionOverviewData | null;
  readonly getReplicaRevision?: () => number | null | undefined;
  readonly ownsLiveSession: () => boolean;
  readonly refreshOverview: () => Promise<CollectionOverviewData | null>;
  readonly commitOverview: (overview: CollectionOverviewData) => void;
  // biome-ignore lint/suspicious/noConfusingVoidType: Allows both sync void callbacks and async invalidators resolving to any value.
  readonly invalidateRoutes: () => Promise<unknown> | void;
  readonly onNotice: (timezone: string) => void;
  readonly detectTimezone?: () => string | null;
  readonly fetch?: AutomaticTimezoneFetch;
  readonly now?: () => number;
  readonly createOperationId?: () => string | undefined;
  readonly isVisible?: () => boolean;
}

export interface UseAutomaticTimezoneSyncOptions {
  /** True once Collection state is loaded and writable for the active User. */
  readonly enabled: boolean;
  /** True while an active study session is underway; defers updates until it ends. */
  readonly inStudySession: boolean;
  /**
   * Atomic check run on app open, return to foreground, or study session end.
   * Returns the newly applied IANA time zone when it updated, or null when unchanged.
   */
  readonly onCheck: () => Promise<string | null>;
}

export interface UseOnlineAutomaticTimezoneSyncOptions {
  readonly enabled: boolean;
  readonly inStudySession: boolean;
  readonly userId: string;
  readonly overview: CollectionOverviewData | null;
  readonly replicaRevision?: number | null;
  readonly ownsLiveSession: () => boolean;
  readonly refreshOverview: () => Promise<CollectionOverviewData | null>;
  readonly commitOverview: (overview: CollectionOverviewData) => void;
  // biome-ignore lint/suspicious/noConfusingVoidType: Allows both sync void callbacks and async invalidators resolving to any value.
  readonly invalidateRoutes: () => Promise<unknown> | void;
}

interface LifecycleCheckContext {
  readonly trigger: AutomaticTimezoneTrigger;
  readonly shouldDefer: () => boolean;
  readonly isEligible: () => boolean;
  readonly isDisposed: () => boolean;
}

const defaultIsVisible = () =>
  typeof document === "undefined" || document.visibilityState === "visible";

const defaultFetch: AutomaticTimezoneFetch = (input, init) => globalThis.fetch(input, init);

/**
 * Pure lifecycle state machine shared by atomic (offline) and two-phase (online) automatic time
 * zone runners: coordinates open, return, and post-session deferral without dropping triggers
 * arriving mid-flight or applying mid-session.
 */
function createLifecycleRunner({
  onCheck,
  onNotice,
  isVisible = defaultIsVisible,
}: {
  readonly onCheck: (context: LifecycleCheckContext) => Promise<string | null>;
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

  const isDisposed = (): boolean => disposed;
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
      .then(() => {
        if (shouldDefer()) return null;
        return onCheck({ trigger, shouldDefer, isEligible, isDisposed });
      })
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

/**
 * Coordinates atomic automatic time zone checks (such as offline Pending Change planning) on open,
 * return, and post-session transitions without exposing lifecycle predicates to callers.
 */
export function createAutomaticTimezoneRunner({
  onCheck,
  onNotice,
  isVisible,
}: AutomaticTimezoneRunnerOptions): AutomaticTimezoneRunner {
  return createLifecycleRunner({
    onCheck: () => onCheck(),
    onNotice,
    isVisible,
  });
}

/**
 * Coordinates the full online automatic time zone flow (ADR-0015): session ownership checks,
 * replica-ahead overview refresh with fallback, monotonic Study Day evaluation, preferences PATCH,
 * overview commit, and post-commit route invalidation & notice suppression during study.
 */
export function createOnlineAutomaticTimezoneRunner({
  userId,
  getOverview,
  getReplicaRevision,
  ownsLiveSession,
  refreshOverview,
  commitOverview,
  invalidateRoutes,
  onNotice,
  detectTimezone = detectBrowserTimezone,
  fetch: fetchImpl = defaultFetch,
  now = Date.now,
  createOperationId = defaultCreateOperationId,
  isVisible,
}: OnlineAutomaticTimezoneRunnerOptions): AutomaticTimezoneRunner {
  return createLifecycleRunner({
    isVisible,
    onNotice,
    onCheck: async ({ trigger, shouldDefer, isEligible, isDisposed }) => {
      if (!ownsLiveSession()) return null;
      const detected = detectTimezone();
      if (!detected) return null;

      const initialOverview = getOverview();
      const replicaAhead =
        (getReplicaRevision?.() ?? -1) > (initialOverview?.collection.revision ?? -1);
      const currentOverview =
        trigger === "open" && !replicaAhead
          ? initialOverview
          : ((await refreshOverview().catch(() => null)) ?? getOverview());

      if (!ownsLiveSession() || shouldDefer()) return null;
      if (
        !currentOverview ||
        currentOverview.collection.userId !== userId ||
        currentOverview.timezoneAwaitingChoice ||
        !currentOverview.collection.timezoneAutomatic
      ) {
        return null;
      }

      const decision = decideAutomaticTimezoneChange(now(), currentOverview.collection, detected);
      if (decision.status !== "apply") return null;

      const response = await fetchImpl("/api/collection/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          timezone: decision.timezone,
          automaticUpdate: true,
          operationId: createOperationId(),
        }),
      });
      if (!response.ok || isDisposed() || !ownsLiveSession()) return null;

      const body = (await response.json().catch(() => null)) as {
        collection?: { readonly userId?: string; readonly timezone?: string };
        overview?: CollectionOverviewData;
      } | null;
      if (isDisposed() || !ownsLiveSession()) return null;
      if (
        (body?.overview && body.overview.collection.userId !== userId) ||
        (body?.collection?.userId !== undefined && body.collection.userId !== userId)
      ) {
        return null;
      }

      if (body?.overview) {
        commitOverview(body.overview);
      }

      if (
        body?.collection?.timezone === decision.timezone &&
        currentOverview.collection.timezone !== decision.timezone &&
        isEligible()
      ) {
        // Refresh loader-backed routes (Stats, Browser, caught-up Study) to the new Study Day,
        // never mid-session so active study state and Edit-in-Review are not reset.
        try {
          void Promise.resolve(invalidateRoutes()).catch(() => undefined);
        } catch {
          // Best-effort route refresh after preferences already committed.
        }
        return decision.timezone;
      }
      return null;
    },
  });
}

function useAutomaticTimezoneLifecycle({
  enabled,
  inStudySession,
  createRunner,
}: {
  readonly enabled: boolean;
  readonly inStudySession: boolean;
  readonly createRunner: (onNotice: (timezone: string) => void) => AutomaticTimezoneRunner;
}): AutomaticTimezoneNoticeState {
  const [notice, setNotice] = useState<string | null>(null);
  const wasHiddenRef = useRef(false);
  const wasBlurredRef = useRef(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runnerRef = useRef<AutomaticTimezoneRunner | null>(null);
  const stateRef = useRef({ enabled, inStudySession });
  stateRef.current = { enabled, inStudySession };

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

  useEffect(() => {
    const runner = createRunner(showNotice);
    runnerRef.current = runner;
    wasBlurredRef.current = false;
    wasHiddenRef.current =
      typeof document !== "undefined" && document.visibilityState !== "visible";
    runner.syncState(stateRef.current);
    return () => {
      runner.dispose();
      if (runnerRef.current === runner) {
        runnerRef.current = null;
      }
      clearNoticeTimer();
      setNotice(null);
    };
  }, [clearNoticeTimer, createRunner, showNotice]);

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

/**
 * Drives atomic Automatic time zone checks strictly on app open, return to foreground, or study
 * session end (ADR-0015). Never polls and never reacts to Collection pulls or overview updates.
 */
export function useAutomaticTimezoneSync({
  enabled,
  inStudySession,
  onCheck,
}: UseAutomaticTimezoneSyncOptions): AutomaticTimezoneNoticeState {
  const onCheckRef = useRef(onCheck);
  onCheckRef.current = onCheck;

  const createRunner = useCallback(
    (onNotice: (timezone: string) => void) =>
      createAutomaticTimezoneRunner({
        onCheck: () => onCheckRef.current(),
        onNotice,
      }),
    [],
  );

  return useAutomaticTimezoneLifecycle({
    enabled,
    inStudySession,
    createRunner,
  });
}

/**
 * Drives the online Automatic time zone flow strictly on app open, return to foreground, or study
 * session end (ADR-0015), scoped to `userId` with fresh render options via a single ref.
 */
export function useOnlineAutomaticTimezoneSync(
  options: UseOnlineAutomaticTimezoneSyncOptions,
): AutomaticTimezoneNoticeState {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const { enabled, inStudySession, userId } = options;

  const createRunner = useCallback(
    (onNotice: (timezone: string) => void) => {
      const isSameUser = () => optionsRef.current.userId === userId;
      return createOnlineAutomaticTimezoneRunner({
        userId,
        getOverview: () => (isSameUser() ? optionsRef.current.overview : null),
        getReplicaRevision: () => (isSameUser() ? optionsRef.current.replicaRevision : null),
        ownsLiveSession: () => isSameUser() && optionsRef.current.ownsLiveSession(),
        refreshOverview: () =>
          isSameUser() ? optionsRef.current.refreshOverview() : Promise.resolve(null),
        commitOverview: (overview) => {
          if (isSameUser()) {
            optionsRef.current.commitOverview(overview);
          }
        },
        invalidateRoutes: () => {
          if (isSameUser()) {
            return optionsRef.current.invalidateRoutes();
          }
          return undefined;
        },
        onNotice: (timezone) => {
          if (isSameUser()) {
            onNotice(timezone);
          }
        },
      });
    },
    [userId],
  );

  return useAutomaticTimezoneLifecycle({
    enabled,
    inStudySession,
    createRunner,
  });
}
