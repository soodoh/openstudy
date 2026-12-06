import { describe, expect, test } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buildStudyQueue,
  computeDeckSubtreeCounts,
  resolveEffectiveDeckConfig,
  type SchedulerCardInput,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
  summarizeDailyUsageFromReviews,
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

describe("Effective presets, queue priority, display sort orders & Limits Start From Top", () => {
  test("resolves effective deck config with today-only/permanent limit overrides, desiredRetention override, and cascading Exam Deadline", () => {
    const basePreset = makePreset("p-default", {
      desiredRetention: 0.9,
      newPerDay: 20,
      reviewsPerDay: 200,
    });
    const rootDeck = makeDeck("d-root", null, "p-default", {
      overrides: {
        examDeadline: { targetDate: "2026-07-01", leadTimeDays: 2 },
      },
    });
    const childDeck = makeDeck("d-child", "d-root", "p-default", {
      overrides: {
        desiredRetention: 0.94,
        dailyLimits: { newPerDay: 50, studyDay: "2026-06-15" },
      },
    });
    const grandChildDeck = makeDeck("d-grand", "d-child", "p-default", {
      overrides: {
        desiredRetention: null,
        examDeadline: { targetDate: "2026-06-25", leadTimeDays: 1 },
        dailyLimits: { reviewsPerDay: 80 }, // permanent override (no studyDay)
      },
    });

    const decksById = new Map([rootDeck, childDeck, grandChildDeck].map((d) => [d.id, d]));
    const presetsById = new Map([[basePreset.id, basePreset]]);

    // Today = 2026-06-15: child inherits root's Exam Deadline and gets today-only newPerDay=50
    const childToday = resolveEffectiveDeckConfig("d-child", decksById, presetsById, "2026-06-15");
    expect(childToday.preset.desiredRetention).toBe(0.94);
    expect(childToday.dailyLimits).toEqual({ newPerDay: 50, reviewsPerDay: 200 });
    expect(childToday.examDeadline).toEqual({ targetDate: "2026-07-01", leadTimeDays: 2 });

    // Next day = 2026-06-16: child's today-only override expires back to preset default 20
    const childTomorrow = resolveEffectiveDeckConfig(
      "d-child",
      decksById,
      presetsById,
      "2026-06-16",
    );
    expect(childTomorrow.dailyLimits).toEqual({ newPerDay: 20, reviewsPerDay: 200 });

    // Grandchild overrides Exam Deadline and has permanent reviewsPerDay=80
    const grandConfig = resolveEffectiveDeckConfig("d-grand", decksById, presetsById, "2026-06-16");
    expect(grandConfig.preset.desiredRetention).toBe(0.9);
    expect(grandConfig.examDeadline).toEqual({ targetDate: "2026-06-25", leadTimeDays: 1 });
    expect(grandConfig.dailyLimits).toEqual({ newPerDay: 20, reviewsPerDay: 80 });
  });

  test("layers verified today-only limits over permanent limits per field until receiving rollover", () => {
    const preset = makePreset("preset", { newPerDay: 20, reviewsPerDay: 200 });
    const deck = makeDeck("deck", null, preset.id, {
      overrides: {
        dailyLimits: { newPerDay: 12, reviewsPerDay: 80 },
        todayDailyLimits: { newPerDay: 0, studyDay: "2026-01-08" },
      },
    });
    const resolve = (day: string) =>
      resolveEffectiveDeckConfig(
        deck.id,
        new Map([[deck.id, deck]]),
        new Map([[preset.id, preset]]),
        day,
      ).dailyLimits;
    expect(resolve("2026-01-08")).toEqual({ newPerDay: 0, reviewsPerDay: 80 });
    expect(resolve("2026-01-09")).toEqual({ newPerDay: 12, reviewsPerDay: 80 });
  });

  test("excludes suspended, buried (until rollover), filteredDeckId, and trashed Cards from Home Deck queues", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const presets = [makePreset("p1")];
    const decks = [makeDeck("d1", null, "p1")];
    const cards: SchedulerCardInput[] = [
      makeCard("c-eligible", "d1", { state: "new", newPosition: 1 }),
      makeCard("c-suspended", "d1", { state: "new", newPosition: 2, suspended: true }),
      makeCard("c-buried-today", "d1", {
        state: "new",
        newPosition: 3,
        buriedUntilDay: "2026-06-15",
        buryKind: "sibling",
      }),
      makeCard("c-buried-expired", "d1", {
        state: "new",
        newPosition: 4,
        buriedUntilDay: "2026-06-14",
        buryKind: "manual",
      }),
      makeCard("c-filtered", "d1", { state: "new", newPosition: 5, filteredDeckId: "fd-1" }),
      makeCard("c-trashed", "d1", { state: "new", newPosition: 6 }, { trashedAt: now }),
    ];

    const queue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });

    expect(queue.items.map((item) => item.cardId)).toEqual(["c-eligible", "c-buried-expired"]);
    expect(queue.counts).toEqual({ newCount: 2, learnCount: 0, dueCount: 0, totalDue: 2 });
  });

  test("orders queue priority: due intraday -> interday/review/new (with newCardMix) -> learn-ahead intraday -> waiting", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const decks = [makeDeck("d1", null, "p1")];
    const baseCards: SchedulerCardInput[] = [
      makeCard("c-intraday-due-2", "d1", { state: "learning", dueAt: now - 10_000, stepIndex: 0 }),
      makeCard("c-intraday-due-1", "d1", {
        state: "relearning",
        dueAt: now - 30_000,
        stepIndex: 0,
      }),
      makeCard("c-daylearn", "d1", {
        state: "learning",
        dueAt: null,
        dueDay: "2026-06-15",
        stepIndex: 1,
      }),
      makeCard("c-review-1", "d1", {
        state: "review",
        dueDay: "2026-06-14",
        stability: 10,
        difficulty: 5,
        reps: 4,
        scheduledDays: 10,
        lastReviewStudyDay: "2026-06-04",
      }),
      makeCard("c-review-2", "d1", {
        state: "review",
        dueDay: "2026-06-15",
        stability: 10,
        difficulty: 5,
        reps: 4,
        scheduledDays: 10,
        lastReviewStudyDay: "2026-06-05",
      }),
      makeCard("c-new-1", "d1", { state: "new", newPosition: 1 }),
      makeCard("c-new-2", "d1", { state: "new", newPosition: 2 }),
      makeCard("c-learn-ahead", "d1", {
        state: "learning",
        dueAt: now + 10 * 60_000, // within 20m learnAheadMinutes
        stepIndex: 0,
      }),
      makeCard("c-waiting-far", "d1", {
        state: "learning",
        dueAt: now + 45 * 60_000, // outside 20m learnAheadMinutes
        stepIndex: 0,
      }),
    ];

    // 1. Default newCardMix = "after_reviews"
    const afterReviews = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { newCardMix: "after_reviews", learnAheadMinutes: 20 })],
      cards: baseCards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(afterReviews.items.map((i) => i.cardId)).toEqual([
      "c-intraday-due-1",
      "c-intraday-due-2",
      "c-daylearn",
      "c-review-1",
      "c-review-2",
      "c-new-1",
      "c-new-2",
      "c-learn-ahead",
    ]);
    expect(afterReviews.nextWaitingLearningDueAt).toBe(now + 45 * 60_000);
    expect(afterReviews.waitingLearningCardIds).toEqual(["c-waiting-far"]);

    // 2. newCardMix = "before_reviews"
    const beforeReviews = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { newCardMix: "before_reviews", learnAheadMinutes: 20 })],
      cards: baseCards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(beforeReviews.items.map((i) => i.cardId)).toEqual([
      "c-intraday-due-1",
      "c-intraday-due-2",
      "c-new-1",
      "c-new-2",
      "c-daylearn",
      "c-review-1",
      "c-review-2",
      "c-learn-ahead",
    ]);

    // 3. newCardMix = "mix" interleaves new cards across interday reviews
    const mixed = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { newCardMix: "mix", learnAheadMinutes: 20 })],
      cards: baseCards,
      now,
      studyDayContext: UTC_PREFS,
    });
    const middleBuckets = mixed.items.slice(2, 7).map((i) => i.bucket);
    expect(middleBuckets.filter((b) => b === "new")).toHaveLength(2);
    expect(middleBuckets[0]).not.toBe("new"); // starts with review/daylearn stream
    expect(middleBuckets.indexOf("new")).toBeLessThan(4); // interleaved, not all at the end
  });

  test("applies display sort orders from studied Deck preset (retrievability asc/desc & deterministic random)", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const decks = [makeDeck("d1", null, "p1")];
    // Same dueDay (2026-06-15), different stability -> different retrievability:
    // c-low-r: stability 2, elapsed 10 -> lower R
    // c-high-r: stability 50, elapsed 10 -> higher R
    const cards: SchedulerCardInput[] = [
      makeCard("c-low-r", "d1", {
        state: "review",
        dueDay: "2026-06-15",
        stability: 2,
        difficulty: 6,
        reps: 5,
        scheduledDays: 10,
        lastReviewStudyDay: "2026-06-05",
      }),
      makeCard("c-high-r", "d1", {
        state: "review",
        dueDay: "2026-06-15",
        stability: 50,
        difficulty: 3,
        reps: 5,
        scheduledDays: 10,
        lastReviewStudyDay: "2026-06-05",
      }),
    ];

    const asc = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "due_then_ascending_retrievability" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(asc.items.map((i) => i.cardId)).toEqual(["c-low-r", "c-high-r"]);

    const desc = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "due_then_descending_retrievability" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(desc.items.map((i) => i.cardId)).toEqual(["c-high-r", "c-low-r"]);

    // Random sort order is deterministic for the same inputs (zero Math.random())
    const rand1 = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "random", newSortOrder: "random" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    const rand2 = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "random", newSortOrder: "random" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(rand1.items).toEqual(rand2.items);
  });

  test("enforces Anki v3 Limits Start From Top across ancestor Decks, interday DayLearn budget, and rolled-up subtree counts", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    // Root: newPerDay=5, reviewsPerDay=6
    // ChildA: newPerDay=4, reviewsPerDay=5 (has 6 new, 3 due review, 1 DayLearn)
    // ChildB: newPerDay=4, reviewsPerDay=5 (has 6 new, 4 due review)
    const presets = [
      makePreset("p-root", { newPerDay: 5, reviewsPerDay: 6, newCardsIgnoreReviewLimit: true }),
      makePreset("p-child", { newPerDay: 4, reviewsPerDay: 5, newCardsIgnoreReviewLimit: true }),
    ];
    const decks = [
      makeDeck("root", null, "p-root"),
      makeDeck("child-a", "root", "p-child"),
      makeDeck("child-b", "root", "p-child"),
    ];

    const cards: SchedulerCardInput[] = [
      // 6 new in child-a
      ...Array.from({ length: 6 }, (_, i) =>
        makeCard(`a-new-${i}`, "child-a", { state: "new", newPosition: i }),
      ),
      // 6 new in child-b
      ...Array.from({ length: 6 }, (_, i) =>
        makeCard(`b-new-${i}`, "child-b", { state: "new", newPosition: 10 + i }),
      ),
      // 1 DayLearn + 3 review in child-a
      makeCard("a-daylearn", "child-a", { state: "learning", dueAt: null, dueDay: "2026-06-15" }),
      ...Array.from({ length: 3 }, (_, i) =>
        makeCard(`a-rev-${i}`, "child-a", {
          state: "review",
          dueDay: "2026-06-15",
          stability: 5,
          difficulty: 5,
          reps: 2,
          scheduledDays: 5,
          lastReviewStudyDay: "2026-06-10",
        }),
      ),
      // 4 review in child-b
      ...Array.from({ length: 4 }, (_, i) =>
        makeCard(`b-rev-${i}`, "child-b", {
          state: "review",
          dueDay: "2026-06-15",
          stability: 5,
          difficulty: 5,
          reps: 2,
          scheduledDays: 5,
          lastReviewStudyDay: "2026-06-10",
        }),
      ),
    ];

    // Before any study today:
    const countsBefore = computeDeckSubtreeCounts({
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(countsBefore.get("child-a")).toEqual({
      newCount: 4,
      learnCount: 1,
      dueCount: 3,
      totalDue: 8,
    });
    expect(countsBefore.get("child-b")).toEqual({
      newCount: 4,
      learnCount: 0,
      dueCount: 4,
      totalDue: 8,
    });
    // Root caps combined new to 5 (NOT 8!) and combined DayLearn+review to 6 (1 DayLearn + 5 review = 6, NOT 8!)
    expect(countsBefore.get("root")).toEqual({
      newCount: 5,
      learnCount: 1,
      dueCount: 5,
      totalDue: 11,
    });

    const rootQueue = buildStudyQueue({
      targetDeckId: "root",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(rootQueue.counts).toEqual({ newCount: 5, learnCount: 1, dueCount: 5, totalDue: 11 });
    // At most 4 new from child-a and at most 5 total across root
    const admittedNewA = rootQueue.items.filter(
      (i) => i.bucket === "new" && i.homeDeckId === "child-a",
    );
    const admittedNewB = rootQueue.items.filter(
      (i) => i.bucket === "new" && i.homeDeckId === "child-b",
    );
    expect(admittedNewA.length).toBe(4);
    expect(admittedNewB.length).toBe(1);

    // After studying 3 new cards and 4 reviews in child-b today (summarized from Reviews):
    // Root remaining new = 5 - 3 = 2; Root remaining review = 6 - 4 = 2.
    // Studying child-a directly MUST obey Root's tighter remaining limits (2 new, 1 DayLearn + 1 review)!
    const reviewsToday = [
      ...Array.from({ length: 3 }, (_, i) => ({
        cardId: `b-new-${i}`,
        studyDay: "2026-06-15",
        kind: "learn" as const,
        cardStateBefore: "new" as const,
        undoneAt: null,
        stateBefore: {
          scheduling: createInitialSchedulingState(10 + i),
          buriedSiblingIds: [],
          addedLeechTag: false,
        },
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        cardId: `b-rev-${i}`,
        studyDay: "2026-06-15",
        kind: "review" as const,
        cardStateBefore: "review" as const,
        undoneAt: null,
        stateBefore: {
          scheduling: {
            ...createInitialSchedulingState(0),
            state: "review" as const,
            dueDay: "2026-06-15",
          },
          buriedSiblingIds: [],
          addedLeechTag: false,
        },
      })),
      // Undone review must be ignored!
      {
        cardId: "b-new-5",
        studyDay: "2026-06-15",
        kind: "learn" as const,
        cardStateBefore: "new" as const,
        undoneAt: now + 1000,
        stateBefore: {
          scheduling: createInitialSchedulingState(15),
          buriedSiblingIds: [],
          addedLeechTag: false,
        },
      },
    ];

    const usageByDeck = summarizeDailyUsageFromReviews(
      reviewsToday,
      new Map(cards.map((c) => [c.id, c])),
      "2026-06-15",
    );
    expect(usageByDeck.get("child-b")).toEqual({ newCount: 3, reviewCount: 4 });

    const childAQueueAfter = buildStudyQueue({
      targetDeckId: "child-a",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
      dailyUsageByDeckId: usageByDeck,
    });
    expect(childAQueueAfter.counts).toEqual({
      newCount: 2,
      learnCount: 1,
      dueCount: 1,
      totalDue: 4,
    });
  });

  test("caps remaining new cards by remaining review limit when newCardsIgnoreReviewLimit is false", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const presets = [
      makePreset("p1", {
        newPerDay: 20,
        reviewsPerDay: 10,
        newCardsIgnoreReviewLimit: false,
      }),
    ];
    const decks = [makeDeck("d1", null, "p1")];
    const cards = Array.from({ length: 15 }, (_, i) =>
      makeCard(`c-${i}`, "d1", { state: "new", newPosition: i }),
    );

    // 8 reviews already done -> remaining review limit = 2 -> new cards capped to 2!
    const usage = new Map([["d1", { newCount: 0, reviewCount: 8 }]]);
    const queue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
      dailyUsageByDeckId: usage,
    });
    expect(queue.counts.newCount).toBe(2);
    expect(queue.items).toHaveLength(2);
  });

  test("includes out-of-window intraday waiting learning cards in earliest-due order when includeWaitingLearning is true", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const presets = [makePreset("p1", { learnAheadMinutes: 10 })];
    const decks = [makeDeck("d1", null, "p1")];
    const cards: SchedulerCardInput[] = [
      makeCard("c-wait-late", "d1", {
        state: "learning",
        dueAt: now + 45 * 60_000,
        stepIndex: 1,
      }),
      makeCard("c-wait-early", "d1", {
        state: "relearning",
        dueAt: now + 25 * 60_000,
        stepIndex: 0,
      }),
    ];

    const normalQueue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(normalQueue.items).toEqual([]);
    expect(normalQueue.nextCardId).toBeNull();
    expect(normalQueue.counts).toEqual({ newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 });
    expect(normalQueue.nextWaitingLearningDueAt).toBe(now + 25 * 60_000);
    expect(normalQueue.waitingLearningCardIds).toEqual(["c-wait-early", "c-wait-late"]);

    const earlyQueue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets,
      cards,
      now,
      studyDayContext: UTC_PREFS,
      includeWaitingLearning: true,
    });
    expect(earlyQueue.items.map((item) => item.cardId)).toEqual(["c-wait-early", "c-wait-late"]);
    expect(earlyQueue.nextCardId).toBe("c-wait-early");
    expect(earlyQueue.counts).toEqual({ newCount: 0, learnCount: 2, dueCount: 0, totalDue: 2 });
    expect(earlyQueue.nextWaitingLearningDueAt).toBeNull();
    expect(earlyQueue.waitingLearningCardIds).toEqual([]);
  });

  test("sorts due reviews by ascending_intervals and descending_intervals", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const decks = [makeDeck("d1", null, "p1")];
    const cards: SchedulerCardInput[] = [
      makeCard("c-ivl-30", "d1", {
        state: "review",
        dueDay: "2026-06-14",
        scheduledDays: 30,
        stability: 30,
        difficulty: 4,
        reps: 6,
        lastReviewStudyDay: "2026-05-15",
      }),
      makeCard("c-ivl-5", "d1", {
        state: "review",
        dueDay: "2026-06-15",
        scheduledDays: 5,
        stability: 5,
        difficulty: 6,
        reps: 2,
        lastReviewStudyDay: "2026-06-10",
      }),
      makeCard("c-ivl-14", "d1", {
        state: "review",
        dueDay: "2026-06-13",
        scheduledDays: 14,
        stability: 14,
        difficulty: 5,
        reps: 4,
        lastReviewStudyDay: "2026-05-30",
      }),
    ];

    const ascQueue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "ascending_intervals" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(ascQueue.items.map((item) => item.cardId)).toEqual(["c-ivl-5", "c-ivl-14", "c-ivl-30"]);

    const descQueue = buildStudyQueue({
      targetDeckId: "d1",
      decks,
      presets: [makePreset("p1", { reviewSortOrder: "descending_intervals" })],
      cards,
      now,
      studyDayContext: UTC_PREFS,
    });
    expect(descQueue.items.map((item) => item.cardId)).toEqual(["c-ivl-30", "c-ivl-14", "c-ivl-5"]);
  });
});
