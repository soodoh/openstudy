import { type ExamDeadline, getDeckAncestorIds, type StudyDay } from "@openstudy/domain";
import { isInterdayLearningCard, isIntradayLearningCard } from "./effects";
import {
  resolveEffectiveDeckConfig,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./presets";
import type { SchedulerCardInput } from "./queue";
import {
  addStudyDays,
  compareStudyDays,
  diffStudyDays,
  getStudyDay,
  type StudyDayContext,
} from "./study-day";

export interface ResolvedExamDeadline {
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly isInherited: boolean;
}

export interface ExamDeadlineDeckMetrics {
  readonly deckId: string;
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly isInherited: boolean;
  readonly isActiveFuture: boolean;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly daysUntilMargin: number;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
}

export interface ComputeDeckExamDeadlineMetricsInput {
  readonly decks: readonly SchedulerDeckInput[];
  readonly presets: readonly SchedulerPresetInput[];
  readonly cards: readonly SchedulerCardInput[];
  readonly now: number;
  readonly studyDayContext: StudyDayContext;
}

/**
 * Resolves the effective Exam Deadline for `deckId` (either its own `overrides.examDeadline`
 * or inherited from the nearest ancestor Deck), returning the owning `sourceDeckId`.
 */
export function resolveEffectiveExamDeadline(
  deckId: string,
  decksById: ReadonlyMap<string, SchedulerDeckInput>,
): ResolvedExamDeadline | null {
  const startDeck = decksById.get(deckId);
  if (!startDeck) {
    return null;
  }

  const visited = new Set<string>();
  let cursor: SchedulerDeckInput | undefined = startDeck;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.overrides?.examDeadline) {
      return {
        examDeadline: cursor.overrides.examDeadline,
        sourceDeckId: cursor.id,
        isInherited: cursor.id !== deckId,
      };
    }
    cursor = cursor.parentDeckId !== null ? decksById.get(cursor.parentDeckId) : undefined;
  }
  return null;
}

/**
 * Resolves the nearest ancestor's Exam Deadline strictly above `deckId` (ignoring `deckId`'s
 * own override so UI dialogs can display what a child subdeck is overriding).
 */
export function resolveInheritedExamDeadline(
  deckId: string,
  decksById: ReadonlyMap<string, SchedulerDeckInput>,
): ResolvedExamDeadline | null {
  const startDeck = decksById.get(deckId);
  if (!startDeck || startDeck.parentDeckId === null) {
    return null;
  }

  const visited = new Set<string>([startDeck.id]);
  let cursor: SchedulerDeckInput | undefined = decksById.get(startDeck.parentDeckId);
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.overrides?.examDeadline) {
      return {
        examDeadline: cursor.overrides.examDeadline,
        sourceDeckId: cursor.id,
        isInherited: true,
      };
    }
    cursor = cursor.parentDeckId !== null ? decksById.get(cursor.parentDeckId) : undefined;
  }
  return null;
}

/**
 * Computes Exam Deadline countdown, margin date, subtree `Due + New` backlog, required daily
 * pace, and low-`newPerDay` warning state for every active Deck with an effective Exam Deadline
 * (own or inherited).
 */
export function computeDeckExamDeadlineMetrics(
  input: ComputeDeckExamDeadlineMetricsInput,
): Map<string, ExamDeadlineDeckMetrics> {
  const currentStudyDay = getStudyDay(input.now, input.studyDayContext);
  const allDecksById = new Map(input.decks.map((d) => [d.id, d]));
  const presetsById = new Map(input.presets.map((p) => [p.id, p]));

  // Exclude trashed Decks and descendants of trashed Decks
  const activeDecksById = new Map<string, SchedulerDeckInput>();
  for (const deck of input.decks) {
    if (deck.trashedAt !== null) {
      continue;
    }
    const ancestors = getDeckAncestorIds(deck.id, allDecksById);
    const hasTrashedAncestor = ancestors.some((ancestorId) => {
      const ancestor = allDecksById.get(ancestorId);
      return !ancestor || ancestor.trashedAt !== null;
    });
    if (!hasTrashedAncestor) {
      activeDecksById.set(deck.id, deck);
    }
  }

  const childrenByParent = new Map<string | null, string[]>();
  const ancestorChainByDeckId = new Map<string, readonly string[]>();
  const ownNewPerDayByDeckId = new Map<string, number>();

  for (const deck of activeDecksById.values()) {
    const parentId =
      deck.parentDeckId !== null && activeDecksById.has(deck.parentDeckId)
        ? deck.parentDeckId
        : null;
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(deck.id);
    } else {
      childrenByParent.set(parentId, [deck.id]);
    }
    const ancestors = getDeckAncestorIds(deck.id, activeDecksById);
    ancestorChainByDeckId.set(deck.id, [...ancestors, deck.id]);

    const effective = resolveEffectiveDeckConfig(
      deck.id,
      activeDecksById,
      presetsById,
      currentStudyDay,
    );
    ownNewPerDayByDeckId.set(deck.id, effective.dailyLimits.newPerDay);
  }

  // Count direct remaining New and Due+Learning backlog per active Deck
  const directNew = new Map<string, number>();
  const directDue = new Map<string, number>();
  for (const deckId of activeDecksById.keys()) {
    directNew.set(deckId, 0);
    directDue.set(deckId, 0);
  }

  for (const card of input.cards) {
    if (card.trashedAt !== null || !activeDecksById.has(card.deckId)) {
      continue;
    }
    const sched = card.scheduling;
    if (sched.suspended || sched.filteredDeckId !== null) {
      continue;
    }
    if (sched.state === "new") {
      directNew.set(card.deckId, (directNew.get(card.deckId) ?? 0) + 1);
    } else if (isIntradayLearningCard(sched) && sched.dueAt !== null) {
      directDue.set(card.deckId, (directDue.get(card.deckId) ?? 0) + 1);
    } else if (isInterdayLearningCard(sched) && sched.dueDay !== null) {
      if (compareStudyDays(sched.dueDay, currentStudyDay) <= 0) {
        directDue.set(card.deckId, (directDue.get(card.deckId) ?? 0) + 1);
      }
    } else if (sched.state === "review") {
      if (sched.dueDay !== null && compareStudyDays(sched.dueDay, currentStudyDay) <= 0) {
        directDue.set(card.deckId, (directDue.get(card.deckId) ?? 0) + 1);
      }
    }
  }

  // Roll up backlog across each active Deck's subtree
  const subtreeBacklog = new Map<
    string,
    { readonly remainingNewCount: number; readonly remainingDueCount: number }
  >();
  function visitSubtree(deckId: string): {
    readonly remainingNewCount: number;
    readonly remainingDueCount: number;
  } {
    const cached = subtreeBacklog.get(deckId);
    if (cached) {
      return cached;
    }
    let remainingNewCount = directNew.get(deckId) ?? 0;
    let remainingDueCount = directDue.get(deckId) ?? 0;
    for (const childId of childrenByParent.get(deckId) ?? []) {
      const child = visitSubtree(childId);
      remainingNewCount += child.remainingNewCount;
      remainingDueCount += child.remainingDueCount;
    }
    const summary = { remainingNewCount, remainingDueCount };
    subtreeBacklog.set(deckId, summary);
    return summary;
  }

  const result = new Map<string, ExamDeadlineDeckMetrics>();

  for (const deckId of activeDecksById.keys()) {
    const resolved = resolveEffectiveExamDeadline(deckId, activeDecksById);
    if (!resolved) {
      continue;
    }

    const { examDeadline, sourceDeckId, isInherited } = resolved;
    const daysUntilTarget = diffStudyDays(currentStudyDay, examDeadline.targetDate);
    const isActiveFuture = daysUntilTarget > 0;
    const marginDate = addStudyDays(examDeadline.targetDate, -examDeadline.leadTimeDays);
    const daysUntilMargin = diffStudyDays(currentStudyDay, marginDate);
    const paceDays = Math.max(1, daysUntilMargin);

    const { remainingNewCount, remainingDueCount } = visitSubtree(deckId);
    const backlogCount = remainingNewCount + remainingDueCount;
    const requiredDailyPace = backlogCount > 0 ? Math.ceil(backlogCount / paceDays) : 0;
    const requiredNewPerDay = remainingNewCount > 0 ? Math.ceil(remainingNewCount / paceDays) : 0;

    // Effective new/day under Anki v3 "Limits Start From Top" across active ancestors
    const chain = ancestorChainByDeckId.get(deckId) ?? [deckId];
    let effectiveNewPerDay = Number.POSITIVE_INFINITY;
    for (const ancestorId of chain) {
      const cap = ownNewPerDayByDeckId.get(ancestorId);
      if (cap !== undefined) {
        effectiveNewPerDay = Math.min(effectiveNewPerDay, cap);
      }
    }
    if (!Number.isFinite(effectiveNewPerDay)) {
      effectiveNewPerDay = 0;
    }

    const lowNewPerDayWarning =
      isActiveFuture && remainingNewCount > 0 && effectiveNewPerDay * paceDays < remainingNewCount;

    result.set(deckId, {
      deckId,
      examDeadline,
      sourceDeckId,
      isInherited,
      isActiveFuture,
      daysUntilTarget,
      marginDate,
      daysUntilMargin,
      paceDays,
      remainingNewCount,
      remainingDueCount,
      backlogCount,
      requiredDailyPace,
      requiredNewPerDay,
      effectiveNewPerDay,
      lowNewPerDayWarning,
    });
  }

  return result;
}
