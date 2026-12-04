export {
  type OpenDatabaseOptions,
  type OpenStudyDatabase,
  openDatabase,
} from "./client";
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
  type InstanceAuthMode,
  instanceMetadata,
  invitation,
  type OpenStudySchema,
  SUPPORTED_SCHEMA_VERSION,
  schema,
  session,
  sessionRelations,
  type UserRole,
  user,
  userRelations,
  verification,
} from "./schema";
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
