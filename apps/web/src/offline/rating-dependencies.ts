import {
  type Card,
  type CollectionSnapshot,
  canonicalizeTagKey,
  type Deck,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
} from "@openstudy/domain";
import {
  LEECH_TAG,
  type ScheduleContext,
  type ScheduleReviewResult,
  selectEligibleSiblingsToBury,
} from "@openstudy/scheduler";
import { deckRuleDependencies } from "./deck-hierarchy";
import { studyRulesDependencies } from "./study-settings";
import type { OfflineStudyCard } from "./study-state";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  projectableChanges,
} from "./sync-ledger";

function includesLeech(tags: readonly string[]): boolean {
  return tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG);
}

function leechMembershipAfter(
  entry: OfflinePendingChange,
  noteId: string,
  before: boolean,
): boolean {
  const edit = entry.original ?? entry.edit;
  switch (edit.version) {
    case OFFLINE_NOTE_EDIT_VERSION:
      return before;
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { id, change } = edit.command.payload;
      if (id !== noteId) return before;
      switch (change.kind) {
        case "field":
        case "trash":
          return before;
        case "tags":
          return includesLeech(change.add) || (before && !includesLeech(change.remove));
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    case OFFLINE_NOTE_AUTHOR_VERSION: {
      const { id, tags, intent } = edit.command.payload;
      if (id !== noteId) return before;
      switch (intent.kind) {
        case "create":
        case "update":
          return includesLeech(tags);
        case "convert":
          return before;
        default: {
          const exhaustive: never = intent;
          return exhaustive;
        }
      }
    }
    case OFFLINE_RATING_VERSION:
      return before || (entry.localRating?.noteId === noteId && entry.localRating.addedLeechTag);
    case OFFLINE_REVIEW_UNDO_VERSION:
      return before && !(entry.localUndo?.noteId === noteId && entry.localUndo.addedLeechTag);
    case OFFLINE_STUDY_SETTINGS_VERSION:
    case OFFLINE_TRASH_VERSION:
    case OFFLINE_DECK_CHANGE_VERSION:
    case OFFLINE_MEDIA_UPLOAD_VERSION:
      return before;
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

/** A rating depends on local Card state and coupled effects, not unrelated edits to its Note. */
export function ratingDependencies(
  ledger: OfflineSyncLedger,
  studyCard: OfflineStudyCard,
  siblings: readonly Card[],
  canonical: Pick<CollectionSnapshot, "cards" | "notes">,
  scheduled: ScheduleReviewResult,
  context: ScheduleContext,
  { decks, targetDeckId }: { readonly decks: readonly Deck[]; readonly targetDeckId: string },
) {
  const { card } = studyCard;
  const projected = projectableChanges(ledger);
  // Settings saved before this rating shaped its effective rules, so they upload first.
  const rules = new Set(studyRulesDependencies(ledger, decks, card.deckId, targetDeckId));
  const visible = new Set(projected.map(({ id }) => id));
  // The rating's rules embed limits and settings inherited through these Decks' ancestry.
  const placesRuleDecks = deckRuleDependencies(ledger.pending, visible, decks, [
    card.deckId,
    targetDeckId,
  ]);
  const changesLeech = new Set<string>();
  if (scheduled.leechTriggered) {
    let hasLeech = includesLeech(canonical.notes.find(({ id }) => id === card.noteId)?.tags ?? []);
    for (const entry of projected) {
      const next = leechMembershipAfter(entry, card.noteId, hasLeech);
      if (hasLeech !== next) changesLeech.add(entry.id);
      hasLeech = next;
    }
  }
  const buried = new Set(scheduled.buriedSiblingIds);
  const siblingsById = new Map(siblings.map((sibling) => [sibling.id, sibling]));
  const canonicalById = new Map(canonical.cards.map((sibling) => [sibling.id, sibling]));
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
    .filter(({ id, edit, localRating, localUndo, localTrash }) => {
      if (changesLeech.has(id)) return true;
      switch (edit.version) {
        case OFFLINE_NOTE_EDIT_VERSION:
        case OFFLINE_NOTE_CHANGE_VERSION:
        case OFFLINE_MEDIA_UPLOAD_VERSION:
          return false;
        case OFFLINE_NOTE_AUTHOR_VERSION:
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
        case OFFLINE_RATING_VERSION: {
          if (edit.command.payload.cardId === card.id) return true;
          if (!localRating || localRating.noteId !== card.noteId || !visible.has(id)) return false;
          if (
            localRating.buriedSiblingIds.includes(card.id) &&
            card.scheduling.buryKind === "sibling" &&
            card.scheduling.buriedUntilDay === localRating.buriedUntilDay
          )
            return true;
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
        case OFFLINE_REVIEW_UNDO_VERSION:
          return (
            localUndo?.noteId === card.noteId &&
            localUndo.cardIds.some((id) => id === card.id || siblingsById.has(id))
          );
        case OFFLINE_STUDY_SETTINGS_VERSION:
          return visible.has(id) && rules.has(id);
        // The rated Card or a Sibling could only be studied because of this Trash change.
        case OFFLINE_TRASH_VERSION:
          return Boolean(
            localTrash?.noteIds.includes(card.noteId) ||
              localTrash?.cardIds.some((id) => id === card.id || siblingsById.has(id)),
          );
        case OFFLINE_DECK_CHANGE_VERSION:
          return placesRuleDecks.has(id);
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
    })
    .map(({ id }) => id);
}
