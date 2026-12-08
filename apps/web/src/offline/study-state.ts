import type { Card, CollectionSnapshot, Note, NoteType, ReviewRating } from "@openstudy/domain";
import { resolveDeckPath } from "@openstudy/domain";
import {
  buildStudyQueue,
  getStudyDay,
  offlineCardPrecondition,
  type StudyQueueResult,
  summarizeDailyUsageByHomeDeck,
} from "@openstudy/scheduler";
import { projectPendingReplica } from "./pending-overlay";
import type { OfflineSyncLedger } from "./sync-ledger";

export interface OfflineStudyCard {
  readonly card: Card;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly deckContext: { readonly deckPath: string; readonly subdeckName: string };
}

export function studyCardCheckpoint({ card, note, noteType, deckContext }: OfflineStudyCard) {
  return JSON.stringify([
    offlineCardPrecondition(card),
    note.fields,
    noteType.updatedAt,
    deckContext,
  ]);
}

export function readOfflineStudy(
  replica: { readonly snapshot: CollectionSnapshot; readonly sync: OfflineSyncLedger },
  deckId: string,
  now: number,
  studyEarly: boolean,
  /** Cards skipped this session; Skip never writes, so they stay in the queue counts. */
  sessionSkippedCardIds: ReadonlySet<string> = new Set(),
): {
  snapshot: CollectionSnapshot;
  queue: StudyQueueResult;
  studyCard: OfflineStudyCard | null;
  skipped: ReadonlySet<string>;
} | null {
  // Study Day settings changed on this device apply to new decisions; Reviews keep their stamp.
  const { snapshot, skipped } = projectPendingReplica(
    replica.snapshot,
    replica.sync,
    (collection) => getStudyDay(now, collection),
  );
  const { timezone, dayRolloverHour } = snapshot.collection;
  const studyDay = getStudyDay(now, { timezone, dayRolloverHour });
  const decks = snapshot.decks.filter(({ trashedAt }) => trashedAt === null);
  if (!decks.some(({ id }) => id === deckId)) return null;
  const notes = new Map(
    snapshot.notes.filter(({ trashedAt }) => trashedAt === null).map((note) => [note.id, note]),
  );
  const cards = snapshot.cards.filter(({ noteId }) => notes.has(noteId));
  const queue = buildStudyQueue({
    targetDeckId: deckId,
    decks,
    cards,
    presets: snapshot.deckPresets,
    now,
    studyDayContext: { timezone, dayRolloverHour },
    dailyUsageByDeckId: summarizeDailyUsageByHomeDeck(
      new Map(
        Object.entries(
          snapshot.studyUsage?.studyDay === studyDay ? (snapshot.studyUsage.byCardId ?? {}) : {},
        ),
      ),
      new Map(cards.filter(({ trashedAt }) => trashedAt === null).map((card) => [card.id, card])),
    ),
    includeWaitingLearning: studyEarly,
  });
  const nextCardId = queue.items.find(({ cardId }) => !sessionSkippedCardIds.has(cardId))?.cardId;
  const card = cards.find(({ id }) => id === nextCardId);
  const note = card && notes.get(card.noteId);
  const noteType = snapshot.noteTypes.find(({ id }) => id === note?.noteTypeId);
  const homeDeck = decks.find(({ id }) => id === card?.deckId);
  return {
    snapshot,
    queue,
    skipped,
    studyCard:
      card && note && noteType && homeDeck
        ? {
            card,
            note,
            noteType,
            deckContext: {
              deckPath:
                resolveDeckPath(homeDeck.id, new Map(decks.map((deck) => [deck.id, deck]))) ??
                homeDeck.name,
              subdeckName: homeDeck.name,
            },
          }
        : null,
  };
}

export interface OfflineRatingInput {
  readonly deckId: string;
  readonly studyCardCheckpoint: string;
  readonly reviewedAt: number;
  readonly durationMs: number;
  readonly rating: ReviewRating;
  readonly studyEarly: boolean;
  /** Cards skipped this session, so the rated Card is the one the queue showed. */
  readonly sessionSkippedCardIds?: ReadonlySet<string>;
}

export function ratingContext(study: NonNullable<ReturnType<typeof readOfflineStudy>>) {
  const { snapshot, queue } = study;
  const activeNoteIds = new Set(
    snapshot.notes.filter(({ trashedAt }) => trashedAt === null).map(({ id }) => id),
  );
  return {
    cards: snapshot.cards.filter(({ noteId }) => activeNoteIds.has(noteId)),
    decks: snapshot.decks.filter(({ trashedAt }) => trashedAt === null),
    presets: snapshot.deckPresets,
    studyDay: queue.studyDay,
    collection: snapshot.collection,
  };
}
