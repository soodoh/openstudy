import { resolveCardTemplateName } from "@openstudy/card-runtime";
import {
  loadCardReviewHistory,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
} from "@openstudy/db";
import { resolveDeckPath } from "@openstudy/domain";
import { computeRetrievability, resolveEffectiveDeckConfig } from "@openstudy/scheduler";
import type { CollectionContext } from "../collection-context";
import type { CollectionQueryResult, StudyCardInfoData } from "../runtime-registry";

export function getStudyCardInfo(
  ctx: CollectionContext,
  cardId: string,
  now?: number,
): CollectionQueryResult<StudyCardInfoData> {
  const effectiveNow = now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(ctx.database, ctx.collectionId, effectiveNow);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const detail = loadCardStudyDetail(ctx.database, ctx.collectionId, cardId);
  if (!detail) {
    return { ok: false, status: 404, error: `Card "${cardId}" not found.` };
  }

  const decksById = new Map(snapshot.decks.map((d) => [d.id, d]));
  const presetsById = new Map(snapshot.presets.map((p) => [p.id, p]));
  const homeDeck = decksById.get(detail.card.deckId);
  const homeDeckPath = homeDeck
    ? (resolveDeckPath(homeDeck.id, decksById) ?? homeDeck.name)
    : "Default";
  const effectiveConfig = homeDeck
    ? resolveEffectiveDeckConfig(homeDeck.id, decksById, presetsById, snapshot.studyDay)
    : null;

  const retrievability = effectiveConfig
    ? computeRetrievability(detail.card.scheduling, effectiveConfig.preset, snapshot.studyDay)
    : null;

  const templateName = resolveCardTemplateName(detail.noteType, detail.card.generationKey);

  const history = loadCardReviewHistory(ctx.database, ctx.collectionId, cardId);

  return {
    ok: true,
    data: {
      cardId: detail.card.id,
      noteId: detail.card.noteId,
      homeDeckId: detail.card.deckId,
      homeDeckName: homeDeck?.name ?? homeDeckPath,
      homeDeckPath,
      noteTypeName: detail.noteType.name,
      templateName,
      tags: detail.note.tags,
      scheduling: detail.card.scheduling,
      retrievability,
      createdAt: detail.card.createdAt,
      reviews: history.map((rev) => ({
        id: rev.id,
        reviewedAt: rev.reviewedAt,
        studyDay: rev.studyDay,
        kind: rev.kind,
        rating: rev.rating,
        durationMs: rev.durationMs,
        cardStateBefore: rev.cardStateBefore,
        scheduledDaysBefore: rev.scheduledDaysBefore,
        elapsedDays: rev.elapsedDays,
        undoneAt: rev.undoneAt,
        attemptId: rev.attemptId,
      })),
    },
  };
}
