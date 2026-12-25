export type { TodayStatsBaseline, TodayStatsCounters, TodaySummary } from "@openstudy/domain";
export { getAnkiExportCollection } from "./anki-export";
export {
  cancelAnkiImport,
  cleanupExpiredAnkiImports,
  confirmAnkiImport,
  stageAnkiImport,
} from "./anki-import/sessions";
export {
  API_IDEMPOTENCY_KEY_TTL_MS,
  type ApiIdempotencyClaim,
  type ApiIdempotencyReservation,
  type ApiIdempotencyScope,
  abandonApiIdempotencyKey,
  type ClaimApiIdempotencyKeyInput,
  claimApiIdempotencyKey,
  completeApiIdempotencyKey,
  purgeExpiredApiIdempotencyKeys,
  type RecordedApiResponse,
  releaseApiIdempotencyKey,
  type SettleApiIdempotencyKeyInput,
} from "./api-idempotency";
export {
  type BrowserCardRow,
  type BrowserDeckFacet,
  type BrowserNoteRow,
  type BrowserNoteTypeFacet,
  type BrowserSidebarFacets,
  type BrowserTagFacetNode,
  type CollectionBrowserQueryResult,
  evaluateCollectionSearchCardIds,
  type QueryCollectionBrowserOptions,
  queryCollectionBrowser,
  type SearchCardIdsEvaluationResult,
} from "./browser-queries";
export {
  type BulkChangeNoteTypePlan,
  type BulkChangeNoteTypePreview,
  type BulkFindReplacePlan,
  type BulkFindReplacePreview,
  type ChangeNoteTypePlanInput,
  type ComputeChangeNoteTypePlanResult,
  type ComputeFindReplacePlanResult,
  computeBulkChangeNoteTypePlan,
  computeBulkFindReplacePlan,
  type FindReplacePreviewInput,
  type FindReplacePreviewSample,
  listActiveCardIdsForNotes,
  listActiveNoteIdsForCards,
  type PlannedFindReplaceNoteUpdate,
  previewBulkChangeNoteType,
  previewBulkFindReplace,
} from "./bulk-previews";
export {
  DEFAULT_ABANDONED_TEMP_MAX_AGE_MS,
  runScheduledTrashAutoPurge,
  runScheduledUnusedMediaCleanup,
  type SweepTempFilesOptions,
  type SweepTempFilesSummary,
  sweepAbandonedMediaTempFiles,
  type TrashAutoPurgeOptions,
  type TrashAutoPurgeSummary,
  type UnusedMediaCleanupOptions,
  type UnusedMediaCleanupSummary,
} from "./cleanup-jobs";
export {
  type OpenDatabaseOptions,
  type OpenStudyDatabase,
  openDatabase,
} from "./client";
export {
  type CollectionOverview,
  type DeckExamDeadlineStatus,
  type DeckSummaryWithCounts,
  type DuplicateSortFieldCheck,
  findDuplicateNotesBySortField,
  type GetCollectionOverviewOptions,
  getCollectionOverview,
  getNoteDetailById,
  getNoteTypeById,
  getNoteTypesOverview,
  type InheritedExamDeadlineInfo,
  listActiveDeckIds,
  type NoteDetail,
  type NoteTypeActiveDeckOption,
  type NoteTypePreviewSampleNote,
  type NoteTypesOverview,
  type NoteTypeUsageSummary,
  type UpcomingExamDeadlineSummary,
} from "./collection-queries";
export { readCollectionReseed } from "./collection-reseed";
export { readCollectionSnapshot } from "./collection-snapshot";
export { pullCollectionChanges } from "./collection-sync";
export {
  canonicalStringify,
  type ExecuteCommandOptions,
  executeCollectionCommand,
} from "./commands";
export { isRatingAdmitted, ratingDecksAvailable } from "./commands/rating-admission";
export {
  type ComputeDeckTreeCountsInput,
  computeDeckTreeCounts,
  computeStudyDay,
  computeSubtreeBuriedCounts,
  type DeckCountCardInput,
  type DeckCountReviewInput,
  type DeckRollupCounts,
} from "./deck-counts";
export { computeDeckTrashImpact, type DeckTrashImpact } from "./deck-trash-impact";
export {
  type FilteredDeckFilterMatchPreview,
  type FilteredDeckMatchPreview,
  type FilteredDeckSummary,
  listFilteredDeckSummaries,
  previewFilteredDeckMatch,
  type SelectedFilteredDeckCardsResult,
  type SelectFilteredDeckCardsOptions,
  selectFilteredDeckCardsForBuild,
} from "./filtered-deck-queries";
export {
  findMissingNoteMediaAssetIds,
  getMediaAssetById,
  getMediaAssetsByIds,
  isMediaAssetReferencedInCollection,
  listMediaAssets,
  MEDIA_TEMP_DIRNAME,
  resolveMediaAssetFilePath,
  resolveMediaTempDir,
} from "./media-queries";
export {
  type DeleteMediaAssetInput,
  type DeleteMediaAssetResult,
  deleteMediaAsset,
  type MediaByteSource,
  MediaStorageError,
  type MediaStorageErrorCode,
  type StoredMediaAssetBytes,
  type StoreMediaAssetInput,
  type StoreMediaAssetResult,
  storeMediaAsset,
  type WriteMediaAssetToDiskInput,
  writeMediaAssetToDisk,
} from "./media-storage";
export { runOfflineMigration, runOfflineMigrationCli } from "./migrate-cli";
export {
  checkDatabaseReadiness,
  type DatabaseReadinessResult,
  DEFAULT_MIGRATIONS_FOLDER,
  loadMigrationManifest,
  MigrationError,
  type MigrationManifest,
  type MigrationOptions,
  type MigrationResult,
  migrateDatabase,
  resolveMigrationsFolder,
  SchemaCompatibilityError,
  type SchemaCompatibilityErrorCode,
  verifySchemaCompatibility,
} from "./migrations";
export {
  type DeckPresetReschedulePreview,
  type DeckPresetRescheduleSampleChange,
  type PreviewDeckPresetRescheduleInput,
  previewDeckPresetReschedule,
} from "./preset-queries";
export { rotateInstanceSyncHistory } from "./replica-epoch";
export {
  account,
  accountRelations,
  attempts,
  cards,
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  filteredDecks,
  type InstanceAuthMode,
  instanceMetadata,
  invitation,
  mediaAssets,
  notes,
  noteTags,
  noteTypes,
  type OpenStudySchema,
  reviews,
  SUPPORTED_SCHEMA_VERSION,
  schema,
  session,
  sessionRelations,
  tags,
  type UserRole,
  user,
  userRelations,
  verification,
} from "./schema";
export {
  ensureUserCollectionSeeded,
  getCollectionByUserId,
  hasMissingBuiltInNoteTypes,
  type SeedUserCollectionOptions,
  type SeedUserCollectionResult,
} from "./seeding";
export { type AnswerButtons, queryAnswerButtons } from "./stats/answer-buttons";
export { type CalendarHeatmap, queryCalendarHeatmap } from "./stats/calendar-heatmap";
export { type CardCounts, queryCardCounts } from "./stats/card-counts";
export { eligibleReviewsWhere, scheduledReviewKind } from "./stats/eligible-reviews";
export {
  type FsrsDistributions,
  type FsrsHistogramBin,
  queryFsrsDistributions,
} from "./stats/fsrs-distributions";
export { type FutureDue, type FutureDueBucket, queryFutureDue } from "./stats/future-due";
export {
  historicalReviewDayBounds,
  type ResolvedHistoricalStatsWindow,
  resolveHistoricalStatsWindow,
} from "./stats/historical-window";
export {
  queryReviewHistory,
  type ReviewHistoryBucket,
  type ReviewHistorySeries,
} from "./stats/review-history";
export { historicalReviewMaturity } from "./stats/review-maturity";
export {
  type ResolvedStatsScope,
  resolveStatsScope,
  type StatsScope,
  type StatsScopeResolution,
} from "./stats/scope";
export { computeStudyDayStreaks } from "./stats/study-day-streaks";
export { queryTodayStatsBaseline } from "./stats/today-stats-baseline";
export { queryTodaySummary } from "./stats/today-summary";
export { queryTrueRetention, type TrueRetention } from "./stats/true-retention";
export {
  DEFAULT_DATA_DIR,
  DEFAULT_DATABASE_FILENAME,
  DEFAULT_MEDIA_DIRNAME,
  type LocalDataPaths,
  LocalStorageError,
  type LocalStorageErrorCode,
  resolveDatabasePath,
  resolveDataPaths,
  verifyLocalDataDirectory,
} from "./storage";
export {
  type CardStudyDetail,
  type CollectionStudySnapshot,
  loadCardReviewHistory,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  loadReviewById,
} from "./study-queries";
export {
  type ActiveDeckChoice,
  type GetCollectionTrashOptions,
  getCollectionTrash,
  type TrashCardItem,
  type TrashDeckItem,
  type TrashItem,
  type TrashNoteItem,
  type TrashOrphanedCardItem,
  type TrashOverview,
} from "./trash-queries";
