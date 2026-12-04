import { describe, expect, test } from "bun:test";
import {
  type Card,
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type Review,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buryCard,
  isCardBuried,
  LEECH_TAG,
  planReviewUndo,
  removeLeechTagFromList,
  type ScheduleContext,
  scheduleReview,
  suspendCard,
  unburyCard,
  unsuspendCard,
} from "./index";

const UTC_PREFS = { timezone: "UTC", dayRolloverHour: 4 } as const;

function makeContext(
  now: number,
  presetOverrides: Partial<DeckPresetConfig> = {},
): ScheduleContext {
  return {
    now,
    studyDayContext: UTC_PREFS,
    preset: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      ...presetOverrides,
    },
  };
}

function makeCard(
  id: string,
  noteId: string,
  deckId: string,
  schedulingOverrides: Partial<SchedulingState> = {},
  trashedAt: number | null = null,
): Pick<Card, "id" | "noteId" | "deckId" | "scheduling" | "trashedAt"> {
  return {
    id,
    noteId,
    deckId,
    scheduling: {
      ...createInitialSchedulingState(0),
      ...schedulingOverrides,
    },
    trashedAt,
  };
}

describe("Orthogonal state, cross-deck Sibling burying, Leech rules & soft-retracted Undo", () => {
  test("auto-expires burials after Study Day rollover and clears burial when suspended", () => {
    const base = createInitialSchedulingState(0);
    const buried = buryCard(base, "2026-06-15", "manual");

    expect(buried.buriedUntilDay).toBe("2026-06-15");
    expect(buried.buryKind).toBe("manual");
    expect(isCardBuried(buried, "2026-06-15")).toBe(true);
    expect(isCardBuried(buried, "2026-06-16")).toBe(false);

    const unburied = unburyCard(buried);
    expect(unburied.buriedUntilDay).toBeNull();
    expect(unburied.buryKind).toBeNull();

    // Suspending clears any active burial
    const suspended = suspendCard(buried);
    expect(suspended.suspended).toBe(true);
    expect(suspended.buriedUntilDay).toBeNull();
    expect(suspended.buryKind).toBeNull();

    const unsuspended = unsuspendCard(suspended);
    expect(unsuspended.suspended).toBe(false);
  });

  test("buries eligible Siblings across different Decks while never burying intraday learning or already-buried Siblings", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const reviewed = makeCard("c-main", "note-1", "deck-a", { state: "new" });
    const siblingNewOtherDeck = makeCard("c-sib-new", "note-1", "deck-b", { state: "new" });
    const siblingReviewOtherDeck = makeCard("c-sib-rev", "note-1", "deck-c", {
      state: "review",
      dueDay: "2026-06-15",
      stability: 5,
      difficulty: 5,
      reps: 3,
      scheduledDays: 5,
    });
    const siblingDayLearn = makeCard("c-sib-daylearn", "note-1", "deck-b", {
      state: "learning",
      dueAt: null,
      dueDay: "2026-06-15",
      stepIndex: 1,
      stability: 1,
      difficulty: 5,
      reps: 1,
    });
    const siblingIntradayLearn = makeCard("c-sib-intraday", "note-1", "deck-b", {
      state: "learning",
      dueAt: now + 5 * 60_000,
      dueDay: null,
      stepIndex: 0,
      stability: 1,
      difficulty: 5,
      reps: 1,
    });
    const siblingIntradayRelearn = makeCard("c-sib-relearn", "note-1", "deck-b", {
      state: "relearning",
      dueAt: now + 10 * 60_000,
      dueDay: null,
      stepIndex: 0,
      stability: 1,
      difficulty: 5,
      reps: 4,
    });
    const siblingAlreadyBuried = makeCard("c-sib-manual-bury", "note-1", "deck-b", {
      state: "new",
      buriedUntilDay: "2026-06-15",
      buryKind: "manual",
    });
    const siblingSuspended = makeCard("c-sib-suspended", "note-1", "deck-b", {
      state: "new",
      suspended: true,
    });
    const siblingTrashed = makeCard("c-sib-trashed", "note-1", "deck-b", { state: "new" }, now);
    const otherNoteCard = makeCard("c-other-note", "note-2", "deck-a", { state: "new" });

    const allCandidates = [
      reviewed,
      siblingNewOtherDeck,
      siblingReviewOtherDeck,
      siblingDayLearn,
      siblingIntradayLearn,
      siblingIntradayRelearn,
      siblingAlreadyBuried,
      siblingSuspended,
      siblingTrashed,
      otherNoteCard,
    ];

    // Default preset: buryNewSiblings=true, buryReviewSiblings=true, buryInterdayLearningSiblings=false
    const defaultRes = scheduleReview({
      card: reviewed,
      rating: 3,
      durationMs: 2000,
      context: makeContext(now),
      siblings: allCandidates,
    });

    expect(defaultRes.buriedUntilDay).toBe("2026-06-15");
    expect(defaultRes.buriedSiblingIds).toEqual(["c-sib-new", "c-sib-rev"]);
    expect(defaultRes.stateBefore.buriedSiblingIds).toEqual(["c-sib-new", "c-sib-rev"]);

    // Enabling buryInterdayLearningSiblings buries DayLearn too, but STILL never intraday learning/relearning
    const withInterday = scheduleReview({
      card: reviewed,
      rating: 3,
      durationMs: 2000,
      context: makeContext(now, { buryInterdayLearningSiblings: true }),
      siblings: allCandidates,
    });

    expect(withInterday.buriedSiblingIds).toEqual(["c-sib-daylearn", "c-sib-new", "c-sib-rev"]);
  });

  test("counts lapses ONLY on review -> Again and enforces Leech threshold, re-trigger interval, idempotent tag & action", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);

    // 1. Non-review states rated Again NEVER increment lapses or trigger leech
    const learningCard = makeCard("c-learn", "note-1", "deck-1", {
      state: "learning",
      dueAt: now,
      stepIndex: 0,
      stability: 0.5,
      difficulty: 6,
      reps: 2,
      lapses: 7,
    });
    const learnAgain = scheduleReview({
      card: learningCard,
      rating: 1,
      durationMs: 1000,
      context: makeContext(now, { leechThreshold: 8, leechAction: "suspend" }),
    });
    expect(learnAgain.nextScheduling.lapses).toBe(7);
    expect(learnAgain.leechTriggered).toBe(false);
    expect(learnAgain.nextScheduling.suspended).toBe(false);

    // 2. Review -> Again reaching threshold (8): triggers leech, adds tag, suspends card
    const reviewAt7 = makeCard("c-leech", "note-1", "deck-1", {
      state: "review",
      dueDay: "2026-06-15",
      stability: 5,
      difficulty: 7,
      reps: 15,
      lapses: 7,
      scheduledDays: 5,
      lastReviewAt: Date.UTC(2026, 5, 10, 10, 0, 0),
      lastReviewStudyDay: "2026-06-10",
    });
    const lapse8 = scheduleReview({
      card: reviewAt7,
      rating: 1,
      durationMs: 3000,
      context: makeContext(now, { leechThreshold: 8, leechAction: "suspend" }),
      noteTags: ["japanese::vocab"],
    });
    expect(lapse8.nextScheduling.lapses).toBe(8);
    expect(lapse8.leechTriggered).toBe(true);
    expect(lapse8.leechActionApplied).toBe("suspend");
    expect(lapse8.addedLeechTag).toBe(true);
    expect(lapse8.stateBefore.addedLeechTag).toBe(true);
    expect(lapse8.nextScheduling.suspended).toBe(true);

    // 3. Re-trigger cadence: max(1, floor(8/2)) = 4 -> lapses 9, 10, 11 do NOT trigger; lapse 12 DOES trigger!
    for (const prevLapses of [8, 9, 10]) {
      const res = scheduleReview({
        card: { ...reviewAt7, scheduling: { ...reviewAt7.scheduling, lapses: prevLapses } },
        rating: 1,
        durationMs: 2000,
        context: makeContext(now, { leechThreshold: 8, leechAction: "tag_only" }),
        noteTags: [LEECH_TAG],
      });
      expect(res.nextScheduling.lapses).toBe(prevLapses + 1);
      expect(res.leechTriggered).toBe(false);
      expect(res.addedLeechTag).toBe(false);
    }

    // Lapse 12 re-triggers; because Note already has `Leech` (case-insensitive), `addedLeechTag` is false (idempotent!)
    const lapse12 = scheduleReview({
      card: { ...reviewAt7, scheduling: { ...reviewAt7.scheduling, lapses: 11 } },
      rating: 1,
      durationMs: 2000,
      context: makeContext(now, { leechThreshold: 8, leechAction: "tag_only" }),
      noteTags: ["Leech", "japanese::vocab"],
    });
    expect(lapse12.nextScheduling.lapses).toBe(12);
    expect(lapse12.leechTriggered).toBe(true);
    expect(lapse12.leechActionApplied).toBe("tag_only");
    expect(lapse12.addedLeechTag).toBe(false);
    expect(lapse12.nextScheduling.suspended).toBe(false);

    // 4. leechThreshold = 1 -> re-trigger interval = max(1, floor(1/2)) = 1 (triggers on every lapse)
    const threshold1Lapse2 = scheduleReview({
      card: { ...reviewAt7, scheduling: { ...reviewAt7.scheduling, lapses: 1 } },
      rating: 1,
      durationMs: 1000,
      context: makeContext(now, { leechThreshold: 1, leechAction: "suspend" }),
    });
    expect(threshold1Lapse2.leechTriggered).toBe(true);

    // 5. leechThreshold = 0 disables Leech detection completely
    const disabled = scheduleReview({
      card: reviewAt7,
      rating: 1,
      durationMs: 1000,
      context: makeContext(now, { leechThreshold: 0, leechAction: "suspend" }),
    });
    expect(disabled.nextScheduling.lapses).toBe(8);
    expect(disabled.leechTriggered).toBe(false);
    expect(disabled.nextScheduling.suspended).toBe(false);
  });

  test("plans soft-retracted Undo restoring Scheduling State, unburying only sibling-buried cards, and removing newly-added leech tag", () => {
    const now = Date.UTC(2026, 5, 15, 10, 0, 0);
    const card = makeCard("c-main", "note-1", "deck-1", {
      state: "review",
      dueDay: "2026-06-15",
      stability: 5,
      difficulty: 6.5,
      reps: 10,
      lapses: 7,
      scheduledDays: 5,
      lastReviewAt: Date.UTC(2026, 5, 10, 10, 0, 0),
      lastReviewStudyDay: "2026-06-10",
    });
    const sib1 = makeCard("c-sib-1", "note-1", "deck-2", { state: "new" });
    const sib2 = makeCard("c-sib-2", "note-1", "deck-2", { state: "review", dueDay: "2026-06-15" });

    const scheduled = scheduleReview({
      card,
      rating: 1,
      durationMs: 4000,
      context: makeContext(now, { leechThreshold: 8, leechAction: "suspend" }),
      siblings: [card, sib1, sib2],
      noteTags: ["biology"],
    });

    const recordedReview: Pick<Review, "id" | "cardId" | "undoneAt" | "stateBefore"> = {
      id: "rev-1",
      cardId: card.id,
      undoneAt: null,
      stateBefore: scheduled.stateBefore,
    };

    // Suppose sib1 is still sibling-buried, while sib2 was later manually buried by the user
    const currentSiblings = [
      { id: sib1.id, scheduling: buryCard(sib1.scheduling, "2026-06-15", "sibling") },
      { id: sib2.id, scheduling: buryCard(sib2.scheduling, "2026-06-15", "manual") },
    ];

    const undoPlan = planReviewUndo({
      review: recordedReview,
      undoneAt: now + 5_000,
      currentSiblings,
    });

    expect(undoPlan.undoneAt).toBe(now + 5_000);
    expect(undoPlan.restoredScheduling).toEqual(card.scheduling);
    expect(undoPlan.restoredScheduling.suspended).toBe(false);
    expect(undoPlan.restoredScheduling.lapses).toBe(7);
    expect(undoPlan.siblingIdsToUnbury).toEqual(["c-sib-1"]);
    expect(undoPlan.removeLeechTag).toBe(true);
    expect(removeLeechTagFromList(["biology", "Leech", "exam::midterm"])).toEqual([
      "biology",
      "exam::midterm",
    ]);

    // Rejects double-undo on an already soft-retracted Review
    expect(() =>
      planReviewUndo({
        review: { ...recordedReview, undoneAt: now + 5_000 },
        undoneAt: now + 6_000,
      }),
    ).toThrow();
  });
});
