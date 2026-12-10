import type { Card } from "@openstudy/domain";
import { buildStudyQueue } from "@openstudy/scheduler";
import type { CollectionStudySnapshot } from "../study-queries";

/** Both Decks are available for study: the one being studied and the Card's Home Deck. */
export function ratingDecksAvailable(
  snapshot: Pick<CollectionStudySnapshot, "decks">,
  card: Pick<Card, "deckId">,
  targetDeckId: string,
): boolean {
  return (
    snapshot.decks.some(({ id }) => id === targetDeckId) &&
    snapshot.decks.some(({ id }) => id === card.deckId)
  );
}

/**
 * Rating Admission: the single-Card Study Queue for the target Deck would offer the Card at
 * `now`. Checks due time (learn-ahead included; a waiting learning Card only when
 * `studyEarly`), target Deck subtree membership and Home Deck eligibility. Daily limits apply
 * as Deck Preset caps only: today's usage on other tabs or devices is not counted, so two
 * of them cannot make each other's rating fail. Both Decks must be available (see
 * `ratingDecksAvailable`).
 */
export function isRatingAdmitted(input: {
  readonly snapshot: Pick<CollectionStudySnapshot, "decks" | "presets">;
  readonly card: Card;
  readonly targetDeckId: string;
  readonly studyEarly: boolean;
  readonly now: number;
  readonly studyDayContext: Parameters<typeof buildStudyQueue>[0]["studyDayContext"];
}): boolean {
  const { snapshot, card, targetDeckId, studyEarly, now, studyDayContext } = input;
  return (
    buildStudyQueue({
      targetDeckId,
      decks: snapshot.decks,
      presets: snapshot.presets,
      cards: [card],
      now,
      studyDayContext,
      includeWaitingLearning: studyEarly,
    }).nextCardId === card.id
  );
}
