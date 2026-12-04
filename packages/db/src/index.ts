export {
  type OpenDatabaseOptions,
  type OpenStudyDatabase,
  openDatabase,
} from "./client";
export {
  type CollectionOverview,
  type DeckSummaryWithCounts,
  type DuplicateSortFieldCheck,
  findDuplicateNotesBySortField,
  type GetCollectionOverviewOptions,
  getCollectionOverview,
  getNoteTypeById,
  listActiveDeckIds,
} from "./collection-queries";
export { type ExecuteCommandOptions, executeCollectionCommand } from "./commands";
export {
  type ComputeDeckTreeCountsInput,
  computeDeckTreeCounts,
  computeStudyDay,
  type DeckCountCardInput,
  type DeckCountReviewInput,
  type DeckRollupCounts,
} from "./deck-counts";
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
  account,
  accountRelations,
  attempts,
  cards,
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  type InstanceAuthMode,
  instanceMetadata,
  invitation,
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
  type SeedUserCollectionOptions,
  type SeedUserCollectionResult,
} from "./seeding";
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
