import { openDatabase } from "./client";
import { type MigrationResult, migrateDatabase } from "./migrations";
import { DEFAULT_DATA_DIR } from "./storage";

export function runOfflineMigration(
  env: Record<string, string | undefined> = process.env,
  options?: { migrationsFolder?: string },
): MigrationResult {
  const dataDir = env.OPENSTUDY_DATA_DIR ?? DEFAULT_DATA_DIR;
  const connection = openDatabase({ dataDir });
  try {
    return migrateDatabase(connection, { migrationsFolder: options?.migrationsFolder });
  } finally {
    connection.close();
  }
}

if (import.meta.main) {
  try {
    const result = runOfflineMigration(process.env);
    console.info(
      `[openstudy:db] Migrations complete (applied=${result.appliedCount}, total=${result.totalMigrations}, schema_version=${result.schemaVersion}).`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[openstudy:db] Offline migration failed: ${message}`);
    process.exit(1);
  }
}
