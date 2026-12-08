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
import { NOT_READY_MUTATION, NOT_READY_QUERY, notReadyResponse } from "./not-ready";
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

/**
 * Every method acts on the bound User's Collection. No method names a User or a Media viewer:
 * the User comes from the admitted session (see `InstanceRuntimeHandle.admit`).
 */
export interface CollectionHandle {
  prepareAnkiExport(options: AnkiExportOptions): AnkiExportResult;
  stageAnkiImport(input: AnkiImportInput): Promise<AnkiImportPreflightResult>;
  confirmAnkiImport(sessionId: string, confirmReplacement: boolean): AnkiImportReportResult;
  cancelAnkiImport(sessionId: string): CollectionQueryResult<null>;
  getUserCollection(): Collection | null;
  getCollectionSnapshot(): CollectionQueryResult<CollectionSnapshot>;
  reseedCollection(input: unknown): CollectionQueryResult<CollectionReseed>;
  getCollectionChanges(
    cursor: CollectionCursor,
    version: number,
  ): CollectionQueryResult<CollectionPull>;
  applyOfflineChange(input: unknown): CollectionMutationResult<null>;
  getCollectionOverview(now?: number): CollectionQueryResult<CollectionOverviewData>;
  getCollectionStats(request: CollectionStatsRequest): CollectionQueryResult<CollectionStatsData>;
  createDeck(input: CreateDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
  renameDeck(input: RenameDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
  moveDeck(input: MoveDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
  updateDeckSettings(
    input: UpdateDeckSettingsRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  applyPresetToSubdecks(
    input: ApplyPresetToSubdecksRequest,
  ): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }>;
  unburyDeck(
    input: UnburyDeckRequest,
  ): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }>;
  previewFilteredDeck(
    input: PreviewFilteredDeckRequest,
  ): CollectionQueryResult<FilteredDeckMatchPreviewData>;
  createFilteredDeck(
    input: CreateFilteredDeckRequest,
  ): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }>;
  updateFilteredDeck(
    input: UpdateFilteredDeckRequest,
  ): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }>;
  rebuildFilteredDeck(
    input: RebuildFilteredDeckRequest,
  ): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }>;
  emptyFilteredDeck(
    input: EmptyFilteredDeckRequest,
  ): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }>;
  deleteFilteredDeck(
    input: DeleteFilteredDeckRequest,
  ): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }>;
  createDeckPreset(
    input: CreateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  updateDeckPreset(
    input: UpdateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  deleteDeckPreset(
    input: DeleteDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  previewDeckPresetReschedule(
    input: PreviewDeckPresetRescheduleRequest,
  ): CollectionQueryResult<DeckPresetReschedulePreviewData>;
  rescheduleDeckPresetCards(
    input: RescheduleDeckPresetCardsRequest,
  ): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }>;
  trashDeck(input: TrashDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
  restoreDeck(input: RestoreDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
  getNoteDetail(noteId: string): CollectionQueryResult<NoteDetailData>;
  updateNote(input: UpdateNoteRequest): CollectionMutationResult<{ readonly noteId: string }>;
  trashNote(input: TrashNoteRequest): CollectionMutationResult<{ readonly noteId: string }>;
  restoreNote(input: RestoreNoteRequest): CollectionMutationResult<{ readonly noteId: string }>;
  trashCard(input: TrashCardRequest): CollectionMutationResult<{ readonly cardId: string }>;
  restoreCard(input: RestoreCardRequest): CollectionMutationResult<{ readonly cardId: string }>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  getNoteTypesOverview(now?: number): CollectionQueryResult<NoteTypesOverviewData>;
  createNoteType(
    input: CreateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  updateNoteType(
    input: UpdateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  deleteNoteType(
    input: DeleteNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  getCollectionTrash(now?: number): CollectionQueryResult<TrashOverviewData>;
  queryCollectionBrowser(
    input?: QueryCollectionBrowserRequest,
  ): CollectionQueryResult<CollectionBrowserData>;
  executeBrowserBulkAction(
    input: BrowserBulkActionRequest,
  ): CollectionMutationResult<BrowserBulkActionData>;
  previewBrowserChangeNoteType(
    input: PreviewBrowserChangeNoteTypeRequest,
  ): CollectionQueryResult<BrowserChangeNoteTypePreviewData>;
  previewBrowserFindReplace(
    input: PreviewBrowserFindReplaceRequest,
  ): CollectionQueryResult<BrowserFindReplacePreviewData>;
  restoreTrashItems(
    input: RestoreTrashItemsRequest,
  ): CollectionMutationResult<{ readonly restoredIds: readonly string[] }>;
  purgeTrashItems(
    input: PurgeTrashItemsRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  emptyTrash(
    input?: EmptyTrashRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  updateCollectionPreferences(
    input: UpdateCollectionPreferencesRequest,
  ): CollectionMutationResult<{ readonly collection: Collection }>;
  checkNoteDuplicate(
    input: CheckNoteDuplicateRequest,
  ): CollectionQueryResult<NoteDuplicateCheckResult>;
  createStandardNote(
    input: CreateStandardNoteRequest,
  ): Promise<CollectionMutationResult<CreateStandardNoteData>>;
  executeCollectionCommand(envelope: DomainCommandEnvelope): DomainCommandResult;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  getStudySession(
    options?: GetStudySessionOptions,
  ): Promise<CollectionQueryResult<StudySessionData>>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  revealStudyCard(
    input: RevealStudyCardRequest,
  ): Promise<CollectionQueryResult<RevealStudyCardData>>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  rateStudyCard(input: RateStudyCardRequest): Promise<CollectionMutationResult<RateStudyCardData>>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  applyStudyCardAction(
    input: StudyCardActionRequest,
  ): Promise<CollectionMutationResult<StudyCardActionData>>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  undoStudyAction(
    input: UndoStudyActionRequest,
  ): Promise<CollectionMutationResult<UndoStudyActionData>>;
  getStudyCardInfo(cardId: string, now?: number): CollectionQueryResult<StudyCardInfoData>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  uploadMediaAsset(
    input: UploadMediaAssetRequest,
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  /** Uploads the bytes of a Media Asset attached offline under its saved Pending Change. */
  uploadOfflineMediaAsset(
    change: unknown,
    bytes: UploadMediaAssetRequest["bytes"],
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  /** Signs any Media Asset capabilities it returns for the admitted browser session. */
  signMediaAssets(input: SignMediaAssetsRequest): CollectionQueryResult<SignedMediaUrlsData>;
  deleteMediaAsset(
    input: DeleteMediaAssetRequest,
  ): CollectionMutationResult<{ readonly mediaAssetId: string }>;
}

/** The bound User's own account: Personal Access Tokens and this browser's offline grant. */
export interface AccountHandle {
  createPersonalAccessToken(input: CreatePersonalAccessTokenInput): CreatePersonalAccessTokenResult;
  listPersonalAccessTokens(): ListPersonalAccessTokensResult;
  revokePersonalAccessToken(tokenId: string): RevokePersonalAccessTokenResult;
  /** Refreshes or locks this browser's offline grant, or issues one for the bound User. */
  getOfflineGrantCookieUpdate(headers: Headers): string | null;
}

/**
 * Instance administration acting as the bound User. The services check that the User is an
 * active admin; a gate's role check only answers early.
 */
export interface AdminHandle {
  createInvitation(input: CreateInvitationInput): Promise<CreateInvitationResult>;
  listInvitations(): Promise<AdminListInvitationsResult>;
  revokeInvitation(invitationId: string): Promise<AdminRevokeInvitationResult>;
  listUsers(): Promise<AdminListUsersResult>;
  setUserRole(targetUserId: string, role: RuntimeUserRole): Promise<AdminMutateUserResult>;
  setUserDisabled(targetUserId: string, disabled: boolean): Promise<AdminMutateUserResult>;
}

/** Capabilities bound to one User. Each call passes the runtime's readiness and restore-hold gate. */
export interface SessionUserHandle {
  readonly collection: CollectionHandle;
  readonly account: AccountHandle;
  readonly admin: AdminHandle;
}

/** The outcome of admitting a request: why it was refused, or handles bound to its session User. */
export type Admission =
  | { readonly status: "not_ready" }
  | { readonly status: "cross_origin" }
  | { readonly status: "unauthenticated" }
  | ({ readonly status: "admitted"; readonly session: ActiveSessionInfo } & SessionUserHandle);

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
  /**
   * Admits one request: readiness (with restore-hold detection), then the origin check when
   * `verifyOrigin` is set, then the session from the request's cookies, in that order. Admitted,
   * it returns handles bound to the session User; no other route-reachable binder exists.
   */
  admit(headers: Headers, options?: { readonly verifyOrigin?: boolean }): Promise<Admission>;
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

const UNREADY_RUNTIME: InstanceRuntimeHandle = {
  checkReadiness: () => ({ ready: false }),
  admit: async () => ({ status: "not_ready" }),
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
