import { openDatabase } from "./client";
import { type MigrationResult, migrateDatabase } from "./migrations";
import { DEFAULT_DATA_DIR } from "./storage";

export function runOfflineMigration(
  env: Record<string, string | undefined> = process.env,
  options?: { migrationsFolder?: string },
): MigrationResult {
  const dataDir = env.OPENSTUDY_DATA_DIR === undefined ? DEFAULT_DATA_DIR : env.OPENSTUDY_DATA_DIR;
  const connection = openDatabase({ dataDir });
  try {
    return migrateDatabase(connection, {
      migrationsFolder: options?.migrationsFolder,
      serverTimezone: env.TZ,
    });
  } finally {
    connection.close();
  }
}

export function runOfflineMigrationCli(
  env: Record<string, string | undefined> = process.env,
): void {
  try {
    const result = runOfflineMigration(env);
    console.info(
      `[openstudy:db] Migrations complete (applied=${result.appliedCount}, total=${result.totalMigrations}, schema_version=${result.schemaVersion}).`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[openstudy:db] Offline migration failed: ${message}`);
    process.exit(1);
  }
}

if (import.meta.main) {
  runOfflineMigrationCli(process.env);
}
