import { OFFLINE_SYNC_USER_HEADER } from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";

export const DEFAULT_MEDIA_REFRESH_LEAD_MS = 2 * 60 * 1_000;
const DEFAULT_MEDIA_REFRESH_RETRY_MS = 15_000;

export interface SignedMediaBatchResponse {
  readonly urls: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
  readonly allowedMediaOrigin?: string | null;
}

export interface SignedMediaSource {
  readonly urls: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
}

export interface MergedSignedMediaState {
  readonly urls: Readonly<Record<string, string>>;
  readonly effectiveExpiresAt: number | null;
}

/**
 * Merges signed Media Asset URL maps across sources (e.g. Front session, Back reveal, and
 * background refreshes) by preferring the newest `expiresAt` per asset ID, and computes the
 * earliest active expiry across the winning URLs so refreshed assets never trigger stale
 * immediate refreshes or overwrite newer reveal URLs.
 */
export function mergeSignedMediaSources(
  sources: readonly SignedMediaSource[],
  activeAssetIds?: readonly string[],
): MergedSignedMediaState {
  const bestById = new Map<string, { readonly url: string; readonly expiresAt: number | null }>();

  for (const source of sources) {
    for (const [assetId, url] of Object.entries(source.urls)) {
      if (!assetId || !url) {
        continue;
      }
      const existing = bestById.get(assetId);
      if (!existing) {
        bestById.set(assetId, { url, expiresAt: source.expiresAt });
        continue;
      }

      const nextExp = source.expiresAt ?? -Infinity;
      const curExp = existing.expiresAt ?? -Infinity;
      if (nextExp >= curExp) {
        bestById.set(assetId, { url, expiresAt: source.expiresAt });
      }
    }
  }

  const urls: Record<string, string> = {};
  for (const [assetId, entry] of bestById.entries()) {
    urls[assetId] = entry.url;
  }

  const activeSet =
    activeAssetIds && activeAssetIds.length > 0 ? new Set(activeAssetIds.filter(Boolean)) : null;

  let earliestExpiry: number | null = null;
  for (const [assetId, entry] of bestById.entries()) {
    if (activeSet && !activeSet.has(assetId)) {
      continue;
    }
    if (entry.expiresAt !== null && Number.isFinite(entry.expiresAt)) {
      earliestExpiry =
        earliestExpiry === null ? entry.expiresAt : Math.min(earliestExpiry, entry.expiresAt);
    }
  }

  return {
    urls,
    effectiveExpiresAt: earliestExpiry,
  };
}

export function computeMediaRefreshDelayMs(
  expiresAt: number | null,
  now: number,
  leadMs: number = DEFAULT_MEDIA_REFRESH_LEAD_MS,
): number | null {
  if (expiresAt === null || !Number.isFinite(expiresAt)) {
    return null;
  }
  return Math.max(0, expiresAt - now - leadMs);
}

export async function fetchSignedMediaUrls(
  mediaAssetIds: readonly string[],
  options?: { readonly offlineUserId: string; readonly signal: AbortSignal },
): Promise<SignedMediaBatchResponse> {
  if (mediaAssetIds.length === 0) {
    return { urls: {}, expiresAt: null };
  }
  const response = await fetch("/api/media/sign", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options && { [OFFLINE_SYNC_USER_HEADER]: options.offlineUserId }),
    },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: options?.signal,
    body: JSON.stringify({ mediaAssetIds }),
  });
  if (!response.ok) {
    throw new Error(`Could not refresh signed Media Asset URLs (${response.status}).`);
  }
  const body = (await response.json()) as {
    urls?: Record<string, string>;
    expiresAt?: number | null;
    allowedMediaOrigin?: string | null;
  };
  return {
    urls: body.urls ?? {},
    expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : null,
    allowedMediaOrigin: body.allowedMediaOrigin ?? null,
  };
}

export interface CreateMediaUrlRefreshControllerOptions {
  readonly mediaAssetIds: readonly string[];
  readonly initialExpiresAt: number | null;
  readonly leadMs?: number;
  readonly retryDelayMs?: number;
  readonly signMediaAssets: (mediaAssetIds: readonly string[]) => Promise<SignedMediaBatchResponse>;
  readonly onRefreshed: (result: SignedMediaBatchResponse) => void;
}

export interface MediaUrlRefreshController {
  checkNow(): void;
  dispose(): void;
}

/**
 * Schedules automatic re-signing of expiring 15-minute Media Asset capability URLs
 * before the window lapses, with transient-error backoff and clean disposal.
 */
export function createMediaUrlRefreshController(
  options: CreateMediaUrlRefreshControllerOptions,
): MediaUrlRefreshController {
  const leadMs = options.leadMs ?? DEFAULT_MEDIA_REFRESH_LEAD_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_MEDIA_REFRESH_RETRY_MS;
  const uniqueIds = [...new Set(options.mediaAssetIds.filter(Boolean))];

  let disposed = false;
  let inFlight = false;
  let currentExpiresAt = options.initialExpiresAt;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const scheduleNext = (delayMs: number) => {
    clearTimer();
    if (disposed || uniqueIds.length === 0) {
      return;
    }
    timerId = setTimeout(() => {
      timerId = null;
      void runRefresh();
    }, delayMs);
  };

  const scheduleFromExpiry = () => {
    const delay = computeMediaRefreshDelayMs(currentExpiresAt, Date.now(), leadMs);
    if (delay === null) {
      return;
    }
    scheduleNext(delay);
  };

  const runRefresh = async () => {
    if (disposed || inFlight || uniqueIds.length === 0) {
      return;
    }
    inFlight = true;
    try {
      const result = await options.signMediaAssets(uniqueIds);
      if (disposed) {
        return;
      }
      currentExpiresAt = result.expiresAt;
      options.onRefreshed(result);
      scheduleFromExpiry();
    } catch {
      if (!disposed) {
        scheduleNext(retryDelayMs);
      }
    } finally {
      inFlight = false;
    }
  };

  scheduleFromExpiry();

  return {
    checkNow() {
      if (disposed || uniqueIds.length === 0) {
        return;
      }
      const delay = computeMediaRefreshDelayMs(currentExpiresAt, Date.now(), leadMs);
      if (delay !== null && delay <= 0) {
        clearTimer();
        void runRefresh();
      }
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}

export interface UseSignedMediaUrlRefreshInput {
  readonly cardKey: string | null;
  readonly mediaAssetIds: readonly string[];
  readonly sources: readonly SignedMediaSource[];
}

/**
 * Host React hook that merges signed capability URLs across Front/Back sources by newest expiry
 * and automatically refreshes them before the 15-minute HMAC window expires (including on tab wake).
 */
export function useSignedMediaUrlRefresh(
  input: UseSignedMediaUrlRefreshInput,
): Readonly<Record<string, string>> {
  const { cardKey, mediaAssetIds, sources } = input;
  const [refreshedSource, setRefreshedSource] = useState<SignedMediaSource | null>(null);
  const lastCardKeyRef = useRef<string | null>(cardKey);

  // Clear refreshed overrides when switching to a different Card
  useEffect(() => {
    if (lastCardKeyRef.current !== cardKey) {
      lastCardKeyRef.current = cardKey;
      setRefreshedSource(null);
    }
  }, [cardKey]);

  const idsKey = useMemo(
    () => [...new Set(mediaAssetIds.filter(Boolean))].sort().join(","),
    [mediaAssetIds],
  );

  const merged = useMemo(() => {
    const allSources = refreshedSource ? [...sources, refreshedSource] : sources;
    const ids = idsKey ? idsKey.split(",").filter(Boolean) : [];
    return mergeSignedMediaSources(allSources, ids);
  }, [sources, refreshedSource, idsKey]);

  const effectiveExpiresAt = merged.effectiveExpiresAt;

  useEffect(() => {
    if (!cardKey || !idsKey || effectiveExpiresAt === null) {
      return;
    }
    const ids = idsKey.split(",").filter(Boolean);
    const controller = createMediaUrlRefreshController({
      mediaAssetIds: ids,
      initialExpiresAt: effectiveExpiresAt,
      signMediaAssets: fetchSignedMediaUrls,
      onRefreshed: (result) => {
        setRefreshedSource((prev) => {
          const combined = prev
            ? mergeSignedMediaSources([prev, { urls: result.urls, expiresAt: result.expiresAt }])
            : { urls: result.urls, effectiveExpiresAt: result.expiresAt };
          return {
            urls: combined.urls,
            expiresAt: combined.effectiveExpiresAt,
          };
        });
      },
    });

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        controller.checkNow();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      controller.dispose();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [cardKey, idsKey, effectiveExpiresAt]);

  return merged.urls;
}
