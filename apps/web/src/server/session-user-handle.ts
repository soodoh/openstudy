import {
  executeCollectionCommand as executeDbCollectionCommand,
  getCollectionByUserId,
  type OpenStudyDatabase,
} from "@openstudy/db";
import type { DomainCommandResult } from "@openstudy/domain";
import { listInstanceUsers, setInstanceUserDisabled, setInstanceUserRole } from "./admin-users";
import { prepareCollectionAnkiExport } from "./anki-export-service";
import {
  cancelCollectionAnkiImport,
  confirmCollectionAnkiImport,
  stageCollectionAnkiImport,
} from "./anki-import-service";
import type { AuthService } from "./auth";
import {
  executeUserBrowserBulkAction,
  previewUserBrowserChangeNoteType,
  previewUserBrowserFindReplace,
} from "./browser-bulk-service";
import { queryUserCollectionBrowser } from "./browser-service";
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
import type { InstanceConfig } from "./config";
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
  signCollectionMediaAssets,
  uploadCollectionMediaAsset,
  uploadOfflineMediaAsset,
} from "./media-service";
import { NOT_READY_MUTATION, NOT_READY_QUERY } from "./not-ready";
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
import type {
  AccountHandle,
  AdminHandle,
  CollectionHandle,
  SessionUserHandle,
} from "./runtime-registry";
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

/**
 * The User a handle acts as, and the browser session it signs Media Asset capabilities for.
 * Only `InstanceRuntimeHandle.admit` (from a session cookie) and the test-only
 * `InstanceRuntime.actAs` create one.
 */
export interface SessionActor {
  readonly userId: string;
  readonly sessionId: string;
}

/** What a ready Instance lends each capability call. */
export interface ReadyContext {
  readonly database: OpenStudyDatabase;
  readonly config: InstanceConfig;
  readonly authService: AuthService;
}

export interface CapabilityContext extends ReadyContext {
  readonly actor: SessionActor;
}

/**
 * One handle method: the result it answers while the Instance is not ready, and the work it does
 * when it is. `async` must match whether the method returns a Promise.
 */
export interface Capability<A extends unknown[], R> {
  readonly async: R extends Promise<unknown> ? true : false;
  readonly notReady: Awaited<R>;
  readonly run: (ctx: CapabilityContext, ...args: A) => R;
}

/** One capability per member of handle `H`: a missing or extra method fails typechecking. */
export type CapabilityTable<H> = {
  readonly [K in keyof H]: H[K] extends (...args: infer A) => infer R ? Capability<A, R> : never;
};

type Run<A extends unknown[], R> = (ctx: CapabilityContext, ...args: A) => R;

// The only places a not-ready result is chosen. Each kind answers `503`, so offline sync retries.
function query<A extends unknown[], R>(run: Run<A, R>) {
  return { async: false as const, notReady: NOT_READY_QUERY, run };
}
function mutation<A extends unknown[], R>(run: Run<A, R>) {
  return { async: false as const, notReady: NOT_READY_MUTATION, run };
}
function queryAsync<A extends unknown[], R>(run: Run<A, Promise<R>>) {
  return { async: true as const, notReady: NOT_READY_QUERY, run };
}
function mutationAsync<A extends unknown[], R>(run: Run<A, Promise<R>>) {
  return { async: true as const, notReady: NOT_READY_MUTATION, run };
}
/** A synchronous capability whose result has no `503` shape. */
function custom<A extends unknown[], R, N extends Awaited<R>>(notReady: N, run: Run<A, R>) {
  return { async: false as const, notReady, run };
}

const NOT_READY_COMMAND: DomainCommandResult = {
  ok: false,
  code: "INVARIANT_VIOLATION",
  message: NOT_READY_QUERY.error,
};

export const COLLECTION_CAPABILITIES: CapabilityTable<CollectionHandle> = {
  prepareAnkiExport: query((ctx, options) =>
    prepareCollectionAnkiExport(ctx.database, ctx.actor.userId, options),
  ),
  stageAnkiImport: queryAsync((ctx, input) =>
    stageCollectionAnkiImport(ctx.database, ctx.actor.userId, input),
  ),
  confirmAnkiImport: query((ctx, sessionId, confirmReplacement) =>
    confirmCollectionAnkiImport(
      ctx.database,
      ctx.actor.userId,
      sessionId,
      Date.now(),
      confirmReplacement,
    ),
  ),
  cancelAnkiImport: query((ctx, sessionId) =>
    cancelCollectionAnkiImport(ctx.database, ctx.actor.userId, sessionId),
  ),
  getUserCollection: custom(null, (ctx) => getCollectionByUserId(ctx.database, ctx.actor.userId)),
  getCollectionSnapshot: query((ctx) =>
    getUserCollectionSnapshot(
      ctx.database,
      ctx.actor.userId,
      ctx.config.origin,
      ctx.config.limits.maxUploadBytes,
    ),
  ),
  reseedCollection: query((ctx, input) =>
    reseedUserCollection(
      ctx.database,
      ctx.actor.userId,
      ctx.config.origin,
      input,
      ctx.config.limits.maxUploadBytes,
    ),
  ),
  getCollectionChanges: query((ctx, cursor, version) =>
    getUserCollectionChanges(ctx.database, ctx.actor.userId, cursor, version),
  ),
  applyOfflineChange: mutation((ctx, input) =>
    applyUserOfflineChange(ctx.database, ctx.actor.userId, input),
  ),
  getCollectionOverview: query((ctx, now) =>
    getUserCollectionOverview(ctx.database, ctx.actor.userId, now),
  ),
  getCollectionStats: query((ctx, request) =>
    getUserCollectionStats(ctx.database, ctx.actor.userId, request),
  ),
  createDeck: mutation((ctx, input) => createCollectionDeck(ctx.database, ctx.actor.userId, input)),
  renameDeck: mutation((ctx, input) => renameCollectionDeck(ctx.database, ctx.actor.userId, input)),
  moveDeck: mutation((ctx, input) => moveCollectionDeck(ctx.database, ctx.actor.userId, input)),
  updateDeckSettings: mutation((ctx, input) =>
    updateCollectionDeckSettings(ctx.database, ctx.actor.userId, input),
  ),
  applyPresetToSubdecks: mutation((ctx, input) =>
    applyPresetToCollectionSubdecks(ctx.database, ctx.actor.userId, input),
  ),
  unburyDeck: mutation((ctx, input) => unburyCollectionDeck(ctx.database, ctx.actor.userId, input)),
  previewFilteredDeck: query((ctx, input) =>
    previewCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  createFilteredDeck: mutation((ctx, input) =>
    createCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  updateFilteredDeck: mutation((ctx, input) =>
    updateCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  rebuildFilteredDeck: mutation((ctx, input) =>
    rebuildCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  emptyFilteredDeck: mutation((ctx, input) =>
    emptyCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  deleteFilteredDeck: mutation((ctx, input) =>
    deleteCollectionFilteredDeck(ctx.database, ctx.actor.userId, input),
  ),
  createDeckPreset: mutation((ctx, input) =>
    createCollectionDeckPreset(ctx.database, ctx.actor.userId, input),
  ),
  updateDeckPreset: mutation((ctx, input) =>
    updateCollectionDeckPreset(ctx.database, ctx.actor.userId, input),
  ),
  deleteDeckPreset: mutation((ctx, input) =>
    deleteCollectionDeckPreset(ctx.database, ctx.actor.userId, input),
  ),
  previewDeckPresetReschedule: query((ctx, input) =>
    previewCollectionDeckPresetReschedule(ctx.database, ctx.actor.userId, input),
  ),
  rescheduleDeckPresetCards: mutation((ctx, input) =>
    rescheduleCollectionDeckPresetCards(ctx.database, ctx.actor.userId, input),
  ),
  trashDeck: mutation((ctx, input) => trashCollectionDeck(ctx.database, ctx.actor.userId, input)),
  restoreDeck: mutation((ctx, input) =>
    restoreCollectionDeck(ctx.database, ctx.actor.userId, input),
  ),
  getNoteDetail: query((ctx, noteId) => getUserNoteDetail(ctx.database, ctx.actor.userId, noteId)),
  updateNote: mutation((ctx, input) => updateCollectionNote(ctx.database, ctx.actor.userId, input)),
  trashNote: mutation((ctx, input) => trashCollectionNote(ctx.database, ctx.actor.userId, input)),
  restoreNote: mutation((ctx, input) =>
    restoreCollectionNote(ctx.database, ctx.actor.userId, input),
  ),
  trashCard: mutation((ctx, input) => trashCollectionCard(ctx.database, ctx.actor.userId, input)),
  restoreCard: mutation((ctx, input) =>
    restoreCollectionCard(ctx.database, ctx.actor.userId, input),
  ),
  getNoteTypesOverview: query((ctx, now) =>
    getUserNoteTypesOverview(ctx.database, ctx.config, ctx.actor, now),
  ),
  createNoteType: mutation((ctx, input) =>
    createCollectionNoteType(ctx.database, ctx.actor.userId, input),
  ),
  updateNoteType: mutation((ctx, input) =>
    updateCollectionNoteType(ctx.database, ctx.actor.userId, input),
  ),
  deleteNoteType: mutation((ctx, input) =>
    deleteCollectionNoteType(ctx.database, ctx.actor.userId, input),
  ),
  getCollectionTrash: query((ctx, now) =>
    getUserCollectionTrash(ctx.database, ctx.actor.userId, now),
  ),
  queryCollectionBrowser: query((ctx, input) =>
    queryUserCollectionBrowser(ctx.database, ctx.actor.userId, input),
  ),
  executeBrowserBulkAction: mutation((ctx, input) =>
    executeUserBrowserBulkAction(ctx.database, ctx.actor.userId, input),
  ),
  previewBrowserChangeNoteType: query((ctx, input) =>
    previewUserBrowserChangeNoteType(ctx.database, ctx.actor.userId, input),
  ),
  previewBrowserFindReplace: query((ctx, input) =>
    previewUserBrowserFindReplace(ctx.database, ctx.actor.userId, input),
  ),
  restoreTrashItems: mutation((ctx, input) =>
    restoreCollectionTrashItems(ctx.database, ctx.actor.userId, input),
  ),
  purgeTrashItems: mutation((ctx, input) =>
    purgeCollectionTrashItems(ctx.database, ctx.actor.userId, input),
  ),
  emptyTrash: mutation((ctx, input) => emptyCollectionTrash(ctx.database, ctx.actor.userId, input)),
  updateCollectionPreferences: mutation((ctx, input) =>
    updateCollectionPreferences(ctx.database, ctx.actor.userId, input),
  ),
  checkNoteDuplicate: query((ctx, input) =>
    checkCollectionNoteDuplicate(ctx.database, ctx.actor.userId, input),
  ),
  createStandardNote: mutationAsync(async (ctx, input) =>
    createCollectionNote(ctx.database, ctx.actor.userId, input),
  ),
  executeCollectionCommand: custom(NOT_READY_COMMAND, (ctx, envelope) => {
    const userId = ctx.actor.userId;
    if (!isUserActive(ctx.database, userId)) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Active User required.",
      };
    }
    const rejection = rejectGenericCollectionCommand(envelope?.command?.type);
    if (rejection) return rejection;
    return executeDbCollectionCommand(ctx.database, envelope, {
      actorUserId: userId,
    });
  }),
  getStudySession: queryAsync(async (ctx, options) =>
    getStudySession(ctx.database, ctx.actor.userId, options, mediaSigning(ctx.config, ctx.actor)),
  ),
  revealStudyCard: queryAsync(async (ctx, input) =>
    revealStudyCard(ctx.database, ctx.actor.userId, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  rateStudyCard: mutationAsync(async (ctx, input) =>
    rateStudyCard(ctx.database, ctx.actor.userId, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  applyStudyCardAction: mutationAsync(async (ctx, input) =>
    applyStudyCardAction(
      ctx.database,
      ctx.actor.userId,
      input,
      mediaSigning(ctx.config, ctx.actor),
    ),
  ),
  undoStudyAction: mutationAsync(async (ctx, input) =>
    undoStudyAction(ctx.database, ctx.actor.userId, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  getStudyCardInfo: query((ctx, cardId, now) =>
    getStudyCardInfo(ctx.database, ctx.actor.userId, cardId, now),
  ),
  uploadMediaAsset: mutationAsync(async (ctx, input) =>
    uploadCollectionMediaAsset(ctx.database, ctx.config, ctx.actor, input),
  ),
  uploadOfflineMediaAsset: mutationAsync(async (ctx, change, bytes) =>
    uploadOfflineMediaAsset(ctx.database, ctx.config, ctx.actor, change, bytes),
  ),
  signMediaAssets: query((ctx, input) =>
    signCollectionMediaAssets(ctx.database, ctx.config, ctx.actor, input.mediaAssetIds, input.now),
  ),
  deleteMediaAsset: mutation((ctx, input) =>
    deleteCollectionMediaAsset(ctx.database, ctx.actor.userId, input),
  ),
};

export const ACCOUNT_CAPABILITIES: CapabilityTable<AccountHandle> = {
  createPersonalAccessToken: query((ctx, input) =>
    createPersonalAccessToken(ctx.database, ctx.actor.userId, input),
  ),
  listPersonalAccessTokens: query((ctx) =>
    listPersonalAccessTokens(ctx.database, ctx.actor.userId),
  ),
  revokePersonalAccessToken: query((ctx, tokenId) =>
    revokePersonalAccessToken(ctx.database, ctx.actor.userId, tokenId),
  ),
  getOfflineGrantCookieUpdate: custom(null, (ctx, headers) =>
    getOfflineGrantCookieUpdate(ctx.database, ctx.config.secrets.getAppSigningKey(), headers, {
      activeUserId: ctx.actor.userId,
    }),
  ),
};

export const ADMIN_CAPABILITIES: CapabilityTable<AdminHandle> = {
  createInvitation: queryAsync((ctx, input) =>
    ctx.authService.createInvitation(ctx.actor.userId, input),
  ),
  listInvitations: queryAsync((ctx) => ctx.authService.listInvitations(ctx.actor.userId)),
  revokeInvitation: queryAsync((ctx, invitationId) =>
    ctx.authService.revokeInvitation(ctx.actor.userId, invitationId),
  ),
  listUsers: queryAsync(async (ctx) =>
    listInstanceUsers(ctx.database, ctx.actor.userId, ctx.config.auth.mode),
  ),
  setUserRole: queryAsync(async (ctx, targetUserId, role) =>
    setInstanceUserRole(ctx.database, ctx.actor.userId, targetUserId, role, ctx.config.auth.mode),
  ),
  setUserDisabled: queryAsync(async (ctx, targetUserId, disabled) =>
    setInstanceUserDisabled(
      ctx.database,
      ctx.actor.userId,
      targetUserId,
      disabled,
      ctx.config.auth.mode,
    ),
  ),
};

type AnyCapability = Capability<unknown[], unknown>;

function bindTable<H>(
  table: CapabilityTable<H>,
  enter: () => ReadyContext | null,
  actor: SessionActor,
): H {
  const handle: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [name, capability] of Object.entries(table) as [string, AnyCapability][]) {
    const call = (args: unknown[]) => {
      const ready = enter();
      return ready ? capability.run({ ...ready, actor }, ...args) : capability.notReady;
    };
    // An async method runs its gate synchronously too, before its first await.
    handle[name] = capability.async ? async (...args) => call(args) : (...args) => call(args);
  }
  return Object.freeze(handle) as H;
}

/**
 * Binds every capability to `actor`. Each bound call first runs `enter`, the runtime's gate:
 * it answers the capability's not-ready result unless the Instance is ready and not held, so a
 * handle kept across a restore hold, `close()`, or a restart reads the runtime's current state.
 */
export function bindSessionUser(
  enter: () => ReadyContext | null,
  actor: SessionActor,
): SessionUserHandle {
  return Object.freeze({
    collection: bindTable(COLLECTION_CAPABILITIES, enter, actor),
    account: bindTable(ACCOUNT_CAPABILITIES, enter, actor),
    admin: bindTable(ADMIN_CAPABILITIES, enter, actor),
  });
}
