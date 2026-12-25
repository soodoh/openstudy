import { describe, expect, test } from "bun:test";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  type FilteredDeck,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buildFilteredDeckQueue,
  planReviewUndo,
  previewFilteredDeckRatings,
  type SchedulerCardInput,
  scheduleFilteredDeckReview,
  sortFilteredDeckCandidates,
  summarizeDailyUsageFromReviews,
} from "./index";

const STUDY_CTX = { timezone: "UTC", dayRolloverHour: 4 };
const NOW = Date.UTC(2026, 6, 10, 12, 0, 0); // 2026-07-10T12:00:00Z -> StudyDay 2026-07-10

function makeCard(
  id: string,
  deckId: string,
  scheduling: Partial<SchedulingState> = {},
  extra: { readonly noteId?: string; readonly createdAt?: number } = {},
): SchedulerCardInput & { readonly createdAt: number } {
  return {
    id,
    noteId: extra.noteId ?? `note-${id}`,
    deckId,
    trashedAt: null,
    createdAt: extra.createdAt ?? NOW - 86_400_000,
    scheduling: {
      ...createInitialSchedulingState(0),
      ...scheduling,
    },
  };
}

function makeFilteredDeck(overrides: Partial<FilteredDeck> = {}): FilteredDeck {
  return {
    id: "fd-1",
    collectionId: "col-1",
    name: "Focused Session",
    filters: [{ search: "is:due", limit: 50, order: "order_due" }],
    reschedule: true,
    cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
    lastBuiltAt: NOW,
    createdAt: NOW - 10_000,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("@openstudy/scheduler Filtered Deck sorting", () => {
  test("deterministically sorts candidates for all 9 FilteredDeckSortOrder modes", () => {
    const c1 = makeCard(
      "c1",
      "d1",
      {
        state: "review",
        dueDay: "2026-07-08",
        scheduledDays: 30,
        stability: 10,
        difficulty: 5,
        lapses: 1,
        reps: 5,
        lastReviewAt: NOW - 10 * 86_400_000,
        lastReviewStudyDay: "2026-06-30",
      },
      { createdAt: 3000 },
    );
    const c2 = makeCard(
      "c2",
      "d1",
      {
        state: "review",
        dueDay: "2026-07-10",
        scheduledDays: 5,
        stability: 3,
        difficulty: 7,
        lapses: 4,
        reps: 9,
        lastReviewAt: NOW - 2 * 86_400_000,
        lastReviewStudyDay: "2026-07-08",
      },
      { createdAt: 1000 },
    );
    const c3 = makeCard(
      "c3",
      "d1",
      {
        state: "new",
        newPosition: 1,
        lapses: 0,
        reps: 0,
        lastReviewAt: null,
      },
      { createdAt: 2000 },
    );

    const candidates = [c1, c2, c3];
    const presetByDeckId = new Map([["d1", DEFAULT_DECK_PRESET_CONFIG]]);
    const baseOpts = {
      currentStudyDay: "2026-07-10",
      presetByDeckId,
      fallbackPreset: DEFAULT_DECK_PRESET_CONFIG,
      randomSeed: "fd-1:2026-07-10",
    };

    expect(sortFilteredDeckCandidates(candidates, "order_due", baseOpts).map((c) => c.id)).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
    expect(
      sortFilteredDeckCandidates(candidates, "oldest_seen_first", baseOpts).map((c) => c.id),
    ).toEqual(["c3", "c1", "c2"]);
    expect(
      sortFilteredDeckCandidates(candidates, "increasing_intervals", baseOpts).map((c) => c.id),
    ).toEqual(["c3", "c2", "c1"]);
    expect(
      sortFilteredDeckCandidates(candidates, "decreasing_intervals", baseOpts).map((c) => c.id),
    ).toEqual(["c1", "c2", "c3"]);
    expect(
      sortFilteredDeckCandidates(candidates, "most_lapses", baseOpts).map((c) => c.id),
    ).toEqual(["c2", "c1", "c3"]);
    expect(
      sortFilteredDeckCandidates(candidates, "order_added", baseOpts).map((c) => c.id),
    ).toEqual(["c2", "c3", "c1"]);
    expect(
      sortFilteredDeckCandidates(candidates, "latest_added_first", baseOpts).map((c) => c.id),
    ).toEqual(["c1", "c3", "c2"]);
    // c1 elapsed 10d with S=10 has lower retrievability than c2 elapsed 2d with S=3; c3 is new (null) -> last
    expect(
      sortFilteredDeckCandidates(candidates, "relative_overdueness", baseOpts).map((c) => c.id),
    ).toEqual(["c1", "c2", "c3"]);

    const r1 = sortFilteredDeckCandidates(candidates, "random", baseOpts).map((c) => c.id);
    const r2 = sortFilteredDeckCandidates(candidates, "random", baseOpts).map((c) => c.id);
    expect(r1).toEqual(r2);
  });
});

describe("@openstudy/scheduler Filtered Deck queue & review execution", () => {
  test("Reschedule mode uses Home Deck preset, handles early/same-day FSRS-6, buries Siblings, and returns Card on graduation", () => {
    const fd = makeFilteredDeck({ id: "fd-resched", reschedule: true });
    const homePreset = {
      ...DEFAULT_DECK_PRESET_CONFIG,
      learningStepsMinutes: [1, 10],
      buryNewSiblings: true,
      buryReviewSiblings: true,
    };

    // 1. New card rated Good advances to step 2 (10m intraday) -> stays in Filtered Deck
    const newCard = makeCard("c-new", "d1", {
      state: "new",
      filteredDeckId: fd.id,
      filteredOrder: 0,
    });
    const siblingCard = makeCard("c-sib", "d2", { state: "new" }, { noteId: newCard.noteId });

    const stepResult = scheduleFilteredDeckReview({
      filteredDeck: fd,
      card: newCard,
      rating: 3,
      durationMs: 4000,
      context: { now: NOW, studyDayContext: STUDY_CTX, preset: homePreset },
      siblings: [newCard, siblingCard],
      noteTags: [],
    });

    expect(stepResult.kind).toBe("learn");
    expect(stepResult.nextScheduling.state).toBe("learning");
    expect(stepResult.nextScheduling.dueAt).toBe(NOW + 10 * 60_000);
    expect(stepResult.nextScheduling.filteredDeckId).toBe(fd.id);
    expect(stepResult.nextScheduling.filteredOrder).toBe(0);
    expect(stepResult.buriedSiblingIds).toEqual(["c-sib"]);
    expect(stepResult.stateBefore.scheduling.filteredDeckId).toBe(fd.id);

    // 2. Same card rated Good again graduates to review -> returns to Home Deck!
    const gradResult = scheduleFilteredDeckReview({
      filteredDeck: fd,
      card: { ...newCard, scheduling: stepResult.nextScheduling },
      rating: 3,
      durationMs: 3000,
      context: { now: NOW + 10 * 60_000, studyDayContext: STUDY_CTX, preset: homePreset },
      siblings: [newCard, siblingCard],
      noteTags: [],
    });

    expect(gradResult.nextScheduling.state).toBe("review");
    expect(gradResult.nextScheduling.dueDay).not.toBeNull();
    expect(gradResult.nextScheduling.filteredDeckId).toBeNull();
    expect(gradResult.nextScheduling.filteredOrder).toBeNull();
    expect(gradResult.nextScheduling.filteredCramDueAt).toBeNull();

    // 3. Review card studied early (3d elapsed vs 10d scheduled) uses actual elapsedDays=3 & returns on Good
    const earlyReviewCard = makeCard("c-early", "d1", {
      state: "review",
      dueDay: "2026-07-17",
      scheduledDays: 10,
      stability: 10,
      difficulty: 5,
      reps: 3,
      lapses: 0,
      lastReviewAt: NOW - 3 * 86_400_000,
      lastReviewStudyDay: "2026-07-07",
      filteredDeckId: fd.id,
      filteredOrder: 1,
    });
    const earlyResult = scheduleFilteredDeckReview({
      filteredDeck: fd,
      card: earlyReviewCard,
      rating: 3,
      durationMs: 2500,
      context: { now: NOW, studyDayContext: STUDY_CTX, preset: homePreset },
      siblings: [earlyReviewCard],
      noteTags: [],
    });
    expect(earlyResult.kind).toBe("review");
    expect(earlyResult.elapsedDays).toBe(3);
    expect(earlyResult.nextScheduling.filteredDeckId).toBeNull();
    expect(earlyResult.nextScheduling.reps).toBe(4);

    // Undo restores the Card back into the Filtered Deck
    const undoPlan = planReviewUndo({
      review: {
        id: "rev-early",
        cardId: earlyReviewCard.id,
        undoneAt: null,
        stateBefore: earlyResult.stateBefore,
      },
      undoneAt: NOW + 5000,
    });
    expect(undoPlan.restoredScheduling.filteredDeckId).toBe(fd.id);
    expect(undoPlan.restoredScheduling.filteredOrder).toBe(1);
    expect(undoPlan.restoredScheduling.reps).toBe(3);
  });

  test("Cram mode uses configured filteredCramDueAt repeat delays, exits on Easy, logs kind='cram', and leaves FSRS, lapses, limits, and Siblings untouched", () => {
    const fd = makeFilteredDeck({
      id: "fd-cram",
      reschedule: false,
      cramDelays: { againMinutes: 2, hardMinutes: 7, goodMinutes: 15 },
    });

    const reviewCard = makeCard("c-rev", "d1", {
      state: "review",
      dueDay: "2026-07-20",
      scheduledDays: 14,
      stability: 14.5,
      difficulty: 4.8,
      reps: 6,
      lapses: 2,
      lastReviewAt: NOW - 4 * 86_400_000,
      lastReviewStudyDay: "2026-07-06",
      filteredDeckId: fd.id,
      filteredOrder: 0,
      filteredCramDueAt: null,
    });
    const siblingCard = makeCard("c-sib", "d1", { state: "new" }, { noteId: reviewCard.noteId });

    const previews = previewFilteredDeckRatings({
      filteredDeck: fd,
      card: reviewCard,
      context: { now: NOW, studyDayContext: STUDY_CTX, preset: DEFAULT_DECK_PRESET_CONFIG },
    });
    expect(previews[1].delayMs).toBe(2 * 60_000);
    expect(previews[2].delayMs).toBe(7 * 60_000);
    expect(previews[3].delayMs).toBe(15 * 60_000);
    expect(previews[4].intervalKind).toBe("exit");
    expect(previews[4].nextScheduling.filteredDeckId).toBeNull();

    // Rating Again in Cram sets filteredCramDueAt, NEVER increments lapses/reps, NEVER mutates FSRS, NEVER buries siblings
    const cramAgain = scheduleFilteredDeckReview({
      filteredDeck: fd,
      card: reviewCard,
      rating: 1,
      durationMs: 3500,
      context: { now: NOW, studyDayContext: STUDY_CTX, preset: DEFAULT_DECK_PRESET_CONFIG },
      siblings: [reviewCard, siblingCard],
      noteTags: [],
    });
    expect(cramAgain.kind).toBe("cram");
    expect(cramAgain.buriedSiblingIds).toEqual([]);
    expect(cramAgain.leechTriggered).toBe(false);
    expect(cramAgain.nextScheduling.filteredDeckId).toBe(fd.id);
    expect(cramAgain.nextScheduling.filteredCramDueAt).toBe(NOW + 2 * 60_000);
    expect(cramAgain.nextScheduling.stability).toBe(14.5);
    expect(cramAgain.nextScheduling.difficulty).toBe(4.8);
    expect(cramAgain.nextScheduling.lapses).toBe(2);
    expect(cramAgain.nextScheduling.reps).toBe(6);
    expect(cramAgain.nextScheduling.dueDay).toBe("2026-07-20");
    expect(cramAgain.nextScheduling.scheduledDays).toBe(14);

    // Daily usage ignores kind='cram'
    const usage = summarizeDailyUsageFromReviews(
      [
        {
          cardId: reviewCard.id,
          studyDay: "2026-07-10",
          kind: cramAgain.kind,
          cardStateBefore: cramAgain.cardStateBefore,
          undoneAt: null,
          stateBefore: cramAgain.stateBefore,
        },
      ],
      new Map([[reviewCard.id, { id: reviewCard.id, deckId: reviewCard.deckId }]]),
      "2026-07-10",
    );
    expect(usage.size).toBe(0);

    // Cram queue waits for filteredCramDueAt unless includeWaitingLearning is true
    const waitingQueue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: [{ ...reviewCard, scheduling: cramAgain.nextScheduling }],
      activeDeckIds: new Set(["d1"]),
      now: NOW + 30_000,
      studyDayContext: STUDY_CTX,
    });
    expect(waitingQueue.nextCardId).toBeNull();
    expect(waitingQueue.waitingLearningCardIds).toEqual(["c-rev"]);
    expect(waitingQueue.nextWaitingLearningDueAt).toBe(NOW + 2 * 60_000);

    const readyQueue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: [{ ...reviewCard, scheduling: cramAgain.nextScheduling }],
      activeDeckIds: new Set(["d1"]),
      now: NOW + 2 * 60_000,
      studyDayContext: STUDY_CTX,
    });
    expect(readyQueue.nextCardId).toBe("c-rev");

    // Rating Easy in Cram exits Card back to Home Deck without mutating FSRS
    const cramEasy = scheduleFilteredDeckReview({
      filteredDeck: fd,
      card: { ...reviewCard, scheduling: cramAgain.nextScheduling },
      rating: 4,
      durationMs: 1500,
      context: {
        now: NOW + 2 * 60_000,
        studyDayContext: STUDY_CTX,
        preset: DEFAULT_DECK_PRESET_CONFIG,
      },
      siblings: [reviewCard, siblingCard],
      noteTags: [],
    });
    expect(cramEasy.kind).toBe("cram");
    expect(cramEasy.nextScheduling.filteredDeckId).toBeNull();
    expect(cramEasy.nextScheduling.filteredOrder).toBeNull();
    expect(cramEasy.nextScheduling.filteredCramDueAt).toBeNull();
    expect(cramEasy.nextScheduling.stability).toBe(14.5);
    expect(cramEasy.nextScheduling.dueDay).toBe("2026-07-20");

    // Undo restores the exited Card back into Cram Filtered Deck
    const undoCram = planReviewUndo({
      review: {
        id: "rev-cram-exit",
        cardId: reviewCard.id,
        undoneAt: null,
        stateBefore: cramEasy.stateBefore,
      },
      undoneAt: NOW + 3 * 60_000,
    });
    expect(undoCram.restoredScheduling.filteredDeckId).toBe(fd.id);
    expect(undoCram.restoredScheduling.filteredCramDueAt).toBe(NOW + 2 * 60_000);
  });

  test("totalCardsInFilteredDeck counts buried, suspended, and waiting pulled Cards while excluding trashed Cards and trashed Home Decks", () => {
    const fd = makeFilteredDeck({ id: "fd-held", reschedule: true });

    const buried = makeCard("c-buried", "d1", {
      state: "new",
      filteredDeckId: fd.id,
      filteredOrder: 0,
      buriedUntilDay: "2026-07-10",
      buryKind: "manual",
    });
    const suspended = makeCard("c-suspended", "d1", {
      state: "review",
      dueDay: "2026-07-10",
      filteredDeckId: fd.id,
      filteredOrder: 1,
      suspended: true,
    });
    const waiting = makeCard("c-waiting", "d1", {
      state: "learning",
      dueAt: NOW + 60 * 60_000,
      dueDay: "2026-07-10",
      filteredDeckId: fd.id,
      filteredOrder: 2,
    });
    const trashed: SchedulerCardInput = {
      ...makeCard("c-trashed", "d1", {
        state: "new",
        filteredDeckId: fd.id,
        filteredOrder: 3,
      }),
      trashedAt: NOW,
    };
    const trashedHomeDeck = makeCard("c-trashed-deck", "d-trashed", {
      state: "new",
      filteredDeckId: fd.id,
      filteredOrder: 4,
    });

    const queue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: [buried, suspended, waiting, trashed, trashedHomeDeck],
      activeDeckIds: new Set(["d1"]),
      now: NOW,
      studyDayContext: STUDY_CTX,
      learnAheadMinutes: 20,
    });

    expect(queue.totalCardsInFilteredDeck).toBe(3);
    expect(queue.items).toEqual([]);
    expect(queue.nextCardId).toBeNull();
    expect(queue.counts).toEqual({ newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 });
    expect(queue.waitingLearningCardIds).toEqual(["c-waiting"]);

    const onlyHeldQueue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: [buried, suspended, trashed, trashedHomeDeck],
      activeDeckIds: new Set(["d1"]),
      now: NOW,
      studyDayContext: STUDY_CTX,
    });

    expect(onlyHeldQueue.totalCardsInFilteredDeck).toBe(2);
    expect(onlyHeldQueue.counts.totalDue).toBe(0);
    expect(onlyHeldQueue.waitingLearningCardIds).toEqual([]);
  });
});
