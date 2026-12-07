import {
  type CollectionSnapshot,
  type Deck,
  projectTodaySummary,
  type StudyDay,
  type TodaySummary,
} from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";
import { type OfflineSyncLedger, projectPendingReplica } from "./sync-ledger";

export type OfflineTodaySummary =
  | {
      readonly status: "ready";
      readonly studyDay: StudyDay;
      readonly today: TodaySummary;
      /** `missing`: an older download has no baseline, so only this device's Reviews count. */
      readonly baseline: "included" | "missing";
    }
  | { readonly status: "deck_not_found" };

/** The active Deck and its active descendants, like the online Deck Stats scope. */
function activeSubtree(decks: readonly Deck[], rootId: string): Set<string> | null {
  const active = decks.filter(({ trashedAt }) => trashedAt === null);
  if (!active.some(({ id }) => id === rootId)) return null;
  const children = new Map<string, string[]>();
  for (const { id, parentDeckId } of active) {
    if (parentDeckId === null) continue;
    children.set(parentDeckId, [...(children.get(parentDeckId) ?? []), id]);
  }
  const subtree = new Set<string>();
  const queue = [rootId];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (subtree.has(id)) continue;
    subtree.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return subtree;
}

/**
 * Today Summary for the Collection (`deckId` null) or a Deck subtree from the local replica:
 * the canonical baseline plus Reviews this device saved or undid since that checkpoint.
 */
export function readOfflineTodaySummary(
  replica: { readonly snapshot: CollectionSnapshot; readonly sync: OfflineSyncLedger },
  deckId: string | null,
  now: number,
): OfflineTodaySummary {
  // Study Day settings changed on this device decide the current Study Day.
  const { snapshot, todayActivity } = projectPendingReplica(
    replica.snapshot,
    replica.sync,
    (collection) => getStudyDay(now, collection),
  );
  const studyDay = getStudyDay(now, snapshot.collection);
  const deckIds = deckId === null ? undefined : activeSubtree(snapshot.decks, deckId);
  if (deckIds === null) return { status: "deck_not_found" };
  // Trashing a Note moves its Cards to Trash, even while that change is only on this device.
  const activeNotes = new Set(
    snapshot.notes.filter(({ trashedAt }) => trashedAt === null).map(({ id }) => id),
  );
  const activeCardDecks = new Map(
    snapshot.cards
      .filter(({ trashedAt, noteId }) => trashedAt === null && activeNotes.has(noteId))
      .map(({ id, deckId: homeDeckId }) => [id, homeDeckId]),
  );
  return {
    status: "ready",
    studyDay,
    today: projectTodaySummary({
      baseline: snapshot.todayStats,
      studyDay,
      activity: todayActivity,
      activeCardDecks,
      deckIds,
    }),
    baseline: snapshot.todayStats ? "included" : "missing",
  };
}
