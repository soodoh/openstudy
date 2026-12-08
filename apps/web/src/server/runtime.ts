import {
  checkDatabaseReadiness,
  executeCollectionCommand as executeDbCollectionCommand,
  getCollectionByUserId,
  loadMigrationManifest,
  type MigrationManifest,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  verifySchemaCompatibility,
} from "@openstudy/db";
import type { Collection, DomainCommandEnvelope, DomainCommandResult } from "@openstudy/domain";
import { listInstanceUsers, setInstanceUserDisabled, setInstanceUserRole } from "./admin-users";
import { prepareCollectionAnkiExport } from "./anki-export-service";
import {
  cancelCollectionAnkiImport,
  confirmCollectionAnkiImport,
  stageCollectionAnkiImport,
} from "./anki-import-service";
import { type AuthService, createAuthService } from "./auth";
import { enforceAndRecordInstanceAuthLock } from "./auth-lock";
import {
  executeUserBrowserBulkAction,
  previewUserBrowserChangeNoteType,
  previewUserBrowserFindReplace,
} from "./browser-bulk-service";
import { queryUserCollectionBrowser } from "./browser-service";
import {
  type CleanupTickSummary,
  type InstanceCleanupScheduler,
  startInstanceCleanupScheduler,
} from "./cleanup-scheduler";
import { isUserActive } from "./collection-access";
import { rejectGenericCollectionCommand } from "./collection-command-access";
import {
  checkCollectionNoteDuplicate,
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
  getUserNoteDetail,
  moveCollectionDeck,
  renameCollectionDeck,
  unburyCollectionDeck,
  updateCollectionNote,
  updateCollectionPreferences,
} from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { type InstanceConfig, loadInstanceConfig } from "./config";
import {
  applyPresetToCollectionSubdecks,
  createCollectionDeckPreset,
  deleteCollectionDeckPreset,
  previewCollectionDeckPresetReschedule,
  rescheduleCollectionDeckPresetCards,
  updateCollectionDeckPreset,
  updateCollectionDeckSettings,
} from "./deck-preset-service";
import {
  createCollectionFilteredDeck,
  deleteCollectionFilteredDeck,
  emptyCollectionFilteredDeck,
  previewCollectionFilteredDeck,
  rebuildCollectionFilteredDeck,
  updateCollectionFilteredDeck,
} from "./filtered-deck-service";
import {
  deleteCollectionMediaAsset,
  mediaSigning,
  serveSignedMediaAsset,
  signCollectionMediaAssets,
  uploadCollectionMediaAsset,
  uploadOfflineMediaAsset,
} from "./media-service";
import {
  createCollectionNoteType,
  deleteCollectionNoteType,
  getUserNoteTypesOverview,
  updateCollectionNoteType,
} from "./note-type-service";
import { getOfflineGrantCookieUpdate } from "./offline-grant";
import {
  createPersonalAccessToken,
  listPersonalAccessTokens,
  revokePersonalAccessToken,
} from "./personal-access-tokens";
import { createPublicApi, type PublicApi } from "./public-api";
import { publicApiNotReadyResponse } from "./public-api/problem";
import { assertNoRestoreHold, RestoreHoldError, readRestoreHold } from "./restore-prep";
import {
  type ActiveSessionInfo,
  type AdminListInvitationsResult,
  type AdminListUsersResult,
  type AdminMutateUserResult,
  type AdminRevokeInvitationResult,
  type Admission,
  type ApplyPresetToSubdecksRequest,
  type AuthPublicMetadata,
  type CheckNoteDuplicateRequest,
  type CollectionBrowserData,
  type CollectionMutationResult,
  type CollectionOverviewData,
  type CollectionQueryResult,
  type CreateDeckPresetRequest,
  type CreateDeckRequest,
  type CreateFilteredDeckRequest,
  type CreateInvitationInput,
  type CreateInvitationResult,
  type CreateNoteTypeRequest,
  type CreateStandardNoteData,
  type CreateStandardNoteRequest,
  type DeckPresetReschedulePreviewData,
  type DeleteDeckPresetRequest,
  type DeleteFilteredDeckRequest,
  type DeleteMediaAssetRequest,
  type DeleteNoteTypeRequest,
  type EmptyFilteredDeckRequest,
  type EmptyTrashRequest,
  type FilteredDeckMatchPreviewData,
  type GetStudySessionOptions,
  type InstanceRuntimeHandle,
  type InvitationPreview,
  type MediaViewer,
  type MoveDeckRequest,
  type NoteDetailData,
  type NoteDuplicateCheckResult,
  type NoteTypesOverviewData,
  type PreviewDeckPresetRescheduleRequest,
  type PreviewFilteredDeckRequest,
  type PurgeTrashItemsRequest,
  type QueryCollectionBrowserRequest,
  type RateStudyCardData,
  type RateStudyCardRequest,
  type ReadinessResult,
  type RebuildFilteredDeckRequest,
  type RedeemInvitationInput,
  type RenameDeckRequest,
  type RescheduleDeckPresetCardsRequest,
  type RestoreCardRequest,
  type RestoreDeckRequest,
  type RestoreNoteRequest,
  type RestoreTrashItemsRequest,
  type RevealStudyCardData,
  type RevealStudyCardRequest,
  type RuntimeUserRole,
  registerGlobalInstanceRuntime,
  type SessionUserHandle,
  type SignedMediaUrlsData,
  type SignMediaAssetsRequest,
  type StudyCardActionData,
  type StudyCardActionRequest,
  type StudyCardInfoData,
  type StudySessionData,
  type TrashCardRequest,
  type TrashDeckRequest,
  type TrashNoteRequest,
  type TrashOverviewData,
  type UnburyDeckRequest,
  type UndoStudyActionData,
  type UndoStudyActionRequest,
  type UpdateCollectionPreferencesRequest,
  type UpdateDeckPresetRequest,
  type UpdateDeckSettingsRequest,
  type UpdateFilteredDeckRequest,
  type UpdateNoteRequest,
  type UpdateNoteTypeRequest,
  type UploadMediaAssetData,
  type UploadMediaAssetRequest,
} from "./runtime-registry";
import { bindSessionUser, type ReadyContext, type SessionActor } from "./session-user-handle";
import type { MailSender } from "./smtp";
import { getUserCollectionStats } from "./stats-service";
import {
  applyStudyCardAction,
  getStudyCardInfo,
  getStudySession,
  rateStudyCard,
  revealStudyCard,
  undoStudyAction,
} from "./study-service";
import {
  emptyCollectionTrash,
  getUserCollectionTrash,
  purgeCollectionTrashItems,
  restoreCollectionCard,
  restoreCollectionDeck,
  restoreCollectionNote,
  restoreCollectionTrashItems,
  trashCollectionCard,
  trashCollectionDeck,
  trashCollectionNote,
} from "./trash-service";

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

const NOT_READY_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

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
   * The gate every handle method passes: ready, and not held since startup. It runs hold
   * detection itself because requests reach the runtime through ~80 handle methods with no
   * shared entry point, so each gate is where a hold must be noticed.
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
        return { mode: "local", passwordResetEnabled: false };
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
      if (!admitsTraffic(state)) {
        return new Response(JSON.stringify({ error: "Instance not ready" }), {
          status: 503,
          headers: NOT_READY_HEADERS,
        });
      }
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

    getOfflineGrantCookieUpdate(headers, activeUserId) {
      if (!admitsTraffic(state)) return null;
      return getOfflineGrantCookieUpdate(
        state.database,
        state.config.secrets.getAppSigningKey(),
        headers,
        { activeUserId },
      );
    },

    previewInvitation(token: string): InvitationPreview {
      if (!admitsTraffic(state)) {
        return { valid: false, reason: "unsupported_mode" };
      }
      return state.authService.previewInvitation(token);
    },

    async redeemInvitation(input: RedeemInvitationInput): Promise<Response> {
      if (!admitsTraffic(state)) {
        return new Response(JSON.stringify({ error: "Instance not ready" }), {
          status: 503,
          headers: NOT_READY_HEADERS,
        });
      }
      return state.authService.redeemInvitation(input);
    },

    async createInvitation(
      adminUserId: string,
      input: CreateInvitationInput,
    ): Promise<CreateInvitationResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return state.authService.createInvitation(adminUserId, input);
    },

    async listInvitations(adminUserId: string): Promise<AdminListInvitationsResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return state.authService.listInvitations(adminUserId);
    },

    async revokeInvitation(
      adminUserId: string,
      invitationId: string,
    ): Promise<AdminRevokeInvitationResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return state.authService.revokeInvitation(adminUserId, invitationId);
    },

    createPersonalAccessToken(userId, input) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return createPersonalAccessToken(state.database, userId, input);
    },

    listPersonalAccessTokens(userId) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return listPersonalAccessTokens(state.database, userId);
    },

    revokePersonalAccessToken(userId, tokenId) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return revokePersonalAccessToken(state.database, userId, tokenId);
    },

    async listUsers(adminUserId: string): Promise<AdminListUsersResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return listInstanceUsers(state.database, adminUserId, state.config.auth.mode);
    },

    async setUserRole(
      adminUserId: string,
      targetUserId: string,
      role: RuntimeUserRole,
    ): Promise<AdminMutateUserResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return setInstanceUserRole(
        state.database,
        adminUserId,
        targetUserId,
        role,
        state.config.auth.mode,
      );
    },

    async setUserDisabled(
      adminUserId: string,
      targetUserId: string,
      disabled: boolean,
    ): Promise<AdminMutateUserResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return setInstanceUserDisabled(
        state.database,
        adminUserId,
        targetUserId,
        disabled,
        state.config.auth.mode,
      );
    },

    prepareAnkiExport(userId, options) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return prepareCollectionAnkiExport(state.database, userId, options);
    },

    async stageAnkiImport(userId, input) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return stageCollectionAnkiImport(state.database, userId, input);
    },

    confirmAnkiImport(userId, sessionId, confirmReplacement) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return confirmCollectionAnkiImport(
        state.database,
        userId,
        sessionId,
        Date.now(),
        confirmReplacement,
      );
    },

    cancelAnkiImport(userId, sessionId) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return cancelCollectionAnkiImport(state.database, userId, sessionId);
    },

    getUserCollection(userId: string): Collection | null {
      if (!admitsTraffic(state)) {
        return null;
      }
      return getCollectionByUserId(state.database, userId);
    },

    getCollectionSnapshot(userId) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return getUserCollectionSnapshot(
        state.database,
        userId,
        state.config.origin,
        state.config.limits.maxUploadBytes,
      );
    },
    reseedCollection(userId, input) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return reseedUserCollection(
        state.database,
        userId,
        state.config.origin,
        input,
        state.config.limits.maxUploadBytes,
      );
    },
    getCollectionChanges(userId, cursor, version) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return getUserCollectionChanges(state.database, userId, cursor, version);
    },
    allowsOfflineNoteEdits() {
      return admitsTraffic(state);
    },
    applyOfflineChange(userId, input) {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, code: "INVARIANT_VIOLATION", error: "Instance not ready" };
      }
      return applyUserOfflineChange(state.database, userId, input);
    },

    getCollectionOverview(
      userId: string,
      now?: number,
    ): CollectionQueryResult<CollectionOverviewData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getUserCollectionOverview(state.database, userId, now);
    },

    getCollectionStats(userId, request) {
      if (!admitsTraffic(state)) return { ok: false, status: 503, error: "Instance not ready" };
      return getUserCollectionStats(state.database, userId, request);
    },

    createDeck(
      userId: string,
      input: CreateDeckRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return createCollectionDeck(state.database, userId, input);
    },

    renameDeck(
      userId: string,
      input: RenameDeckRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return renameCollectionDeck(state.database, userId, input);
    },

    moveDeck(
      userId: string,
      input: MoveDeckRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return moveCollectionDeck(state.database, userId, input);
    },

    updateDeckSettings(
      userId: string,
      input: UpdateDeckSettingsRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionDeckSettings(state.database, userId, input);
    },

    applyPresetToSubdecks(
      userId: string,
      input: ApplyPresetToSubdecksRequest,
    ): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return applyPresetToCollectionSubdecks(state.database, userId, input);
    },

    unburyDeck(
      userId: string,
      input: UnburyDeckRequest,
    ): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return unburyCollectionDeck(state.database, userId, input);
    },

    createDeckPreset(
      userId: string,
      input: CreateDeckPresetRequest,
    ): CollectionMutationResult<{ readonly presetId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return createCollectionDeckPreset(state.database, userId, input);
    },

    updateDeckPreset(
      userId: string,
      input: UpdateDeckPresetRequest,
    ): CollectionMutationResult<{ readonly presetId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionDeckPreset(state.database, userId, input);
    },

    deleteDeckPreset(
      userId: string,
      input: DeleteDeckPresetRequest,
    ): CollectionMutationResult<{ readonly presetId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return deleteCollectionDeckPreset(state.database, userId, input);
    },

    previewDeckPresetReschedule(
      userId: string,
      input: PreviewDeckPresetRescheduleRequest,
    ): CollectionQueryResult<DeckPresetReschedulePreviewData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return previewCollectionDeckPresetReschedule(state.database, userId, input);
    },

    rescheduleDeckPresetCards(
      userId: string,
      input: RescheduleDeckPresetCardsRequest,
    ): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return rescheduleCollectionDeckPresetCards(state.database, userId, input);
    },

    trashDeck(
      userId: string,
      input: TrashDeckRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return trashCollectionDeck(state.database, userId, input);
    },

    restoreDeck(
      userId: string,
      input: RestoreDeckRequest,
    ): CollectionMutationResult<{ readonly deckId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return restoreCollectionDeck(state.database, userId, input);
    },

    previewFilteredDeck(
      userId: string,
      input: PreviewFilteredDeckRequest,
    ): CollectionQueryResult<FilteredDeckMatchPreviewData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return previewCollectionFilteredDeck(state.database, userId, input);
    },

    createFilteredDeck(
      userId: string,
      input: CreateFilteredDeckRequest,
    ): CollectionMutationResult<{
      readonly filteredDeckId: string;
      readonly pulledCount: number;
    }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return createCollectionFilteredDeck(state.database, userId, input);
    },

    updateFilteredDeck(
      userId: string,
      input: UpdateFilteredDeckRequest,
    ): CollectionMutationResult<{
      readonly filteredDeckId: string;
      readonly pulledCount: number;
    }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionFilteredDeck(state.database, userId, input);
    },

    rebuildFilteredDeck(
      userId: string,
      input: RebuildFilteredDeckRequest,
    ): CollectionMutationResult<{
      readonly filteredDeckId: string;
      readonly pulledCount: number;
    }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return rebuildCollectionFilteredDeck(state.database, userId, input);
    },

    emptyFilteredDeck(
      userId: string,
      input: EmptyFilteredDeckRequest,
    ): CollectionMutationResult<{
      readonly filteredDeckId: string;
      readonly returnedCount: number;
    }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return emptyCollectionFilteredDeck(state.database, userId, input);
    },

    deleteFilteredDeck(
      userId: string,
      input: DeleteFilteredDeckRequest,
    ): CollectionMutationResult<{
      readonly filteredDeckId: string;
      readonly returnedCount: number;
    }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return deleteCollectionFilteredDeck(state.database, userId, input);
    },

    getNoteDetail(userId: string, noteId: string): CollectionQueryResult<NoteDetailData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getUserNoteDetail(state.database, userId, noteId);
    },

    updateNote(
      userId: string,
      input: UpdateNoteRequest,
    ): CollectionMutationResult<{ readonly noteId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionNote(state.database, userId, input);
    },

    trashNote(
      userId: string,
      input: TrashNoteRequest,
    ): CollectionMutationResult<{ readonly noteId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return trashCollectionNote(state.database, userId, input);
    },

    restoreNote(
      userId: string,
      input: RestoreNoteRequest,
    ): CollectionMutationResult<{ readonly noteId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return restoreCollectionNote(state.database, userId, input);
    },

    trashCard(
      userId: string,
      input: TrashCardRequest,
    ): CollectionMutationResult<{ readonly cardId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return trashCollectionCard(state.database, userId, input);
    },

    restoreCard(
      userId: string,
      input: RestoreCardRequest,
    ): CollectionMutationResult<{ readonly cardId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return restoreCollectionCard(state.database, userId, input);
    },

    getNoteTypesOverview(
      viewer: MediaViewer,
      now?: number,
    ): CollectionQueryResult<NoteTypesOverviewData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getUserNoteTypesOverview(state.database, state.config, viewer, now);
    },

    createNoteType(
      userId: string,
      input: CreateNoteTypeRequest,
    ): CollectionMutationResult<{ readonly noteTypeId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return createCollectionNoteType(state.database, userId, input);
    },

    updateNoteType(
      userId: string,
      input: UpdateNoteTypeRequest,
    ): CollectionMutationResult<{ readonly noteTypeId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionNoteType(state.database, userId, input);
    },

    deleteNoteType(
      userId: string,
      input: DeleteNoteTypeRequest,
    ): CollectionMutationResult<{ readonly noteTypeId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return deleteCollectionNoteType(state.database, userId, input);
    },

    getCollectionTrash(userId: string, now?: number): CollectionQueryResult<TrashOverviewData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getUserCollectionTrash(state.database, userId, now);
    },

    queryCollectionBrowser(
      userId: string,
      input?: QueryCollectionBrowserRequest,
    ): CollectionQueryResult<CollectionBrowserData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return queryUserCollectionBrowser(state.database, userId, input);
    },

    executeBrowserBulkAction(
      userId: string,
      input: Parameters<typeof executeUserBrowserBulkAction>[2],
    ) {
      if (!admitsTraffic(state)) {
        return {
          ok: false as const,
          status: 503,
          code: "INVARIANT_VIOLATION" as const,
          error: "Instance not ready",
        };
      }
      return executeUserBrowserBulkAction(state.database, userId, input);
    },

    previewBrowserChangeNoteType(
      userId: string,
      input: Parameters<typeof previewUserBrowserChangeNoteType>[2],
    ) {
      if (!admitsTraffic(state)) {
        return { ok: false as const, status: 503, error: "Instance not ready" };
      }
      return previewUserBrowserChangeNoteType(state.database, userId, input);
    },

    previewBrowserFindReplace(
      userId: string,
      input: Parameters<typeof previewUserBrowserFindReplace>[2],
    ) {
      if (!admitsTraffic(state)) {
        return { ok: false as const, status: 503, error: "Instance not ready" };
      }
      return previewUserBrowserFindReplace(state.database, userId, input);
    },

    restoreTrashItems(
      userId: string,
      input: RestoreTrashItemsRequest,
    ): CollectionMutationResult<{ readonly restoredIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return restoreCollectionTrashItems(state.database, userId, input);
    },

    purgeTrashItems(
      userId: string,
      input: PurgeTrashItemsRequest,
    ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return purgeCollectionTrashItems(state.database, userId, input);
    },

    emptyTrash(
      userId: string,
      input?: EmptyTrashRequest,
    ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return emptyCollectionTrash(state.database, userId, input);
    },

    updateCollectionPreferences(
      userId: string,
      input: UpdateCollectionPreferencesRequest,
    ): CollectionMutationResult<{ readonly collection: Collection }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return updateCollectionPreferences(state.database, userId, input);
    },

    checkNoteDuplicate(
      userId: string,
      input: CheckNoteDuplicateRequest,
    ): CollectionQueryResult<NoteDuplicateCheckResult> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return checkCollectionNoteDuplicate(state.database, userId, input);
    },

    async createStandardNote(
      userId: string,
      input: CreateStandardNoteRequest,
    ): Promise<CollectionMutationResult<CreateStandardNoteData>> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return createCollectionNote(state.database, userId, input);
    },

    executeCollectionCommand(userId: string, envelope: DomainCommandEnvelope): DomainCommandResult {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          code: "INVARIANT_VIOLATION",
          message: "Instance not ready",
        };
      }
      if (!isUserActive(state.database, userId)) {
        return {
          ok: false,
          code: "FORBIDDEN",
          message: "Active User required.",
        };
      }
      const rejection = rejectGenericCollectionCommand(envelope?.command?.type);
      if (rejection) return rejection;
      return executeDbCollectionCommand(state.database, envelope, {
        actorUserId: userId,
      });
    },

    async getStudySession(
      viewer: MediaViewer,
      options?: GetStudySessionOptions,
    ): Promise<CollectionQueryResult<StudySessionData>> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getStudySession(
        state.database,
        viewer.userId,
        options,
        mediaSigning(state.config, viewer),
      );
    },

    async revealStudyCard(
      viewer: MediaViewer,
      input: RevealStudyCardRequest,
    ): Promise<CollectionQueryResult<RevealStudyCardData>> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return revealStudyCard(
        state.database,
        viewer.userId,
        input,
        mediaSigning(state.config, viewer),
      );
    },

    async rateStudyCard(
      viewer: MediaViewer,
      input: RateStudyCardRequest,
    ): Promise<CollectionMutationResult<RateStudyCardData>> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return rateStudyCard(
        state.database,
        viewer.userId,
        input,
        mediaSigning(state.config, viewer),
      );
    },

    async applyStudyCardAction(
      viewer: MediaViewer,
      input: StudyCardActionRequest,
    ): Promise<CollectionMutationResult<StudyCardActionData>> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return applyStudyCardAction(
        state.database,
        viewer.userId,
        input,
        mediaSigning(state.config, viewer),
      );
    },

    async undoStudyAction(
      viewer: MediaViewer,
      input: UndoStudyActionRequest,
    ): Promise<CollectionMutationResult<UndoStudyActionData>> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return undoStudyAction(
        state.database,
        viewer.userId,
        input,
        mediaSigning(state.config, viewer),
      );
    },

    getStudyCardInfo(
      userId: string,
      cardId: string,
      now?: number,
    ): CollectionQueryResult<StudyCardInfoData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return getStudyCardInfo(state.database, userId, cardId, now);
    },

    async uploadMediaAsset(
      viewer: MediaViewer,
      input: UploadMediaAssetRequest,
    ): Promise<CollectionMutationResult<UploadMediaAssetData>> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return uploadCollectionMediaAsset(state.database, state.config, viewer, input);
    },

    async uploadOfflineMediaAsset(viewer, change, bytes) {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return uploadOfflineMediaAsset(state.database, state.config, viewer, change, bytes);
    },

    signMediaAssets(
      viewer: MediaViewer,
      input: SignMediaAssetsRequest,
    ): CollectionQueryResult<SignedMediaUrlsData> {
      if (!admitsTraffic(state)) {
        return { ok: false, status: 503, error: "Instance not ready" };
      }
      return signCollectionMediaAssets(
        state.database,
        state.config,
        viewer,
        input.mediaAssetIds,
        input.now,
      );
    },

    deleteMediaAsset(
      userId: string,
      input: DeleteMediaAssetRequest,
    ): CollectionMutationResult<{ readonly mediaAssetId: string }> {
      if (!admitsTraffic(state)) {
        return {
          ok: false,
          status: 503,
          code: "INVARIANT_VIOLATION",
          error: "Instance not ready",
        };
      }
      return deleteCollectionMediaAsset(state.database, userId, input);
    },

    async serveSignedMediaRequest(mediaAssetId: string, request: Request): Promise<Response> {
      if (!admitsTraffic(state)) {
        return new Response(JSON.stringify({ error: "Instance not ready" }), {
          status: 503,
          headers: NOT_READY_HEADERS,
        });
      }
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
