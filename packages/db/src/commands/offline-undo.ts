import { canonicalizeTagKey, type DomainCommandReceipt } from "@openstudy/domain";
import { LEECH_TAG, offlineCardPrecondition } from "@openstudy/scheduler";
import { and, eq, isNull } from "drizzle-orm";
import { readReplicaHistory } from "../collection-sync";
import { readSyncEpoch } from "../replica-epoch";
import { parseJsonSafe } from "../row-mappers";
import { cards, commandReceipts, noteTags, reviews, tags } from "../schema";
import { loadCardStudyDetail } from "../study-queries";
import { CommandExecutionError, type CommandHandlerMap, schedulingColumns } from "./shared";

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_REVIEW_CONFLICT", message);
}

export const offlineUndoHandlers: CommandHandlerMap<"review.offline_undo"> = {
  "review.offline_undo"(ctx, { reviewId, ratingOperationId }) {
    const { connection, collectionId, baseRevision, currentRevision, now } = ctx;
    if (baseRevision === null || baseRevision > currentRevision) {
      conflict("Undo has an invalid Collection checkpoint.");
    }
    const { db } = connection;
    const rating = db
      .select()
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, collectionId),
          eq(commandReceipts.operationId, ratingOperationId),
        ),
      )
      .get();
    if (!rating) {
      throw new CommandExecutionError(
        "OFFLINE_DEPENDENCY_UNVERIFIED",
        "The Review has not been verified.",
      );
    }
    const receipt = parseJsonSafe<DomainCommandReceipt | null>(rating.resultJson, null);
    const effect = receipt?.reviewUndo;
    if (
      rating.commandType !== "review.offline_rate" ||
      effect?.reviewId !== reviewId ||
      effect.syncEpoch !== readSyncEpoch(connection, collectionId)
    ) {
      conflict("The Instance cannot verify the original Review's effects for Undo.");
    }
    const affected = new Set(effect.cards.map(({ id }) => id));
    // Exact current values are not enough: another device may have changed a Card
    // and then returned it to the same state. An untracked revision is not proof of safety.
    const history = readReplicaHistory(
      connection,
      collectionId,
      rating.resultingRevision,
      currentRevision,
    );
    if (
      !history ||
      history.changes.some(
        (change) =>
          change.cardIds.some((id) => affected.has(id)) ||
          (effect.addedLeechTag &&
            change.noteIds.includes(effect.noteId) &&
            (!change.noteEdits?.some(({ id }) => id === effect.noteId) ||
              change.noteEdits.some(
                ({ id, tagKeys }) => id === effect.noteId && tagKeys.includes(LEECH_TAG),
              ))),
      )
    ) {
      conflict(
        "The Instance cannot safely Undo this Review because newer work may have changed its Cards or leech Tag.",
      );
    }
    const detail = loadCardStudyDetail(connection, collectionId, effect.cardId);
    const current = new Map(detail?.siblings.map((card) => [card.id, card]));
    if (detail) current.set(detail.card.id, detail.card);
    if (
      !detail ||
      detail.note.id !== effect.noteId ||
      detail.note.trashedAt !== null ||
      effect.cards.some(({ id, after: afterPrecondition }) => {
        const card = current.get(id);
        return (
          !card || card.trashedAt !== null || offlineCardPrecondition(card) !== afterPrecondition
        );
      }) ||
      (effect.addedLeechTag &&
        !detail.note.tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG))
    ) {
      conflict("The Review's Scheduling State or coupled effects changed on the Instance.");
    }
    const review = db
      .update(reviews)
      .set({ undoneAt: now })
      .where(
        and(
          eq(reviews.collectionId, collectionId),
          eq(reviews.id, reviewId),
          eq(reviews.cardId, effect.cardId),
          // A different operation must not retract the same Review a second time.
          isNull(reviews.undoneAt),
        ),
      )
      .returning({ id: reviews.id })
      .get();
    if (!review) conflict("This Review has already been retracted or is no longer available.");

    for (const { id, before } of effect.cards) {
      db.update(cards)
        .set({ ...schedulingColumns(before), updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
        .run();
    }
    if (effect.addedLeechTag) {
      const tag = db
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, LEECH_TAG)))
        .get();
      if (!tag) conflict("The Review's leech Tag is no longer available.");
      db.delete(noteTags)
        .where(
          and(
            eq(noteTags.collectionId, collectionId),
            eq(noteTags.noteId, effect.noteId),
            eq(noteTags.tagId, tag.id),
          ),
        )
        .run();
    }
    ctx.recordReplicaChanges({
      cardIds: [...affected],
      noteIds: effect.addedLeechTag ? [effect.noteId] : [],
      tagIds: [],
      ...(effect.addedLeechTag
        ? { noteEdits: [{ id: effect.noteId, fields: [], tagKeys: [LEECH_TAG], tagsOnly: true }] }
        : {}),
    });
    return [reviewId, effect.cardId];
  },
};
