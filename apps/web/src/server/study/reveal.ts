import { randomUUID } from "node:crypto";
import { cardRuntime } from "@openstudy/card-runtime";
import {
  executeCollectionCommand,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type ReviewRating,
  resolveDeckPath,
} from "@openstudy/domain";
import {
  type FilteredDeckRatingPreview,
  previewFilteredDeckRatings,
  previewRatings,
  type RatingPreview,
} from "@openstudy/scheduler";
import { resolveUserCollectionId } from "../collection-access";
import { mapCommandErrorToHttpStatus } from "../route-helpers";
import type {
  CollectionQueryResult,
  RevealStudyCardData,
  RevealStudyCardRequest,
  StudyRatingPreviewOption,
  StudyRatingPreviews,
} from "../runtime-registry";
import {
  buildScheduleContextForCard,
  loadMediaMimeTypesForNote,
  type StudyMediaSigningContext,
  signAndRewriteCardFaceMedia,
} from "./shared";

export function formatRatingIntervalLabel(
  preview: Pick<
    RatingPreview | FilteredDeckRatingPreview,
    "intervalKind" | "delayMs" | "intervalDays"
  >,
): string {
  if (preview.intervalKind === "exit") {
    return "Exit";
  }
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

function toStudyRatingPreviews(
  previews: Readonly<Record<ReviewRating, RatingPreview | FilteredDeckRatingPreview>>,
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

export async function revealStudyCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RevealStudyCardRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionQueryResult<RevealStudyCardData>> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const activeFilteredDeck = input.filteredDeckId
    ? (snapshot.filteredDecks.find((fd) => fd.id === input.filteredDeckId) ?? null)
    : null;

  if (input.filteredDeckId) {
    if (!activeFilteredDeck) {
      return {
        ok: false,
        status: 404,
        error: `Filtered Deck "${input.filteredDeckId}" not found.`,
      };
    }
  } else if (!input.deckId || !decksById.has(input.deckId)) {
    return { ok: false, status: 404, error: `Deck "${input.deckId ?? ""}" not found.` };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail || detail.card.trashedAt !== null) {
    return { ok: false, status: 404, error: `Active Card "${input.cardId}" not found.` };
  }

  const homeDeck = decksById.get(detail.card.deckId);
  const homeDeckPath = homeDeck
    ? (resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name)
    : "Default";
  const seed = input.seed?.trim() || `${detail.card.id}:${detail.card.scheduling.reps}`;

  const mediaMimeTypes = loadMediaMimeTypesForNote(
    database,
    resolved.collectionId,
    detail.noteType,
    detail.note,
  );
  const prepared = await cardRuntime.prepare({
    noteType: detail.noteType,
    note: detail.note,
    generationKey: detail.card.generationKey,
    deckContext: {
      deckPath: homeDeckPath,
      subdeckName: homeDeck?.name ?? homeDeckPath,
    },
    seed,
    mediaMimeTypes,
  });

  const scheduleCtx = buildScheduleContextForCard(snapshot, detail.card, now);
  const rawPreviews = activeFilteredDeck
    ? previewFilteredDeckRatings({
        filteredDeck: activeFilteredDeck,
        card: detail.card,
        context: scheduleCtx,
      })
    : previewRatings(detail.card, scheduleCtx);
  const ratingPreviews = toStudyRatingPreviews(rawPreviews);

  if (prepared.typeIn) {
    const submittedAnswer = input.submittedAnswer ?? "";
    const graded = await cardRuntime.grade(prepared, { submittedAnswer });
    let resolvedAttemptId: string | null = input.existingAttemptId ?? null;
    let resolvedRevision = snapshot.collection.revision;

    if (!input.refreshOnly) {
      const attemptId = randomUUID();
      const operationId = input.operationId?.trim() || randomUUID();

      const attemptCmd = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          command: {
            type: "attempt.create",
            payload: {
              id: attemptId,
              cardId: detail.card.id,
              seed: graded.seed,
              submittedAnswer: graded.submittedAnswer,
              gradingResult: graded.gradingResult,
              createdAt: now,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!attemptCmd.ok) {
        return {
          ok: false,
          status: mapCommandErrorToHttpStatus(attemptCmd.code),
          error: attemptCmd.message,
        };
      }
      resolvedAttemptId = attemptCmd.receipt.entityIds[0] ?? attemptId;
      resolvedRevision = attemptCmd.receipt.resultingRevision;
    }

    const backMedia = signAndRewriteCardFaceMedia({
      database,
      collectionId: resolved.collectionId,
      userId,
      html: graded.backHtml,
      css: prepared.back.css,
      audio: prepared.back.audio,
      mediaAssetIds: prepared.back.mediaAssetIds,
      mediaSigning,
      now,
    });

    return {
      ok: true,
      data: {
        cardId: detail.card.id,
        backHtml: backMedia.html,
        backCss: backMedia.css,
        backAudio: backMedia.audio,
        mediaAssetIds: prepared.back.mediaAssetIds,
        mediaUrls: backMedia.mediaUrls,
        mediaUrlsExpiresAt: backMedia.mediaUrlsExpiresAt,
        mediaMimeTypes,
        collectionRevision: resolvedRevision,
        attemptId: resolvedAttemptId,
        gradingResult: graded.gradingResult,
        ratingPreviews,
      },
    };
  }

  const backMedia = signAndRewriteCardFaceMedia({
    database,
    collectionId: resolved.collectionId,
    userId,
    html: prepared.back.html,
    css: prepared.back.css,
    audio: prepared.back.audio,
    mediaAssetIds: prepared.back.mediaAssetIds,
    mediaSigning,
    now,
  });

  return {
    ok: true,
    data: {
      cardId: detail.card.id,
      backHtml: backMedia.html,
      backCss: backMedia.css,
      backAudio: backMedia.audio,
      mediaAssetIds: prepared.back.mediaAssetIds,
      mediaUrls: backMedia.mediaUrls,
      mediaUrlsExpiresAt: backMedia.mediaUrlsExpiresAt,
      mediaMimeTypes,
      collectionRevision: snapshot.collection.revision,
      attemptId: null,
      gradingResult: null,
      ratingPreviews,
    },
  };
}
