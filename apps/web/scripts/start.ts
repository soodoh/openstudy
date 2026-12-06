import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type BootstrapOptions, bootstrapGlobalInstance } from "../src/server/runtime";

function formatStartupError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export async function startInstance(options?: BootstrapOptions): Promise<void> {
  let bootstrapped: ReturnType<typeof bootstrapGlobalInstance>;
  try {
    bootstrapped = bootstrapGlobalInstance(process.env, options);
  } catch (error) {
    console.error(`[openstudy] Startup aborted (fail-closed):\n${formatStartupError(error)}`);
    process.exit(1);
  }

  const { runtime, result } = bootstrapped;
  const closeDatabase = () => {
    runtime.close();
  };
  // Close SQLite only after Nitro/srvx finishes draining in-flight requests on shutdown.
  process.once("beforeExit", closeDatabase);
  process.once("exit", closeDatabase);

  console.info(
    `[openstudy] Instance ready (origin=${result.config.origin}, auth=${result.config.auth.mode}, auto_migrate=${result.config.autoMigrate}, migrations_applied=${result.migrationsApplied}).`,
  );

  const serverEntryUrl = new URL("../.output/server/index.mjs", import.meta.url);
  const serverEntryPath = fileURLToPath(serverEntryUrl);
  if (!existsSync(serverEntryPath)) {
    console.error(
      `[openstudy] Built Nitro server entrypoint not found at "${serverEntryPath}". Run \`bun run build\` first.`,
    );
    closeDatabase();
    process.exit(1);
  }

  await import(serverEntryUrl.href);
}

if (import.meta.main) {
  await startInstance();
}
