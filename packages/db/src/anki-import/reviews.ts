import { randomUUID } from "node:crypto";
import {
  type AnkiCard,
  type AnkiDecodedArchive,
  type AnkiImportedReview,
  type AnkiScheduleContext,
  type AnkiSourceReview,
  type AnkiSourceReviewEvidence,
  allocateAnkiCardIds,
  captureAnkiSourceReviewEvidence,
  encodeAnkiReview,
  groupAnkiSourceReviews,
  mapAnkiReviewHistory,
  type resolveAnkiScheduleClock,
} from "@openstudy/anki-interop";
import type { Card, SchedulingState } from "@openstudy/domain";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { loadAnkiExportReviews } from "../anki-export";
import type { OpenStudyDatabase } from "../client";
import { mapCardSchedulingRow } from "../row-mappers";
import { ankiImportBaselines, ankiReviewProvenance, cards, reviews } from "../schema";
import { importHash } from "./hash";
import type { ImportReportBuilder } from "./report";

interface ReviewSource {
  readonly cardKey: string | null;
  readonly history: readonly AnkiSourceReview[];
}

export interface PlannedAnkiReview {
  readonly id: string;
  readonly cardId: string | null;
  readonly review: AnkiImportedReview;
  readonly identityKey: string | null;
  readonly eventKey: string;
  readonly eventHash: string;
  readonly eventEvidence: AnkiSourceReviewEvidence;
}

export type RetainedAnkiReviewAlias = Pick<
  typeof ankiReviewProvenance.$inferSelect,
  "reviewId" | "sourceKey" | "eventHash"
>;

type SavedSourceEvent = Pick<RetainedAnkiReviewAlias, "reviewId" | "eventHash"> & {
  readonly cardId: string | null;
};

function reviewEventFields(row: AnkiSourceReview) {
  return [row.interval, row.lastInterval, row.factor, row.durationMs, row.reviewKind] as const;
}

function wireEventKey(row: AnkiSourceReview): string {
  return JSON.stringify([row.cardId, row.id, row.ease, ...reviewEventFields(row)]);
}

function matchExportedReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  byCard: ReadonlyMap<number, readonly AnkiSourceReview[]>,
  now: number,
) {
  const matched = new Map<string, string>();
  if (byCard.size === 0) return matched;
  const activeCards = connection.db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();
  const cardId = allocateAnkiCardIds(activeCards.map(({ id }) => id));
  const sourceKeys = new Set<string>();
  for (const rows of byCard.values()) for (const row of rows) sourceKeys.add(wireEventKey(row));
  for (const review of loadAnkiExportReviews(connection, collectionId)) {
    if (review.cardId === null) continue;
    const wireId = cardId(review.cardId);
    if (!byCard.has(wireId)) continue;
    const wire = encodeAnkiReview(review, wireId, now, () => {});
    if (!wire) continue;
    const key = wireEventKey(wire);
    if (sourceKeys.has(key)) matched.set(key, review.id);
  }
  return matched;
}

function loadReviewBaseline(connection: OpenStudyDatabase, collectionId: string, cardId: string) {
  return connection.db
    .select({ id: reviews.id, undoneAt: reviews.undoneAt })
    .from(reviews)
    .where(and(eq(reviews.collectionId, collectionId), eq(reviews.cardId, cardId)))
    .orderBy(asc(reviews.reviewedAt), asc(reviews.id))
    .all();
}

export function createAnkiReviewPlanner(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: AnkiDecodedArchive,
  context: AnkiScheduleContext,
  clock: ReturnType<typeof resolveAnkiScheduleClock>,
  retainDetached: boolean,
  report: ImportReportBuilder,
  replacing: boolean,
) {
  const { byCard, invalidReviewIds } = groupAnkiSourceReviews(archive, context.now);
  for (const id of invalidReviewIds)
    report.add("omission", "Review", "Invalid source Review fields", String(id));
  const handled = new Set<number>();
  const planned: PlannedAnkiReview[] = [];
  const retainedReviewAliases: RetainedAnkiReviewAlias[] = [];
  const exportedEvents =
    replacing && archive.packageVersion === 3 && archive.collection.sourceSchedulerVersion === 2
      ? matchExportedReviews(connection, collectionId, byCard, context.now)
      : undefined;

  function inspect(source: ReviewSource) {
    const candidates = mapAnkiReviewHistory(source.history, context, clock).map(
      ({ source: row, review }) => {
        const eventHash = importHash([review.rating, ...reviewEventFields(row)]);
        return {
          review,
          eventHash,
          exportedReviewId: exportedEvents?.get(wireEventKey(row)),
          eventEvidence: captureAnkiSourceReviewEvidence(row),
          identityKey:
            source.cardKey === null ? null : JSON.stringify(["card", source.cardKey, row.id]),
          eventKey: JSON.stringify(["event", row.cardId, row.id, eventHash]),
        };
      },
    );
    const keys = candidates.flatMap(({ identityKey, eventKey }) =>
      identityKey === null ? [eventKey] : [identityKey, eventKey],
    );
    const known = new Map<string, SavedSourceEvent>();
    for (let start = 0; start < keys.length; start += 500) {
      const saved = connection.db
        .select({
          key: ankiReviewProvenance.sourceKey,
          reviewId: ankiReviewProvenance.reviewId,
          eventHash: ankiReviewProvenance.eventHash,
          cardId: reviews.cardId,
        })
        .from(ankiReviewProvenance)
        .innerJoin(
          reviews,
          and(
            eq(reviews.collectionId, ankiReviewProvenance.collectionId),
            eq(reviews.id, ankiReviewProvenance.reviewId),
          ),
        )
        .where(
          and(
            eq(ankiReviewProvenance.collectionId, collectionId),
            inArray(ankiReviewProvenance.sourceKey, keys.slice(start, start + 500)),
          ),
        )
        .all();
      for (const item of saved) known.set(item.key, item);
    }
    return candidates.map(({ exportedReviewId, ...candidate }) => {
      const identity =
        candidate.identityKey === null ? undefined : known.get(candidate.identityKey);
      const raw = known.get(candidate.eventKey);
      // Replacement allocates fresh generation keys and detaches every prior Review. The
      // exact source event key can recognize retained history even before that detachment.
      const duplicate =
        identity ??
        (replacing || candidate.identityKey === null || raw?.cardId === null ? raw : undefined);
      return {
        candidate,
        duplicate,
        exportedReviewId,
        conflict: identity !== undefined && identity.eventHash !== candidate.eventHash,
      };
    });
  }

  function append(cardId: string | null, entries: ReturnType<typeof inspect>) {
    for (const { candidate, duplicate, exportedReviewId, conflict } of entries) {
      const id = String(candidate.review.reviewedAt);
      if (conflict)
        report.add("degradation", "Review", "Source Review conflicts with retained history", id);
      else if (duplicate || exportedReviewId !== undefined) {
        if (!duplicate && exportedReviewId !== undefined) {
          // Keep the wire identity after detachment so repeated imports find the same Review.
          retainedReviewAliases.push({
            reviewId: exportedReviewId,
            sourceKey: candidate.eventKey,
            eventHash: candidate.eventHash,
          });
        }
        report.add("preserve", "Review", "Source Review already retained", id);
      } else {
        planned.push({ ...candidate, id: randomUUID(), cardId });
        report.add(
          "create",
          "Review",
          cardId === null
            ? "Detached historical Review retained for Collection statistics"
            : "Historical Review without an undo snapshot",
          id,
        );
      }
    }
  }

  function sourceFor(card: AnkiCard, guid: string, generationKey: string): ReviewSource {
    handled.add(card.id);
    return { cardKey: JSON.stringify([guid, generationKey]), history: byCard.get(card.id) ?? [] };
  }

  return {
    history: (card: AnkiCard) => byCard.get(card.id) ?? [],
    importNew(card: AnkiCard, guid: string, generationKey: string, cardId: string) {
      append(cardId, inspect(sourceFor(card, guid, generationKey)));
    },
    preserve(card: AnkiCard) {
      handled.add(card.id);
      for (const row of byCard.get(card.id) ?? [])
        report.add(
          "preserve",
          "Review",
          "Matched Card's local Review history kept",
          String(row.id),
        );
    },
    overwrite(card: AnkiCard, guid: string, current: Card, incoming: SchedulingState): boolean {
      const source = sourceFor(card, guid, current.generationKey);
      const entries = inspect(source);
      if (entries.some(({ conflict }) => conflict)) return false;
      const currentAt = current.scheduling.lastReviewAt;
      const sourceReset =
        incoming.state === "new"
          ? entries.findLast(
              ({ candidate: { review } }) =>
                review.kind === "manual" && review.cardStateBefore === "new",
            )
          : undefined;
      const incomingAt = sourceReset?.candidate.review.reviewedAt ?? incoming.lastReviewAt;
      if (currentAt !== null && (incomingAt === null || incomingAt < currentAt - 999)) return false;
      const baseline = connection.db
        .select()
        .from(ankiImportBaselines)
        .where(
          and(
            eq(ankiImportBaselines.collectionId, collectionId),
            eq(ankiImportBaselines.cardId, current.id),
          ),
        )
        .get();
      const local = loadReviewBaseline(connection, collectionId, current.id);
      const currentHash = importHash(current.scheduling);
      const unmutated =
        baseline?.schedulingHash === currentHash &&
        baseline.reviewHistoryHash === importHash(local);
      // Without an unmutated baseline, accept only if the snapshot agrees with current
      // state and the retained, unchanged source events prove an exact timeline prefix.
      const continuation =
        currentHash === importHash(incoming) &&
        local.length > 0 &&
        entries.length > local.length &&
        local.every(
          (row, index) => row.undoneAt === null && entries[index]?.duplicate?.reviewId === row.id,
        );
      if (!unmutated && !continuation) return false;
      append(current.id, entries);
      return true;
    },
    finish() {
      const sourceCardIds = new Set(archive.cards.map(({ id }) => id));
      for (const finding of archive.diagnostics) {
        if (finding.code === "MALFORMED_CARD" && finding.entityId !== undefined)
          sourceCardIds.add(Number(finding.entityId));
      }
      for (const [cardId, history] of byCard) {
        if (handled.has(cardId)) continue;
        if (!sourceCardIds.has(cardId) && retainDetached) {
          append(null, inspect({ cardKey: null, history }));
          continue;
        }
        const reason = sourceCardIds.has(cardId)
          ? "Source Card was not imported"
          : "Detached Review requires a .colpkg archive";
        for (const row of history) report.add("omission", "Review", reason, String(row.id));
      }
      return { reviews: planned, retainedReviewAliases };
    },
  };
}

export function persistAnkiReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  planned: readonly PlannedAnkiReview[],
  retainedReviewAliases: readonly RetainedAnkiReviewAlias[] = [],
) {
  for (const alias of retainedReviewAliases) {
    connection.db
      .insert(ankiReviewProvenance)
      .values({ collectionId, ...alias })
      .onConflictDoNothing()
      .run();
  }
  for (const { id, cardId, review, identityKey, eventKey, eventHash, eventEvidence } of planned) {
    connection.db
      .insert(reviews)
      .values({ ...review, id, collectionId, cardId })
      .run();
    const source = { collectionId, reviewId: id, eventHash };
    if (identityKey !== null)
      connection.db
        .insert(ankiReviewProvenance)
        .values({ ...source, sourceKey: identityKey, eventEvidence })
        .run();
    connection.db
      .insert(ankiReviewProvenance)
      .values({ ...source, sourceKey: eventKey })
      .onConflictDoNothing()
      .run();
  }
}

export function persistAnkiScheduleBaseline(
  connection: OpenStudyDatabase,
  collectionId: string,
  cardId: string,
) {
  const card = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
    .get();
  if (!card) throw new Error("Committed Card is missing");
  const hashes = {
    schedulingHash: importHash(mapCardSchedulingRow(card)),
    reviewHistoryHash: importHash(loadReviewBaseline(connection, collectionId, cardId)),
  };
  connection.db
    .insert(ankiImportBaselines)
    .values({ collectionId, cardId, ...hashes })
    .onConflictDoUpdate({
      target: [ankiImportBaselines.collectionId, ankiImportBaselines.cardId],
      set: hashes,
    })
    .run();
}
