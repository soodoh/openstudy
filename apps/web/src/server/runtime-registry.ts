import type { AnkiExportOptions } from "@openstudy/anki-interop/export-report";
import type {
  Collection,
  CollectionCursor,
  CollectionPull,
  CollectionReseed,
  CollectionSnapshot,
  DomainCommandEnvelope,
  DomainCommandResult,
} from "@openstudy/domain";
import { publicApiNotReadyResponse } from "./public-api/problem";
import type { AnkiExportResult } from "./runtime-types/anki-export";
import type {
  AnkiImportInput,
  AnkiImportPreflightResult,
  AnkiImportReportResult,
} from "./runtime-types/anki-import";
import type {
  ActiveSessionInfo,
  AdminListInvitationsResult,
  AdminListUsersResult,
  AdminMutateUserResult,
  AdminRevokeInvitationResult,
  AuthPublicMetadata,
  CreateInvitationInput,
  CreateInvitationResult,
  InvitationPreview,
  ReadinessProbeTarget,
  RedeemInvitationInput,
  RuntimeUserRole,
} from "./runtime-types/auth-admin";
import type {
  BrowserBulkActionData,
  BrowserBulkActionRequest,
  BrowserChangeNoteTypePreviewData,
  BrowserFindReplacePreviewData,
  CollectionBrowserData,
  PreviewBrowserChangeNoteTypeRequest,
  PreviewBrowserFindReplaceRequest,
  QueryCollectionBrowserRequest,
} from "./runtime-types/browser";
import type {
  ApplyPresetToSubdecksRequest,
  CheckNoteDuplicateRequest,
  CollectionMutationResult,
  CollectionOverviewData,
  CollectionQueryResult,
  CreateDeckPresetRequest,
  CreateDeckRequest,
  CreateFilteredDeckRequest,
  CreateNoteTypeRequest,
  CreateStandardNoteData,
  CreateStandardNoteRequest,
  DeckPresetReschedulePreviewData,
  DeleteDeckPresetRequest,
  DeleteFilteredDeckRequest,
  DeleteMediaAssetRequest,
  DeleteNoteTypeRequest,
  EmptyFilteredDeckRequest,
  EmptyTrashRequest,
  FilteredDeckMatchPreviewData,
  MediaViewer,
  MoveDeckRequest,
  NoteDetailData,
  NoteDuplicateCheckResult,
  NoteTypesOverviewData,
  PreviewDeckPresetRescheduleRequest,
  PreviewFilteredDeckRequest,
  PurgeTrashItemsRequest,
  RebuildFilteredDeckRequest,
  RenameDeckRequest,
  RescheduleDeckPresetCardsRequest,
  RestoreCardRequest,
  RestoreDeckRequest,
  RestoreNoteRequest,
  RestoreTrashItemsRequest,
  SignedMediaUrlsData,
  SignMediaAssetsRequest,
  TrashCardRequest,
  TrashDeckRequest,
  TrashNoteRequest,
  TrashOverviewData,
  UnburyDeckRequest,
  UpdateCollectionPreferencesRequest,
  UpdateDeckPresetRequest,
  UpdateDeckSettingsRequest,
  UpdateFilteredDeckRequest,
  UpdateNoteRequest,
  UpdateNoteTypeRequest,
  UploadMediaAssetData,
  UploadMediaAssetRequest,
} from "./runtime-types/collection";
import type {
  CreatePersonalAccessTokenInput,
  CreatePersonalAccessTokenResult,
  ListPersonalAccessTokensResult,
  RevokePersonalAccessTokenResult,
} from "./runtime-types/personal-access-tokens";
import type { CollectionStatsData, CollectionStatsRequest } from "./runtime-types/stats";
import type {
  GetStudySessionOptions,
  RateStudyCardData,
  RateStudyCardRequest,
  RevealStudyCardData,
  RevealStudyCardRequest,
  StudyCardActionData,
  StudyCardActionRequest,
  StudyCardInfoData,
  StudySessionData,
  UndoStudyActionData,
  UndoStudyActionRequest,
} from "./runtime-types/study";

export type * from "./runtime-types/anki-export";
export type * from "./runtime-types/anki-import";
export type * from "./runtime-types/auth-admin";
export type * from "./runtime-types/browser";
export type * from "./runtime-types/collection";
export type * from "./runtime-types/personal-access-tokens";
export type * from "./runtime-types/stats";
export type * from "./runtime-types/study";

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
  /** False while starting, after a failed start, or once a restore hold reached the Instance. */
  isAdmittingTraffic(): boolean;
  getAuthMetadata(): AuthPublicMetadata;
  isTrustedRequestOrigin(headers: Headers): boolean;
  handleAuthRequest(request: Request): Promise<Response>;
  /** Runs the PAT-authenticated `/api/v1` pipeline; always answers with JSON or problem+json. */
  handlePublicApiRequest(request: Request): Promise<Response>;
  getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null>;
  getOfflineGrantCookieUpdate(headers: Headers, activeUserId?: string): string | null;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  createInvitation(
    adminUserId: string,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
  listInvitations(adminUserId: string): Promise<AdminListInvitationsResult>;
  revokeInvitation(adminUserId: string, invitationId: string): Promise<AdminRevokeInvitationResult>;
  listUsers(adminUserId: string): Promise<AdminListUsersResult>;
  createPersonalAccessToken(
    userId: string,
    input: CreatePersonalAccessTokenInput,
  ): CreatePersonalAccessTokenResult;
  listPersonalAccessTokens(userId: string): ListPersonalAccessTokensResult;
  revokePersonalAccessToken(userId: string, tokenId: string): RevokePersonalAccessTokenResult;
  setUserRole(
    adminUserId: string,
    targetUserId: string,
    role: RuntimeUserRole,
  ): Promise<AdminMutateUserResult>;
  setUserDisabled(
    adminUserId: string,
    targetUserId: string,
    disabled: boolean,
  ): Promise<AdminMutateUserResult>;
  prepareAnkiExport(userId: string, options: AnkiExportOptions): AnkiExportResult;
  stageAnkiImport(userId: string, input: AnkiImportInput): Promise<AnkiImportPreflightResult>;
  confirmAnkiImport(
    userId: string,
    sessionId: string,
    confirmReplacement: boolean,
  ): AnkiImportReportResult;
  cancelAnkiImport(userId: string, sessionId: string): CollectionQueryResult<null>;
  getUserCollection(userId: string): Collection | null;
  getCollectionSnapshot(userId: string): CollectionQueryResult<CollectionSnapshot>;
  reseedCollection(userId: string, input: unknown): CollectionQueryResult<CollectionReseed>;
  getCollectionChanges(
    userId: string,
    cursor: CollectionCursor,
    version: number,
  ): CollectionQueryResult<CollectionPull>;
  allowsOfflineNoteEdits(): boolean;
  applyOfflineChange(userId: string, input: unknown): CollectionMutationResult<null>;
  getCollectionOverview(
    userId: string,
    now?: number,
  ): CollectionQueryResult<CollectionOverviewData>;
  getCollectionStats(
    userId: string,
    request: CollectionStatsRequest,
  ): CollectionQueryResult<CollectionStatsData>;
  createDeck(
    userId: string,
    input: CreateDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  renameDeck(
    userId: string,
    input: RenameDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  moveDeck(
    userId: string,
    input: MoveDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  updateDeckSettings(
    userId: string,
    input: UpdateDeckSettingsRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  applyPresetToSubdecks(
    userId: string,
    input: ApplyPresetToSubdecksRequest,
  ): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }>;
  unburyDeck(
    userId: string,
    input: UnburyDeckRequest,
  ): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }>;
  previewFilteredDeck(
    userId: string,
    input: PreviewFilteredDeckRequest,
  ): CollectionQueryResult<FilteredDeckMatchPreviewData>;
  createFilteredDeck(
    userId: string,
    input: CreateFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  updateFilteredDeck(
    userId: string,
    input: UpdateFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  rebuildFilteredDeck(
    userId: string,
    input: RebuildFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  emptyFilteredDeck(
    userId: string,
    input: EmptyFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly returnedCount: number;
  }>;
  deleteFilteredDeck(
    userId: string,
    input: DeleteFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly returnedCount: number;
  }>;
  createDeckPreset(
    userId: string,
    input: CreateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  updateDeckPreset(
    userId: string,
    input: UpdateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  deleteDeckPreset(
    userId: string,
    input: DeleteDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  previewDeckPresetReschedule(
    userId: string,
    input: PreviewDeckPresetRescheduleRequest,
  ): CollectionQueryResult<DeckPresetReschedulePreviewData>;
  rescheduleDeckPresetCards(
    userId: string,
    input: RescheduleDeckPresetCardsRequest,
  ): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }>;
  trashDeck(
    userId: string,
    input: TrashDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  restoreDeck(
    userId: string,
    input: RestoreDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  getNoteDetail(userId: string, noteId: string): CollectionQueryResult<NoteDetailData>;
  updateNote(
    userId: string,
    input: UpdateNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  trashNote(
    userId: string,
    input: TrashNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  restoreNote(
    userId: string,
    input: RestoreNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  trashCard(
    userId: string,
    input: TrashCardRequest,
  ): CollectionMutationResult<{ readonly cardId: string }>;
  restoreCard(
    userId: string,
    input: RestoreCardRequest,
  ): CollectionMutationResult<{ readonly cardId: string }>;
  getNoteTypesOverview(
    viewer: MediaViewer,
    now?: number,
  ): CollectionQueryResult<NoteTypesOverviewData>;
  createNoteType(
    userId: string,
    input: CreateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  updateNoteType(
    userId: string,
    input: UpdateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  deleteNoteType(
    userId: string,
    input: DeleteNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  getCollectionTrash(userId: string, now?: number): CollectionQueryResult<TrashOverviewData>;
  queryCollectionBrowser(
    userId: string,
    input?: QueryCollectionBrowserRequest,
  ): CollectionQueryResult<CollectionBrowserData>;
  executeBrowserBulkAction(
    userId: string,
    input: BrowserBulkActionRequest,
  ): CollectionMutationResult<BrowserBulkActionData>;
  previewBrowserChangeNoteType(
    userId: string,
    input: PreviewBrowserChangeNoteTypeRequest,
  ): CollectionQueryResult<BrowserChangeNoteTypePreviewData>;
  previewBrowserFindReplace(
    userId: string,
    input: PreviewBrowserFindReplaceRequest,
  ): CollectionQueryResult<BrowserFindReplacePreviewData>;
  restoreTrashItems(
    userId: string,
    input: RestoreTrashItemsRequest,
  ): CollectionMutationResult<{ readonly restoredIds: readonly string[] }>;
  purgeTrashItems(
    userId: string,
    input: PurgeTrashItemsRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  emptyTrash(
    userId: string,
    input?: EmptyTrashRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  updateCollectionPreferences(
    userId: string,
    input: UpdateCollectionPreferencesRequest,
  ): CollectionMutationResult<{ readonly collection: Collection }>;
  checkNoteDuplicate(
    userId: string,
    input: CheckNoteDuplicateRequest,
  ): CollectionQueryResult<NoteDuplicateCheckResult>;
  createStandardNote(
    userId: string,
    input: CreateStandardNoteRequest,
  ): Promise<CollectionMutationResult<CreateStandardNoteData>>;
  executeCollectionCommand(userId: string, envelope: DomainCommandEnvelope): DomainCommandResult;
  getStudySession(
    viewer: MediaViewer,
    options?: GetStudySessionOptions,
  ): Promise<CollectionQueryResult<StudySessionData>>;
  revealStudyCard(
    viewer: MediaViewer,
    input: RevealStudyCardRequest,
  ): Promise<CollectionQueryResult<RevealStudyCardData>>;
  rateStudyCard(
    viewer: MediaViewer,
    input: RateStudyCardRequest,
  ): Promise<CollectionMutationResult<RateStudyCardData>>;
  applyStudyCardAction(
    viewer: MediaViewer,
    input: StudyCardActionRequest,
  ): Promise<CollectionMutationResult<StudyCardActionData>>;
  undoStudyAction(
    viewer: MediaViewer,
    input: UndoStudyActionRequest,
  ): Promise<CollectionMutationResult<UndoStudyActionData>>;
  getStudyCardInfo(
    userId: string,
    cardId: string,
    now?: number,
  ): CollectionQueryResult<StudyCardInfoData>;
  uploadMediaAsset(
    viewer: MediaViewer,
    input: UploadMediaAssetRequest,
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  /** Uploads the bytes of a Media Asset attached offline under its saved Pending Change. */
  uploadOfflineMediaAsset(
    viewer: MediaViewer,
    change: unknown,
    bytes: UploadMediaAssetRequest["bytes"],
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  signMediaAssets(
    viewer: MediaViewer,
    input: SignMediaAssetsRequest,
  ): CollectionQueryResult<SignedMediaUrlsData>;
  deleteMediaAsset(
    userId: string,
    input: DeleteMediaAssetRequest,
  ): CollectionMutationResult<{ readonly mediaAssetId: string }>;
  serveSignedMediaRequest(mediaAssetId: string, request: Request): Promise<Response>;
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: InstanceRuntimeHandle;
};

const NOT_READY_QUERY = {
  ok: false,
  status: 503,
  error: "Instance not ready",
} as const;

const NOT_READY_MUTATION = {
  ok: false,
  status: 503,
  code: "INVARIANT_VIOLATION",
  error: "Instance not ready",
} as const;

function notReadyResponse(): Response {
  return new Response(JSON.stringify({ error: "Instance not ready" }), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

const UNREADY_RUNTIME: InstanceRuntimeHandle = {
  checkReadiness: () => ({ ready: false }),
  getAuthMetadata: () => ({ mode: "local", passwordResetEnabled: false }),
  isTrustedRequestOrigin: () => false,
  isAdmittingTraffic: () => false,
  handleAuthRequest: async () => notReadyResponse(),
  handlePublicApiRequest: async () => publicApiNotReadyResponse(),
  getActiveSession: async () => null,
  getOfflineGrantCookieUpdate: () => null,
  previewInvitation: () => ({ valid: false, reason: "unsupported_mode" }),
  redeemInvitation: async () => notReadyResponse(),
  createInvitation: async () => NOT_READY_QUERY,
  listInvitations: async () => NOT_READY_QUERY,
  revokeInvitation: async () => NOT_READY_QUERY,
  listUsers: async () => NOT_READY_QUERY,
  createPersonalAccessToken: () => NOT_READY_QUERY,
  listPersonalAccessTokens: () => NOT_READY_QUERY,
  revokePersonalAccessToken: () => NOT_READY_QUERY,
  setUserRole: async () => NOT_READY_QUERY,
  setUserDisabled: async () => NOT_READY_QUERY,
  prepareAnkiExport: () => NOT_READY_QUERY,
  stageAnkiImport: async () => NOT_READY_QUERY,
  confirmAnkiImport: () => NOT_READY_QUERY,
  cancelAnkiImport: () => NOT_READY_QUERY,
  getUserCollection: () => null,
  getCollectionSnapshot: () => NOT_READY_QUERY,
  reseedCollection: () => NOT_READY_QUERY,
  getCollectionChanges: () => NOT_READY_QUERY,
  allowsOfflineNoteEdits: () => false,
  applyOfflineChange: () => ({ ...NOT_READY_QUERY, code: "INVARIANT_VIOLATION" }),
  getCollectionOverview: () => NOT_READY_QUERY,
  getCollectionStats: () => NOT_READY_QUERY,
  createDeck: () => NOT_READY_MUTATION,
  renameDeck: () => NOT_READY_MUTATION,
  moveDeck: () => NOT_READY_MUTATION,
  updateDeckSettings: () => NOT_READY_MUTATION,
  applyPresetToSubdecks: () => NOT_READY_MUTATION,
  unburyDeck: () => NOT_READY_MUTATION,
  previewFilteredDeck: () => NOT_READY_QUERY,
  createFilteredDeck: () => NOT_READY_MUTATION,
  updateFilteredDeck: () => NOT_READY_MUTATION,
  rebuildFilteredDeck: () => NOT_READY_MUTATION,
  emptyFilteredDeck: () => NOT_READY_MUTATION,
  deleteFilteredDeck: () => NOT_READY_MUTATION,
  createDeckPreset: () => NOT_READY_MUTATION,
  updateDeckPreset: () => NOT_READY_MUTATION,
  deleteDeckPreset: () => NOT_READY_MUTATION,
  previewDeckPresetReschedule: () => NOT_READY_QUERY,
  rescheduleDeckPresetCards: () => NOT_READY_MUTATION,
  trashDeck: () => NOT_READY_MUTATION,
  restoreDeck: () => NOT_READY_MUTATION,
  getNoteDetail: () => NOT_READY_QUERY,
  updateNote: () => NOT_READY_MUTATION,
  trashNote: () => NOT_READY_MUTATION,
  restoreNote: () => NOT_READY_MUTATION,
  trashCard: () => NOT_READY_MUTATION,
  restoreCard: () => NOT_READY_MUTATION,
  getNoteTypesOverview: () => NOT_READY_QUERY,
  createNoteType: () => NOT_READY_MUTATION,
  updateNoteType: () => NOT_READY_MUTATION,
  deleteNoteType: () => NOT_READY_MUTATION,
  getCollectionTrash: () => NOT_READY_QUERY,
  queryCollectionBrowser: () => NOT_READY_QUERY,
  executeBrowserBulkAction: () => NOT_READY_MUTATION,
  previewBrowserChangeNoteType: () => NOT_READY_QUERY,
  previewBrowserFindReplace: () => NOT_READY_QUERY,
  restoreTrashItems: () => NOT_READY_MUTATION,
  purgeTrashItems: () => NOT_READY_MUTATION,
  emptyTrash: () => NOT_READY_MUTATION,
  updateCollectionPreferences: () => NOT_READY_MUTATION,
  checkNoteDuplicate: () => NOT_READY_QUERY,
  createStandardNote: async () => NOT_READY_MUTATION,
  executeCollectionCommand: () => ({
    ok: false,
    code: "INVARIANT_VIOLATION",
    message: "Instance not ready",
  }),
  getStudySession: async () => NOT_READY_QUERY,
  revealStudyCard: async () => NOT_READY_QUERY,
  rateStudyCard: async () => NOT_READY_MUTATION,
  applyStudyCardAction: async () => NOT_READY_MUTATION,
  undoStudyAction: async () => NOT_READY_MUTATION,
  getStudyCardInfo: () => NOT_READY_QUERY,
  uploadMediaAsset: async () => NOT_READY_MUTATION,
  uploadOfflineMediaAsset: async () => NOT_READY_MUTATION,
  signMediaAssets: () => NOT_READY_QUERY,
  deleteMediaAsset: () => NOT_READY_MUTATION,
  serveSignedMediaRequest: async () => notReadyResponse(),
};

/** The browser session that signed Media Asset capabilities minted for this request belong to. */
export function mediaViewerOf(session: ActiveSessionInfo): MediaViewer {
  return { userId: session.user.id, sessionId: session.session.id };
}

export function getGlobalInstanceRuntime(): InstanceRuntimeHandle {
  const holder = globalThis as GlobalWithRuntime;
  return holder[GLOBAL_RUNTIME_KEY] ?? UNREADY_RUNTIME;
}

export function registerGlobalInstanceRuntime(handle: InstanceRuntimeHandle): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY] = handle;
}

export function getGlobalReadinessTarget(): ReadinessProbeTarget {
  return getGlobalInstanceRuntime();
}
