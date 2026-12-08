import {
  cleanupExpiredAnkiImports,
  type OpenStudyDatabase,
  purgeExpiredApiIdempotencyKeys,
  runScheduledTrashAutoPurge,
  runScheduledUnusedMediaCleanup,
  type SweepTempFilesSummary,
  sweepAbandonedMediaTempFiles,
  type TrashAutoPurgeSummary,
  type UnusedMediaCleanupSummary,
} from "@openstudy/db";
import { readRestoreHold } from "./restore-prep";

export const DEFAULT_CLEANUP_TICK_INTERVAL_MS = 15 * 60 * 1_000; // 15 minutes

export interface CleanupTickSummary {
  readonly ranAt: number;
  readonly trash: TrashAutoPurgeSummary;
  readonly media: UnusedMediaCleanupSummary;
  readonly tempFiles: SweepTempFilesSummary;
  /** Public API `Idempotency-Key` records past their 24-hour window. */
  readonly expiredIdempotencyKeys: number;
}

export interface InstanceCleanupScheduler {
  runTick(now?: number): CleanupTickSummary | null;
  stop(): void;
}

export interface StartCleanupSchedulerOptions {
  readonly tickIntervalMs?: number;
}

/**
 * Starts the Instance-scoped background cleanup scheduler (Trash auto-purge, daily unused
 * Media Asset GC, abandoned staged Import sessions and temp uploads, and expired public API
 * `Idempotency-Key` records). It stops itself, without touching data, once a restore hold is set.
 * Always calls `.unref()` on the interval timer so process shutdown (`beforeExit`) and tests
 * are never held open, and guarantees zero DB access after `stop()` is invoked.
 */
export function startInstanceCleanupScheduler(
  database: OpenStudyDatabase,
  options?: StartCleanupSchedulerOptions,
): InstanceCleanupScheduler {
  const tickIntervalMs = options?.tickIntervalMs ?? DEFAULT_CLEANUP_TICK_INTERVAL_MS;
  const lastRunLocalDateByCollection = new Map<string, string>();
  let stopped = false;
  let running = false;

  const runTick = (now: number = Date.now()): CleanupTickSummary | null => {
    if (stopped || running) {
      return null;
    }
    // restore-prep held this volume: purges and media cleanup must wait for reconciliation, and
    // only a restart (after the hold is lifted) starts a new scheduler.
    if (readRestoreHold(database)) {
      stop();
      return null;
    }
    running = true;
    try {
      cleanupExpiredAnkiImports(database, now);
      const trash = runScheduledTrashAutoPurge(database, { now });
      const media = runScheduledUnusedMediaCleanup(database, {
        now,
        lastRunLocalDateByCollection,
      });
      const tempFiles = sweepAbandonedMediaTempFiles(database.paths.mediaDir, { now });
      const expiredIdempotencyKeys = purgeExpiredApiIdempotencyKeys(database, now);
      return { ranAt: now, trash, media, tempFiles, expiredIdempotencyKeys };
    } finally {
      running = false;
    }
  };

  function stop(): void {
    if (stopped) {
      return;
    }
    stopped = true;
    clearInterval(timer);
  }

  const timer = setInterval(() => {
    try {
      runTick();
    } catch {
      // Never crash the Instance server on a transient background cleanup error.
    }
  }, tickIntervalMs);

  // Ensure the scheduler timer never keeps the process alive on shutdown or in tests.
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return { runTick, stop };
}
