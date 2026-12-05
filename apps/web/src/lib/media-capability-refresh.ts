import { useEffect, useMemo, useRef, useState } from "react";

export const DEFAULT_MEDIA_REFRESH_LEAD_MS = 2 * 60 * 1_000;
const DEFAULT_MEDIA_REFRESH_RETRY_MS = 15_000;

export interface SignedMediaBatchResponse {
  readonly urls: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
  readonly allowedMediaOrigin?: string | null;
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
): Promise<SignedMediaBatchResponse> {
  if (mediaAssetIds.length === 0) {
    return { urls: {}, expiresAt: null };
  }
  const response = await fetch("/api/media/sign", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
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
  readonly initialMediaUrls: Readonly<Record<string, string>>;
  readonly initialExpiresAt: number | null;
}

/**
 * Host React hook that merges initial signed capability URLs for the active Card
 * and automatically refreshes them before the 15-minute HMAC window expires
 * (including immediately on tab wake from sleep).
 */
export function useSignedMediaUrlRefresh(
  input: UseSignedMediaUrlRefreshInput,
): Readonly<Record<string, string>> {
  const { cardKey, mediaAssetIds, initialMediaUrls, initialExpiresAt } = input;
  const [refreshedUrls, setRefreshedUrls] = useState<Readonly<Record<string, string>>>({});
  const lastCardKeyRef = useRef<string | null>(cardKey);

  // Clear refreshed overrides when switching to a different Card
  useEffect(() => {
    if (lastCardKeyRef.current !== cardKey) {
      lastCardKeyRef.current = cardKey;
      setRefreshedUrls({});
    }
  }, [cardKey]);

  const idsKey = useMemo(
    () => [...new Set(mediaAssetIds.filter(Boolean))].sort().join(","),
    [mediaAssetIds],
  );

  useEffect(() => {
    if (!cardKey || !idsKey || initialExpiresAt === null) {
      return;
    }
    const ids = idsKey.split(",").filter(Boolean);
    const controller = createMediaUrlRefreshController({
      mediaAssetIds: ids,
      initialExpiresAt,
      signMediaAssets: fetchSignedMediaUrls,
      onRefreshed: (result) => {
        setRefreshedUrls((prev) => ({ ...prev, ...result.urls }));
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
  }, [cardKey, idsKey, initialExpiresAt]);

  return useMemo(
    () => ({
      ...initialMediaUrls,
      ...refreshedUrls,
    }),
    [initialMediaUrls, refreshedUrls],
  );
}
