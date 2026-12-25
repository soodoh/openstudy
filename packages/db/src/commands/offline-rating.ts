import {
  buildScheduleContextForCard,
  buryCard,
  explainOfflineSchedulingAdjustment,
  matchOfflineCardState,
  offlineCardPrecondition,
  offlineStudyRules,
  offlineStudyRulesTimezone,
  scheduleReview,
  summarizeDailyUsageByCard,
} from "@openstudy/scheduler";
import { and, eq } from "drizzle-orm";
import { readSyncEpoch } from "../replica-epoch";
import {
  requireVerifiedDependencies,
  timezoneMovedWithoutUserSinceCheckpoint,
} from "../replica-history";
import { collections, commandReceipts } from "../schema";
import { loadRatingSubject, rateCard } from "./rating";
import { isRatingAdmitted, ratingDecksAvailable } from "./rating-admission";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";

const clockToleranceMs = 5 * 60_000;

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_REVIEW_CONFLICT", message);
}

/**
 * When the Collection's time zone only moved through non-User moves (the upgrade's UTC move or
 * automatic device following) since this device's checkpoint, returns the time zone the device
 * rated on so the Review keeps its recorded Study Day (ADR-0014) without conflicting.
 */
function nonUserMovedRatingTimezone(
  ctx: CommandExecutionContext,
  rules: string,
  dependsOn: readonly string[],
): string | undefined {
  const device = offlineStudyRulesTimezone(rules);
  if (!device || ctx.baseRevision === null) return undefined;
  const row = ctx.connection.db
    .select({ timezone: collections.timezone })
    .from(collections)
    .where(eq(collections.id, ctx.collectionId))
    .get();
  if (!row || row.timezone === device) return undefined;
  return timezoneMovedWithoutUserSinceCheckpoint(ctx, {
    device,
    current: row.timezone,
    dependsOn,
    allowDeferredAfterUserChange: true,
  })
    ? device
    : undefined;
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
    const dependencies = requireVerifiedDependencies(ctx, dependsOn);

    // Resolve the Study Day, overrides and deadlines at answer time, not upload time.
    const subject = loadRatingSubject(
      ctx,
      cardId,
      reviewedAt,
      nonUserMovedRatingTimezone(ctx, payload.rules, dependsOn),
    );
    if (!subject || subject.card.trashedAt !== null || subject.note.trashedAt !== null) {
      conflict("This Card is no longer available for study.");
    }
    const { snapshot, card, note, siblings } = subject;
    const confirmed = dependencies.map(({ receipt }) => receipt);
    const deviceCard = matchOfflineCardState(
      card,
      payload.before,
      confirmed.flatMap((receipt) => receipt ?? []),
      payload.dayLoad === undefined,
    );
    if (!deviceCard) {
      conflict("The Card's Scheduling State changed on the Instance.");
    }
    const createdOffline = dependencies.some(
      ({ commandType, appliedAt, receipt }) =>
        commandType === "note.offline_author" &&
        appliedAt === card.createdAt &&
        receipt?.entityIds.includes(cardId),
    );
    if (
      reviewedAt < snapshot.collection.createdAt - clockToleranceMs ||
      (!createdOffline && reviewedAt < card.createdAt - clockToleranceMs) ||
      reviewedAt < (card.scheduling.lastReviewAt ?? 0) ||
      studyDay !== snapshot.studyDay
    ) {
      conflict("The answer time or Study Day cannot be verified.");
    }
    if (!ratingDecksAvailable(snapshot, card, targetDeckId)) {
      conflict("This Deck is no longer available for study.");
    }
    const context = buildScheduleContextForCard(snapshot, card, reviewedAt);
    if (payload.rules !== offlineStudyRules(snapshot, card, targetDeckId, context)) {
      conflict("The effective Deck study rules changed on the Instance.");
    }
    // Validate timing, eligibility and Deck membership without charging other devices'
    // daily usage to a queue which already admitted this Card offline. If a
    // verified predecessor adjusted the due date, admission uses the device's due day.
    if (
      !isRatingAdmitted({
        snapshot,
        card: deviceCard,
        targetDeckId,
        studyEarly,
        now: reviewedAt,
        studyDayContext: context.studyDayContext,
      })
    ) {
      conflict("This Card was not eligible at the saved answer time.");
    }
    const { entityIds: ids, scheduled } = rateCard(
      ctx,
      subject,
      { reviewId: payload.id, rating, durationMs, attemptId: null, filteredDeckId: null },
      {
        // The device's burial effects are checked before the write's own guards (duplicate
        // Review, suspended, buried), so an offline rating keeps its error precedence.
        beforeWrite({ buriedSiblingIds: buried }) {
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
        },
      },
    );
    const buried = scheduled.buriedSiblingIds;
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
            after: offlineCardPrecondition({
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
            after: offlineCardPrecondition({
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
