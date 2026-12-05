export { readAnkiArchive } from "./archive-reader";
export { type AnkiArchiveContent, writeAnkiArchive } from "./archive-writer";

export {
  type AnkiExportCollection,
  allocateAnkiCardIds,
  allocateAnkiNoteIds,
  createAnkiExport,
  InvalidAnkiExportScope,
  primaryAnkiId,
} from "./content-export";

export * from "./content-import";
export { mapAnkiDeckOverrides } from "./deck-overrides-import";

export { mapAnkiDeckPreset } from "./deck-preset-import";
export { mapAnkiFilteredDeck, resolveAnkiCardHomeDeck } from "./filtered-deck-import";

export { listAnkiImportArchiveFindings } from "./import-diagnostics";
export type * from "./import-report";
export { createAnkiMediaMapper } from "./media-import";
export { type AnkiMemoryOutcome, migrateAnkiMemory } from "./memory-import";
export { decodeNativeAnkiImageOcclusion } from "./native-image-occlusion";
export { matchAnkiBuiltInNoteType } from "./note-type-stock";
export {
  type AnkiExportReview,
  type AnkiSourceReviewEvidence,
  captureAnkiSourceReviewEvidence,
  encodeAnkiReview,
  type NativeReviewTransition,
} from "./review-export";
export {
  type AnkiImportedReview,
  groupAnkiSourceReviews,
  mapAnkiReviewHistory,
} from "./review-import";
export { mapAnkiCardSchedule } from "./scheduling-import";
export {
  type AnkiScheduleContext,
  type AnkiSourceStudyDay,
  resolveAnkiScheduleClock,
  verifyAnkiSourceStudyDay,
} from "./source-study-day";
export type { AnkiRevlogEntry as AnkiSourceReview } from "./types";
export * from "./types";

export const ANKI_ARCHIVE_EXTENSIONS = [".apkg", ".colpkg"] as const;

export function isAnkiArchiveFilename(filename: string): boolean {
  const normalized = filename.toLowerCase();
  return ANKI_ARCHIVE_EXTENSIONS.some((ext) => normalized.endsWith(ext));
}
