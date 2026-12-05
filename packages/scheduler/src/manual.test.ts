import { describe, expect, it } from "bun:test";
import { createInitialSchedulingState, type SchedulingState } from "@openstudy/domain";
import { parseSetDueDateSpec, planResetCard, planSetDueDate } from "./manual";

function createReviewedScheduling(overrides?: Partial<SchedulingState>): SchedulingState {
  return {
    ...createInitialSchedulingState(4),
    state: "review",
    dueAt: null,
    dueDay: "2026-04-15",
    stepIndex: null,
    stability: 12.5,
    difficulty: 5.2,
    reps: 6,
    lapses: 2,
    scheduledDays: 10,
    lastReviewAt: Date.UTC(2026, 3, 5, 12, 0, 0),
    lastReviewStudyDay: "2026-04-05",
    ...overrides,
  };
}

describe("parseSetDueDateSpec", () => {
  it("parses single offset N, 0, range min-max, and optional ! mode", () => {
    expect(parseSetDueDateSpec("0")).toEqual({
      ok: true,
      value: { minOffsetDays: 0, maxOffsetDays: 0, updateInterval: false },
    });
    expect(parseSetDueDateSpec(" 14 ")).toEqual({
      ok: true,
      value: { minOffsetDays: 14, maxOffsetDays: 14, updateInterval: false },
    });
    expect(parseSetDueDateSpec("5!")).toEqual({
      ok: true,
      value: { minOffsetDays: 5, maxOffsetDays: 5, updateInterval: true },
    });
    expect(parseSetDueDateSpec("3-7")).toEqual({
      ok: true,
      value: { minOffsetDays: 3, maxOffsetDays: 7, updateInterval: false },
    });
    expect(parseSetDueDateSpec("2 - 10!")).toEqual({
      ok: true,
      value: { minOffsetDays: 2, maxOffsetDays: 10, updateInterval: true },
    });
  });

  it("rejects empty, negative, reversed, non-integer, and overflowing inputs", () => {
    expect(parseSetDueDateSpec("").ok).toBe(false);
    expect(parseSetDueDateSpec("-1").ok).toBe(false);
    expect(parseSetDueDateSpec("7-3").ok).toBe(false);
    expect(parseSetDueDateSpec("1.5").ok).toBe(false);
    expect(parseSetDueDateSpec("3-7!!").ok).toBe(false);
    expect(parseSetDueDateSpec("99999").ok).toBe(false);
    expect(parseSetDueDateSpec("tomorrow").ok).toBe(false);
  });
});

describe("planSetDueDate", () => {
  const now = Date.UTC(2026, 3, 10, 15, 0, 0);
  const currentStudyDay = "2026-04-10";

  it("sets dueDay for a single offset N without mutating interval/stability when updateInterval is false", () => {
    const scheduling = createReviewedScheduling();
    const planned = planSetDueDate({
      cardId: "card-1",
      scheduling,
      currentStudyDay,
      now,
      minOffsetDays: 5,
      maxOffsetDays: 5,
      updateInterval: false,
    });

    expect(planned.offsetDays).toBe(5);
    expect(planned.nextScheduling.state).toBe("review");
    expect(planned.nextScheduling.dueDay).toBe("2026-04-15");
    expect(planned.nextScheduling.dueAt).toBeNull();
    expect(planned.nextScheduling.stepIndex).toBeNull();
    // Preserves existing memory & counters when ! is off
    expect(planned.nextScheduling.scheduledDays).toBe(10);
    expect(planned.nextScheduling.stability).toBe(12.5);
    expect(planned.nextScheduling.difficulty).toBe(5.2);
    expect(planned.nextScheduling.reps).toBe(6);
    expect(planned.nextScheduling.lapses).toBe(2);
    expect(planned.nextScheduling.lastReviewStudyDay).toBe("2026-04-05");
  });

  it("aligns interval and stability when updateInterval (!) is true, initializing difficulty for new cards", () => {
    const newCardScheduling = createInitialSchedulingState(9);
    const planned = planSetDueDate({
      cardId: "card-new",
      scheduling: newCardScheduling,
      currentStudyDay,
      now,
      minOffsetDays: 7,
      maxOffsetDays: 7,
      updateInterval: true,
    });

    expect(planned.offsetDays).toBe(7);
    expect(planned.nextScheduling.state).toBe("review");
    expect(planned.nextScheduling.dueDay).toBe("2026-04-17");
    expect(planned.nextScheduling.scheduledDays).toBe(7);
    expect(planned.nextScheduling.stability).toBe(7);
    expect(planned.nextScheduling.difficulty).toBe(5);
    expect(planned.nextScheduling.lastReviewAt).toBe(now);
    expect(planned.nextScheduling.lastReviewStudyDay).toBe(currentStudyDay);

    // Offset 0 with ! aligns to minimum 1-day interval & stability so FSRS stays valid
    const todayAligned = planSetDueDate({
      cardId: "card-today",
      scheduling: createReviewedScheduling({ difficulty: 6.4 }),
      currentStudyDay,
      now,
      minOffsetDays: 0,
      maxOffsetDays: 0,
      updateInterval: true,
    });
    expect(todayAligned.nextScheduling.dueDay).toBe("2026-04-10");
    expect(todayAligned.nextScheduling.scheduledDays).toBe(1);
    expect(todayAligned.nextScheduling.stability).toBe(1);
    expect(todayAligned.nextScheduling.difficulty).toBe(6.4);
  });

  it("spreads min-max deterministically per Card without Math.random and preserves orthogonal flags", () => {
    const scheduling = createReviewedScheduling({
      suspended: true,
      filteredDeckId: "fdeck-1",
      filteredOrder: 2,
    });
    const first = planSetDueDate({
      cardId: "card-alpha",
      scheduling,
      currentStudyDay,
      now,
      minOffsetDays: 1,
      maxOffsetDays: 10,
      updateInterval: false,
    });
    const second = planSetDueDate({
      cardId: "card-alpha",
      scheduling,
      currentStudyDay,
      now,
      minOffsetDays: 1,
      maxOffsetDays: 10,
      updateInterval: false,
    });

    expect(first).toEqual(second);
    expect(first.offsetDays).toBeGreaterThanOrEqual(1);
    expect(first.offsetDays).toBeLessThanOrEqual(10);
    expect(first.nextScheduling.suspended).toBe(true);
    expect(first.nextScheduling.filteredDeckId).toBe("fdeck-1");
    expect(first.nextScheduling.filteredOrder).toBe(2);

    // Across 40 distinct cards, deterministic spread hits multiple distinct offsets inside [1, 10]
    const offsets = new Set<number>();
    for (let i = 0; i < 40; i += 1) {
      const p = planSetDueDate({
        cardId: `card-spread-${i}`,
        scheduling,
        currentStudyDay,
        now,
        minOffsetDays: 1,
        maxOffsetDays: 10,
        updateInterval: false,
      });
      expect(p.offsetDays).toBeGreaterThanOrEqual(1);
      expect(p.offsetDays).toBeLessThanOrEqual(10);
      offsets.add(p.offsetDays);
    }
    expect(offsets.size).toBeGreaterThan(3);
  });
});

describe("planResetCard", () => {
  it("resets a Card back to new, clearing FSRS memory/timing while optionally restoring newPosition and zeroing reps/lapses", () => {
    const reviewed = createReviewedScheduling({
      newPosition: 42,
      reps: 9,
      lapses: 3,
      suspended: true,
    });

    const keepPosKeepCounts = planResetCard({
      scheduling: reviewed,
      restoreNewPosition: true,
      resetCounts: false,
      assignedNewPosition: 99,
    });
    expect(keepPosKeepCounts).toEqual({
      ...reviewed,
      state: "new",
      dueAt: null,
      dueDay: null,
      stepIndex: null,
      stability: null,
      difficulty: null,
      scheduledDays: null,
      lastReviewAt: null,
      lastReviewStudyDay: null,
      newPosition: 42,
      reps: 9,
      lapses: 3,
      suspended: true,
    });

    const endPosZeroCounts = planResetCard({
      scheduling: reviewed,
      restoreNewPosition: false,
      resetCounts: true,
      assignedNewPosition: 99,
    });
    expect(endPosZeroCounts.state).toBe("new");
    expect(endPosZeroCounts.newPosition).toBe(99);
    expect(endPosZeroCounts.reps).toBe(0);
    expect(endPosZeroCounts.lapses).toBe(0);
    expect(endPosZeroCounts.stability).toBeNull();
    expect(endPosZeroCounts.difficulty).toBeNull();
    expect(endPosZeroCounts.dueDay).toBeNull();
    expect(endPosZeroCounts.dueAt).toBeNull();
    expect(endPosZeroCounts.stepIndex).toBeNull();
    expect(endPosZeroCounts.lastReviewAt).toBeNull();
    expect(endPosZeroCounts.lastReviewStudyDay).toBeNull();
  });
});
