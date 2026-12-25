import { describe, expect, test } from "bun:test";
import { resolveAutomaticTimezonePreview } from "./automatic-timezone";

describe("resolveAutomaticTimezonePreview", () => {
  test("previews the detected zone when moving forward or keeping the same Study Day", () => {
    // 2026-06-15 08:00 UTC -> LA is 01:00 (2026-06-14 Study Day), Tokyo is 17:00 (2026-06-15 Study Day)
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/Los_Angeles",
        detectedTimezone: "Asia/Tokyo",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "Asia/Tokyo" });
  });

  test("keeps the current zone and reports waitingFor when moving backwards", () => {
    // 2026-06-15 08:00 UTC -> Tokyo is on 2026-06-15, LA is still on 2026-06-14
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "Asia/Tokyo",
        detectedTimezone: "America/Los_Angeles",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({
      timezone: "Asia/Tokyo",
      waitingFor: "America/Los_Angeles",
    });
  });

  test("keeps the current zone when the detected timezone is missing or invalid", () => {
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/New_York",
        detectedTimezone: null,
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "America/New_York" });
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/New_York",
        detectedTimezone: "Not/A_Zone",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "America/New_York" });
  });
});
