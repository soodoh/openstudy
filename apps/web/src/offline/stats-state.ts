import type { CollectionSnapshot, StudyDay } from "@openstudy/domain";
import {
  type CardStatsResult,
  type CardStatsScope,
  computeCardStats,
  getStudyDay,
} from "@openstudy/scheduler";

/**
 * Card Counts, Future Due, and FSRS distributions for the device's current Study Day, from the
 * projected replica (canonical snapshot plus Pending Changes). No Review history is needed.
 */
export function readOfflineCardStats(
  snapshot: CollectionSnapshot,
  scope: CardStatsScope,
  now: number,
  includeSuspended: boolean,
): { readonly currentStudyDay: StudyDay; readonly stats: CardStatsResult } {
  const currentStudyDay = getStudyDay(now, snapshot.collection);
  // A queued Note trash marks only the Note; the Instance trashes its Cards with it.
  const activeNoteIds = new Set(
    snapshot.notes.filter(({ trashedAt }) => trashedAt === null).map(({ id }) => id),
  );
  const cards = snapshot.cards.filter(({ noteId }) => activeNoteIds.has(noteId));
  return {
    currentStudyDay,
    stats: computeCardStats({ ...snapshot, cards }, scope, currentStudyDay, { includeSuspended }),
  };
}
