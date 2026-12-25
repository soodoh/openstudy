import {
  checkDatabaseReadiness,
  loadMigrationManifest,
  type MigrationManifest,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  verifySchemaCompatibility,
} from "@openstudy/db";
import { type AuthService, createAuthService } from "./auth";
import { enforceAndRecordInstanceAuthLock } from "./auth-lock";
import {
  type CleanupTickSummary,
  type InstanceCleanupScheduler,
  startInstanceCleanupScheduler,
} from "./cleanup-scheduler";
import { type InstanceConfig, loadInstanceConfig } from "./config";
import { serveSignedMediaAsset } from "./media-service";
import { notReadyResponse } from "./not-ready";
import { getOfflineGrantCookieUpdate } from "./offline-grant";
import { createPublicApi, type PublicApi } from "./public-api";
import { publicApiNotReadyResponse } from "./public-api/problem";
import { assertNoRestoreHold, RestoreHoldError, readRestoreHold } from "./restore-prep";
import {
  type ActiveSessionInfo,
  type Admission,
  type AuthPublicMetadata,
  type InstanceRuntimeHandle,
  type InvitationPreview,
  type ReadinessResult,
  type RedeemInvitationInput,
  registerGlobalInstanceRuntime,
  type SessionUserHandle,
  type VerifyEmailResult,
} from "./runtime-registry";
import { bindSessionUser, type ReadyContext, type SessionActor } from "./session-user-handle";
import type { MailSender } from "./smtp";

type ReadyRuntimeState = Extract<RuntimeState, { readonly status: "ready" }>;

type RuntimeState =
  | { readonly status: "starting" | "failed" | "closed" }
  /** restore-prep held the volume while it served; nothing is admitted until the next startup. */
  | { readonly status: "held"; readonly database: OpenStudyDatabase }
  | {
      readonly status: "ready";
      readonly config: InstanceConfig;
      readonly database: OpenStudyDatabase;
      readonly manifest: MigrationManifest;
      readonly authService: AuthService;
      readonly cleanupScheduler: InstanceCleanupScheduler;
      readonly publicApi: PublicApi;
    };

export interface CreateInstanceRuntimeOptions {
  readonly sendMail?: MailSender;
  readonly cleanupTickIntervalMs?: number;
  readonly now?: () => number;
}

export interface BootstrapOptions {
  readonly migrationsFolder?: string;
}

export interface BootstrapResult {
  readonly config: InstanceConfig;
  readonly migrationsApplied: number;
}

export interface InstanceRuntime extends InstanceRuntimeHandle {
  /**
   * Handles bound to `actor` without resolving a session: for tests and in-process tooling only.
   * Bridge modules cannot import this module, so no route or server function can reach it.
   */
  actAs(actor: SessionActor): SessionUserHandle;
  bootstrap(env?: Record<string, string | undefined>, options?: BootstrapOptions): BootstrapResult;
  runScheduledCleanupTick(now?: number): CleanupTickSummary | null;
  close(): void;
}

export function createInstanceRuntime(
  runtimeOptions?: CreateInstanceRuntimeOptions,
): InstanceRuntime {
  let state: RuntimeState = { status: "starting" };

  /**
   * Restore hold detection: once restore-prep holds the volume this Instance serves, move to
   * `held` (stop the cleanup scheduler, log once) and report it. Costs one primary-key read.
   */
  function enterRestoreHoldIfSet(current: ReadyRuntimeState): boolean {
    const since = readRestoreHold(current.database);
    if (!since) return false;
    current.cleanupScheduler.stop();
    // In-flight requests may still hold the database; bootstrap or close releases it.
    state = { status: "held", database: current.database };
    console.error(`[openstudy] Not ready: ${new RestoreHoldError(since).message}`);
    return true;
  }

  /**
   * The gate `admit`, every bound capability call (through `enter`), and every Instance-wide
   * method pass: ready, and not held since startup. It runs hold detection itself, so a hold is
   * noticed at the next call even through a handle bound before it.
   */
  function admitsTraffic(current: RuntimeState): current is ReadyRuntimeState {
    return current.status === "ready" && !enterRestoreHoldIfSet(current);
  }

  /** The gate as a capability context: the ready state's services, or null when not admitted. */
  function enter(): ReadyContext | null {
    if (!admitsTraffic(state)) return null;
    return { database: state.database, config: state.config, authService: state.authService };
  }

  function releaseState(): void {
    if (state.status === "ready") state.cleanupScheduler.stop();
    if (state.status === "ready" || state.status === "held") state.database.close();
  }

  return {
    bootstrap(
      env: Record<string, string | undefined> = process.env,
      options?: BootstrapOptions,
    ): BootstrapResult {
      releaseState();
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

        enforceAndRecordInstanceAuthLock(database, config.auth);
        assertNoRestoreHold(database);

        const authService = createAuthService(database, config, {
          sendMail: runtimeOptions?.sendMail,
          now: runtimeOptions?.now,
        });

        const cleanupScheduler = startInstanceCleanupScheduler(database, {
          tickIntervalMs: runtimeOptions?.cleanupTickIntervalMs,
        });

        state = {
          status: "ready",
          config,
          database,
          manifest,
          authService,
          cleanupScheduler,
          publicApi: createPublicApi({ database, config }),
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

    runScheduledCleanupTick(now?: number): CleanupTickSummary | null {
      if (!admitsTraffic(state)) {
        return null;
      }
      return state.cleanupScheduler.runTick(now);
    },

    checkReadiness(): ReadinessResult {
      if (state.status !== "ready") {
        return { ready: false };
      }
      const dbHealth = checkDatabaseReadiness(state.database, {
        manifest: state.manifest,
      });
      if (!dbHealth.ok) return { ready: false };
      return { ready: admitsTraffic(state) };
    },

    isAdmittingTraffic(): boolean {
      return admitsTraffic(state);
    },

    async admit(headers, options): Promise<Admission> {
      if (!admitsTraffic(state)) return { status: "not_ready" };
      const ready = state;
      if (options?.verifyOrigin && !ready.authService.isTrustedRequestOrigin(headers)) {
        return { status: "cross_origin" };
      }
      const session = await ready.authService.getActiveSession(headers);
      if (!session) return { status: "unauthenticated" };
      const actor = { userId: session.user.id, sessionId: session.session.id };
      return { status: "admitted", session, ...bindSessionUser(enter, actor) };
    },

    actAs(actor: SessionActor): SessionUserHandle {
      return bindSessionUser(enter, actor);
    },

    getAuthMetadata(): AuthPublicMetadata {
      if (!admitsTraffic(state)) {
        return {
          mode: "local",
          passwordResetEnabled: false,
          emailVerificationEnabled: false,
        };
      }
      return state.authService.getAuthMetadata();
    },

    isTrustedRequestOrigin(headers: Headers): boolean {
      if (!admitsTraffic(state)) {
        return false;
      }
      return state.authService.isTrustedRequestOrigin(headers);
    },

    async handleAuthRequest(request: Request): Promise<Response> {
      if (!admitsTraffic(state)) return notReadyResponse();
      return state.authService.handleAuthRequest(request);
    },

    async handlePublicApiRequest(request: Request): Promise<Response> {
      if (!admitsTraffic(state)) return publicApiNotReadyResponse();
      return state.publicApi.handle(request);
    },

    async getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null> {
      if (!admitsTraffic(state)) {
        return null;
      }
      return state.authService.getActiveSession(headers);
    },

    getOfflineGrantCookieUpdate(headers) {
      if (!admitsTraffic(state)) return null;
      return getOfflineGrantCookieUpdate(
        state.database,
        state.config.secrets.getAppSigningKey(),
        headers,
      );
    },

    previewInvitation(token: string): InvitationPreview {
      if (!admitsTraffic(state)) {
        return { valid: false, reason: "unsupported_mode" };
      }
      return state.authService.previewInvitation(token);
    },

    async redeemInvitation(input: RedeemInvitationInput): Promise<Response> {
      if (!admitsTraffic(state)) return notReadyResponse();
      return state.authService.redeemInvitation(input);
    },

    verifyEmail(token: string): VerifyEmailResult {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          reason: "unavailable",
          error: "Instance not ready",
        };
      }
      return state.authService.verifyEmail(token);
    },

    allowsOfflineNoteEdits() {
      return admitsTraffic(state);
    },

    async serveSignedMediaRequest(mediaAssetId: string, request: Request): Promise<Response> {
      if (!admitsTraffic(state)) return notReadyResponse();
      return serveSignedMediaAsset(state.database, state.config, mediaAssetId, request);
    },

    close(): void {
      releaseState();
      state = { status: "closed" };
    },
  };
}

export function bootstrapGlobalInstance(
  env: Record<string, string | undefined> = process.env,
  options?: BootstrapOptions,
): { readonly runtime: InstanceRuntime; readonly result: BootstrapResult } {
  const runtime = createInstanceRuntime();
  registerGlobalInstanceRuntime(runtime);
  const result = runtime.bootstrap(env, options);
  return { runtime, result };
}
