import type { Review, ReviewRating } from "@openstudy/domain";
import { diffStudyDays, getStudyDay } from "@openstudy/scheduler";
import {
  type AnkiScheduleContext,
  resolveAnkiReviewStudyDay,
  resolveAnkiScheduleClock,
} from "./source-study-day";
import type { AnkiDecodedArchive, AnkiRevlogEntry } from "./types";

const DAY_SECS = 86_400;

export type AnkiImportedReview = Omit<
  Review,
  "id" | "collectionId" | "cardId" | "attemptId" | "undoneAt" | "stateBefore"
>;

export const isAnkiReset = (row: AnkiRevlogEntry) => row.reviewKind === 4 && row.factor === 0;
export const isAnkiCram = (row: AnkiRevlogEntry) => row.reviewKind === 3 && row.factor === 0;

export function ankiRating(
  row: AnkiRevlogEntry,
  context: AnkiScheduleContext,
): ReviewRating | null {
  if (row.reviewKind >= 4 || row.ease < 1 || row.ease > 4) return null;
  const needsUpgrade =
    context.collection.sourceSchedulerVersion === 1 && !context.collection.schedulerV1Upgraded;
  if (
    needsUpgrade &&
    (row.reviewKind === 0 || row.reviewKind === 2) &&
    (row.ease === 2 || row.ease === 3)
  )
    return (row.ease + 1) as ReviewRating;
  return row.ease as ReviewRating;
}

export function groupAnkiSourceReviews(archive: AnkiDecodedArchive, now: number) {
  const byCard = new Map<number, AnkiRevlogEntry[]>();
  const invalidReviewIds: number[] = [];
  const invalidReviewCardIds = new Set<number>();
  for (const row of archive.revlogs) {
    if (!isValidAnkiReview(row, now)) {
      invalidReviewIds.push(row.id);
      invalidReviewCardIds.add(row.cardId);
      continue;
    }
    const group = byCard.get(row.cardId) ?? [];
    group.push(row);
    byCard.set(row.cardId, group);
  }
  // Reader diagnostics for discarded Reviews do not identify their source Card.
  const hasUnattributedReviewOmission = archive.diagnostics.some(
    ({ code }) => code === "MALFORMED_REVLOG",
  );
  return { byCard, invalidReviewIds, invalidReviewCardIds, hasUnattributedReviewOmission };
}

export function isValidAnkiReview(row: AnkiRevlogEntry, now: number): boolean {
  return (
    Number.isSafeInteger(row.id) &&
    row.id > 0 &&
    row.id <= now &&
    Number.isSafeInteger(row.cardId) &&
    row.cardId > 0 &&
    Number.isInteger(row.ease) &&
    row.ease >= (row.reviewKind < 4 ? 1 : 0) &&
    row.ease <= (row.reviewKind < 4 ? 4 : 0) &&
    Number.isSafeInteger(row.durationMs) &&
    row.durationMs >= 0 &&
    Number.isSafeInteger(row.interval) &&
    Number.isSafeInteger(row.lastInterval) &&
    Number.isSafeInteger(row.factor) &&
    row.factor >= 0
  );
}

function intervalDays(interval: number): number {
  return interval < 0 ? -interval / DAY_SECS : interval;
}

export function mapAnkiReviewHistory(
  rows: readonly AnkiRevlogEntry[],
  context: AnkiScheduleContext,
  clock = resolveAnkiScheduleClock(context),
): { readonly source: AnkiRevlogEntry; readonly review: AnkiImportedReview }[] {
  const reviewStudyDay = resolveAnkiReviewStudyDay(context);
  let previousGrade: number | null = null;
  let learningKind: "learn" | "relearn" | null = null;
  let startKnown = false;
  return rows
    .filter((row) => isValidAnkiReview(row, context.now))
    .sort((a, b) => a.id - b.id)
    .map((row) => {
      let kind: Review["kind"];
      switch (row.reviewKind) {
        case 0:
          kind = "learn";
          break;
        case 1:
          kind = "review";
          break;
        case 2:
          kind = "relearn";
          break;
        case 3:
          kind = isAnkiCram(row)
            ? "cram"
            : row.lastInterval < 0
              ? (learningKind ?? "review")
              : "review";
          break;
        case 4:
          kind = "manual";
          break;
        case 5:
          kind = "rescheduled";
          break;
      }
      const reset = isAnkiReset(row);
      if (reset) {
        previousGrade = null;
        learningKind = null;
        startKnown = true;
      }
      const studyDay = reviewStudyDay(row.id);
      const rating = ankiRating(row, context);
      const graded = rating !== null && kind !== "cram";
      const cardStateBefore =
        reset || (kind === "learn" && (startKnown || row.lastInterval === 0))
          ? "new"
          : kind === "learn"
            ? "learning"
            : kind === "review"
              ? "review"
              : kind === "relearn"
                ? "relearning"
                : null;
      const elapsedDays =
        graded && previousGrade !== null
          ? clock
            ? clock.daysAgo(previousGrade) - clock.daysAgo(row.id)
            : diffStudyDays(
                getStudyDay(previousGrade, context.receiving),
                getStudyDay(row.id, context.receiving),
              )
          : null;
      if (graded) {
        previousGrade = row.id;
        learningKind = kind === "learn" || kind === "relearn" ? kind : null;
        startKnown = false;
      }
      return {
        source: row,
        review: {
          reviewedAt: row.id,
          studyDay,
          kind,
          rating,
          durationMs: row.durationMs,
          cardStateBefore,
          scheduledDaysBefore: intervalDays(row.lastInterval),
          elapsedDays,
        },
      };
    });
}
