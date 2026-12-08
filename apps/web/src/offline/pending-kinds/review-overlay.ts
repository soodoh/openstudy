import {
  type Card,
  type CollectionSnapshot,
  type DomainCommandReceipt,
  type LocalTodayActivity,
  type Note,
  OFFLINE_REVIEW_UNDO_VERSION,
  type StudyDay,
  type TodayReviewActivity,
} from "@openstudy/domain";
import { type ScheduleReviewResult, summarizeDailyUsageByCard } from "@openstudy/scheduler";
import { type ProjectedReviewEffect, restoreReviewEffect } from "../review-undo";
import type { OfflinePendingChange, OfflineVerifiedChange } from "../sync-ledger";
import { todayReview } from "./rating";

type LocalReview = ScheduleReviewResult & { readonly cardId: string; readonly undoneAt: null };
type CanonicalUndo = NonNullable<DomainCommandReceipt["reviewUndo"]>;

/**
 * The ratings and Undo the overlay has shown so far. A rating records its device result (and
 * its inverse when a pending Undo targets it); an Undo reverts either that local result or a
 * verified rating's canonical effects. At the end it gives the device's study usage and the
 * Reviews it added to, or undid from, the snapshot's Today Stats baseline.
 */
export class ReviewOverlay {
  private readonly localReviews = new Map<string, LocalReview>();
  private readonly localEffects = new Map<string, ProjectedReviewEffect>();
  private readonly canonicalUndos: CanonicalUndo[] = [];
  private readonly undoneReviews: TodayReviewActivity[] = [];
  private readonly undoTargets: ReadonlySet<string>;
  private readonly verifiedReviews: ReadonlyMap<string, TodayReviewActivity>;

  constructor(
    projected: readonly OfflinePendingChange[],
    verified: readonly OfflineVerifiedChange[],
  ) {
    this.undoTargets = new Set(
      projected.flatMap(({ edit }) =>
        edit.version === OFFLINE_REVIEW_UNDO_VERSION
          ? [edit.command.payload.ratingOperationId]
          : [],
      ),
    );
    this.verifiedReviews = new Map(
      verified.flatMap(({ receipt, review }) =>
        review ? [[receipt.operationId, review] as const] : [],
      ),
    );
  }

  /** Whether a pending Undo targets this rating, so its inverse must be captured. */
  capturesInverse(ratingOperationId: string): boolean {
    return this.undoTargets.has(ratingOperationId);
  }

  /** A rating shown on this device, with its inverse when an Undo targets it. */
  showRating(operationId: string, review: LocalReview, inverse?: ProjectedReviewEffect): void {
    if (inverse) this.localEffects.set(operationId, inverse);
    this.localReviews.set(operationId, review);
  }

  /** Reverts a rating shown on this device. False when it wasn't shown or no longer matches. */
  undoShownRating(
    ratingOperationId: string,
    cards: Map<string, Card>,
    notes: Map<string, Note>,
  ): boolean {
    const local = this.localEffects.get(ratingOperationId);
    if (!local || !restoreReviewEffect(cards, notes, local)) return false;
    this.localReviews.delete(ratingOperationId);
    this.localEffects.delete(ratingOperationId);
    return true;
  }

  /** Reverts a verified rating's canonical effects. False when they no longer match. */
  undoVerifiedRating(
    ratingOperationId: string,
    confirmed: CanonicalUndo,
    appliedAt: number | undefined,
    cards: Map<string, Card>,
    notes: Map<string, Note>,
  ): boolean {
    if (!restoreReviewEffect(cards, notes, confirmed, appliedAt)) return false;
    this.canonicalUndos.push(confirmed);
    const review = this.verifiedReviews.get(ratingOperationId);
    if (review) this.undoneReviews.push(review);
    return true;
  }

  /** The snapshot's study usage on `studyDay`, after the Reviews shown and undone here. */
  studyUsage(
    baseline: CollectionSnapshot["studyUsage"],
    studyDay: StudyDay,
  ): NonNullable<CollectionSnapshot["studyUsage"]> {
    const usage = new Map(
      Object.entries(baseline?.studyDay === studyDay ? (baseline.byCardId ?? {}) : {}),
    );
    for (const undo of this.canonicalUndos) {
      if (undo.studyDay !== studyDay) continue;
      const current = usage.get(undo.cardId);
      if (!current) continue;
      usage.set(undo.cardId, {
        newCount: Math.max(0, current.newCount - undo.usage.newCount),
        reviewCount: Math.max(0, current.reviewCount - undo.usage.reviewCount),
      });
    }
    for (const [id, counts] of summarizeDailyUsageByCard(
      [...this.localReviews.values()],
      studyDay,
    )) {
      const current = usage.get(id);
      usage.set(id, {
        newCount: counts.newCount + (current?.newCount ?? 0),
        reviewCount: counts.reviewCount + (current?.reviewCount ?? 0),
      });
    }
    return { studyDay, byCardId: Object.fromEntries(usage) };
  }

  /** Reviews this device added to, or undid from, the snapshot's Today Stats baseline. */
  todayActivity(): LocalTodayActivity {
    return {
      added: [...this.localReviews.values()].map((review) => todayReview(review, review.cardId)),
      undone: this.undoneReviews,
    };
  }
}
