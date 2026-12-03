import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bootstrapGlobalInstance, getGlobalInstanceRuntime } from "../src/server/runtime";

function formatStartupError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function main(): Promise<void> {
  let result: ReturnType<typeof bootstrapGlobalInstance>;
  try {
    result = bootstrapGlobalInstance(process.env);
  } catch (error) {
    console.error(`[openstudy] Startup aborted (fail-closed):\n${formatStartupError(error)}`);
    process.exit(1);
  }

  const shutdown = () => {
    getGlobalInstanceRuntime().close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("exit", shutdown);

  console.info(
    `[openstudy] Instance ready (origin=${result.config.origin}, auth=${result.config.auth.mode}, auto_migrate=${result.config.autoMigrate}, migrations_applied=${result.migrationsApplied}).`,
  );

  const serverEntryUrl = new URL("../.output/server/index.mjs", import.meta.url);
  const serverEntryPath = fileURLToPath(serverEntryUrl);
  if (!existsSync(serverEntryPath)) {
    console.error(
      `[openstudy] Built Nitro server entrypoint not found at "${serverEntryPath}". Run \`bun run build\` first.`,
    );
    shutdown();
    process.exit(1);
  }

  await import(serverEntryUrl.href);
}

if (import.meta.main) {
  await main();
}
