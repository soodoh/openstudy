import { randomUUID } from "node:crypto";
import {
  type AnkiCard,
  type AnkiDecodedArchive,
  type AnkiImportedReview,
  type AnkiScheduleContext,
  type AnkiSourceReview,
  type AnkiSourceReviewEvidence,
  allocateAnkiCardIds,
  allocateAnkiNoteIds,
  captureAnkiSourceReviewEvidence,
  encodeAnkiReview,
  groupAnkiSourceReviews,
  mapAnkiReviewHistory,
  primaryAnkiId,
  type resolveAnkiScheduleClock,
  type StagedAnkiArchive,
} from "@openstudy/anki-interop";
import type { Card, SchedulingState } from "@openstudy/domain";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { loadAnkiReviewOrigins } from "../anki-export";
import type { OpenStudyDatabase } from "../client";
import { mapCardSchedulingRow } from "../row-mappers";
import { ankiImportBaselines, ankiReviewProvenance, cards, notes, reviews } from "../schema";
import { importHash } from "./hash";
import type { ImportReportBuilder } from "./report";

interface ReviewSource {
  readonly cardKey: string | null;
  readonly history: readonly AnkiSourceReview[];
}

export interface PlannedAnkiReview {
  readonly id: string;
  readonly cardId: string | null;
  readonly detachedImportCardKey?: string;
  readonly review: AnkiImportedReview;
  readonly identityKey: string | null;
  readonly eventKey: string;
  readonly eventHash: string;
  readonly eventEvidence: AnkiSourceReviewEvidence;
}

export interface PlannedAnkiReviewAlias {
  readonly sourceKey: string;
  readonly reviewId: string;
}

export interface PlannedDetachedImportCardIdentity {
  readonly reviewId: string;
  readonly detachedImportCardKey: string;
}

interface SavedSourceEvent {
  readonly reviewId: string;
  readonly eventHash: string | null;
  readonly cardId: string | null;
  readonly detachedCardId: string | null;
  readonly detachedNoteId: string | null;
  readonly detachedImportCardKey: string | null;
  readonly hasNativeTransition: boolean;
}

function reviewEventFields(row: AnkiSourceReview) {
  return [row.interval, row.lastInterval, row.factor, row.durationMs, row.reviewKind] as const;
}

function wireNoteEventKey(noteId: number, row: AnkiSourceReview): string {
  return JSON.stringify([noteId, row.id, row.ease, ...reviewEventFields(row)]);
}

function wireEventKey(cardId: number, noteEventKey: string): string {
  return `export:${cardId}:${noteEventKey}`;
}

function matchExportedReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: AnkiDecodedArchive,
  byCard: ReadonlyMap<number, readonly AnkiSourceReview[]>,
  now: number,
  report: ImportReportBuilder,
) {
  // A null value is exact overlap that does not need a new alias.
  const matched = new Map<string, PlannedAnkiReviewAlias | null>();
  if (byCard.size === 0) return matched;
  const incomingCards = new Map(archive.cards.map(({ id, noteId }) => [id, noteId]));
  const incomingNotes = new Set(archive.notes.map(({ id }) => id));
  const incomingCardIdsByEvent = new Map<string, number[]>();
  const incomingReviewTimes = new Set<number>();
  const incomingKeys: string[] = [];
  for (const [cardId, rows] of byCard) {
    const noteId = incomingCards.get(cardId);
    if (noteId === undefined || !incomingNotes.has(noteId)) continue;
    for (const row of rows) {
      const key = wireNoteEventKey(noteId, row);
      const ids = incomingCardIdsByEvent.get(key) ?? [];
      ids.push(cardId);
      incomingCardIdsByEvent.set(key, ids);
      incomingReviewTimes.add(row.id);
      incomingKeys.push(wireEventKey(cardId, key));
    }
  }
  if (incomingKeys.length === 0) return matched;

  const { db } = connection;
  for (let start = 0; start < incomingKeys.length; start += 500) {
    const aliases = db
      .select({ key: ankiReviewProvenance.sourceKey })
      .from(ankiReviewProvenance)
      .where(
        and(
          eq(ankiReviewProvenance.collectionId, collectionId),
          inArray(ankiReviewProvenance.sourceKey, incomingKeys.slice(start, start + 500)),
        ),
      )
      .all();
    for (const { key } of aliases) matched.set(key, null);
  }
  if (matched.size === incomingKeys.length) return matched;

  const origins = loadAnkiReviewOrigins(connection, collectionId, false);
  if (origins.length === 0) return matched;

  // Allocate from the full active export roster, including rows omitted by projection.
  const collectionCards = db
    .select({ id: cards.id, trashedAt: cards.trashedAt })
    .from(cards)
    .where(eq(cards.collectionId, collectionId))
    .all();
  const activeCardIds = new Set(
    collectionCards.filter(({ trashedAt }) => trashedAt === null).map(({ id }) => id),
  );
  const activeNoteIds = new Set(
    db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), isNull(notes.trashedAt)))
      .all()
      .map(({ id }) => id),
  );
  const activeCardId = allocateAnkiCardIds(activeCardIds);
  const activeNoteId = allocateAnkiNoteIds(activeNoteIds);
  const knownCardIds = new Set(collectionCards.map(({ id }) => id));
  for (const { cardId } of origins) if (cardId !== null) knownCardIds.add(cardId);
  const primaryCardIds = new Map<string, number>();
  const used = new Set<number>();
  const collided = new Set<number>([0, 1]);
  for (const id of knownCardIds) {
    const wireId = primaryAnkiId("Card", id);
    if (used.has(wireId)) collided.add(wireId);
    used.add(wireId);
    primaryCardIds.set(id, wireId);
  }
  const ambiguous = new Map<string, number>();
  const unreproducedActiveSalts = new Map<string, number>();
  const exact = new Map<
    string,
    { cardId: string; noteId: string; reviewId: string; active: boolean }
  >();
  for (const { review, cardId, noteId } of origins) {
    if (cardId === null || noteId === null || !incomingReviewTimes.has(review.reviewedAt)) continue;
    const primaryCardId = primaryCardIds.get(cardId);
    if (primaryCardId === undefined) continue;
    const active = review.cardId !== null && activeCardIds.has(cardId) && activeNoteIds.has(noteId);
    const wireId = active ? activeCardId(cardId) : primaryCardId;
    const wire = encodeAnkiReview({ ...review, cardId }, wireId, now, () => {});
    if (!wire) continue;
    const wireNoteId = active ? activeNoteId(noteId) : primaryAnkiId("Note", noteId);
    const noteEventKey = wireNoteEventKey(wireNoteId, wire);
    const exactOrigin = incomingCardIdsByEvent.get(noteEventKey)?.includes(wireId);
    if ((!active || !exactOrigin) && collided.has(primaryCardId)) {
      // A historical salt cannot safely be inferred from the current roster.
      const primaryNoteEvent = active
        ? wireNoteEventKey(primaryAnkiId("Note", noteId), wire)
        : noteEventKey;
      const findings = active ? unreproducedActiveSalts : ambiguous;
      for (const sourceId of incomingCardIdsByEvent.get(primaryNoteEvent) ?? [])
        findings.set(wireEventKey(sourceId, primaryNoteEvent), wire.id);
      continue;
    }
    if (!exactOrigin) continue;
    const key = wireEventKey(wireId, noteEventKey);
    const previous = exact.get(key);
    if (previous && (previous.cardId !== cardId || previous.noteId !== noteId)) {
      ambiguous.set(key, wire.id);
      continue;
    }
    // Same-origin rows cover one wire event; use the exporter's Review ID tie-break.
    if (
      !previous ||
      (active && (!previous.active || review.id.localeCompare(previous.reviewId) < 0))
    ) {
      exact.set(key, { cardId, noteId, reviewId: review.id, active });
    }
  }
  // An exact allocation can resolve a hint from another Card in the active roster.
  for (const [key, reviewId] of unreproducedActiveSalts) {
    if (!exact.get(key)?.active) ambiguous.set(key, reviewId);
  }
  for (const [key, reviewId] of ambiguous) {
    if (!matched.has(key))
      report.add(
        "degradation",
        "Review",
        "Exported Review identity is ambiguous",
        String(reviewId),
      );
  }
  for (const [key, { active, reviewId }] of exact) {
    if (!matched.has(key) && !ambiguous.has(key))
      matched.set(key, active ? { sourceKey: key, reviewId } : null);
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
  { decoded: archive, databaseSha256 }: StagedAnkiArchive,
  context: AnkiScheduleContext,
  clock: ReturnType<typeof resolveAnkiScheduleClock>,
  retainDetached: boolean,
  report: ImportReportBuilder,
  replacing: boolean,
) {
  const { byCard, invalidReviewIds, invalidReviewCardIds, hasUnattributedReviewOmission } =
    groupAnkiSourceReviews(archive, context.now);
  for (const id of invalidReviewIds)
    report.add("omission", "Review", "Invalid source Review fields", String(id));
  const handled = new Set<number>();
  const planned: PlannedAnkiReview[] = [];
  const reviewAliases: PlannedAnkiReviewAlias[] = [];
  const detachedImportCardIdentities: PlannedDetachedImportCardIdentity[] = [];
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
          exported:
            noteId === undefined
              ? undefined
              : exportedEvents?.get(wireEventKey(row.cardId, wireNoteEventKey(noteId, row))),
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
          detachedCardId: reviews.detachedCardId,
          detachedNoteId: reviews.detachedNoteId,
          detachedImportCardKey: reviews.detachedImportCardKey,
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

  function append(
    cardId: string | null,
    entries: ReturnType<typeof inspect>,
    detachedImportCardKey?: string,
  ) {
    for (const { candidate, duplicate, exported, conflict } of entries) {
      const id = String(candidate.review.reviewedAt);
      if (conflict)
        report.add("degradation", "Review", "Source Review conflicts with retained history", id);
      else if (duplicate || exported !== undefined) {
        if (exported) reviewAliases.push(exported);
        report.add("preserve", "Review", "Source Review already retained", id);
      } else {
        planned.push({ ...candidate, id: randomUUID(), cardId, detachedImportCardKey });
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
          const detachedImportCardKey = `${databaseSha256}:${cardId}`;
          const entries = inspect({ cardKey: null, history });
          const exact = entries.flatMap(({ candidate, duplicate }) =>
            duplicate &&
            duplicate.eventHash === candidate.eventHash &&
            duplicate.cardId === null &&
            duplicate.detachedCardId === null &&
            duplicate.detachedNoteId === null &&
            duplicate.detachedImportCardKey === null
              ? [{ reviewId: duplicate.reviewId, detachedImportCardKey }]
              : [],
          );
          // Legacy provenance proves matching events, not the original archive bytes.
          // Require a complete group without new or already identified events.
          if (
            !hasUnattributedReviewOmission &&
            !invalidReviewCardIds.has(cardId) &&
            exact.length === entries.length
          ) {
            for (const identity of exact) detachedImportCardIdentities.push(identity);
          }
          append(null, entries, detachedImportCardKey);
          continue;
        }
        const reason = sourceCardIds.has(cardId)
          ? "Source Card was not imported"
          : "Detached Review requires a .colpkg archive";
        for (const row of history) report.add("omission", "Review", reason, String(row.id));
      }
      return { reviews: planned, reviewAliases, detachedImportCardIdentities };
    },
  };
}

export function persistAnkiReviews(
  connection: OpenStudyDatabase,
  collectionId: string,
  planned: readonly PlannedAnkiReview[],
  reviewAliases: readonly PlannedAnkiReviewAlias[] = [],
  detachedImportCardIdentities: readonly PlannedDetachedImportCardIdentity[] = [],
) {
  for (const { reviewId, detachedImportCardKey } of detachedImportCardIdentities) {
    connection.db
      .update(reviews)
      .set({ detachedImportCardKey })
      .where(
        and(
          eq(reviews.collectionId, collectionId),
          eq(reviews.id, reviewId),
          isNull(reviews.cardId),
          isNull(reviews.detachedCardId),
          isNull(reviews.detachedNoteId),
          isNull(reviews.detachedImportCardKey),
          isNull(reviews.nativeTransition),
        ),
      )
      .run();
  }
  // Save the verified wire identity in the same transaction that detaches the origin.
  for (const alias of reviewAliases) {
    connection.db
      .insert(ankiReviewProvenance)
      .values({ collectionId, ...alias })
      .onConflictDoNothing()
      .run();
  }
  for (const {
    id,
    cardId,
    detachedImportCardKey,
    review,
    identityKey,
    eventKey,
    eventHash,
    eventEvidence,
  } of planned) {
    connection.db
      .insert(reviews)
      .values({ ...review, id, collectionId, cardId, detachedImportCardKey })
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
