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
import { rejectGenericCollectionCommand } from "./collection-command-access";
import { type CollectionContext, isUserActive, openCollectionContext } from "./collection-context";
import {
  checkCollectionNoteDuplicate,
  createCollectionDeck,
  createCollectionNote,
  getUserCollectionOverview,
  getUserNoteDetail,
  moveCollectionDeck,
  patchCollectionDeck,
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
import { mapCommandFailure } from "./route-helpers";
import type {
  AccountHandle,
  AdminHandle,
  CollectionHandle,
  CollectionMutationResult,
  CollectionQueryResult,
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
 * when it is. `async` must match whether the method returns a Promise. A Collection capability
 * also declares `refused`, its answer when the bound User may not open their Collection.
 */
export interface Capability<A extends unknown[], R> {
  readonly async: R extends Promise<unknown> ? true : false;
  readonly notReady: Awaited<R>;
  readonly refused?: Awaited<R>;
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
function _mutation<A extends unknown[], R>(run: Run<A, R>) {
  return { async: false as const, notReady: NOT_READY_MUTATION, run };
}
function queryAsync<A extends unknown[], R>(run: Run<A, Promise<R>>) {
  return { async: true as const, notReady: NOT_READY_QUERY, run };
}
function _mutationAsync<A extends unknown[], R>(run: Run<A, Promise<R>>) {
  return { async: true as const, notReady: NOT_READY_MUTATION, run };
}
/** A synchronous capability whose result has no `503` shape. */
function custom<A extends unknown[], R, N extends Awaited<R>>(notReady: N, run: Run<A, R>) {
  return { async: false as const, notReady, run };
}

type CollectionRun<A extends unknown[], R> = (
  collection: CollectionContext,
  ctx: CapabilityContext,
  ...args: A
) => R;

// The only places a Collection access refusal is chosen. Each kind opens the bound User's
// Collection context before `run` reads any argument, so services never resolve it themselves.
const REFUSED_QUERY = Object.freeze({
  ok: false as const,
  status: 403,
  error: "Active User required.",
});
const REFUSED_MUTATION = Object.freeze({
  ok: false as const,
  status: 403,
  code: "FORBIDDEN" as const,
  error: "Active User required.",
});

function withCollection<A extends unknown[], R, F>(run: CollectionRun<A, R>, refused: F) {
  return (ctx: CapabilityContext, ...args: A): R | F => {
    const opened = openCollectionContext(ctx.database, ctx.actor.userId);
    return opened.ok ? run(opened.context, ctx, ...args) : refused;
  };
}
function collectionQuery<A extends unknown[], T>(run: CollectionRun<A, CollectionQueryResult<T>>) {
  return {
    async: false as const,
    notReady: NOT_READY_QUERY,
    refused: REFUSED_QUERY,
    run: withCollection(run, REFUSED_QUERY),
  };
}
function collectionMutation<A extends unknown[], T>(
  run: CollectionRun<A, CollectionMutationResult<T>>,
) {
  return {
    async: false as const,
    notReady: NOT_READY_MUTATION,
    refused: REFUSED_MUTATION,
    run: withCollection(run, REFUSED_MUTATION),
  };
}
function collectionQueryAsync<A extends unknown[], T>(
  run: CollectionRun<A, Promise<CollectionQueryResult<T>>>,
) {
  const bound = withCollection(run, REFUSED_QUERY);
  return {
    async: true as const,
    notReady: NOT_READY_QUERY,
    refused: REFUSED_QUERY,
    run: async (ctx: CapabilityContext, ...args: A) => bound(ctx, ...args),
  };
}
function collectionMutationAsync<A extends unknown[], T>(
  run: CollectionRun<A, Promise<CollectionMutationResult<T>>>,
) {
  const bound = withCollection(run, REFUSED_MUTATION);
  return {
    async: true as const,
    notReady: NOT_READY_MUTATION,
    refused: REFUSED_MUTATION,
    run: async (ctx: CapabilityContext, ...args: A) => bound(ctx, ...args),
  };
}

const NOT_READY_COMMAND: DomainCommandResult = {
  ok: false,
  code: "INVARIANT_VIOLATION",
  message: NOT_READY_QUERY.error,
};

export const COLLECTION_CAPABILITIES: CapabilityTable<CollectionHandle> = {
  prepareAnkiExport: collectionQuery((collection, _ctx, options) =>
    prepareCollectionAnkiExport(collection, options),
  ),
  stageAnkiImport: collectionQueryAsync((collection, _ctx, input) =>
    stageCollectionAnkiImport(collection, input),
  ),
  confirmAnkiImport: collectionQuery((collection, _ctx, sessionId, confirmReplacement) =>
    confirmCollectionAnkiImport(collection, sessionId, collection.now, confirmReplacement),
  ),
  cancelAnkiImport: collectionQuery((collection, _ctx, sessionId) =>
    cancelCollectionAnkiImport(collection, sessionId),
  ),
  // Reads without seeding: a missing Collection answers null.
  getUserCollection: custom(null, (ctx) => getCollectionByUserId(ctx.database, ctx.actor.userId)),
  getCollectionSnapshot: collectionQuery((collection, ctx) =>
    getUserCollectionSnapshot(collection, ctx.config.origin, ctx.config.limits.maxUploadBytes),
  ),
  reseedCollection: collectionQuery((collection, ctx, input) =>
    reseedUserCollection(collection, ctx.config.origin, input, ctx.config.limits.maxUploadBytes),
  ),
  getCollectionChanges: collectionQuery((collection, _ctx, cursor, version) =>
    getUserCollectionChanges(collection, cursor, version),
  ),
  applyOfflineChange: collectionMutation((collection, _ctx, input) =>
    applyUserOfflineChange(collection, input),
  ),
  getCollectionOverview: collectionQuery((collection, _ctx, now) =>
    getUserCollectionOverview(collection, now),
  ),
  getCollectionStats: collectionQuery((collection, _ctx, request) =>
    getUserCollectionStats(collection, request),
  ),
  createDeck: collectionMutation((collection, _ctx, input) =>
    createCollectionDeck(collection, input),
  ),
  patchDeck: collectionMutation((collection, _ctx, input) => {
    const outcome = patchCollectionDeck(collection, input);
    return outcome.ok
      ? { ok: true, status: 200, data: { deckId: input.deckId }, receipt: outcome.receipt }
      : mapCommandFailure(outcome.failure);
  }),
  renameDeck: collectionMutation((collection, _ctx, input) =>
    renameCollectionDeck(collection, input),
  ),
  moveDeck: collectionMutation((collection, _ctx, input) => moveCollectionDeck(collection, input)),
  updateDeckSettings: collectionMutation((collection, _ctx, input) =>
    updateCollectionDeckSettings(collection, input),
  ),
  applyPresetToSubdecks: collectionMutation((collection, _ctx, input) =>
    applyPresetToCollectionSubdecks(collection, input),
  ),
  unburyDeck: collectionMutation((collection, _ctx, input) =>
    unburyCollectionDeck(collection, input),
  ),
  previewFilteredDeck: collectionQuery((collection, _ctx, input) =>
    previewCollectionFilteredDeck(collection, input),
  ),
  createFilteredDeck: collectionMutation((collection, _ctx, input) =>
    createCollectionFilteredDeck(collection, input),
  ),
  updateFilteredDeck: collectionMutation((collection, _ctx, input) =>
    updateCollectionFilteredDeck(collection, input),
  ),
  rebuildFilteredDeck: collectionMutation((collection, _ctx, input) =>
    rebuildCollectionFilteredDeck(collection, input),
  ),
  emptyFilteredDeck: collectionMutation((collection, _ctx, input) =>
    emptyCollectionFilteredDeck(collection, input),
  ),
  deleteFilteredDeck: collectionMutation((collection, _ctx, input) =>
    deleteCollectionFilteredDeck(collection, input),
  ),
  createDeckPreset: collectionMutation((collection, _ctx, input) =>
    createCollectionDeckPreset(collection, input),
  ),
  updateDeckPreset: collectionMutation((collection, _ctx, input) =>
    updateCollectionDeckPreset(collection, input),
  ),
  deleteDeckPreset: collectionMutation((collection, _ctx, input) =>
    deleteCollectionDeckPreset(collection, input),
  ),
  previewDeckPresetReschedule: collectionQuery((collection, _ctx, input) =>
    previewCollectionDeckPresetReschedule(collection, input),
  ),
  rescheduleDeckPresetCards: collectionMutation((collection, _ctx, input) =>
    rescheduleCollectionDeckPresetCards(collection, input),
  ),
  trashDeck: collectionMutation((collection, _ctx, input) =>
    trashCollectionDeck(collection, input),
  ),
  restoreDeck: collectionMutation((collection, _ctx, input) =>
    restoreCollectionDeck(collection, input),
  ),
  getNoteDetail: collectionQuery((collection, _ctx, noteId) =>
    getUserNoteDetail(collection, noteId),
  ),
  updateNote: collectionMutation((collection, _ctx, input) =>
    updateCollectionNote(collection, input),
  ),
  trashNote: collectionMutation((collection, _ctx, input) =>
    trashCollectionNote(collection, input),
  ),
  restoreNote: collectionMutation((collection, _ctx, input) =>
    restoreCollectionNote(collection, input),
  ),
  trashCard: collectionMutation((collection, _ctx, input) =>
    trashCollectionCard(collection, input),
  ),
  restoreCard: collectionMutation((collection, _ctx, input) =>
    restoreCollectionCard(collection, input),
  ),
  getNoteTypesOverview: collectionQuery((collection, ctx, now) =>
    getUserNoteTypesOverview(collection, mediaSigning(ctx.config, ctx.actor), now),
  ),
  createNoteType: collectionMutation((collection, _ctx, input) =>
    createCollectionNoteType(collection, input),
  ),
  updateNoteType: collectionMutation((collection, _ctx, input) =>
    updateCollectionNoteType(collection, input),
  ),
  deleteNoteType: collectionMutation((collection, _ctx, input) =>
    deleteCollectionNoteType(collection, input),
  ),
  getCollectionTrash: collectionQuery((collection, _ctx, now) =>
    getUserCollectionTrash(collection, now),
  ),
  queryCollectionBrowser: collectionQuery((collection, _ctx, input) =>
    queryUserCollectionBrowser(collection, input),
  ),
  executeBrowserBulkAction: collectionMutation((collection, _ctx, input) =>
    executeUserBrowserBulkAction(collection, input),
  ),
  previewBrowserChangeNoteType: collectionQuery((collection, _ctx, input) =>
    previewUserBrowserChangeNoteType(collection, input),
  ),
  previewBrowserFindReplace: collectionQuery((collection, _ctx, input) =>
    previewUserBrowserFindReplace(collection, input),
  ),
  restoreTrashItems: collectionMutation((collection, _ctx, input) =>
    restoreCollectionTrashItems(collection, input),
  ),
  purgeTrashItems: collectionMutation((collection, _ctx, input) =>
    purgeCollectionTrashItems(collection, input),
  ),
  emptyTrash: collectionMutation((collection, _ctx, input) =>
    emptyCollectionTrash(collection, input),
  ),
  updateCollectionPreferences: collectionMutation((collection, _ctx, input) =>
    updateCollectionPreferences(collection, input),
  ),
  checkNoteDuplicate: collectionQuery((collection, _ctx, input) =>
    checkCollectionNoteDuplicate(collection, input),
  ),
  createStandardNote: collectionMutationAsync((collection, _ctx, input) =>
    createCollectionNote(collection, input),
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
  getStudySession: collectionQueryAsync((collection, ctx, options) =>
    getStudySession(collection, options, mediaSigning(ctx.config, ctx.actor)),
  ),
  revealStudyCard: collectionQueryAsync((collection, ctx, input) =>
    revealStudyCard(collection, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  rateStudyCard: collectionMutationAsync((collection, ctx, input) =>
    rateStudyCard(collection, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  applyStudyCardAction: collectionMutationAsync((collection, ctx, input) =>
    applyStudyCardAction(collection, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  undoStudyAction: collectionMutationAsync((collection, ctx, input) =>
    undoStudyAction(collection, input, mediaSigning(ctx.config, ctx.actor)),
  ),
  getStudyCardInfo: collectionQuery((collection, _ctx, cardId, now) =>
    getStudyCardInfo(collection, cardId, now),
  ),
  uploadMediaAsset: collectionMutationAsync((collection, ctx, input) =>
    uploadCollectionMediaAsset(
      collection,
      ctx.config.limits,
      mediaSigning(ctx.config, ctx.actor),
      input,
    ),
  ),
  uploadOfflineMediaAsset: collectionMutationAsync((collection, ctx, change, bytes) =>
    uploadOfflineMediaAsset(
      collection,
      ctx.config.limits,
      mediaSigning(ctx.config, ctx.actor),
      change,
      bytes,
    ),
  ),
  signMediaAssets: collectionQuery((collection, ctx, input) =>
    signCollectionMediaAssets(
      collection,
      mediaSigning(ctx.config, ctx.actor),
      input.mediaAssetIds,
      input.now,
    ),
  ),
  deleteMediaAsset: collectionMutation((collection, _ctx, input) =>
    deleteCollectionMediaAsset(collection, input),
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
