import type { Review, SchedulingState } from "@openstudy/domain";
import type { ExportFinding } from "./media-export";
import type { AnkiRevlogEntry, AnkiRevlogKind } from "./types";

const MAX_I32 = 2_147_483_647;
const MAX_U32 = 4_294_967_295;

export interface AnkiSourceReviewEvidence {
  readonly interval: number;
  readonly lastInterval: number;
  readonly reviewKind: AnkiRevlogKind;
  readonly factor: number;
  readonly factorEncoding: "none" | "fsrs" | "sm2" | "unknown";
}

export type NativeReviewTransition =
  | { readonly action: "reset" }
  | {
      readonly action: "rate" | "set_due" | "reschedule";
      readonly after: Pick<
        SchedulingState,
        "state" | "dueAt" | "scheduledDays" | "difficulty" | "filteredCramDueAt"
      >;
      readonly filtered: boolean;
    };

export interface AnkiExportReview extends Review {
  readonly nativeTransition: NativeReviewTransition | null;
  readonly ankiSource: AnkiSourceReviewEvidence | null;
}

export function captureAnkiSourceReviewEvidence({
  interval,
  lastInterval,
  reviewKind,
  factor,
}: AnkiRevlogEntry): AnkiSourceReviewEvidence {
  // The pinned Anki encoding uses disjoint ranges even in collections that switched schedulers.
  const factorEncoding =
    factor === 0
      ? "none"
      : factor >= 100 && factor <= 1100
        ? "fsrs"
        : factor >= 1300
          ? "sm2"
          : "unknown";
  return { interval, lastInterval, reviewKind, factor, factorEncoding };
}

type ReviewWireFields = Pick<
  AnkiRevlogEntry,
  "interval" | "lastInterval" | "reviewKind" | "factor"
>;

function sourceFields(
  source: AnkiSourceReviewEvidence,
  finding: ExportFinding,
): ReviewWireFields | null {
  const { interval, lastInterval, reviewKind, factor, factorEncoding } = source;
  if (factorEncoding === "fsrs" || factorEncoding === "none")
    return { interval, lastInterval, reviewKind, factor };
  // A missing factor is not an FSRS estimate. On these kinds, zero would turn the event into a different action.
  if (reviewKind === 3 || reviewKind === 4) return null;
  finding(
    "degradation",
    "Review ease factors without a compatible FSRS difficulty were not carried forward.",
  );
  return { interval, lastInterval, reviewKind, factor: 0 };
}

function difficultyFactor(difficulty: number | null) {
  return difficulty !== null && difficulty >= 1 && difficulty <= 10
    ? Math.floor(((difficulty - 1) / 9 + 0.1) * 1_000)
    : 0;
}

function secondsInterval(start: number, end: number): number | null {
  return end > start ? -Math.ceil((end - start) / 1_000) : null;
}

function nativeInterval(
  state: Pick<SchedulingState, "state" | "dueAt" | "scheduledDays">,
  at: number | null,
) {
  if (state.state === "new") return 0;
  if (state.dueAt !== null) return at === null ? null : secondsInterval(at, state.dueAt);
  return state.scheduledDays ?? 0;
}

function nativeFields(review: AnkiExportReview): ReviewWireFields | null {
  const before = review.stateBefore?.scheduling;
  const transition = review.nativeTransition;
  if (!before || !transition) return null;
  const lastInterval = nativeInterval(before, before.lastReviewAt);
  if (lastInterval === null) return null;
  if (transition.action === "reset") return { interval: 0, lastInterval, reviewKind: 4, factor: 0 };

  const { after, filtered, action } = transition;
  if (action === "rate" && review.kind === "cram") {
    const interval =
      after.filteredCramDueAt === null
        ? 0
        : secondsInterval(review.reviewedAt, after.filteredCramDueAt);
    return interval === null ? null : { interval, lastInterval, reviewKind: 3, factor: 0 };
  }
  const factor = difficultyFactor(after.difficulty);
  const interval = nativeInterval(after, review.reviewedAt);
  if (interval === null) return null;
  if (action === "set_due")
    return factor ? { interval, lastInterval, reviewKind: 4, factor } : null;
  if (action === "reschedule") return { interval, lastInterval, reviewKind: 5, factor };
  // The filtered wire category has no explicit Learn/Relearn subtype; retain those categories.
  const kind = review.kind;
  switch (kind) {
    case "learn":
      return { interval, lastInterval, reviewKind: 0, factor };
    case "relearn":
      return { interval, lastInterval, reviewKind: 2, factor };
    case "review":
      return {
        interval,
        lastInterval,
        reviewKind: filtered && factor && lastInterval >= 0 ? 3 : 1,
        factor,
      };
    case "cram": // Handled above only for rating transitions.
    case "manual":
    case "rescheduled":
      return null;
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unhandled Review kind: ${String(exhaustive)}`);
    }
  }
}

export function encodeAnkiReview(
  review: AnkiExportReview,
  cardId: number,
  now: number,
  finding: ExportFinding,
): AnkiRevlogEntry | null {
  if (review.undoneAt !== null || review.cardId === null) return null;
  const fields = review.ankiSource
    ? sourceFields(review.ankiSource, finding)
    : nativeFields(review);
  const id = review.reviewedAt;
  const ease = review.rating ?? 0;
  if (
    !fields ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    id > now ||
    !Number.isSafeInteger(review.durationMs) ||
    review.durationMs < 0 ||
    review.durationMs > MAX_U32 ||
    [fields.interval, fields.lastInterval].some(
      (value) => !Number.isInteger(value) || value < -MAX_I32 - 1 || value > MAX_I32,
    ) ||
    (fields.reviewKind < 4 ? ease < 1 || ease > 4 : ease !== 0)
  ) {
    finding(
      "omission",
      "Reviews without enough evidence for an Anki rating, interval, or scheduling action were omitted.",
    );
    return null;
  }
  return { ...fields, cardId, ease, id, durationMs: review.durationMs };
}

export function encodeAnkiReviews(
  reviews: readonly AnkiExportReview[],
  cardIds: ReadonlyMap<string, number>,
  now: number,
  finding: ExportFinding,
): AnkiRevlogEntry[] {
  const seen = new Set<number>();
  const rows: AnkiRevlogEntry[] = [];
  for (const review of reviews.toSorted(
    (a, b) => a.reviewedAt - b.reviewedAt || a.id.localeCompare(b.id),
  )) {
    const cardId = review.cardId === null ? undefined : cardIds.get(review.cardId);
    if (cardId === undefined) continue;
    const row = encodeAnkiReview(review, cardId, now, finding);
    if (!row) continue;
    if (seen.has(row.id)) {
      finding(
        "omission",
        "Reviews sharing an Anki timestamp were omitted rather than changing their recorded time.",
      );
      continue;
    }
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}
