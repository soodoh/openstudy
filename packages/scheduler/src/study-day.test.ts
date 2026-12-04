import { describe, expect, test } from "bun:test";
import {
  addStudyDays,
  compareStudyDays,
  diffStudyDays,
  getStudyDay,
  getStudyDayStartAt,
  getStudyDayWeekday,
} from "./index";

describe("Study Day rollover & calendar arithmetic", () => {
  test("computes Study Day before and after dayRolloverHour in UTC and offset timezones", () => {
    const utcPrefs = { timezone: "UTC", dayRolloverHour: 4 };
    expect(getStudyDay(Date.UTC(2026, 5, 15, 3, 59, 59), utcPrefs)).toBe("2026-06-14");
    expect(getStudyDay(Date.UTC(2026, 5, 15, 4, 0, 0), utcPrefs)).toBe("2026-06-15");
    expect(getStudyDay(Date.UTC(2026, 5, 15, 23, 59, 59), utcPrefs)).toBe("2026-06-15");

    // Asia/Tokyo is UTC+9 (no DST)
    const tokyoPrefs = { timezone: "Asia/Tokyo", dayRolloverHour: 4 };
    // 2026-06-14T18:59:59Z = 2026-06-15 03:59:59 JST -> Study Day 2026-06-14
    expect(getStudyDay(Date.UTC(2026, 5, 14, 18, 59, 59), tokyoPrefs)).toBe("2026-06-14");
    // 2026-06-14T19:00:00Z = 2026-06-15 04:00:00 JST -> Study Day 2026-06-15
    expect(getStudyDay(Date.UTC(2026, 5, 14, 19, 0, 0), tokyoPrefs)).toBe("2026-06-15");

    // Non-integer UTC offset: Asia/Kolkata (UTC+5:30)
    const kolkataPrefs = { timezone: "Asia/Kolkata", dayRolloverHour: 4 };
    // 2026-06-14T22:29:59Z = 2026-06-15 03:59:59 IST -> Study Day 2026-06-14
    expect(getStudyDay(Date.UTC(2026, 5, 14, 22, 29, 59), kolkataPrefs)).toBe("2026-06-14");
    // 2026-06-14T22:30:00Z = 2026-06-15 04:00:00 IST -> Study Day 2026-06-15
    expect(getStudyDay(Date.UTC(2026, 5, 14, 22, 30, 0), kolkataPrefs)).toBe("2026-06-15");
  });

  test("preserves exact calendar Study Day rollover across DST spring-forward", () => {
    // America/New_York springs forward on 2026-03-08: 01:59:59 EST (UTC-5) -> 03:00:00 EDT (UTC-4)
    const nyPrefs = { timezone: "America/New_York", dayRolloverHour: 4 };

    // 01:30 EST = 06:30 UTC -> still 2026-03-07
    expect(getStudyDay(Date.UTC(2026, 2, 8, 6, 30, 0), nyPrefs)).toBe("2026-03-07");
    // 03:59:59 EDT = 07:59:59 UTC -> still 2026-03-07
    expect(getStudyDay(Date.UTC(2026, 2, 8, 7, 59, 59), nyPrefs)).toBe("2026-03-07");
    // 04:00:00 EDT = 08:00:00 UTC -> rolls over to 2026-03-08 (23-hour Study Day)
    expect(getStudyDay(Date.UTC(2026, 2, 8, 8, 0, 0), nyPrefs)).toBe("2026-03-08");
    expect(getStudyDayStartAt("2026-03-08", nyPrefs)).toBe(Date.UTC(2026, 2, 8, 8, 0, 0));
    expect(getStudyDayStartAt("2026-03-07", nyPrefs)).toBe(Date.UTC(2026, 2, 7, 9, 0, 0));
    // Verify the 2026-03-07 Study Day lasted exactly 23 hours
    expect(
      (getStudyDayStartAt("2026-03-08", nyPrefs) - getStudyDayStartAt("2026-03-07", nyPrefs)) /
        3_600_000,
    ).toBe(23);

    // Nonexistent rollover hour (02:00 AM skipped on spring-forward): rolls over cleanly at 03:00 EDT (07:00 UTC)
    const nyGapPrefs = { timezone: "America/New_York", dayRolloverHour: 2 };
    expect(getStudyDay(Date.UTC(2026, 2, 8, 6, 59, 59), nyGapPrefs)).toBe("2026-03-07");
    expect(getStudyDay(Date.UTC(2026, 2, 8, 7, 0, 0), nyGapPrefs)).toBe("2026-03-08");
    expect(getStudyDayStartAt("2026-03-08", nyGapPrefs)).toBe(Date.UTC(2026, 2, 8, 7, 0, 0));
  });

  test("preserves exact calendar Study Day rollover across DST fall-back", () => {
    // America/New_York falls back on 2026-11-01: 01:59:59 EDT (UTC-4) -> 01:00:00 EST (UTC-5)
    const nyPrefs = { timezone: "America/New_York", dayRolloverHour: 4 };

    // First 01:30 (EDT = 05:30 UTC) -> still 2026-10-31
    expect(getStudyDay(Date.UTC(2026, 10, 1, 5, 30, 0), nyPrefs)).toBe("2026-10-31");
    // Second 01:30 (EST = 06:30 UTC) -> still 2026-10-31
    expect(getStudyDay(Date.UTC(2026, 10, 1, 6, 30, 0), nyPrefs)).toBe("2026-10-31");
    // 03:59:59 EST = 08:59:59 UTC -> still 2026-10-31
    expect(getStudyDay(Date.UTC(2026, 10, 1, 8, 59, 59), nyPrefs)).toBe("2026-10-31");
    // 04:00:00 EST = 09:00:00 UTC -> rolls over to 2026-11-01 (25-hour Study Day)
    expect(getStudyDay(Date.UTC(2026, 10, 1, 9, 0, 0), nyPrefs)).toBe("2026-11-01");
    expect(getStudyDayStartAt("2026-11-01", nyPrefs)).toBe(Date.UTC(2026, 10, 1, 9, 0, 0));
    expect(getStudyDayStartAt("2026-10-31", nyPrefs)).toBe(Date.UTC(2026, 9, 31, 8, 0, 0));
    expect(
      (getStudyDayStartAt("2026-11-01", nyPrefs) - getStudyDayStartAt("2026-10-31", nyPrefs)) /
        3_600_000,
    ).toBe(25);
  });

  test("handles user timezone changes without shifting calendar dueDay invariants", () => {
    // A card due on 2026-06-15 unlocks at local 04:00 in whatever timezone the user is currently in
    const dueDay = "2026-06-15";

    const nyPrefs = { timezone: "America/New_York", dayRolloverHour: 4 };
    const tokyoPrefs = { timezone: "Asia/Tokyo", dayRolloverHour: 4 };

    // In New York: 2026-06-15 03:59 EDT (07:59 UTC) -> not yet due; 04:00 EDT (08:00 UTC) -> due
    expect(compareStudyDays(getStudyDay(Date.UTC(2026, 5, 15, 7, 59, 59), nyPrefs), dueDay)).toBe(
      -1,
    );
    expect(compareStudyDays(getStudyDay(Date.UTC(2026, 5, 15, 8, 0, 0), nyPrefs), dueDay)).toBe(0);

    // User travels to Tokyo: same dueDay unlocks at 2026-06-15 04:00 JST (2026-06-14 19:00 UTC)
    expect(
      compareStudyDays(getStudyDay(Date.UTC(2026, 5, 14, 18, 59, 59), tokyoPrefs), dueDay),
    ).toBe(-1);
    expect(compareStudyDays(getStudyDay(Date.UTC(2026, 5, 14, 19, 0, 0), tokyoPrefs), dueDay)).toBe(
      0,
    );
  });

  test("performs exact calendar Study Day arithmetic and weekday lookup across leap years", () => {
    expect(addStudyDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addStudyDays("2024-02-28", 2)).toBe("2024-03-01");
    expect(addStudyDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addStudyDays("2026-01-01", -1)).toBe("2025-12-31");

    expect(diffStudyDays("2026-03-07", "2026-03-08")).toBe(1);
    expect(diffStudyDays("2026-03-08", "2026-03-07")).toBe(-1);
    expect(diffStudyDays("2024-02-28", "2024-03-01")).toBe(2);

    expect(compareStudyDays("2026-06-14", "2026-06-15")).toBe(-1);
    expect(compareStudyDays("2026-06-15", "2026-06-15")).toBe(0);
    expect(compareStudyDays("2026-06-16", "2026-06-15")).toBe(1);

    // 2026-06-15 is a Monday
    expect(getStudyDayWeekday("2026-06-14")).toBe("sun");
    expect(getStudyDayWeekday("2026-06-15")).toBe("mon");
    expect(getStudyDayWeekday("2026-06-16")).toBe("tue");
    expect(getStudyDayWeekday("2026-06-17")).toBe("wed");
    expect(getStudyDayWeekday("2026-06-18")).toBe("thu");
    expect(getStudyDayWeekday("2026-06-19")).toBe("fri");
    expect(getStudyDayWeekday("2026-06-20")).toBe("sat");
  });
});
