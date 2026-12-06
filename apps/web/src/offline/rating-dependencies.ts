import { type Card, canonicalizeTagKey } from "@openstudy/domain";
import {
  LEECH_TAG,
  type ScheduleContext,
  type ScheduleReviewResult,
  selectEligibleSiblingsToBury,
} from "@openstudy/scheduler";
import type { OfflineStudyCard } from "./study-state";
import { type OfflineSyncLedger, projectableChanges } from "./sync-ledger";

/** A rating depends on local Card state and coupled effects, not unrelated edits to its Note. */
export function ratingDependencies(
  ledger: OfflineSyncLedger,
  studyCard: OfflineStudyCard,
  siblings: readonly Card[],
  canonicalCards: readonly Card[],
  scheduled: ScheduleReviewResult,
  context: ScheduleContext,
) {
  const { card } = studyCard;
  const visible = new Set(projectableChanges(ledger).map(({ id }) => id));
  const buried = new Set(scheduled.buriedSiblingIds);
  const siblingsById = new Map(siblings.map((sibling) => [sibling.id, sibling]));
  const canonicalById = new Map(canonicalCards.map((sibling) => [sibling.id, sibling]));
  function eligible(sibling: Card): boolean {
    return (
      selectEligibleSiblingsToBury({
        reviewedCardId: card.id,
        noteId: card.noteId,
        siblings: [sibling],
        preset: context.preset,
        currentStudyDay: scheduled.studyDay,
      }).length > 0
    );
  }
  return ledger.pending
    .filter(({ id, edit, localRating }) => {
      switch (edit.version) {
        case 1:
          return false;
        case 2: {
          const { id: noteId, change } = edit.command.payload;
          return (
            visible.has(id) &&
            noteId === card.noteId &&
            scheduled.leechTriggered &&
            change.kind === "tags" &&
            [...change.add, ...change.remove].some((tag) => canonicalizeTagKey(tag) === LEECH_TAG)
          );
        }
        case 3:
          return (
            visible.has(id) &&
            edit.command.payload.id === card.noteId &&
            (edit.command.payload.cards.some(({ id }) => id === card.id || buried.has(id)) ||
              edit.command.payload.transitions.some((transition) => {
                if (transition.id === card.id) return true;
                const previous = canonicalById.get(transition.id);
                return previous && eligible(previous) !== buried.has(transition.id);
              }))
          );
        case 4: {
          if (edit.command.payload.cardId === card.id) return true;
          if (!localRating || localRating.noteId !== card.noteId || !visible.has(id)) return false;
          if (scheduled.leechTriggered && localRating.addedLeechTag) return true;
          if (localRating.buriedSiblingIds.includes(card.id)) return true;
          const ratedSibling = siblingsById.get(edit.command.payload.cardId);
          if (
            ratedSibling &&
            eligible({ ...ratedSibling, scheduling: localRating.stateBefore.scheduling }) !==
              buried.has(ratedSibling.id)
          ) {
            return true;
          }
          return localRating.buriedSiblingIds.some((id) => {
            const sibling = siblingsById.get(id);
            return (
              sibling &&
              sibling.scheduling.buriedUntilDay === localRating.buriedUntilDay &&
              sibling.scheduling.buryKind === "sibling" &&
              !buried.has(id) &&
              eligible({
                ...sibling,
                scheduling: { ...sibling.scheduling, buriedUntilDay: null, buryKind: null },
              })
            );
          });
        }
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
    })
    .map(({ id }) => id);
}
