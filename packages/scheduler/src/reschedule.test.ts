import { describe, expect, test } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  FSRS_6_DEFAULT_WEIGHTS,
  type SchedulingState,
} from "@openstudy/domain";
import {
  compareStudyDays,
  getStudyDayWeekday,
  planBulkReschedule,
  type RescheduleReviewHistoryEntry,
  type SchedulerCardInput,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./index";

const UTC_PREFS = { timezone: "UTC", dayRolloverHour: 4 } as const;

function makePreset(id: string, overrides: Partial<DeckPresetConfig> = {}): SchedulerPresetInput {
  return {
    id,
    config: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      ...overrides,
    },
  };
}

function makeDeck(
  id: string,
  parentDeckId: string | null,
  presetId: string,
  extra: Partial<Pick<SchedulerDeckInput, "overrides" | "trashedAt">> = {},
): SchedulerDeckInput {
  return {
    id,
    parentDeckId,
    presetId,
    overrides: extra.overrides ?? {},
    trashedAt: extra.trashedAt ?? null,
  };
}

function makeCard(
  id: string,
  deckId: string,
  schedulingOverrides: Partial<SchedulingState> = {},
  extra: { noteId?: string; trashedAt?: number | null } = {},
): SchedulerCardInput {
  return {
    id,
    noteId: extra.noteId ?? `note-${id}`,
    deckId,
    scheduling: {
      ...createInitialSchedulingState(0),
      ...schedulingOverrides,
    },
    trashedAt: extra.trashedAt ?? null,
  };
}

describe("Bulk Reschedule planner (memory_state & replay_history)", () => {
  test("memory_state mode shortens due dates when desiredRetention increases, caps maximumInterval, and skips ineligible cards", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0); // 2026-06-15
    const presets = [
      makePreset("p-1", {
        desiredRetention: 0.96,
        maximumInterval: 15,
      }),
    ];
    const decks = [makeDeck("d-1", null, "p-1")];
    const cards: SchedulerCardInput[] = [
      makeCard("c-review-1", "d-1", {
        state: "review",
        stability: 40,
        difficulty: 5,
        reps: 5,
        scheduledDays: 40,
        lastReviewAt: Date.UTC(2026, 5, 5, 10, 0, 0),
        lastReviewStudyDay: "2026-06-05",
        dueDay: "2026-07-15",
      }),
      makeCard("c-review-2", "d-1", {
        state: "review",
        stability: 12,
        difficulty: 5,
        reps: 3,
        scheduledDays: 12,
        lastReviewAt: Date.UTC(2026, 5, 10, 10, 0, 0),
        lastReviewStudyDay: "2026-06-10",
        dueDay: "2026-06-22",
      }),
      // Ineligible cards: new, suspended, filtered, trashed
      makeCard("c-new", "d-1", { state: "new", newPosition: 1 }),
      makeCard("c-suspended", "d-1", {
        state: "review",
        stability: 40,
        difficulty: 5,
        reps: 5,
        scheduledDays: 40,
        lastReviewStudyDay: "2026-06-05",
        dueDay: "2026-07-15",
        suspended: true,
      }),
      makeCard("c-filtered", "d-1", {
        state: "review",
        stability: 40,
        difficulty: 5,
        reps: 5,
        scheduledDays: 40,
        lastReviewStudyDay: "2026-06-05",
        dueDay: "2026-07-15",
        filteredDeckId: "fd-1",
      }),
      makeCard(
        "c-trashed",
        "d-1",
        {
          state: "review",
          stability: 40,
          difficulty: 5,
          reps: 5,
          scheduledDays: 40,
          lastReviewStudyDay: "2026-06-05",
          dueDay: "2026-07-15",
        },
        { trashedAt: now - 1000 },
      ),
    ];

    const plan = planBulkReschedule({
      presetId: "p-1",
      mode: "memory_state",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });

    expect(plan.mode).toBe("memory_state");
    expect(plan.studyDay).toBe("2026-06-15");
    expect(plan.totalEvaluatedCount).toBe(2);
    expect(plan.affectedCount).toBe(2);
    expect(plan.movedEarlierCount).toBe(2);
    expect(plan.movedLaterCount).toBe(0);
    expect(plan.averageShiftDays).toBeLessThan(0);

    const c1Change = plan.changes.find((c) => c.cardId === "c-review-1");
    expect(c1Change).toBeDefined();
    expect(c1Change?.newIntervalDays).toBeLessThanOrEqual(15);
    expect(compareStudyDays(c1Change?.nextScheduling.dueDay ?? "", "2026-07-15")).toBeLessThan(0);

    // Card 2 had stability=12 with desiredRetention=0.96 -> interval ~4-5d from 2026-06-10 -> due on/before 2026-06-15
    expect(plan.becameDueTodayOrOverdueCount).toBeGreaterThanOrEqual(1);
  });

  test("memory_state mode honors Easy Days weekday weights and Exam Deadline precedence", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0); // Monday 2026-06-15
    const presets = [
      makePreset("p-easy", {
        desiredRetention: 0.9,
        easyDays: {
          sun: 0.0,
          mon: 1.0,
          tue: 1.0,
          wed: 1.0,
          thu: 1.0,
          fri: 1.0,
          sat: 0.0,
        },
      }),
    ];
    // 2026-06-15 + 12d = 2026-06-27 (Saturday!) -> Easy Days must shift off Sat/Sun
    const decks = [
      makeDeck("d-easy", null, "p-easy"),
      makeDeck("d-exam", null, "p-easy", {
        overrides: {
          examDeadline: { targetDate: "2026-06-25", leadTimeDays: 1 },
        },
      }),
    ];
    const cards: SchedulerCardInput[] = [
      makeCard("c-weekend", "d-easy", {
        state: "review",
        stability: 12,
        difficulty: 5,
        reps: 4,
        scheduledDays: 12,
        lastReviewStudyDay: "2026-06-15",
        dueDay: "2026-06-27", // Saturday
      }),
      makeCard("c-exam-cap", "d-exam", {
        state: "review",
        stability: 30,
        difficulty: 5,
        reps: 5,
        scheduledDays: 30,
        lastReviewStudyDay: "2026-06-15",
        dueDay: "2026-07-15",
      }),
    ];

    const plan = planBulkReschedule({
      presetId: "p-easy",
      mode: "memory_state",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });

    const weekendChange = plan.changes.find((c) => c.cardId === "c-weekend");
    expect(weekendChange).toBeDefined();
    if (weekendChange?.newDueDay) {
      const weekday = getStudyDayWeekday(weekendChange.newDueDay);
      expect(weekday).not.toBe("sat");
      expect(weekday).not.toBe("sun");
    }

    const examChange = plan.changes.find((c) => c.cardId === "c-exam-cap");
    expect(examChange).toBeDefined();
    expect(compareStudyDays(examChange?.newDueDay ?? "", "2026-06-24")).toBeLessThanOrEqual(0);
  });

  test("replay_history mode replays non-undone rating Reviews with updated FSRS weights and ignores undone/cram/manual/rescheduled rows", () => {
    const now = Date.UTC(2026, 5, 20, 10, 0, 0);
    // Construct weights with a noticeably larger initial Good stability (w[2] = 6.0 instead of 2.3065)
    const customWeights = [...FSRS_6_DEFAULT_WEIGHTS];
    customWeights[2] = 6.0;
    customWeights[8] = 2.4;

    const presets = [
      makePreset("p-weights", {
        fsrsWeights: customWeights,
        desiredRetention: 0.9,
      }),
    ];
    const decks = [makeDeck("d-1", null, "p-weights")];
    const cards: SchedulerCardInput[] = [
      makeCard("c-replayed", "d-1", {
        state: "review",
        stability: 2.3,
        difficulty: 5.0,
        reps: 2,
        scheduledDays: 2,
        lastReviewAt: Date.UTC(2026, 5, 18, 10, 0, 0),
        lastReviewStudyDay: "2026-06-18",
        dueDay: "2026-06-20",
      }),
    ];

    const historyByCardId = new Map<string, readonly RescheduleReviewHistoryEntry[]>([
      [
        "c-replayed",
        [
          {
            id: "r-1",
            cardId: "c-replayed",
            reviewedAt: Date.UTC(2026, 5, 15, 10, 0, 0),
            studyDay: "2026-06-15",
            kind: "learn",
            rating: 3,
            cardStateBefore: "new",
            undoneAt: null,
          },
          // Undone review -> MUST be ignored
          {
            id: "r-undone",
            cardId: "c-replayed",
            reviewedAt: Date.UTC(2026, 5, 16, 10, 0, 0),
            studyDay: "2026-06-16",
            kind: "review",
            rating: 1,
            cardStateBefore: "review",
            undoneAt: Date.UTC(2026, 5, 16, 10, 1, 0),
          },
          // Cram & rescheduled reviews -> MUST be ignored
          {
            id: "r-cram",
            cardId: "c-replayed",
            reviewedAt: Date.UTC(2026, 5, 17, 10, 0, 0),
            studyDay: "2026-06-17",
            kind: "cram",
            rating: 1,
            cardStateBefore: "review",
            undoneAt: null,
          },
          {
            id: "r-resched",
            cardId: "c-replayed",
            reviewedAt: Date.UTC(2026, 5, 17, 11, 0, 0),
            studyDay: "2026-06-17",
            kind: "rescheduled",
            rating: null,
            cardStateBefore: "review",
            undoneAt: null,
          },
          // Valid second review
          {
            id: "r-2",
            cardId: "c-replayed",
            reviewedAt: Date.UTC(2026, 5, 18, 10, 0, 0),
            studyDay: "2026-06-18",
            kind: "review",
            rating: 3,
            cardStateBefore: "review",
            undoneAt: null,
          },
        ],
      ],
    ]);

    const firstPlan = planBulkReschedule({
      presetId: "p-weights",
      mode: "replay_history",
      decks,
      presets,
      cards,
      reviewsByCardId: historyByCardId,
      now,
      studyDayContext: UTC_PREFS,
    });

    const secondPlan = planBulkReschedule({
      presetId: "p-weights",
      mode: "replay_history",
      decks,
      presets,
      cards,
      reviewsByCardId: historyByCardId,
      now,
      studyDayContext: UTC_PREFS,
    });

    // Deterministic output
    expect(firstPlan).toEqual(secondPlan);
    expect(firstPlan.affectedCount).toBe(1);
    const change = firstPlan.changes[0];
    expect(change).toBeDefined();
    // Replaying with much larger initial Good stability & higher growth weight increases stability & interval substantially
    expect(change?.nextScheduling.stability ?? 0).toBeGreaterThan(10);
    expect(change?.newIntervalDays ?? 0).toBeGreaterThan(10);
    expect(change?.shiftDays ?? 0).toBeGreaterThan(0);
    expect(firstPlan.movedLaterCount).toBe(1);
  });

  test("replay_history mode resets memory state at Reset / Forget boundaries (cardStateBefore === 'new')", () => {
    const now = Date.UTC(2026, 5, 25, 10, 0, 0);
    const presets = [makePreset("p-reset", { desiredRetention: 0.9 })];
    const decks = [makeDeck("d-1", null, "p-reset")];

    const sharedScheduling: Partial<SchedulingState> = {
      state: "review",
      stability: 1.0, // intentionally stale so both cards produce a material change
      difficulty: 5.0,
      reps: 1,
      scheduledDays: 1,
      lastReviewAt: Date.UTC(2026, 5, 24, 10, 0, 0),
      lastReviewStudyDay: "2026-06-24",
      dueDay: "2026-06-25",
    };

    const cardWithPreReset = makeCard("c-same-id", "d-1", sharedScheduling);
    const cardPostResetOnly = makeCard("c-same-id", "d-1", sharedScheduling);

    const postResetReviews: readonly RescheduleReviewHistoryEntry[] = [
      {
        id: "r-post-1",
        cardId: "c-same-id",
        reviewedAt: Date.UTC(2026, 5, 24, 10, 0, 0),
        studyDay: "2026-06-24",
        kind: "learn",
        rating: 3,
        cardStateBefore: "new",
        undoneAt: null,
      },
    ];

    const fullHistoryWithReset: readonly RescheduleReviewHistoryEntry[] = [
      // Pre-reset history that built very high stability
      {
        id: "r-pre-1",
        cardId: "c-same-id",
        reviewedAt: Date.UTC(2026, 4, 1, 10, 0, 0),
        studyDay: "2026-05-01",
        kind: "learn",
        rating: 4,
        cardStateBefore: "new",
        undoneAt: null,
      },
      {
        id: "r-pre-2",
        cardId: "c-same-id",
        reviewedAt: Date.UTC(2026, 4, 15, 10, 0, 0),
        studyDay: "2026-05-15",
        kind: "review",
        rating: 4,
        cardStateBefore: "review",
        undoneAt: null,
      },
      {
        id: "r-pre-3",
        cardId: "c-same-id",
        reviewedAt: Date.UTC(2026, 5, 10, 10, 0, 0),
        studyDay: "2026-06-10",
        kind: "review",
        rating: 4,
        cardStateBefore: "review",
        undoneAt: null,
      },
      // Manual reset review logged by card.reset
      {
        id: "r-reset",
        cardId: "c-same-id",
        reviewedAt: Date.UTC(2026, 5, 20, 10, 0, 0),
        studyDay: "2026-06-20",
        kind: "manual",
        rating: null,
        cardStateBefore: "review",
        undoneAt: null,
      },
      // Post-reset re-learning starts from cardStateBefore === "new"
      ...postResetReviews,
    ];

    const planWithReset = planBulkReschedule({
      presetId: "p-reset",
      mode: "replay_history",
      decks,
      presets,
      cards: [cardWithPreReset],
      reviewsByCardId: new Map([["c-same-id", fullHistoryWithReset]]),
      now,
      studyDayContext: UTC_PREFS,
      enableFuzz: false,
    });

    const planPostResetOnly = planBulkReschedule({
      presetId: "p-reset",
      mode: "replay_history",
      decks,
      presets,
      cards: [cardPostResetOnly],
      reviewsByCardId: new Map([["c-same-id", postResetReviews]]),
      now,
      studyDayContext: UTC_PREFS,
      enableFuzz: false,
    });

    expect(planWithReset.changes).toHaveLength(1);
    expect(planPostResetOnly.changes).toHaveLength(1);
    expect(planWithReset.changes[0]?.nextScheduling).toEqual(
      planPostResetOnly.changes[0]?.nextScheduling,
    );
  });
});
