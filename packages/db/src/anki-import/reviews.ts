import { randomUUID } from "node:crypto";
import {
  type AnkiCard,
  type AnkiDecodedArchive,
  type AnkiImportedReview,
  type AnkiScheduleContext,
  type AnkiSourceReview,
  type AnkiSourceReviewEvidence,
  captureAnkiSourceReviewEvidence,
  encodeAnkiReview,
  groupAnkiSourceReviews,
  mapAnkiReviewHistory,
  primaryAnkiId,
  type resolveAnkiScheduleClock,
} from "@openstudy/anki-interop";
import type { Card, SchedulingState } from "@openstudy/domain";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { loadAnkiReviewOrigins } from "../anki-export";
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

interface SavedSourceEvent {
  readonly reviewId: string;
  readonly eventHash: string | null;
  readonly cardId: string | null;
  readonly hasNativeTransition: boolean;
}

function reviewEventFields(row: AnkiSourceReview) {
  return [row.interval, row.lastInterval, row.factor, row.durationMs, row.reviewKind] as const;
}

function wireNoteEventKey(noteId: number, row: AnkiSourceReview): string {
  return JSON.stringify([noteId, row.id, row.ease, ...reviewEventFields(row)]);
}

function wireEventKey(noteId: number, row: AnkiSourceReview): string {
  return `${row.cardId}:${wireNoteEventKey(noteId, row)}`;
}

function matchExportedReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: AnkiDecodedArchive,
  byCard: ReadonlyMap<number, readonly AnkiSourceReview[]>,
  now: number,
  report: ImportReportBuilder,
) {
  const matched = new Set<string>();
  if (byCard.size === 0) return matched;
  const incomingCards = new Map(archive.cards.map(({ id, noteId }) => [id, noteId]));
  const incomingNotes = new Set(archive.notes.map(({ id }) => id));
  const incomingCardIdsByEvent = new Map<string, number[]>();
  const incomingReviewTimes = new Set<number>();
  for (const [cardId, rows] of byCard) {
    const noteId = incomingCards.get(cardId);
    if (noteId === undefined || !incomingNotes.has(noteId)) continue;
    for (const row of rows) {
      const key = wireNoteEventKey(noteId, row);
      const ids = incomingCardIdsByEvent.get(key) ?? [];
      ids.push(cardId);
      incomingCardIdsByEvent.set(key, ids);
      incomingReviewTimes.add(row.id);
    }
  }
  if (incomingCardIdsByEvent.size === 0) return matched;

  const origins = loadAnkiReviewOrigins(connection, collectionId, false);
  const knownCardIds = new Set(
    connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(eq(cards.collectionId, collectionId))
      .all()
      .map(({ id }) => id),
  );
  for (const { cardId } of origins) if (cardId !== null) knownCardIds.add(cardId);
  const wireIds = new Map<string, number>();
  const used = new Set<number>();
  const collided = new Set<number>([0, 1]);
  for (const id of knownCardIds) {
    const wireId = primaryAnkiId("Card", id);
    if (used.has(wireId)) collided.add(wireId);
    used.add(wireId);
    wireIds.set(id, wireId);
  }
  const ambiguous = new Map<string, number>();
  for (const { review, cardId, noteId } of origins) {
    if (cardId === null || noteId === null || !incomingReviewTimes.has(review.reviewedAt)) continue;
    const wireId = wireIds.get(cardId);
    if (wireId === undefined) continue;
    const wire = encodeAnkiReview({ ...review, cardId }, wireId, now, () => {});
    if (!wire) continue;
    const wireNoteId = primaryAnkiId("Note", noteId);
    const noteEventKey = wireNoteEventKey(wireNoteId, wire);
    const sourceIds = incomingCardIdsByEvent.get(noteEventKey);
    if (!sourceIds) continue;
    if (collided.has(wireId)) {
      for (const sourceId of sourceIds) ambiguous.set(`${sourceId}:${noteEventKey}`, wire.id);
    } else if (sourceIds.includes(wireId)) {
      const key = wireEventKey(wireNoteId, wire);
      if (matched.has(key)) ambiguous.set(key, wire.id);
      matched.add(key);
    }
  }
  // A salted Card ID or an identical competing Review cannot be reconstructed from
  // the retained evidence alone. Do not claim that the incoming event was retained.
  for (const [key, reviewId] of ambiguous) {
    matched.delete(key);
    report.add("degradation", "Review", "Exported Review identity is ambiguous", String(reviewId));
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
  const exportedEvents =
    replacing && archive.packageVersion === 3 && archive.collection.sourceSchedulerVersion === 2
      ? matchExportedReviews(connection, collectionId, archive, byCard, context.now, report)
      : undefined;

  function inspect(source: ReviewSource, noteId?: number) {
    const candidates = mapAnkiReviewHistory(source.history, context, clock).map(
      ({ source: row, review }) => {
        const eventHash = importHash([review.rating, ...reviewEventFields(row)]);
        return {
          review,
          eventHash,
          exported: noteId !== undefined && exportedEvents?.has(wireEventKey(noteId, row)),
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
          hasNativeTransition: isNotNull(reviews.nativeTransition).mapWith(Boolean),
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
    return candidates.map(({ exported, ...candidate }) => {
      const identity =
        candidate.identityKey === null ? undefined : known.get(candidate.identityKey);
      // Native export aliases from older builds lacked independent Note identity.
      // Only actual Anki import provenance can be used without rechecking the origin.
      const saved = known.get(candidate.eventKey);
      const raw = saved?.hasNativeTransition ? undefined : saved;
      // Replacement allocates fresh generation keys and detaches every prior Review. The
      // exact source event key can recognize retained history even before that detachment.
      const duplicate =
        identity ??
        (replacing || candidate.identityKey === null || raw?.cardId === null ? raw : undefined);
      return {
        candidate,
        duplicate,
        exported,
        conflict: identity !== undefined && identity.eventHash !== candidate.eventHash,
      };
    });
  }

  function append(cardId: string | null, entries: ReturnType<typeof inspect>) {
    for (const { candidate, duplicate, exported, conflict } of entries) {
      const id = String(candidate.review.reviewedAt);
      if (conflict)
        report.add("degradation", "Review", "Source Review conflicts with retained history", id);
      else if (duplicate || exported) {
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
      append(cardId, inspect(sourceFor(card, guid, generationKey), card.noteId));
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
      return { reviews: planned };
    },
  };
}

export function persistAnkiReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  planned: readonly PlannedAnkiReview[],
) {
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
