import { describe, expect, test } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type EasyDaysWeights,
  type ExamDeadline,
} from "@openstudy/domain";
import {
  addStudyDays,
  computeDeckExamDeadlineMetrics,
  previewRatings,
  resolveEffectiveDeckConfig,
  resolveEffectiveExamDeadline,
  resolveInheritedExamDeadline,
  type SchedulerCardInput,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
  scheduleReview,
} from "./index";

const STUDY_DAY_CTX = { timezone: "UTC", dayRolloverHour: 4 } as const;
// 2026-06-01 12:00 UTC -> StudyDay "2026-06-01"
const NOW_JUNE_1 = Date.UTC(2026, 5, 1, 12, 0, 0);

function makePreset(id: string, overrides?: Partial<DeckPresetConfig>): SchedulerPresetInput {
  return {
    id,
    config: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      ...overrides,
    },
  };
}

function makeDeck(id: string, opts?: Partial<Omit<SchedulerDeckInput, "id">>): SchedulerDeckInput {
  return {
    id,
    parentDeckId: opts?.parentDeckId ?? null,
    presetId: opts?.presetId ?? "p-default",
    overrides: opts?.overrides ?? {},
    trashedAt: opts?.trashedAt ?? null,
  };
}

function makeCard(
  id: string,
  deckId: string,
  schedulingOverrides?: Partial<ReturnType<typeof createInitialSchedulingState>>,
  trashedAt: number | null = null,
): SchedulerCardInput {
  return {
    id,
    noteId: `note-${id}`,
    deckId,
    trashedAt,
    scheduling: {
      ...createInitialSchedulingState(0),
      ...schedulingOverrides,
    },
  };
}

describe("Exam Deadline inheritance, pace metrics & scheduling precedence", () => {
  test("resolves own, inherited, and overridden Exam Deadlines across a Deck hierarchy", () => {
    const parentDeadline: ExamDeadline = { targetDate: "2026-06-20", leadTimeDays: 2 };
    const grandDeadline: ExamDeadline = { targetDate: "2026-06-12", leadTimeDays: 1 };

    const decks: SchedulerDeckInput[] = [
      makeDeck("d-root", { overrides: { examDeadline: parentDeadline } }),
      makeDeck("d-child", { parentDeckId: "d-root" }),
      makeDeck("d-grand", {
        parentDeckId: "d-child",
        overrides: { examDeadline: grandDeadline },
      }),
      makeDeck("d-unrelated"),
    ];
    const decksById = new Map(decks.map((d) => [d.id, d]));

    // Root owns its deadline and has no inherited ancestor deadline
    expect(resolveEffectiveExamDeadline("d-root", decksById)).toEqual({
      examDeadline: parentDeadline,
      sourceDeckId: "d-root",
      isInherited: false,
    });
    expect(resolveInheritedExamDeadline("d-root", decksById)).toBeNull();

    // Child inherits from root
    expect(resolveEffectiveExamDeadline("d-child", decksById)).toEqual({
      examDeadline: parentDeadline,
      sourceDeckId: "d-root",
      isInherited: true,
    });
    expect(resolveInheritedExamDeadline("d-child", decksById)).toEqual({
      examDeadline: parentDeadline,
      sourceDeckId: "d-root",
      isInherited: true,
    });

    // Grandchild overrides root's deadline while still reporting root as its inherited fallback
    expect(resolveEffectiveExamDeadline("d-grand", decksById)).toEqual({
      examDeadline: grandDeadline,
      sourceDeckId: "d-grand",
      isInherited: false,
    });
    expect(resolveInheritedExamDeadline("d-grand", decksById)).toEqual({
      examDeadline: parentDeadline,
      sourceDeckId: "d-root",
      isInherited: true,
    });

    // Unrelated deck has neither
    expect(resolveEffectiveExamDeadline("d-unrelated", decksById)).toBeNull();
    expect(resolveInheritedExamDeadline("d-unrelated", decksById)).toBeNull();
  });

  test("computes accurate backlog, required daily pace, and low-newPerDay warning with Limits Start From Top", () => {
    // Today = 2026-06-01
    // Target = 2026-06-11 (daysUntilTarget = 10), leadTimeDays = 2 -> marginDate = 2026-06-09 (paceDays = 8)
    const rootDeadline: ExamDeadline = { targetDate: "2026-06-11", leadTimeDays: 2 };
    // Child overrides deadline to 2026-06-06, leadTimeDays = 1 -> marginDate = 2026-06-05 (paceDays = 4)
    const childDeadline: ExamDeadline = { targetDate: "2026-06-06", leadTimeDays: 1 };

    const presets = [
      makePreset("p-tight", { newPerDay: 2, reviewsPerDay: 200 }),
      makePreset("p-generous", { newPerDay: 20, reviewsPerDay: 200 }),
    ];

    const decks = [
      makeDeck("d-root", { presetId: "p-tight", overrides: { examDeadline: rootDeadline } }),
      makeDeck("d-child", {
        parentDeckId: "d-root",
        presetId: "p-generous",
        overrides: { examDeadline: childDeadline },
      }),
      makeDeck("d-sibling", { parentDeckId: "d-root", presetId: "p-generous" }),
      makeDeck("d-expired", {
        presetId: "p-tight",
        overrides: { examDeadline: { targetDate: "2026-06-01", leadTimeDays: 1 } },
      }),
    ];

    const cards: SchedulerCardInput[] = [];
    // 12 new cards in d-child (needs ceil(12/4) = 3 new/day; parent caps effectiveNewPerDay to 2!)
    for (let i = 0; i < 12; i += 1) {
      cards.push(makeCard(`c-child-new-${i}`, "d-child", { state: "new", newPosition: i }));
    }
    // 2 due review cards + 1 future review card + 1 suspended new card + 1 trashed new card in d-child
    cards.push(
      makeCard("c-child-due-1", "d-child", { state: "review", dueDay: "2026-06-01" }),
      makeCard("c-child-due-2", "d-child", { state: "review", dueDay: "2026-05-30" }),
      makeCard("c-child-future", "d-child", { state: "review", dueDay: "2026-06-05" }),
      makeCard("c-child-susp", "d-child", { state: "new", suspended: true }),
      makeCard("c-child-trashed", "d-child", { state: "new" }, NOW_JUNE_1 - 1000),
      // 1 buried new card in d-sibling (still part of exam backlog since burial expires tomorrow)
      makeCard("c-sib-buried-new", "d-sibling", {
        state: "new",
        buriedUntilDay: "2026-06-01",
        buryKind: "manual",
      }),
      // 1 intraday learning card in d-sibling
      makeCard("c-sib-learn", "d-sibling", {
        state: "learning",
        dueAt: NOW_JUNE_1 + 60_000,
        dueDay: null,
      }),
      // 5 new cards in expired deck
      makeCard("c-exp-1", "d-expired", { state: "new" }),
    );

    const metrics = computeDeckExamDeadlineMetrics({
      decks,
      presets,
      cards,
      now: NOW_JUNE_1,
      studyDayContext: STUDY_DAY_CTX,
    });

    // d-root rolls up d-child + d-sibling: 13 new + 3 due/learn = 16 backlog over 8 paceDays -> 2/day
    const rootMetrics = metrics.get("d-root");
    expect(rootMetrics).toEqual({
      deckId: "d-root",
      examDeadline: rootDeadline,
      sourceDeckId: "d-root",
      isInherited: false,
      isActiveFuture: true,
      daysUntilTarget: 10,
      marginDate: "2026-06-09",
      daysUntilMargin: 8,
      paceDays: 8,
      remainingNewCount: 13,
      remainingDueCount: 3,
      backlogCount: 16,
      requiredDailyPace: 2,
      requiredNewPerDay: 2,
      effectiveNewPerDay: 2,
      // 2 * 8 = 16 >= 13 -> enough to clear remaining new cards in time!
      lowNewPerDayWarning: false,
    });

    // d-child has 12 new + 2 due = 14 backlog over 4 paceDays -> 4/day total, 3 new/day needed
    // Ancestor d-root clamps effectiveNewPerDay to 2 (Limits Start From Top) -> 2 * 4 = 8 < 12 -> WARNING!
    const childMetrics = metrics.get("d-child");
    expect(childMetrics).toEqual({
      deckId: "d-child",
      examDeadline: childDeadline,
      sourceDeckId: "d-child",
      isInherited: false,
      isActiveFuture: true,
      daysUntilTarget: 5,
      marginDate: "2026-06-05",
      daysUntilMargin: 4,
      paceDays: 4,
      remainingNewCount: 12,
      remainingDueCount: 2,
      backlogCount: 14,
      requiredDailyPace: 4,
      requiredNewPerDay: 3,
      effectiveNewPerDay: 2,
      lowNewPerDayWarning: true,
    });

    // d-sibling inherits d-root's deadline
    const sibMetrics = metrics.get("d-sibling");
    expect(sibMetrics?.isInherited).toBe(true);
    expect(sibMetrics?.sourceDeckId).toBe("d-root");
    expect(sibMetrics?.remainingNewCount).toBe(1);
    expect(sibMetrics?.remainingDueCount).toBe(1);
    expect(sibMetrics?.lowNewPerDayWarning).toBe(false);

    // d-expired has targetDate === currentStudyDay -> inactive, no warning
    const expiredMetrics = metrics.get("d-expired");
    expect(expiredMetrics?.isActiveFuture).toBe(false);
    expect(expiredMetrics?.daysUntilTarget).toBe(0);
    expect(expiredMetrics?.lowNewPerDayWarning).toBe(false);
  });

  test("previewRatings and scheduleReview honor inherited Exam Deadline over Easy Days and preserve FSRS (S, D) after expiry", () => {
    // 2026-06-01 is Monday.
    // Easy Days marks ALL days before 2026-06-11 as Minimum (0.0) except 2026-06-15 (Mon),
    // while parent Deck Exam Deadline is 2026-06-11 with leadTimeDays = 1 (latestAllowedDay = 2026-06-10).
    const extremeEasyDays: EasyDaysWeights = {
      sun: 0.0,
      mon: 1.0,
      tue: 0.0,
      wed: 0.0,
      thu: 0.0,
      fri: 0.0,
      sat: 0.0,
    };
    const preset = makePreset("p-exam", {
      easyDays: extremeEasyDays,
      desiredRetention: 0.9,
    });
    const deadline: ExamDeadline = { targetDate: "2026-06-11", leadTimeDays: 1 };
    const decks = [
      makeDeck("d-parent", { presetId: "p-exam", overrides: { examDeadline: deadline } }),
      makeDeck("d-child", { parentDeckId: "d-parent", presetId: "p-exam" }),
    ];
    const decksById = new Map(decks.map((d) => [d.id, d]));
    const presetsById = new Map([[preset.id, preset]]);

    // Mature review card whose uncapped Good interval would be ~30+ days (far past 2026-06-10)
    const matureCard = {
      id: "card-exam-1",
      noteId: "note-1",
      deckId: "d-child",
      scheduling: {
        ...createInitialSchedulingState(0),
        state: "review" as const,
        dueDay: "2026-06-01",
        stability: 20,
        difficulty: 5,
        reps: 4,
        lapses: 0,
        scheduledDays: 20,
        lastReviewAt: Date.UTC(2026, 4, 12, 12, 0, 0),
        lastReviewStudyDay: "2026-05-12",
      },
    };

    const effective = resolveEffectiveDeckConfig("d-child", decksById, presetsById, "2026-06-01");
    expect(effective.examDeadline).toEqual(deadline);

    const withDeadlineCtx = {
      now: NOW_JUNE_1,
      studyDayContext: STUDY_DAY_CTX,
      preset: effective.preset,
      examDeadline: effective.examDeadline,
    };
    const withoutDeadlineCtx = {
      now: NOW_JUNE_1,
      studyDayContext: STUDY_DAY_CTX,
      preset: effective.preset,
      examDeadline: null,
    };

    const previewsWithDeadline = previewRatings(matureCard, withDeadlineCtx);
    const previewsWithoutDeadline = previewRatings(matureCard, withoutDeadlineCtx);

    // Every graduating rating (Hard/Good/Easy) MUST stay <= 2026-06-10 (deadline - margin),
    // strictly overriding Easy Days even though weekdays before deadline have 0.0 weight!
    for (const rating of [2, 3, 4] as const) {
      const capped = previewsWithDeadline[rating];
      const uncapped = previewsWithoutDeadline[rating];
      expect(capped.nextScheduling.dueDay).not.toBeNull();
      expect((capped.nextScheduling.dueDay ?? "") <= "2026-06-10").toBe(true);
      expect((uncapped.nextScheduling.dueDay ?? "") > "2026-06-10").toBe(true);
      // FSRS memory parameters (S, D) MUST NOT be corrupted by Exam Deadline capping!
      expect(capped.nextScheduling.stability).toBe(uncapped.nextScheduling.stability);
      expect(capped.nextScheduling.difficulty).toBe(uncapped.nextScheduling.difficulty);
    }

    // Committed scheduleReview MUST match previewRatings bit-for-bit
    const committed = scheduleReview({
      card: matureCard,
      rating: 3,
      durationMs: 4200,
      context: withDeadlineCtx,
    });
    expect(committed.nextScheduling).toEqual(previewsWithDeadline[3].nextScheduling);
    expect(addStudyDays("2026-06-01", committed.nextScheduling.scheduledDays ?? 0)).toBe(
      committed.nextScheduling.dueDay ?? "",
    );

    // Once targetDate arrives (2026-06-11), Exam Deadline silently deactivates
    const nowAtDeadline = Date.UTC(2026, 5, 11, 12, 0, 0);
    const afterExpiryPreview = previewRatings(matureCard, {
      ...withDeadlineCtx,
      now: nowAtDeadline,
    });
    const noDeadlineSameDayPreview = previewRatings(matureCard, {
      ...withoutDeadlineCtx,
      now: nowAtDeadline,
    });
    expect(afterExpiryPreview[3].nextScheduling).toEqual(
      noDeadlineSameDayPreview[3].nextScheduling,
    );
  });
});
