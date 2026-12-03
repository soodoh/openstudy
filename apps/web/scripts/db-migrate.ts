import { runOfflineMigration } from "@openstudy/db";

function main(): void {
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

if (import.meta.main) {
  main();
}
