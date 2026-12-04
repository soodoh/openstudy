import { runAdminCli } from "../src/server/admin-cli";

if (import.meta.main) {
  const exitCode = await runAdminCli(process.argv.slice(2), process.env);
  process.exit(exitCode);
}
