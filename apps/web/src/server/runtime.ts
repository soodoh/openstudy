import {
  checkDatabaseReadiness,
  loadMigrationManifest,
  type MigrationManifest,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  verifySchemaCompatibility,
} from "@openstudy/db";
import { type InstanceConfig, loadInstanceConfig } from "./config";

export type InstanceRuntimeStatus = "starting" | "ready" | "failed" | "closed";

export type InstanceRuntimeState =
  | { readonly status: "starting" }
  | {
      readonly status: "ready";
      readonly config: InstanceConfig;
      readonly database: OpenStudyDatabase;
      readonly manifest: MigrationManifest;
    }
  | { readonly status: "failed"; readonly code: string }
  | { readonly status: "closed" };

export interface BootstrapOptions {
  readonly migrationsFolder?: string;
}

export interface BootstrapResult {
  readonly config: InstanceConfig;
  readonly migrationsApplied: number;
}

export interface ReadinessResult {
  readonly ready: boolean;
}

export interface InstanceRuntime {
  bootstrap(env?: Record<string, string | undefined>, options?: BootstrapOptions): BootstrapResult;
  checkReadiness(): ReadinessResult;
  getState(): InstanceRuntimeState;
  getConfig(): InstanceConfig | null;
  getDatabase(): OpenStudyDatabase | null;
  close(): void;
}

function classifyFailureCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  if (error instanceof Error) {
    return error.name;
  }
  return "BOOTSTRAP_FAILED";
}

export function createInstanceRuntime(): InstanceRuntime {
  let state: InstanceRuntimeState = { status: "starting" };

  return {
    bootstrap(
      env: Record<string, string | undefined> = process.env,
      options?: BootstrapOptions,
    ): BootstrapResult {
      if (state.status === "ready") {
        state.database.close();
      }
      state = { status: "starting" };

      let database: OpenStudyDatabase | null = null;
      try {
        const config = loadInstanceConfig(env);
        const manifest = loadMigrationManifest(options?.migrationsFolder);
        database = openDatabase({ dataDir: config.dataDir });

        let migrationsApplied = 0;
        if (config.autoMigrate) {
          const result = migrateDatabase(database, { manifest });
          migrationsApplied = result.appliedCount;
        } else {
          verifySchemaCompatibility(database, { manifest });
        }

        state = {
          status: "ready",
          config,
          database,
          manifest,
        };

        return { config, migrationsApplied };
      } catch (error) {
        if (database) {
          database.close();
        }
        state = { status: "failed", code: classifyFailureCode(error) };
        throw error;
      }
    },

    checkReadiness(): ReadinessResult {
      if (state.status !== "ready") {
        return { ready: false };
      }
      const dbHealth = checkDatabaseReadiness(state.database, {
        manifest: state.manifest,
      });
      return { ready: dbHealth.ok };
    },

    getState(): InstanceRuntimeState {
      return state;
    },

    getConfig(): InstanceConfig | null {
      return state.status === "ready" ? state.config : null;
    },

    getDatabase(): OpenStudyDatabase | null {
      return state.status === "ready" ? state.database : null;
    },

    close(): void {
      if (state.status === "ready") {
        state.database.close();
      }
      state = { status: "closed" };
    },
  };
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: InstanceRuntime;
};

export function getGlobalInstanceRuntime(): InstanceRuntime {
  const holder = globalThis as GlobalWithRuntime;
  if (!holder[GLOBAL_RUNTIME_KEY]) {
    holder[GLOBAL_RUNTIME_KEY] = createInstanceRuntime();
  }
  return holder[GLOBAL_RUNTIME_KEY];
}

export function setGlobalInstanceRuntime(runtime: InstanceRuntime): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY] = runtime;
}

export function resetGlobalInstanceRuntime(): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY]?.close();
  delete holder[GLOBAL_RUNTIME_KEY];
}

export function bootstrapGlobalInstance(
  env: Record<string, string | undefined> = process.env,
  options?: BootstrapOptions,
): BootstrapResult {
  const runtime = getGlobalInstanceRuntime();
  return runtime.bootstrap(env, options);
}
