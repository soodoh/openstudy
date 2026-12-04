import { describe, expect, test } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type ReviewRating,
  type SchedulingState,
  validateReviewInput,
  validateSchedulingState,
} from "@openstudy/domain";
import {
  computeRetrievability,
  previewRatings,
  type ScheduleContext,
  scheduleReview,
} from "./index";

const UTC_PREFS = { timezone: "UTC", dayRolloverHour: 4 } as const;

function makeContext(
  now: number,
  presetOverrides: Partial<DeckPresetConfig> = {},
  extra: Partial<Omit<ScheduleContext, "now" | "preset">> = {},
): ScheduleContext {
  return {
    now,
    studyDayContext: extra.studyDayContext ?? UTC_PREFS,
    preset: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      ...presetOverrides,
    },
    examDeadline: extra.examDeadline,
    loadByDay: extra.loadByDay,
    enableFuzz: extra.enableFuzz,
  };
}

describe("FSRS-6 core engine, learning steps & deterministic previews", () => {
  test("supports 17, 19, and 21-parameter FSRS weights and computes Retrievability", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const weights21 = DEFAULT_DECK_PRESET_CONFIG.fsrsWeights;
    const weights19 = weights21.slice(0, 19);
    const weights17 = weights21.slice(0, 17);

    const card = {
      id: "card-weights",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: createInitialSchedulingState(0),
    };

    for (const weights of [weights17, weights19, weights21]) {
      const ctx = makeContext(now, { fsrsWeights: weights });
      const res = scheduleReview({ card, rating: 4, durationMs: 2500, context: ctx });
      expect(res.nextScheduling.state).toBe("review");
      expect(res.nextScheduling.stability).toBeGreaterThan(0);
      expect(res.nextScheduling.difficulty).toBeGreaterThanOrEqual(1);
      expect(res.nextScheduling.difficulty).toBeLessThanOrEqual(10);
      expect(res.nextScheduling.dueDay).not.toBeNull();
      expect(res.nextScheduling.dueAt).toBeNull();

      const r0 = computeRetrievability(res.nextScheduling, ctx.preset, "2026-06-15");
      const r5 = computeRetrievability(res.nextScheduling, ctx.preset, "2026-06-20");
      expect(r0).toBe(1);
      expect(r5).not.toBeNull();
      if (r5 !== null) {
        expect(r5).toBeGreaterThan(0);
        expect(r5).toBeLessThan(1);
      }
    }

    // Uninitialized new card has null Retrievability
    expect(
      computeRetrievability(
        createInitialSchedulingState(0),
        DEFAULT_DECK_PRESET_CONFIG,
        "2026-06-15",
      ),
    ).toBeNull();
  });

  test("produces bit-for-bit identical schedules between rating previews and committed reviews", () => {
    const now = Date.UTC(2026, 5, 15, 12, 0, 0);
    const reviewCardState: SchedulingState = {
      ...createInitialSchedulingState(0),
      state: "review",
      dueAt: null,
      dueDay: "2026-06-15",
      stability: 12.5,
      difficulty: 5.2,
      reps: 6,
      lapses: 1,
      scheduledDays: 10,
      lastReviewAt: Date.UTC(2026, 5, 5, 12, 0, 0),
      lastReviewStudyDay: "2026-06-05",
    };
    const card = {
      id: "card-preview-parity",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: reviewCardState,
    };

    const ctx = makeContext(now, {}, { loadByDay: { "2026-07-10": 5, "2026-07-12": 1 } });
    const previews1 = previewRatings(card, ctx);
    const previews2 = previewRatings(card, ctx);

    for (const rating of [1, 2, 3, 4] as const satisfies readonly ReviewRating[]) {
      expect(previews1[rating]).toEqual(previews2[rating]);

      const committed = scheduleReview({
        card,
        rating,
        durationMs: 3200,
        context: ctx,
      });

      expect(committed.nextScheduling).toEqual(previews1[rating].nextScheduling);
      expect(committed.kind).toBe("review");
      expect(committed.elapsedDays).toBe(10);
      expect(committed.scheduledDaysBefore).toBe(10);
    }

    // Monotonic review intervals: Hard <= Good <= Easy
    const hardDays = previews1[2].intervalDays ?? 0;
    const goodDays = previews1[3].intervalDays ?? 0;
    const easyDays = previews1[4].intervalDays ?? 0;
    expect(hardDays).toBeGreaterThan(0);
    expect(hardDays).toBeLessThanOrEqual(goodDays);
    expect(goodDays).toBeLessThanOrEqual(easyDays);
  });

  test("applies learning steps: Hard step-1 average, single-step 1.5x capped at +1d, later-step repeat, and Easy graduation", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);

    // Multi-step [1m, 10m]:
    // Step 0 (New): Again=1m (step 0), Hard=(1+10)/2=5.5m (step 0), Good=10m (step 1), Easy=graduate review
    const multiCtx = makeContext(now, { learningStepsMinutes: [1, 10] });
    const newCard = {
      id: "card-steps-multi",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: createInitialSchedulingState(0),
    };
    const multiStep0 = previewRatings(newCard, multiCtx);

    expect(multiStep0[1].nextScheduling.state).toBe("learning");
    expect(multiStep0[1].nextScheduling.stepIndex).toBe(0);
    expect(multiStep0[1].nextScheduling.dueAt).toBe(now + 1 * 60_000);
    expect(multiStep0[1].nextScheduling.dueDay).toBeNull();

    expect(multiStep0[2].nextScheduling.state).toBe("learning");
    expect(multiStep0[2].nextScheduling.stepIndex).toBe(0);
    expect(multiStep0[2].nextScheduling.dueAt).toBe(now + 5.5 * 60_000);

    expect(multiStep0[3].nextScheduling.state).toBe("learning");
    expect(multiStep0[3].nextScheduling.stepIndex).toBe(1);
    expect(multiStep0[3].nextScheduling.dueAt).toBe(now + 10 * 60_000);

    expect(multiStep0[4].nextScheduling.state).toBe("review");
    expect(multiStep0[4].nextScheduling.dueAt).toBeNull();
    expect(multiStep0[4].nextScheduling.dueDay).not.toBeNull();
    expect(multiStep0[4].nextScheduling.stepIndex).toBeNull();

    // Step 1 (learning, stepIndex=1): Again=1m (step 0), Hard=repeat step 1 (10m, step 1), Good=graduate, Easy=graduate (>= Good)
    const step1Card = { ...newCard, scheduling: multiStep0[3].nextScheduling };
    const multiStep1 = previewRatings(
      step1Card,
      makeContext(now + 10 * 60_000, { learningStepsMinutes: [1, 10] }),
    );

    expect(multiStep1[1].nextScheduling.stepIndex).toBe(0);
    expect(multiStep1[1].nextScheduling.dueAt).toBe(now + 11 * 60_000);
    expect(multiStep1[2].nextScheduling.stepIndex).toBe(1);
    expect(multiStep1[2].nextScheduling.dueAt).toBe(now + 20 * 60_000);
    expect(multiStep1[3].nextScheduling.state).toBe("review");
    expect(multiStep1[4].nextScheduling.state).toBe("review");
    expect(multiStep1[4].intervalDays ?? 0).toBeGreaterThanOrEqual(multiStep1[3].intervalDays ?? 0);

    // Single short step [10m]: Hard = 1.5x = 15m
    const singleShort = previewRatings(newCard, makeContext(now, { learningStepsMinutes: [10] }));
    expect(singleShort[2].nextScheduling.dueAt).toBe(now + 15 * 60_000);

    // Single long step [3d = 4320m]: 1.5x = 4.5d (6480m), capped at step + 1d = 4d (5760m) -> DayLearn (+4 days)
    const singleLong = previewRatings(newCard, makeContext(now, { learningStepsMinutes: [4320] }));
    expect(singleLong[2].nextScheduling.state).toBe("learning");
    expect(singleLong[2].nextScheduling.dueAt).toBeNull();
    expect(singleLong[2].nextScheduling.dueDay).toBe("2026-06-19"); // 2026-06-15 + 4d (capped at 3d + 1d)
  });

  test("converts intraday steps crossing Study Day rollover into interday DayLearn", () => {
    // 03:55 UTC with dayRolloverHour=4 -> Study Day 2026-06-14; rollover is in 5 minutes (04:00 UTC)
    const now = Date.UTC(2026, 5, 15, 3, 55, 0);
    const ctx = makeContext(now, { learningStepsMinutes: [1, 10] });
    const card = {
      id: "card-rollover-cross",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: createInitialSchedulingState(0),
    };

    const previews = previewRatings(card, ctx);

    // Again (1m -> 03:56 UTC) stays in Study Day 2026-06-14 -> intraday dueAt
    expect(previews[1].nextScheduling.state).toBe("learning");
    expect(previews[1].nextScheduling.dueAt).toBe(now + 60_000);
    expect(previews[1].nextScheduling.dueDay).toBeNull();
    expect(previews[1].intervalKind).toBe("intraday");

    // Good (10m -> 04:05 UTC) crosses into Study Day 2026-06-15 -> interday DayLearn dueDay!
    expect(previews[3].nextScheduling.state).toBe("learning");
    expect(previews[3].nextScheduling.dueAt).toBeNull();
    expect(previews[3].nextScheduling.dueDay).toBe("2026-06-15");
    expect(previews[3].intervalKind).toBe("interday");
  });

  test("delegates short-term intraday scheduling to FSRS-6 when learningSteps/relearningSteps are empty", () => {
    const now = Date.UTC(2026, 5, 15, 8, 0, 0);
    const ctx = makeContext(now, {
      learningStepsMinutes: [],
      relearningStepsMinutes: [],
      enableShortTerm: true,
    });
    const newCard = {
      id: "card-empty-steps",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: createInitialSchedulingState(0),
    };

    const previews = previewRatings(newCard, ctx);

    // FSRS-6 default w[0] = 0.212 days (~5h 5m < 1d), so Again stays intraday learning managed by FSRS-6
    expect(previews[1].nextScheduling.state).toBe("learning");
    expect(previews[1].nextScheduling.stepIndex).toBeNull();
    const againDueAt = previews[1].nextScheduling.dueAt;
    expect(againDueAt).not.toBeNull();
    if (againDueAt !== null) {
      expect(againDueAt).toBeGreaterThan(now);
      expect(againDueAt).toBeLessThan(now + 24 * 3_600_000);
    }

    // Good (w[2] = 2.3065d >= 1d) and Easy (w[3] = 8.2956d >= 1d) graduate immediately to review
    expect(previews[3].nextScheduling.state).toBe("review");
    expect(previews[3].nextScheduling.dueDay).not.toBeNull();
    expect(previews[4].nextScheduling.state).toBe("review");
    expect(previews[4].intervalDays ?? 0).toBeGreaterThan(previews[3].intervalDays ?? 0);

    // Same-day follow-up review uses FSRS-6 short-term stability growth (elapsedDays === 0)
    const afterAgain = scheduleReview({ card: newCard, rating: 1, durationMs: 1000, context: ctx });
    const laterSameDay = afterAgain.nextScheduling.dueAt ?? now + 60_000;
    const secondReview = scheduleReview({
      card: { ...newCard, scheduling: afterAgain.nextScheduling },
      rating: 3,
      durationMs: 1000,
      context: makeContext(laterSameDay, {
        learningStepsMinutes: [],
        relearningStepsMinutes: [],
        enableShortTerm: true,
      }),
    });
    expect(secondReview.elapsedDays).toBe(0);
    expect(secondReview.nextScheduling.stability ?? 0).toBeGreaterThan(
      afterAgain.nextScheduling.stability ?? 0,
    );
  });

  test("completes full review -> Again -> multi-step relearning -> Good -> review lifecycle and passes domain validators", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const preset = { relearningStepsMinutes: [10, 30] };
    const reviewCard = {
      id: "card-relearn-cycle",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: {
        ...createInitialSchedulingState(0),
        state: "review" as const,
        dueDay: "2026-06-15",
        stability: 14,
        difficulty: 5.5,
        reps: 5,
        lapses: 0,
        scheduledDays: 14,
        lastReviewAt: Date.UTC(2026, 5, 1, 10, 0, 0),
        lastReviewStudyDay: "2026-06-01",
      },
    };

    // 1. Lapse: review -> Again enters relearning step 0 (10m) and increments lapses to 1
    const lapsed = scheduleReview({
      card: reviewCard,
      rating: 1,
      durationMs: 3500,
      context: makeContext(now, preset),
    });
    expect(lapsed.kind).toBe("review");
    expect(lapsed.nextScheduling.state).toBe("relearning");
    expect(lapsed.nextScheduling.stepIndex).toBe(0);
    expect(lapsed.nextScheduling.dueAt).toBe(now + 10 * 60_000);
    expect(lapsed.nextScheduling.lapses).toBe(1);
    expect(validateSchedulingState(lapsed.nextScheduling).ok).toBe(true);
    expect(
      validateReviewInput({
        id: "rev-lapse",
        cardId: reviewCard.id,
        attemptId: null,
        reviewedAt: lapsed.reviewedAt,
        studyDay: lapsed.studyDay,
        kind: lapsed.kind,
        rating: lapsed.rating,
        durationMs: lapsed.durationMs,
        cardStateBefore: lapsed.cardStateBefore,
        scheduledDaysBefore: lapsed.scheduledDaysBefore,
        elapsedDays: lapsed.elapsedDays,
        undoneAt: null,
        stateBefore: lapsed.stateBefore,
      }).ok,
    ).toBe(true);

    // 2. Step 0 -> Good advances to step 1 (30m) with kind="relearn", lapses unchanged
    const step1 = scheduleReview({
      card: { ...reviewCard, scheduling: lapsed.nextScheduling },
      rating: 3,
      durationMs: 2000,
      context: makeContext(now + 10 * 60_000, preset),
    });
    expect(step1.kind).toBe("relearn");
    expect(step1.nextScheduling.state).toBe("relearning");
    expect(step1.nextScheduling.stepIndex).toBe(1);
    expect(step1.nextScheduling.dueAt).toBe(now + 40 * 60_000);
    expect(step1.nextScheduling.lapses).toBe(1);
    expect(validateSchedulingState(step1.nextScheduling).ok).toBe(true);

    // 3. Step 1 -> Good graduates back to review with interday dueDay
    const graduated = scheduleReview({
      card: { ...reviewCard, scheduling: step1.nextScheduling },
      rating: 3,
      durationMs: 1800,
      context: makeContext(now + 40 * 60_000, preset),
    });
    expect(graduated.kind).toBe("relearn");
    expect(graduated.nextScheduling.state).toBe("review");
    expect(graduated.nextScheduling.dueAt).toBeNull();
    expect(graduated.nextScheduling.dueDay).not.toBeNull();
    expect(graduated.nextScheduling.stepIndex).toBeNull();
    expect(graduated.nextScheduling.lapses).toBe(1);
    expect(validateSchedulingState(graduated.nextScheduling).ok).toBe(true);
  });

  test("caps durationMs at maxAnswerSeconds * 1000 and clamps negative durations to 0", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const ctx = makeContext(now, { maxAnswerSeconds: 45 });
    const card = {
      id: "card-duration",
      noteId: "note-1",
      deckId: "deck-1",
      scheduling: createInitialSchedulingState(0),
    };

    const capped = scheduleReview({ card, rating: 3, durationMs: 120_000, context: ctx });
    expect(capped.durationMs).toBe(45_000);

    const normal = scheduleReview({ card, rating: 3, durationMs: 12_345, context: ctx });
    expect(normal.durationMs).toBe(12_345);

    const clampedNegative = scheduleReview({ card, rating: 3, durationMs: -500, context: ctx });
    expect(clampedNegative.durationMs).toBe(0);
  });
});
