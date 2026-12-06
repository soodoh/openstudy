import type { DomainCommandReceipt } from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  buildStudyQueue,
  buryCard,
  explainOfflineSchedulingAdjustment,
  matchOfflineCardState,
  offlineCardPrecondition,
  offlineStudyRules,
  scheduledReviewRecord,
  scheduleReview,
  summarizeDailyUsageByCard,
} from "@openstudy/scheduler";
import { and, eq, inArray } from "drizzle-orm";
import { readSyncEpoch } from "../replica-epoch";
import { parseJsonSafe } from "../row-mappers";
import { commandReceipts } from "../schema";
import { loadCardStudyDetail, loadCollectionStudySnapshot } from "../study-queries";
import { CommandExecutionError, type CommandHandlerMap } from "./shared";
import { studyCommandHandlers } from "./study";

const clockToleranceMs = 5 * 60_000;

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_REVIEW_CONFLICT", message);
}

export const offlineRatingHandlers: CommandHandlerMap<"review.offline_rate"> = {
  "review.offline_rate"(ctx, payload) {
    const { connection, collectionId, now, baseRevision, currentRevision } = ctx;
    const {
      cardId,
      targetDeckId,
      reviewedAt,
      studyDay,
      rating,
      durationMs,
      studyEarly,
      dependsOn,
    } = payload;
    if (baseRevision === null || baseRevision > currentRevision) {
      conflict("The rating has an invalid Collection checkpoint.");
    }
    const checkpoint = connection.db
      .select({ appliedAt: commandReceipts.appliedAt })
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, collectionId),
          eq(commandReceipts.resultingRevision, baseRevision),
        ),
      )
      .get();
    if (
      reviewedAt > now + clockToleranceMs ||
      (checkpoint && reviewedAt < checkpoint.appliedAt - clockToleranceMs)
    ) {
      conflict("The answer time is outside the plausible range for this device.");
    }
    const required = [...new Set(dependsOn)];
    const receipts = required.length
      ? connection.db
          .select({
            type: commandReceipts.commandType,
            appliedAt: commandReceipts.appliedAt,
            result: commandReceipts.resultJson,
          })
          .from(commandReceipts)
          .where(
            and(
              eq(commandReceipts.collectionId, collectionId),
              inArray(commandReceipts.operationId, required),
            ),
          )
          .all()
      : [];
    if (receipts.length !== required.length) {
      throw new CommandExecutionError(
        "OFFLINE_DEPENDENCY_UNVERIFIED",
        "A required Pending Change has not been verified.",
      );
    }

    // Resolve the Study Day, overrides and deadlines at answer time, not upload time.
    const snapshot = loadCollectionStudySnapshot(connection, collectionId, reviewedAt);
    const detail = loadCardStudyDetail(connection, collectionId, cardId);
    if (!snapshot || !detail || detail.card.trashedAt !== null || detail.note.trashedAt !== null) {
      conflict("This Card is no longer available for study.");
    }
    const { card, note, siblings } = detail;
    const confirmed = receipts.map(({ result }) =>
      parseJsonSafe<DomainCommandReceipt | null>(result, null),
    );
    const deviceCard = matchOfflineCardState(
      card,
      payload.before,
      confirmed.flatMap((receipt) => receipt ?? []),
      payload.dayLoad === undefined,
    );
    if (!deviceCard) {
      conflict("The Card's Scheduling State changed on the Instance.");
    }
    const createdOffline = receipts.some(
      ({ type, appliedAt, result }) =>
        type === "note.offline_author" &&
        appliedAt === card.createdAt &&
        parseJsonSafe<DomainCommandReceipt | null>(result, null)?.entityIds.includes(cardId),
    );
    if (
      reviewedAt < snapshot.collection.createdAt - clockToleranceMs ||
      (!createdOffline && reviewedAt < card.createdAt - clockToleranceMs) ||
      reviewedAt < (card.scheduling.lastReviewAt ?? 0) ||
      studyDay !== snapshot.studyDay
    ) {
      conflict("The answer time or Study Day cannot be verified.");
    }
    if (
      !snapshot.decks.some(({ id }) => id === targetDeckId) ||
      !snapshot.decks.some(({ id }) => id === card.deckId)
    ) {
      conflict("This Deck is no longer available for study.");
    }
    const context = buildScheduleContextForCard(snapshot, card, reviewedAt);
    if (payload.rules !== offlineStudyRules(snapshot, card, targetDeckId, context)) {
      conflict("The effective Deck study rules changed on the Instance.");
    }
    // Validate timing, eligibility and Deck membership without charging other devices'
    // daily usage to a queue which already admitted this Card offline. If a
    // verified predecessor adjusted the due date, admission uses the device's due day.
    const eligible = buildStudyQueue({
      targetDeckId,
      decks: snapshot.decks,
      presets: snapshot.presets,
      cards: [deviceCard],
      now: reviewedAt,
      studyDayContext: context.studyDayContext,
      includeWaitingLearning: studyEarly,
    });
    if (eligible.nextCardId !== card.id)
      conflict("This Card was not eligible at the saved answer time.");
    const scheduled = scheduleReview({
      card,
      rating,
      durationMs,
      context,
      siblings,
      noteTags: note.tags,
    });
    const buried = scheduled.buriedSiblingIds;
    if (
      buried.length !== payload.buriedSiblingIds.length ||
      buried.some((id, index) => id !== payload.buriedSiblingIds[index]) ||
      siblings.some(
        (sibling) =>
          buried.includes(sibling.id) && (sibling.scheduling.lastReviewAt ?? 0) > reviewedAt,
      )
    ) {
      conflict(
        "Sibling Cards changed on the Instance; the rating's burial effects cannot be applied.",
      );
    }
    const ids = studyCommandHandlers["review.record"](
      ctx,
      scheduledReviewRecord(scheduled, {
        id: payload.id,
        cardId,
        attemptId: null,
        expectedFilteredDeckId: null,
      }),
    );
    const { dueAt, dueDay } = scheduled.nextScheduling;
    const deviceSchedule =
      payload.dayLoad && scheduled.nextScheduling.state === "review"
        ? scheduleReview({
            card: deviceCard,
            rating,
            durationMs,
            siblings,
            noteTags: note.tags,
            context: { ...context, loadByDay: payload.dayLoad },
          }).nextScheduling
        : scheduled.nextScheduling;
    const adjustment = explainOfflineSchedulingAdjustment(
      card,
      scheduled.nextScheduling,
      deviceSchedule,
    );
    const untilDay = scheduled.buriedUntilDay;
    const buriedCards = untilDay
      ? siblings
          .filter((sibling) => buried.includes(sibling.id))
          .map((sibling) => ({
            id: sibling.id,
            before: sibling.scheduling,
            afterPrecondition: offlineCardPrecondition({
              ...sibling,
              scheduling: buryCard(sibling.scheduling, untilDay, "sibling"),
            }),
          }))
      : [];
    const usage = summarizeDailyUsageByCard(
      [{ ...scheduled, cardId, undoneAt: null }],
      studyDay,
    ).get(cardId);
    ctx.recordReviewOutcome({
      reviewDue: { dueAt, dueDay },
      reviewUndo: {
        syncEpoch: readSyncEpoch(connection, collectionId),
        reviewId: payload.id,
        targetDeckId,
        cardId,
        noteId: note.id,
        cards: [
          {
            id: cardId,
            before: card.scheduling,
            afterPrecondition: offlineCardPrecondition({
              ...card,
              scheduling: scheduled.nextScheduling,
            }),
          },
          ...buriedCards,
        ],
        addedLeechTag: scheduled.addedLeechTag,
        reviewedAt,
        studyDay,
        usage: usage ?? { newCount: 0, reviewCount: 0 },
      },
      ...(adjustment ? { reviewAdjustment: adjustment } : {}),
      ...(scheduled.buriedUntilDay && buried.length
        ? { reviewBurial: { cardIds: buried, untilDay: scheduled.buriedUntilDay } }
        : {}),
    });
    return ids;
  },
};
