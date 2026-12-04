import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EASY_DAYS_WEIGHTS,
  type EasyDaysWeights,
  type ExamDeadline,
} from "@openstudy/domain";
import {
  addStudyDays,
  capIntervalToExamDeadline,
  computeFuzzedInterval,
  createFuzzSeed,
  getStudyDayWeekday,
} from "./index";

describe("Deterministic fuzz seeding, Easy Days & Exam Deadline capping", () => {
  test("derives collision-free deterministic fuzz seeds strictly from (cardId, reps)", () => {
    expect(createFuzzSeed("card-1", 3)).toBe(createFuzzSeed("card-1", 3));
    expect(createFuzzSeed("card-1", 3)).not.toBe(createFuzzSeed("card-1", 4));
    expect(createFuzzSeed("card-1", 3)).not.toBe(createFuzzSeed("card-2", 3));
    // Boundary-delimiter check: ("a1", 2) must not collide with ("a", 12)
    expect(createFuzzSeed("a1", 2)).not.toBe(createFuzzSeed("a", 12));
  });

  test("produces bit-for-bit identical fuzzed intervals for the same (cardId, reps) and stays within bounds", () => {
    const first = computeFuzzedInterval({
      cardId: "card-deterministic",
      reps: 5,
      rawIntervalDays: 14,
      elapsedDays: 6,
      maximumInterval: 36500,
      currentStudyDay: "2026-06-15",
      easyDays: DEFAULT_EASY_DAYS_WEIGHTS,
    });
    const second = computeFuzzedInterval({
      cardId: "card-deterministic",
      reps: 5,
      rawIntervalDays: 14,
      elapsedDays: 6,
      maximumInterval: 36500,
      currentStudyDay: "2026-06-15",
      easyDays: DEFAULT_EASY_DAYS_WEIGHTS,
    });

    expect(first).toBe(second);
    // Fuzz range for interval=14 is [12, 16]
    expect(first).toBeGreaterThanOrEqual(12);
    expect(first).toBeLessThanOrEqual(16);

    // Intervals under 2.5 days are rounded without fuzzing
    expect(
      computeFuzzedInterval({
        cardId: "card-short",
        reps: 1,
        rawIntervalDays: 2.2,
        elapsedDays: 0,
        maximumInterval: 36500,
        currentStudyDay: "2026-06-15",
        easyDays: DEFAULT_EASY_DAYS_WEIGHTS,
      }),
    ).toBe(2);
  });

  test("applies Easy Days weekday multipliers and loadByDay to steer review intervals toward lighter days", () => {
    // 2026-06-15 is Monday. For interval = 12, fuzz window is [10, 14]:
    // +10 = 2026-06-25 (Thu), +11 = 2026-06-26 (Fri), +12 = 2026-06-27 (Sat),
    // +13 = 2026-06-28 (Sun), +14 = 2026-06-29 (Mon)
    const weekendOff: EasyDaysWeights = {
      sun: 0.0,
      mon: 1.0,
      tue: 1.0,
      wed: 1.0,
      thu: 1.0,
      fri: 0.5,
      sat: 0.0,
    };

    // Heavy load on Thu (+10) and Mon (+14); Fri (+11, weight 0.5) has 0 load -> score (0+1)/0.5 = 2 vs Thu (20+1)/1 = 21
    const loadByDay = {
      "2026-06-25": 20, // Thu (weight 1.0) -> projected ratio 21
      "2026-06-26": 0, // Fri (weight 0.5) -> projected ratio 2
      "2026-06-27": 0, // Sat (weight 0.0) -> Infinity
      "2026-06-28": 0, // Sun (weight 0.0) -> Infinity
      "2026-06-29": 15, // Mon (weight 1.0) -> projected ratio 16
    };

    const chosen = computeFuzzedInterval({
      cardId: "card-easy-days",
      reps: 4,
      rawIntervalDays: 12,
      elapsedDays: 5,
      maximumInterval: 36500,
      currentStudyDay: "2026-06-15",
      easyDays: weekendOff,
      loadByDay,
    });

    expect(chosen).toBe(11);
    expect(getStudyDayWeekday(addStudyDays("2026-06-15", chosen))).toBe("fri");

    // When all normal days are lighter than Friday's reduced weight, never pick Sat/Sun (weight 0.0)
    const evenLoad = computeFuzzedInterval({
      cardId: "card-no-weekend",
      reps: 4,
      rawIntervalDays: 12,
      elapsedDays: 5,
      maximumInterval: 36500,
      currentStudyDay: "2026-06-15",
      easyDays: weekendOff,
    });
    const weekday = getStudyDayWeekday(addStudyDays("2026-06-15", evenLoad));
    expect(weekday).not.toBe("sat");
    expect(weekday).not.toBe("sun");
    expect(weekday).not.toBe("fri");
  });

  test("caps intervals to Exam Deadline via halfway/margin rule and deactivates after deadline passes", () => {
    const deadline: ExamDeadline = { targetDate: "2026-06-15", leadTimeDays: 1 };

    // Today = 2026-06-01 -> daysUntilTarget = 14, latestAllowedDay = 2026-06-14 (13 days away)
    // Uncapped 20d > 13d -> min(floor(14/2)=7, 13) = 7d
    expect(capIntervalToExamDeadline(20, "2026-06-01", deadline)).toBe(7);

    // Uncapped 10d <= 13d -> uncapped
    expect(capIntervalToExamDeadline(10, "2026-06-01", deadline)).toBe(10);

    // Today = 2026-06-15 (deadline reached/passed) -> silently deactivated
    expect(capIntervalToExamDeadline(20, "2026-06-15", deadline)).toBe(20);
    expect(capIntervalToExamDeadline(20, "2026-06-20", deadline)).toBe(20);
  });

  test("enforces Exam Deadline strictly over Easy Days so fuzz/Easy Days never crosses deadline margin", () => {
    // Today = 2026-06-01, target = 2026-06-15, leadTime = 1 -> latestAllowedDay = 2026-06-14 (interval 13)
    // Raw interval 12 -> fuzz window [10, 14]; day +14 (2026-06-15) exceeds deadline margin!
    // Even if days +10..+13 are heavily loaded and +14 is empty, Exam Deadline MUST forbid +14.
    const deadline: ExamDeadline = { targetDate: "2026-06-15", leadTimeDays: 1 };
    const loadByDay = {
      "2026-06-11": 100, // +10
      "2026-06-12": 100, // +11
      "2026-06-13": 100, // +12
      "2026-06-14": 50, // +13 (latest allowed day)
      "2026-06-15": 0, // +14 (FORBIDDEN by Exam Deadline!)
    };

    const chosen = computeFuzzedInterval({
      cardId: "card-exam-priority",
      reps: 7,
      rawIntervalDays: 12,
      elapsedDays: 5,
      maximumInterval: 36500,
      currentStudyDay: "2026-06-01",
      easyDays: DEFAULT_EASY_DAYS_WEIGHTS,
      loadByDay,
      examDeadline: deadline,
    });

    expect(chosen).toBe(13);
    expect(addStudyDays("2026-06-01", chosen)).toBe("2026-06-14");
  });
});
