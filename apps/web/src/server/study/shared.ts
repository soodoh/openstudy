import type { CollectionStudySnapshot, OpenStudyDatabase } from "@openstudy/db";
import type { Card, DomainCommandResult, ReviewRating, StudyDay } from "@openstudy/domain";
import {
  type RatingPreview,
  resolveEffectiveDeckConfig,
  type ScheduleContext,
} from "@openstudy/scheduler";
import { resolveUserCollectionId } from "../collection-access";
import { mapCommandErrorToHttpStatus } from "../route-helpers";
import type {
  CollectionMutationResult,
  StudyRatingPreviewOption,
  StudyRatingPreviews,
} from "../runtime-registry";

export function formatRatingIntervalLabel(preview: RatingPreview): string {
  if (preview.intervalKind === "intraday" && preview.delayMs !== null) {
    const seconds = Math.max(1, Math.round(preview.delayMs / 1_000));
    if (seconds < 60) {
      return "<1m";
    }
    const minutes = Math.round(preview.delayMs / 60_000);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    const hours = Number((preview.delayMs / 3_600_000).toFixed(1));
    return `${hours}h`;
  }

  const days = Math.max(1, preview.intervalDays ?? 1);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Number((days / 30).toFixed(1))}mo`;
  }
  return `${Number((days / 365).toFixed(1))}y`;
}

export function buildLoadByDay(
  cards: readonly Card[],
  currentStudyDay: StudyDay,
): Map<StudyDay, number> {
  const loadByDay = new Map<StudyDay, number>();
  for (const card of cards) {
    if (card.trashedAt !== null || card.scheduling.suspended) {
      continue;
    }
    const dueDay = card.scheduling.dueDay;
    if (dueDay !== null && dueDay >= currentStudyDay) {
      loadByDay.set(dueDay, (loadByDay.get(dueDay) ?? 0) + 1);
    }
  }
  return loadByDay;
}

export function buildScheduleContextForCard(
  snapshot: CollectionStudySnapshot,
  card: Pick<Card, "deckId">,
  now: number,
): ScheduleContext {
  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const effective = resolveEffectiveDeckConfig(
    card.deckId,
    decksById,
    presetsById,
    snapshot.studyDay,
  );
  return {
    now,
    studyDayContext: {
      timezone: snapshot.collection.timezone,
      dayRolloverHour: snapshot.collection.dayRolloverHour,
    },
    preset: effective.preset,
    examDeadline: effective.examDeadline,
    loadByDay: buildLoadByDay(snapshot.cards, snapshot.studyDay),
  };
}

export function toStudyRatingPreviews(
  previews: Readonly<Record<ReviewRating, RatingPreview>>,
): StudyRatingPreviews {
  const mapOne = (rating: ReviewRating): StudyRatingPreviewOption => {
    const p = previews[rating];
    return {
      rating,
      label: formatRatingIntervalLabel(p),
      intervalKind: p.intervalKind,
      delayMs: p.delayMs,
      intervalDays: p.intervalDays,
      dueAt: p.nextScheduling.dueAt,
      dueDay: p.nextScheduling.dueDay,
    };
  };
  return {
    1: mapOne(1),
    2: mapOne(2),
    3: mapOne(3),
    4: mapOne(4),
  };
}

export type StudyMutationError = Extract<CollectionMutationResult<never>, { ok: false }>;

export function resolveMutationCollectionId(
  database: OpenStudyDatabase,
  userId: string,
): { readonly ok: true; readonly collectionId: string } | StudyMutationError {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }
  return resolved;
}

export function mapCommandFailure(
  cmdRes: Extract<DomainCommandResult, { ok: false }>,
): StudyMutationError {
  return {
    ok: false,
    status: mapCommandErrorToHttpStatus(cmdRes.code),
    code: cmdRes.code,
    error: cmdRes.message,
    ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
  };
}
