import type { ApiScope } from "@openstudy/domain";

export type PersonalAccessTokenStatus = "active" | "expired" | "revoked";

/** A PAT as its owner sees it. Never carries the secret or its verifier. */
export interface PersonalAccessTokenSummary {
  readonly id: string;
  readonly label: string;
  readonly scopes: readonly ApiScope[];
  readonly status: PersonalAccessTokenStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface CreatePersonalAccessTokenInput {
  readonly label: unknown;
  readonly scopes: unknown;
  readonly expiresInDays?: unknown;
}

type PersonalAccessTokenFailure = {
  readonly ok: false;
  readonly status: number;
  readonly error: string;
};

export type CreatePersonalAccessTokenResult =
  | {
      readonly ok: true;
      readonly token: PersonalAccessTokenSummary;
      /** Shown to the User once; only its verifier is stored. */
      readonly secret: string;
    }
  | PersonalAccessTokenFailure;

export type ListPersonalAccessTokensResult =
  | { readonly ok: true; readonly tokens: readonly PersonalAccessTokenSummary[] }
  | PersonalAccessTokenFailure;

export type RevokePersonalAccessTokenResult =
  | { readonly ok: true; readonly token: PersonalAccessTokenSummary }
  | PersonalAccessTokenFailure;
