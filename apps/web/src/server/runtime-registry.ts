import type {
  Collection,
  Deck,
  DeckPreset,
  DomainCommandEnvelope,
  DomainCommandErrorCode,
  DomainCommandReceipt,
  DomainCommandResult,
  NoteType,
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

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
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
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: InstanceRuntimeHandle;
};

const UNREADY_RUNTIME: InstanceRuntimeHandle = {
  checkReadiness: () => ({ ready: false }),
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
