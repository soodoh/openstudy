import type {
  Collection,
  CollectionSnapshot,
  LocalTodayActivity,
  StudyDay,
} from "@openstudy/domain";
import { pendingKind } from "./pending-kinds";
import { ReviewOverlay } from "./pending-kinds/review-overlay";
import type { OverlayContext, OverlayRows } from "./pending-kinds/types";
import { type OfflineSyncLedger, projectableChanges } from "./sync-ledger";

/** The canonical snapshot as this device shows it, with its Pending Changes applied. */
export function projectPendingSnapshot(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
): CollectionSnapshot {
  return projectPendingReplica(snapshot, ledger).snapshot;
}

/**
 * Applies the projectable Pending Changes in ledger order. A change its kind cannot apply is
 * skipped, and so is every change that requires it, so the view never shows half of a coupled
 * change.
 */
export function projectPendingReplica(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
  /** A function reads the locally changed Study Day settings. */
  studyDayAt?: StudyDay | ((collection: Collection) => StudyDay),
): {
  readonly snapshot: CollectionSnapshot;
  readonly skipped: ReadonlySet<string>;
  /** Reviews this device added to, or undid from, the snapshot's Today Stats baseline. */
  readonly todayActivity: LocalTodayActivity;
} {
  const pending = projectableChanges(ledger);
  const skipped = new Set<string>();
  if (!pending.length) return { snapshot, skipped, todayActivity: { added: [], undone: [] } };
  // Working copies of the row kinds an overlay may change; the projected snapshot is rebuilt
  // from them.
  const decks = new Map(snapshot.decks.map((deck) => [deck.id, deck]));
  const deckPresets = new Map(snapshot.deckPresets.map((preset) => [preset.id, preset]));
  const rows: OverlayRows = {
    notes: new Map(snapshot.notes.map((note) => [note.id, note])),
    cards: new Map(snapshot.cards.map((card) => [card.id, card])),
    decks,
    settings: { collection: snapshot.collection, decks, deckPresets },
  };
  let position = snapshot.cards.reduce(
    (next, card) => Math.max(next, card.scheduling.newPosition + 1),
    0,
  );
  const predecessors = new Map(
    ledger.verified.flatMap(({ id, receipt, releasesDependents }) =>
      releasesDependents ? [[id, receipt] as const] : [],
    ),
  );
  const reviews = new ReviewOverlay(pending, ledger.verified);
  const ctx: OverlayContext = {
    collectionId: snapshot.collection.id,
    types: new Map(snapshot.noteTypes.map((type) => [type.id, type])),
    nextPosition: () => position++,
    prerequisites: ({ requires }) => requires.flatMap((id) => predecessors.get(id) ?? []),
    reviews,
  };
  for (const entry of pending) {
    if (
      entry.requires.some((id) => skipped.has(id)) ||
      pendingKind(entry.edit).project(rows, entry, ctx) === "skipped"
    )
      skipped.add(entry.id);
  }
  const { collection } = rows.settings;
  const studyDay = typeof studyDayAt === "function" ? studyDayAt(collection) : studyDayAt;
  return {
    snapshot: {
      ...snapshot,
      collection,
      notes: [...rows.notes.values()],
      cards: [...rows.cards.values()],
      decks: [...decks.values()],
      deckPresets: [...deckPresets.values()],
      mediaAssets: [...snapshot.mediaAssets],
      studyUsage: studyDay
        ? reviews.studyUsage(snapshot.studyUsage, studyDay)
        : snapshot.studyUsage,
    },
    skipped,
    todayActivity: reviews.todayActivity(),
  };
}
