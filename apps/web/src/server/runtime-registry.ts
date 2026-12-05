import type { AudioCue } from "@openstudy/card-runtime";
import type {
  AttemptGradingResult,
  CardQueueState,
  Collection,
  Deck,
  DeckPreset,
  DomainCommandEnvelope,
  DomainCommandErrorCode,
  DomainCommandReceipt,
  DomainCommandResult,
  LeechAction,
  MediaAsset,
  NoteType,
  ReviewKind,
  ReviewRating,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";

export interface ReadinessResult {
  readonly ready: boolean;
}

export interface ReadinessProbeTarget {
  checkReadiness(): ReadinessResult;
}

export type RuntimeAuthMode = "local" | "oidc";
export type RuntimeUserRole = "user" | "admin";

export interface AuthPublicMetadata {
  readonly mode: RuntimeAuthMode;
  readonly passwordResetEnabled: boolean;
}

export interface ActiveSessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
}

export interface ActiveSessionInfo {
  readonly user: ActiveSessionUser;
  readonly session: {
    readonly id: string;
    readonly expiresAt: string;
  };
}

export type InvitationInvalidReason =
  | "not_found"
  | "expired"
  | "used"
  | "revoked"
  | "unsupported_mode";

export type InvitationPreview =
  | {
      readonly valid: true;
      readonly email: string;
      readonly expiresAt: string;
    }
  | {
      readonly valid: false;
      readonly reason: InvitationInvalidReason;
    };

export interface CreateInvitationInput {
  readonly email: string;
  readonly expiresInHours?: number;
}

export type AdminUserStatus = "active" | "disabled";

export interface AdminUserSummary {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
  readonly status: AdminUserStatus;
  readonly disabledAt: string | null;
  readonly identityProvider: RuntimeAuthMode;
  readonly createdAt: string;
}

export type AdminListUsersResult =
  | {
      readonly ok: true;
      readonly users: readonly AdminUserSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminMutateUserResult =
  | {
      readonly ok: true;
      readonly user: AdminUserSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminInvitationStatus = "pending" | "redeemed" | "revoked" | "expired";

export interface AdminInvitationSummary {
  readonly id: string;
  readonly email: string;
  readonly status: AdminInvitationStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly redeemedAt: string | null;
  readonly revokedAt: string | null;
}

export type AdminListInvitationsResult =
  | {
      readonly ok: true;
      readonly invitations: readonly AdminInvitationSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminRevokeInvitationResult =
  | {
      readonly ok: true;
      readonly invitation: AdminInvitationSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type CreateInvitationResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly email: string;
      readonly token: string;
      readonly invitePath: string;
      readonly expiresAt: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export interface RedeemInvitationInput {
  readonly token: string;
  readonly name: string;
  readonly password: string;
  readonly timezone?: string;
  readonly headers: Headers;
}

export interface DeckRollupCountsSummary {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalCards: number;
}

export interface DeckTreeRowSummary extends Deck {
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly counts: DeckRollupCountsSummary;
}

export interface CollectionOverviewData {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly DeckTreeRowSummary[];
  readonly noteTypes: readonly NoteType[];
  readonly tags: readonly string[];
}

export interface CreateDeckRequest {
  readonly id?: string;
  readonly name: string;
  readonly parentDeckId?: string | null;
  readonly presetId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface RenameDeckRequest {
  readonly deckId: string;
  readonly name: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface MoveDeckRequest {
  readonly deckId: string;
  readonly parentDeckId: string | null;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface CheckNoteDuplicateRequest {
  readonly noteTypeId: string;
  readonly sortFieldValue: string;
}

export interface NoteDuplicateCheckResult {
  readonly isDuplicate: boolean;
  readonly normalizedSortField: string;
  readonly matchingCount: number;
  readonly matchingNoteIds: readonly string[];
}

export interface CreateStandardNoteRequest {
  readonly id?: string;
  readonly noteTypeId: string;
  readonly deckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface GeneratedCardSummary {
  readonly id: string;
  readonly generationKey: string;
  readonly templateName: string;
  readonly deckId: string;
}

export interface CreateStandardNoteData {
  readonly noteId: string;
  readonly sanitizedFields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly generatedCards: readonly GeneratedCardSummary[];
  readonly duplicateWarning: NoteDuplicateCheckResult;
}

export type CollectionQueryResult<TData> =
  | { readonly ok: true; readonly data: TData }
  | { readonly ok: false; readonly status: number; readonly error: string };

export type CollectionMutationResult<TData> =
  | {
      readonly ok: true;
      readonly status: number;
      readonly data: TData;
      readonly receipt: DomainCommandReceipt;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: DomainCommandErrorCode;
      readonly error: string;
      readonly currentRevision?: number;
    };

export type StudySessionStatus = "active" | "waiting_learning" | "caught_up";

export interface StudyQueueCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalDue: number;
}

export type MediaUploadByteSource =
  | Uint8Array
  | ReadableStream<Uint8Array>
  | AsyncIterable<Uint8Array>;

export interface UploadMediaAssetRequest {
  readonly id?: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly bytes: MediaUploadByteSource;
  readonly isStaticTemplateAsset?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface UploadMediaAssetData {
  readonly mediaAsset: MediaAsset;
  readonly uri: string;
  readonly url: string;
  readonly expiresAt: number;
}

export interface SignMediaAssetsRequest {
  readonly mediaAssetIds: readonly string[];
  readonly now?: number;
}

export interface SignedMediaUrlsData {
  readonly urls: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
  readonly allowedMediaOrigin: string;
}

export interface DeleteMediaAssetRequest {
  readonly mediaAssetId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface StudyActiveCardFront {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckId: string;
  readonly homeDeckName: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly seed: string;
  readonly frontHtml: string;
  readonly css: string;
  readonly frontAudio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly hasTypeIn: boolean;
  readonly maxAnswerSeconds: number;
}

export interface StudySessionData {
  readonly deckId: string;
  readonly deckName: string;
  readonly deckPath: string;
  readonly studyDay: StudyDay;
  readonly status: StudySessionStatus;
  readonly studyEarly: boolean;
  readonly counts: StudyQueueCounts;
  readonly totalCardsInDeck: number;
  readonly card: StudyActiveCardFront | null;
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCount: number;
  readonly allowedMediaOrigin: string | null;
}

export interface GetStudySessionOptions {
  readonly deckId?: string;
  readonly studyEarly?: boolean;
  readonly preferredCardId?: string;
  readonly now?: number;
}

export interface StudyRatingPreviewOption {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly intervalKind: "intraday" | "interday";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
}

export type StudyRatingPreviews = Readonly<Record<ReviewRating, StudyRatingPreviewOption>>;

export interface RevealStudyCardRequest {
  readonly deckId: string;
  readonly cardId: string;
  readonly seed?: string;
  readonly submittedAnswer?: string;
  readonly operationId?: string;
  readonly now?: number;
}

export interface RevealStudyCardData {
  readonly cardId: string;
  readonly backHtml: string;
  readonly backCss: string;
  readonly backAudio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly attemptId: string | null;
  readonly gradingResult: AttemptGradingResult | null;
  readonly ratingPreviews: StudyRatingPreviews;
}

export type StudyCardActionKind = "bury_card" | "bury_note" | "suspend_card" | "suspend_note";

export type StudyUndoActionPayload =
  | {
      readonly kind: "review";
      readonly reviewId: string;
    }
  | {
      readonly kind: "scheduling_restore";
      readonly actionKind: StudyCardActionKind;
      readonly snapshots: readonly {
        readonly cardId: string;
        readonly previousScheduling: SchedulingState;
      }[];
    };

export interface StudyUndoEntry {
  readonly id: string;
  readonly label: string;
  readonly cardId: string;
  readonly action: StudyUndoActionPayload;
}

export interface RateStudyCardRequest {
  readonly deckId: string;
  readonly cardId: string;
  readonly rating: ReviewRating;
  readonly durationMs: number;
  readonly attemptId?: string | null;
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface RateStudyCardData {
  readonly reviewId: string;
  readonly cardId: string;
  readonly rating: ReviewRating;
  readonly studyDay: StudyDay;
  readonly durationMs: number;
  readonly nextScheduling: SchedulingState;
  readonly buriedSiblingIds: readonly string[];
  readonly leechTriggered: boolean;
  readonly leechActionApplied: LeechAction | null;
  readonly addedLeechTag: boolean;
  readonly undoEntry: StudyUndoEntry;
  readonly nextSession: StudySessionData;
}

export interface StudyCardActionRequest {
  readonly deckId: string;
  readonly cardId: string;
  readonly action: StudyCardActionKind;
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface StudyCardActionData {
  readonly action: StudyCardActionKind;
  readonly affectedCardIds: readonly string[];
  readonly undoEntry: StudyUndoEntry;
  readonly nextSession: StudySessionData;
}

export interface UndoStudyActionRequest {
  readonly deckId: string;
  readonly entry: StudyUndoEntry;
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface UndoStudyActionData {
  readonly undoneLabel: string;
  readonly restoredCardId: string | null;
  readonly nextSession: StudySessionData;
}

export interface StudyCardInfoReviewEntry {
  readonly id: string;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: ReviewKind;
  readonly rating: ReviewRating | null;
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly undoneAt: number | null;
  readonly attemptId: string | null;
}

export interface StudyCardInfoData {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckId: string;
  readonly homeDeckName: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly tags: readonly string[];
  readonly scheduling: SchedulingState;
  readonly retrievability: number | null;
  readonly createdAt: number;
  readonly reviews: readonly StudyCardInfoReviewEntry[];
}

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
  getInstanceOrigin(): string;
  getAuthMetadata(): AuthPublicMetadata;
  isTrustedRequestOrigin(headers: Headers): boolean;
  handleAuthRequest(request: Request): Promise<Response>;
  getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null>;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  createInvitation(
    adminUserId: string,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
  listInvitations(adminUserId: string): Promise<AdminListInvitationsResult>;
  revokeInvitation(adminUserId: string, invitationId: string): Promise<AdminRevokeInvitationResult>;
  listUsers(adminUserId: string): Promise<AdminListUsersResult>;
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
  getUserCollection(userId: string): Collection | null;
  getCollectionOverview(
    userId: string,
    now?: number,
  ): CollectionQueryResult<CollectionOverviewData>;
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
    userId: string,
    options?: GetStudySessionOptions,
  ): Promise<CollectionQueryResult<StudySessionData>>;
  revealStudyCard(
    userId: string,
    input: RevealStudyCardRequest,
  ): Promise<CollectionQueryResult<RevealStudyCardData>>;
  rateStudyCard(
    userId: string,
    input: RateStudyCardRequest,
  ): Promise<CollectionMutationResult<RateStudyCardData>>;
  applyStudyCardAction(
    userId: string,
    input: StudyCardActionRequest,
  ): Promise<CollectionMutationResult<StudyCardActionData>>;
  undoStudyAction(
    userId: string,
    input: UndoStudyActionRequest,
  ): Promise<CollectionMutationResult<UndoStudyActionData>>;
  getStudyCardInfo(
    userId: string,
    cardId: string,
    now?: number,
  ): CollectionQueryResult<StudyCardInfoData>;
  uploadMediaAsset(
    userId: string,
    input: UploadMediaAssetRequest,
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  signMediaAssets(
    userId: string,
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
  getInstanceOrigin: () => "",
  getAuthMetadata: () => ({ mode: "local", passwordResetEnabled: false }),
  isTrustedRequestOrigin: () => false,
  handleAuthRequest: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  getActiveSession: async () => null,
  previewInvitation: () => ({ valid: false, reason: "unsupported_mode" }),
  redeemInvitation: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  createInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listInvitations: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  revokeInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listUsers: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserRole: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserDisabled: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  getUserCollection: () => null,
  getCollectionOverview: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  createDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  renameDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  moveDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  checkNoteDuplicate: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  createStandardNote: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  executeCollectionCommand: () => ({
    ok: false,
    code: "INVARIANT_VIOLATION",
    message: "Instance not ready",
  }),
  getStudySession: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  revealStudyCard: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  rateStudyCard: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  applyStudyCardAction: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  undoStudyAction: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  getStudyCardInfo: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  uploadMediaAsset: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  signMediaAssets: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  deleteMediaAsset: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  serveSignedMediaRequest: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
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
