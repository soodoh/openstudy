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
  readonly emailVerificationEnabled: boolean;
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
      /** Absolute invitation link on the configured canonical origin, never the request's host. */
      readonly inviteUrl: string;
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
  readonly timezoneAutomatic?: boolean;
  readonly headers: Headers;
}

export type RequestEmailVerificationResult =
  | {
      readonly ok: true;
      readonly email: string;
      readonly expiresAt: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      readonly retryAfterSeconds?: number;
    };

export type EmailVerificationInvalidReason = "invalid" | "expired" | "disabled" | "unavailable";

export type VerifyEmailResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly reason: EmailVerificationInvalidReason;
      readonly error: string;
    };
