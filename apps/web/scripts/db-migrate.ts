import { runOfflineMigrationCli } from "@openstudy/db";

if (import.meta.main) {
  runOfflineMigrationCli(process.env);
}
