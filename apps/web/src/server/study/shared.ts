import {
  type AudioCue,
  extractMediaAssetIds,
  rewriteAudioCues,
  rewriteMediaAssetUris,
} from "@openstudy/card-runtime";
import { getMediaAssetsByIds, type OpenStudyDatabase } from "@openstudy/db";
import type { Note, NoteType } from "@openstudy/domain";
import { type MediaSigningCredentials, signOwnedMediaAssets } from "../media-service";

export type StudyMediaSigningContext = MediaSigningCredentials;

/**
 * Resolves authoritative `mediaAssetId -> mimeType` mappings for all Media Assets referenced
 * by a Note and its Note Type so `@openstudy/card-runtime` renders `video/*` `[sound:]` assets
 * inline while keeping audio assets host-owned.
 */
export function loadMediaMimeTypesForNote(
  database: OpenStudyDatabase,
  collectionId: string,
  noteType: NoteType,
  note: Pick<Note, "fields">,
): Record<string, string> {
  const referencedIds = extractMediaAssetIds({
    noteType,
    note: { noteType, fields: note.fields },
  });
  if (referencedIds.length === 0) {
    return {};
  }
  const assets = getMediaAssetsByIds(database, collectionId, referencedIds);
  const mimeTypes: Record<string, string> = {};
  for (const [id, asset] of assets) {
    mimeTypes[id] = asset.mimeType;
  }
  return mimeTypes;
}

export interface RewrittenFaceMedia {
  readonly html: string;
  readonly css: string;
  readonly audio: readonly AudioCue[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly mediaMimeTypes: Readonly<Record<string, string>>;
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
      mediaMimeTypes: {},
    };
  }

  const signed = signOwnedMediaAssets(
    database,
    mediaSigning,
    userId,
    collectionId,
    mediaAssetIds,
    now,
  );
  const resolver = (id: string) => signed.urls[id] ?? null;

  return {
    html: rewriteMediaAssetUris(html, resolver),
    css: rewriteMediaAssetUris(css, resolver),
    audio: rewriteAudioCues(audio, resolver),
    mediaUrls: signed.urls,
    mediaUrlsExpiresAt: signed.expiresAt,
    mediaMimeTypes: signed.mimeTypes,
  };
}
