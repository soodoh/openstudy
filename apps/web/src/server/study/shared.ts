import { type AudioCue, rewriteAudioCues, rewriteMediaAssetUris } from "@openstudy/card-runtime";
import {
  type CollectionStudySnapshot,
  getMediaAssetsByIds,
  type OpenStudyDatabase,
} from "@openstudy/db";
import type { Card, StudyDay } from "@openstudy/domain";
import { resolveEffectiveDeckConfig, type ScheduleContext } from "@openstudy/scheduler";
import { signMediaCapabilityUrl } from "../media-capability";

export interface StudyMediaSigningContext {
  readonly origin: string;
  readonly signingKey: string;
}

export interface RewrittenFaceMedia {
  readonly html: string;
  readonly css: string;
  readonly audio: readonly AudioCue[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
}

/**
 * Signs capability URLs for all referenced Media Assets owned by the User's Collection
 * and rewrites `openstudy-media://<id>` in rendered card HTML, CSS, and audio cues.
 */
export function signAndRewriteCardFaceMedia(input: {
  readonly database: OpenStudyDatabase;
  readonly collectionId: string;
  readonly userId: string;
  readonly html: string;
  readonly css: string;
  readonly audio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly mediaSigning?: StudyMediaSigningContext;
  readonly now: number;
}): RewrittenFaceMedia {
  const { database, collectionId, userId, html, css, audio, mediaAssetIds, mediaSigning, now } =
    input;
  if (!mediaSigning || mediaAssetIds.length === 0) {
    return {
      html,
      css,
      audio,
      mediaUrls: {},
      mediaUrlsExpiresAt: null,
    };
  }

  const owned = getMediaAssetsByIds(database, collectionId, mediaAssetIds);
  const mediaUrls: Record<string, string> = {};
  let expiresAt: number | null = null;

  for (const id of mediaAssetIds) {
    if (!owned.has(id)) {
      continue;
    }
    const signed = signMediaCapabilityUrl({
      origin: mediaSigning.origin,
      signingKey: mediaSigning.signingKey,
      userId,
      mediaAssetId: id,
      now,
    });
    mediaUrls[id] = signed.url;
    expiresAt = signed.expiresAt;
  }

  const resolver = (id: string) => mediaUrls[id] ?? null;

  return {
    html: rewriteMediaAssetUris(html, resolver),
    css: rewriteMediaAssetUris(css, resolver),
    audio: rewriteAudioCues(audio, resolver),
    mediaUrls,
    mediaUrlsExpiresAt: expiresAt,
  };
}

function buildLoadByDay(cards: readonly Card[], currentStudyDay: StudyDay): Map<StudyDay, number> {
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
