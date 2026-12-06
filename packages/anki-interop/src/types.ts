import type { AnkiPackageVersion } from "./import-report";

export type { AnkiPackageVersion } from "./import-report";

export type AnkiDatabaseSchemaVersion = 11 | 18;

export type AnkiSourceSchedulerVersion = 1 | 2;

export type AnkiDatabaseEntryName = "collection.anki2" | "collection.anki21" | "collection.anki21b";

export type AnkiArchiveErrorCode =
  | "INVALID_ZIP"
  | "UNSUPPORTED_ZIP_FEATURE"
  | "PATH_TRAVERSAL"
  | "DUPLICATE_ENTRY"
  | "AMBIGUOUS_ENTRY"
  | "ENTRY_COUNT_LIMIT_EXCEEDED"
  | "ARCHIVE_SIZE_LIMIT_EXCEEDED"
  | "EXPANSION_LIMIT_EXCEEDED"
  | "CORRUPT_METADATA"
  | "UNSUPPORTED_PACKAGE_VERSION"
  | "MISSING_COLLECTION_DATABASE"
  | "CORRUPT_COLLECTION_DATABASE"
  | "UNSUPPORTED_DATABASE_SCHEMA"
  | "CORRUPT_MEDIA_MANIFEST"
  | "MEDIA_FILENAME_COLLISION"
  | "MISSING_MEDIA_ENTRY"
  | "MEDIA_INTEGRITY_MISMATCH";

export class AnkiArchiveError extends Error {
  readonly code: AnkiArchiveErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: AnkiArchiveErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "AnkiArchiveError";
    this.code = code;
    this.details = details;
  }
}

export interface AnkiReaderLimits {
  readonly maxArchiveBytes: number;
  readonly maxEntryCount: number;
  readonly maxTotalExpandedBytes: number;
  readonly maxDatabaseExpandedBytes: number;
  readonly maxMediaManifestExpandedBytes: number;
  readonly maxSingleMediaExpandedBytes: number;
}

export const DEFAULT_ANKI_READER_LIMITS: AnkiReaderLimits = {
  maxArchiveBytes: 512 * 1024 * 1024,
  maxEntryCount: 50_000,
  maxTotalExpandedBytes: 512 * 1024 * 1024,
  maxDatabaseExpandedBytes: 256 * 1024 * 1024,
  maxMediaManifestExpandedBytes: 32 * 1024 * 1024,
  maxSingleMediaExpandedBytes: 64 * 1024 * 1024,
};

export interface ReadAnkiArchiveOptions {
  readonly limits?: Partial<AnkiReaderLimits>;
  readonly stagingRootDir?: string;
}

export type AnkiReadDiagnosticSeverity = "warning" | "error";

export type AnkiReadDiagnosticEntityKind =
  | "archive"
  | "collection"
  | "notetype"
  | "field"
  | "template"
  | "deck"
  | "deck_config"
  | "note"
  | "card"
  | "revlog"
  | "media";

export type AnkiReadDiagnosticCode =
  | "MALFORMED_CONFIG"
  | "MALFORMED_NOTETYPE"
  | "MALFORMED_FIELD"
  | "MALFORMED_TEMPLATE"
  | "MALFORMED_DECK"
  | "MALFORMED_DECK_CONFIG"
  | "MALFORMED_NOTE"
  | "MISSING_NOTETYPE"
  | "MISSING_NOTE"
  | "MISSING_DECK"
  | "MISSING_DECK_CONFIG"
  | "MALFORMED_CARD"
  | "MALFORMED_CARD_DATA"
  | "MISSING_SCHEDULER_CONFIG"
  | "MALFORMED_REVLOG"
  | "MALFORMED_MEDIA_ENTRY"
  | "MISSING_MEDIA_PAYLOAD"
  | "UNSAFE_MEDIA_FILENAME"
  | "UNNORMALIZED_MEDIA_FILENAME";

export interface AnkiReadDiagnostic {
  readonly code: AnkiReadDiagnosticCode;
  readonly severity: AnkiReadDiagnosticSeverity;
  readonly entityKind: AnkiReadDiagnosticEntityKind;
  readonly entityId?: string;
  readonly message: string;
}

export interface AnkiCollectionInfo {
  readonly id: number;
  readonly creationTimestampSecs: number;
  readonly modifiedTimestampMs: number;
  readonly schemaModifiedMs: number;
  readonly schemaVersion: number;
  readonly rolloverHour: number | null;
  readonly creationOffsetMinutes: number | null;
  readonly sourceSchedulerVersion: AnkiSourceSchedulerVersion | null;
  readonly schedulerV1Upgraded: boolean;
  readonly rawConfig: Readonly<Record<string, unknown>>;
}

export type AnkiNotetypeKind = "normal" | "cloze";

export type AnkiOriginalStockKind =
  | "unknown"
  | "basic"
  | "basic_and_reversed"
  | "basic_optional_reversed"
  | "basic_typing"
  | "cloze"
  | "image_occlusion";

export interface AnkiCardRequirement {
  readonly cardOrdinal: number;
  readonly kind: "none" | "any" | "all";
  readonly fieldOrdinals: readonly number[];
}

export interface AnkiNotetypeField {
  readonly ordinal: number;
  readonly name: string;
  readonly sticky: boolean;
  readonly rtl: boolean;
  readonly fontName: string;
  readonly fontSize: number;
  readonly description: string;
  readonly plainText: boolean;
  readonly collapsed: boolean;
  readonly excludeFromSearch: boolean;
  readonly id: bigint | null;
  readonly tag: number | null;
  readonly preventDeletion: boolean;
}

export interface AnkiNotetypeTemplate {
  readonly ordinal: number;
  readonly name: string;
  readonly modifiedSecs: number;
  readonly questionFormat: string;
  readonly answerFormat: string;
  readonly browserQuestionFormat: string;
  readonly browserAnswerFormat: string;
  readonly targetDeckId: number | null;
  readonly browserFontName: string;
  readonly browserFontSize: number;
  readonly id: bigint | null;
}

export interface AnkiNotetype {
  readonly id: number;
  readonly name: string;
  readonly modifiedSecs: number;
  readonly kind: AnkiNotetypeKind;
  readonly sortFieldIndex: number;
  readonly css: string;
  readonly latexPre: string;
  readonly latexPost: string;
  readonly latexSvg: boolean;
  readonly originalStockKind: AnkiOriginalStockKind;
  readonly originalId: bigint | null;
  readonly requirements: readonly AnkiCardRequirement[];
  readonly fields: readonly AnkiNotetypeField[];
  readonly templates: readonly AnkiNotetypeTemplate[];
}

export interface AnkiDeckCommon {
  readonly studyCollapsed: boolean;
  readonly browserCollapsed: boolean;
  readonly lastDayStudied: number;
  readonly newStudied: number;
  readonly reviewStudied: number;
  readonly learningStudied: number;
  readonly millisecondsStudied: number;
}

export interface AnkiDayLimit {
  readonly limit: number;
  readonly today: number;
}

export interface AnkiFilteredSearchTerm {
  readonly search: string;
  readonly limit: number;
  readonly order: number;
}

export interface AnkiNormalDeck {
  readonly kind: "normal";
  readonly id: number;
  readonly name: string;
  readonly modifiedSecs: number;
  readonly common: AnkiDeckCommon;
  readonly configId: number;
  readonly extendNew: number;
  readonly extendReview: number;
  readonly description: string;
  readonly markdownDescription: boolean;
  readonly reviewLimit: number | null;
  readonly newLimit: number | null;
  readonly reviewLimitToday: AnkiDayLimit | null;
  readonly newLimitToday: AnkiDayLimit | null;
  readonly desiredRetention: number | null;
}

export interface AnkiFilteredDeck {
  readonly kind: "filtered";
  readonly id: number;
  readonly name: string;
  readonly modifiedSecs: number;
  readonly common: AnkiDeckCommon;
  readonly reschedule: boolean;
  readonly searchTerms: readonly AnkiFilteredSearchTerm[];
  readonly legacyDelays: readonly number[];
  readonly previewDelay: number;
  readonly previewHardSecs: number;
  readonly previewGoodSecs: number;
  readonly previewAgainSecs: number;
}

export type AnkiDeck = AnkiNormalDeck | AnkiFilteredDeck;

export interface AnkiDeckConfig {
  readonly id: number;
  readonly name: string;
  readonly modifiedSecs: number;
  readonly learnSteps: readonly number[];
  readonly relearnSteps: readonly number[];
  readonly fsrsParams4: readonly number[];
  readonly fsrsParams5: readonly number[];
  readonly fsrsParams6: readonly number[];
  readonly easyDaysPercentages: readonly number[];
  readonly newPerDay: number;
  readonly reviewsPerDay: number;
  readonly initialEase: number;
  readonly easyMultiplier: number;
  readonly hardMultiplier: number;
  readonly lapseMultiplier: number;
  readonly intervalMultiplier: number;
  readonly maximumReviewInterval: number;
  readonly minimumLapseInterval: number;
  readonly graduatingIntervalGood: number;
  readonly graduatingIntervalEasy: number;
  readonly newCardInsertOrder: "due" | "random";
  readonly leechAction: "suspend" | "tag_only";
  readonly leechThreshold: number;
  readonly disableAutoplay: boolean;
  readonly capAnswerTimeToSecs: number;
  readonly showTimer: boolean;
  readonly skipQuestionWhenReplayingAnswer: boolean;
  readonly buryNew: boolean;
  readonly buryReviews: boolean;
  readonly buryInterdayLearning: boolean;
  readonly newMix: number;
  readonly interdayLearningMix: number;
  readonly newCardSortOrder: number;
  readonly reviewOrder: number;
  readonly newCardGatherPriority: number;
  readonly desiredRetention: number;
  readonly historicalRetention: number;
  readonly stopTimerOnAnswer: boolean;
  readonly waitForAudio: boolean;
  readonly ignoreRevlogsBeforeDate: string;
}

export interface AnkiNote {
  readonly id: number;
  readonly guid: string;
  readonly notetypeId: number;
  readonly modifiedSecs: number;
  readonly tags: readonly string[];
  readonly fields: readonly string[];
  readonly sortField: string;
  readonly checksum: number;
  readonly flags: number;
}

export type AnkiCardType = 0 | 1 | 2 | 3;

export type AnkiCardQueue = -3 | -2 | -1 | 0 | 1 | 2 | 3 | 4;

export interface AnkiCardData {
  readonly originalPosition: number | null;
  readonly fsrsStability: number | null;
  readonly fsrsDifficulty: number | null;
  readonly fsrsDesiredRetention: number | null;
  readonly decay: number | null;
  readonly lastReviewTimeSecs: number | null;
  readonly customData: string | null;
}

export interface AnkiCard {
  readonly id: number;
  readonly noteId: number;
  readonly deckId: number;
  readonly ordinal: number;
  readonly modifiedSecs: number;
  readonly cardType: AnkiCardType;
  readonly queue: AnkiCardQueue;
  readonly due: number;
  readonly interval: number;
  readonly factor: number;
  readonly reps: number;
  readonly lapses: number;
  readonly left: number;
  readonly originalDue: number;
  readonly originalDeckId: number;
  readonly flags: number;
  readonly data: AnkiCardData | null;
}

export type AnkiRevlogKind = 0 | 1 | 2 | 3 | 4 | 5;

export interface AnkiRevlogEntry {
  readonly id: number;
  readonly cardId: number;
  readonly ease: number;
  readonly interval: number;
  readonly lastInterval: number;
  readonly factor: number;
  readonly durationMs: number;
  readonly reviewKind: AnkiRevlogKind;
}

export interface AnkiMediaManifestEntry {
  readonly zipEntryName: string;
  readonly filename: string;
  readonly expectedSize: number | null;
  readonly expectedSha1Hex: string | null;
  readonly compressed: boolean;
}

export interface AnkiDecodedArchive {
  readonly packageVersion: AnkiPackageVersion;
  readonly databaseSchemaVersion: AnkiDatabaseSchemaVersion;
  readonly databaseEntryName: AnkiDatabaseEntryName;
  readonly collection: AnkiCollectionInfo;
  readonly notetypes: readonly AnkiNotetype[];
  readonly decks: readonly AnkiDeck[];
  readonly deckConfigs: readonly AnkiDeckConfig[];
  readonly notes: readonly AnkiNote[];
  readonly cards: readonly AnkiCard[];
  readonly revlogs: readonly AnkiRevlogEntry[];
  readonly mediaManifest: readonly AnkiMediaManifestEntry[];
  readonly diagnostics: readonly AnkiReadDiagnostic[];
}

export interface AnkiMediaPayloadMetadata {
  readonly byteSize: number;
  readonly sha256: string;
}

export interface StagedAnkiArchive {
  readonly decoded: AnkiDecodedArchive;
  readonly databaseSha256: string;
  readonly stagingDir: string;
  readonly mediaPayloads: ReadonlyMap<string, AnkiMediaPayloadMetadata>;
  readMediaPayload(zipEntryName: string): Uint8Array;
  cleanup(): void;
  [Symbol.dispose](): void;
}
