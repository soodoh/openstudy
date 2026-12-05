import { describe, expect, test } from "bun:test";
import {
  computeMediaRefreshDelayMs,
  createMediaUrlRefreshController,
  DEFAULT_MEDIA_REFRESH_LEAD_MS,
  mergeSignedMediaSources,
} from "./media-capability-refresh";

describe("media-capability-refresh", () => {
  test("computes refresh delay before the 15-minute capability expiry window lapses", () => {
    const now = 1_000_000;
    const fifteenMinLater = now + 15 * 60 * 1_000;

    expect(computeMediaRefreshDelayMs(fifteenMinLater, now)).toBe(
      15 * 60 * 1_000 - DEFAULT_MEDIA_REFRESH_LEAD_MS,
    );
    expect(computeMediaRefreshDelayMs(now + 30_000, now)).toBe(0);
    expect(computeMediaRefreshDelayMs(now - 5_000, now)).toBe(0);
    expect(computeMediaRefreshDelayMs(null, now)).toBeNull();
  });

  test("prefers newer reveal URLs over older Front refresh URLs and advances effectiveExpiresAt", () => {
    const t0 = 1_000_000;
    const tFrontExp = t0 + 15 * 60 * 1_000;
    const tFrontRefreshExp = t0 + 28 * 60 * 1_000;
    const tRevealExp = t0 + 29 * 60 * 1_000;
    const tNextRefreshExp = t0 + 42 * 60 * 1_000;

    const frontSource = {
      urls: {
        "img-1": "https://study.example.com/api/media/img-1?exp=front",
        "font-1": "https://study.example.com/api/media/font-1?exp=front",
      },
      expiresAt: tFrontExp,
    };

    const frontRefreshSource = {
      urls: {
        "img-1": "https://study.example.com/api/media/img-1?exp=refresh1",
        "font-1": "https://study.example.com/api/media/font-1?exp=refresh1",
      },
      expiresAt: tFrontRefreshExp,
    };

    const revealSource = {
      urls: {
        "img-1": "https://study.example.com/api/media/img-1?exp=reveal",
        "font-1": "https://study.example.com/api/media/font-1?exp=reveal",
        "aud-2": "https://study.example.com/api/media/aud-2?exp=reveal",
      },
      expiresAt: tRevealExp,
    };

    // After Front refresh (before Reveal): refreshed URLs beat original Front and advance effectiveExpiresAt
    const afterFrontRefresh = mergeSignedMediaSources(
      [frontSource, frontRefreshSource],
      ["img-1", "font-1"],
    );
    expect(afterFrontRefresh.urls["img-1"]).toContain("exp=refresh1");
    expect(afterFrontRefresh.urls["font-1"]).toContain("exp=refresh1");
    expect(afterFrontRefresh.effectiveExpiresAt).toBe(tFrontRefreshExp);

    // After Reveal following a Front refresh: newer Reveal URLs beat older Front refresh URLs!
    const afterReveal = mergeSignedMediaSources(
      [frontSource, revealSource, frontRefreshSource],
      ["img-1", "font-1", "aud-2"],
    );
    expect(afterReveal.urls["img-1"]).toContain("exp=reveal");
    expect(afterReveal.urls["font-1"]).toContain("exp=reveal");
    expect(afterReveal.urls["aud-2"]).toContain("exp=reveal");
    expect(afterReveal.effectiveExpiresAt).toBe(tRevealExp);

    // After subsequent refresh on Back: newest refresh URLs beat Reveal URLs
    const nextRefreshSource = {
      urls: {
        "img-1": "https://study.example.com/api/media/img-1?exp=refresh2",
        "font-1": "https://study.example.com/api/media/font-1?exp=refresh2",
        "aud-2": "https://study.example.com/api/media/aud-2?exp=refresh2",
      },
      expiresAt: tNextRefreshExp,
    };
    const afterBackRefresh = mergeSignedMediaSources(
      [frontSource, revealSource, nextRefreshSource],
      ["img-1", "font-1", "aud-2"],
    );
    expect(afterBackRefresh.urls["img-1"]).toContain("exp=refresh2");
    expect(afterBackRefresh.urls["font-1"]).toContain("exp=refresh2");
    expect(afterBackRefresh.urls["aud-2"]).toContain("exp=refresh2");
    expect(afterBackRefresh.effectiveExpiresAt).toBe(tNextRefreshExp);
  });

  test("refreshes expiring signed capability URLs automatically and schedules subsequent refreshes", async () => {
    const calls: string[][] = [];
    const updates: Array<{ urls: Readonly<Record<string, string>>; expiresAt: number | null }> = [];
    let attempt = 0;

    const now = Date.now();
    const controller = createMediaUrlRefreshController({
      mediaAssetIds: ["img-1", "font-1"],
      initialExpiresAt: now + 35,
      leadMs: 10,
      retryDelayMs: 15,
      signMediaAssets: async (ids) => {
        calls.push([...ids]);
        attempt += 1;
        if (attempt === 1) {
          return {
            urls: {
              "img-1": "https://study.example.com/api/media/img-1?exp=2",
              "font-1": "https://study.example.com/api/media/font-1?exp=2",
            },
            expiresAt: Date.now() + 60,
          };
        }
        return {
          urls: {
            "img-1": "https://study.example.com/api/media/img-1?exp=3",
            "font-1": "https://study.example.com/api/media/font-1?exp=3",
          },
          expiresAt: Date.now() + 10_000,
        };
      },
      onRefreshed: (result) => {
        updates.push(result);
      },
    });

    try {
      await Bun.sleep(120);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      expect(calls[0]).toEqual(["img-1", "font-1"]);
      expect(updates[0]?.urls["img-1"]).toContain("exp=2");
      expect(updates[1]?.urls["img-1"]).toContain("exp=3");
    } finally {
      controller.dispose();
    }
  });
});
