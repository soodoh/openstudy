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
import {
  type ReadinessProbeTarget,
  type ReadinessResult,
  registerGlobalReadinessTarget,
} from "./runtime-registry";

type RuntimeState =
  | { readonly status: "starting" | "failed" | "closed" }
  | {
      readonly status: "ready";
      readonly config: InstanceConfig;
      readonly database: OpenStudyDatabase;
      readonly manifest: MigrationManifest;
    };

export interface BootstrapOptions {
  readonly migrationsFolder?: string;
}

export interface BootstrapResult {
  readonly config: InstanceConfig;
  readonly migrationsApplied: number;
}

export interface InstanceRuntime extends ReadinessProbeTarget {
  bootstrap(env?: Record<string, string | undefined>, options?: BootstrapOptions): BootstrapResult;
  close(): void;
}

export function createInstanceRuntime(): InstanceRuntime {
  let state: RuntimeState = { status: "starting" };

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
        state = { status: "failed" };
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

    close(): void {
      if (state.status === "ready") {
        state.database.close();
      }
      state = { status: "closed" };
    },
  };
}

export function bootstrapGlobalInstance(
  env: Record<string, string | undefined> = process.env,
  options?: BootstrapOptions,
): { readonly runtime: InstanceRuntime; readonly result: BootstrapResult } {
  const runtime = createInstanceRuntime();
  registerGlobalReadinessTarget(runtime);
  const result = runtime.bootstrap(env, options);
  return { runtime, result };
}
