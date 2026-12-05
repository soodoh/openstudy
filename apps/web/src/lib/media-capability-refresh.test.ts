import { describe, expect, test } from "bun:test";
import {
  computeMediaRefreshDelayMs,
  createMediaUrlRefreshController,
  DEFAULT_MEDIA_REFRESH_LEAD_MS,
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
