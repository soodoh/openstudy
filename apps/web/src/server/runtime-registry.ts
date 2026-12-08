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
import { notReadyResponse } from "./not-ready";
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
  MoveDeckRequest,
  NoteDetailData,
  NoteDuplicateCheckResult,
  NoteTypesOverviewData,
  PatchDeckRequest,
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
  /** Renames, moves, then updates settings, all or nothing; answers the last step's receipt. */
  patchDeck(input: PatchDeckRequest): CollectionMutationResult<{ readonly deckId: string }>;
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

/**
 * The Instance-wide runtime: no member takes a User. User-scoped work is reached only through
 * `admit`, which binds `SessionUserHandle` to the session User of the request.
 */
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
  /** Refreshes or locks the request's own offline grant; never issues one (that needs `AccountHandle`). */
  getOfflineGrantCookieUpdate(headers: Headers): string | null;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  allowsOfflineNoteEdits(): boolean;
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
  allowsOfflineNoteEdits: () => false,
  serveSignedMediaRequest: async () => notReadyResponse(),
};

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
