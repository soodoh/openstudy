import { rateLimitedProblem } from "./problem";

const WINDOW_MS = 60_000;

export interface PublicApiRateLimits {
  /** Requests per User per sliding minute, across all of that User's PATs. */
  readonly requestsPerMinute: number;
  /** Media Asset uploads per User per sliding minute; each also counts as a request. */
  readonly uploadsPerMinute: number;
}

export interface PublicApiRateLimiter {
  /**
   * Counts one request for `userId` at `now`, or throws `429 rate_limited` without
   * counting it when either window is full.
   */
  consume(userId: string, request: { readonly upload: boolean }, now: number): void;
}

interface UserWindows {
  readonly requests: number[];
  readonly uploads: number[];
}

/** Drops timestamps that have left the window ending at `now`; returns how many remain. */
function prune(timestamps: number[], now: number): number {
  let expired = 0;
  while (expired < timestamps.length && (timestamps[expired] as number) <= now - WINDOW_MS) {
    expired += 1;
  }
  if (expired > 0) timestamps.splice(0, expired);
  return timestamps.length;
}

/** Whole seconds until the oldest timestamp leaves the window, so one more fits. */
function secondsUntilRoom(timestamps: readonly number[], now: number): number {
  const oldest = timestamps[0] as number;
  return Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
}

/**
 * An in-process sliding-window limiter keyed by User (one container per Instance,
 * ADR-0008). Throttled requests do not count, so the window has room again after
 * `Retry-After` seconds. Users idle for a full window are forgotten.
 */
export function createPublicApiRateLimiter(limits: PublicApiRateLimits): PublicApiRateLimiter {
  const users = new Map<string, UserWindows>();
  let lastSweep = Number.NEGATIVE_INFINITY;

  function sweep(now: number): void {
    if (now - lastSweep < WINDOW_MS) return;
    lastSweep = now;
    for (const [userId, windows] of users) {
      if (prune(windows.requests, now) === 0 && prune(windows.uploads, now) === 0) {
        users.delete(userId);
      }
    }
  }

  return {
    consume(userId, request, now) {
      sweep(now);
      let windows = users.get(userId);
      if (!windows) {
        windows = { requests: [], uploads: [] };
        users.set(userId, windows);
      }
      let retryAfter = 0;
      let byUploads = false;
      if (prune(windows.requests, now) >= limits.requestsPerMinute) {
        retryAfter = secondsUntilRoom(windows.requests, now);
      }
      if (request.upload && prune(windows.uploads, now) >= limits.uploadsPerMinute) {
        const uploadRetryAfter = secondsUntilRoom(windows.uploads, now);
        if (uploadRetryAfter > retryAfter) {
          retryAfter = uploadRetryAfter;
          byUploads = true;
        }
      }
      if (retryAfter > 0) throw rateLimitedProblem(retryAfter, byUploads);
      windows.requests.push(now);
      if (request.upload) windows.uploads.push(now);
    },
  };
}
