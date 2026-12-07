import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import { type ApiScope, isApiScope, parseApiScopes } from "@openstudy/domain";
import type {
  CreatePersonalAccessTokenInput,
  CreatePersonalAccessTokenResult,
  ListPersonalAccessTokensResult,
  PersonalAccessTokenStatus,
  PersonalAccessTokenSummary,
  RevokePersonalAccessTokenResult,
} from "./runtime-types/personal-access-tokens";

/** Recognizable prefix so secret scanners and the Bearer pipeline can spot OpenStudy PATs. */
export const PERSONAL_ACCESS_TOKEN_PREFIX = "osp_";
export const DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRY_DAYS = 90;
export const MAX_PERSONAL_ACCESS_TOKEN_EXPIRY_DAYS = 365;
export const MAX_PERSONAL_ACCESS_TOKEN_LABEL_LENGTH = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Verifier stored in place of the secret. The secret carries 256 random bits,
 * so a fast unsalted hash is not brute-forceable and allows indexed lookup.
 */
export function hashPersonalAccessTokenSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

interface PersonalAccessTokenRow {
  readonly id: string;
  readonly label: string;
  readonly scopes: string;
  readonly created_at: number;
  readonly expires_at: number;
  readonly last_used_at: number | null;
  readonly revoked_at: number | null;
}

const SUMMARY_COLUMNS = "id, label, scopes, created_at, expires_at, last_used_at, revoked_at";

function toIso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function parseStoredScopes(raw: string): ApiScope[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isApiScope) : [];
  } catch {
    return [];
  }
}

function mapSummary(row: PersonalAccessTokenRow, now: number): PersonalAccessTokenSummary {
  let status: PersonalAccessTokenStatus = "active";
  if (row.revoked_at !== null) status = "revoked";
  else if (row.expires_at <= now) status = "expired";
  return {
    id: row.id,
    label: row.label,
    scopes: parseStoredScopes(row.scopes),
    status,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    lastUsedAt: toIso(row.last_used_at),
    revokedAt: toIso(row.revoked_at),
  };
}

function readOwnedRow(
  connection: OpenStudyDatabase,
  userId: string,
  tokenId: string,
): PersonalAccessTokenRow | null {
  return (
    connection.sqlite
      .query<PersonalAccessTokenRow, [string, string]>(
        `SELECT ${SUMMARY_COLUMNS} FROM personal_access_token WHERE id = ? AND user_id = ? LIMIT 1`,
      )
      .get(tokenId, userId) ?? null
  );
}

export function createPersonalAccessToken(
  connection: OpenStudyDatabase,
  userId: string,
  input: CreatePersonalAccessTokenInput,
  now: number = Date.now(),
): CreatePersonalAccessTokenResult {
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > MAX_PERSONAL_ACCESS_TOKEN_LABEL_LENGTH) {
    return {
      ok: false,
      status: 422,
      error: `Label must be between 1 and ${MAX_PERSONAL_ACCESS_TOKEN_LABEL_LENGTH} characters.`,
    };
  }

  const scopes = parseApiScopes(input.scopes);
  if (!scopes.ok) {
    return { ok: false, status: 422, error: scopes.error };
  }

  // Only an omitted expiry takes the default; an explicit null ("never") is rejected.
  const expiresInDays =
    input.expiresInDays === undefined
      ? DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRY_DAYS
      : input.expiresInDays;
  if (
    typeof expiresInDays !== "number" ||
    !Number.isInteger(expiresInDays) ||
    expiresInDays < 1 ||
    expiresInDays > MAX_PERSONAL_ACCESS_TOKEN_EXPIRY_DAYS
  ) {
    return {
      ok: false,
      status: 422,
      error: `Expiry must be a whole number of days between 1 and ${MAX_PERSONAL_ACCESS_TOKEN_EXPIRY_DAYS}.`,
    };
  }

  const id = randomUUID();
  const secret = `${PERSONAL_ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const row: PersonalAccessTokenRow = {
    id,
    label,
    scopes: JSON.stringify(scopes.scopes),
    created_at: now,
    expires_at: now + expiresInDays * DAY_MS,
    last_used_at: null,
    revoked_at: null,
  };
  connection.sqlite
    .query(
      "INSERT INTO personal_access_token (id, user_id, label, scopes, secret_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      row.id,
      userId,
      row.label,
      row.scopes,
      hashPersonalAccessTokenSecret(secret),
      row.created_at,
      row.expires_at,
    );

  return { ok: true, token: mapSummary(row, now), secret };
}

export function listPersonalAccessTokens(
  connection: OpenStudyDatabase,
  userId: string,
  now: number = Date.now(),
): ListPersonalAccessTokensResult {
  const rows = connection.sqlite
    .query<PersonalAccessTokenRow, [string]>(
      `SELECT ${SUMMARY_COLUMNS} FROM personal_access_token WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
    )
    .all(userId);
  return { ok: true, tokens: rows.map((row) => mapSummary(row, now)) };
}

// The prefix plus 32 random bytes as unpadded base64url.
const SECRET_PATTERN = new RegExp(`^${PERSONAL_ACCESS_TOKEN_PREFIX}[A-Za-z0-9_-]{43}$`);

export interface AuthenticatedPersonalAccessToken {
  readonly tokenId: string;
  readonly userId: string;
  readonly scopes: readonly ApiScope[];
}

/**
 * Verifies a presented PAT secret for one public API request and records its use.
 * Returns null for a malformed, unknown, expired, or revoked PAT, or when the owning
 * User is not active right now (checked live on every request, independent of revocation).
 */
export function authenticatePersonalAccessToken(
  connection: OpenStudyDatabase,
  secret: string,
  now: number = Date.now(),
): AuthenticatedPersonalAccessToken | null {
  if (!SECRET_PATTERN.test(secret)) return null;
  const row = connection.sqlite
    .query<
      {
        id: string;
        user_id: string;
        scopes: string;
        expires_at: number;
        revoked_at: number | null;
        disabled_at: number | null;
      },
      [string]
    >(
      `SELECT p.id, p.user_id, p.scopes, p.expires_at, p.revoked_at, u.disabled_at
       FROM personal_access_token p JOIN user u ON u.id = p.user_id
       WHERE p.secret_hash = ? LIMIT 1`,
    )
    .get(hashPersonalAccessTokenSecret(secret));
  if (!row || row.revoked_at !== null || row.expires_at <= now || row.disabled_at !== null) {
    return null;
  }
  // User-scoped metadata: a plain UPDATE, never a Collection command (no revision bump).
  connection.sqlite
    .query("UPDATE personal_access_token SET last_used_at = ? WHERE id = ?")
    .run(now, row.id);
  return { tokenId: row.id, userId: row.user_id, scopes: parseStoredScopes(row.scopes) };
}

/**
 * The scopes of an already-authenticated PAT if it is still usable now (not revoked or
 * expired, and its User still active), else null. Read-only and synchronous, so a write
 * transaction can recheck the credential it is acting for (e.g. on cascade confirmation).
 */
export function readActivePersonalAccessTokenScopes(
  connection: OpenStudyDatabase,
  tokenId: string,
  now: number = Date.now(),
): readonly ApiScope[] | null {
  const row = connection.sqlite
    .query<
      {
        scopes: string;
        expires_at: number;
        revoked_at: number | null;
        disabled_at: number | null;
      },
      [string]
    >(
      `SELECT p.scopes, p.expires_at, p.revoked_at, u.disabled_at
       FROM personal_access_token p JOIN user u ON u.id = p.user_id
       WHERE p.id = ? LIMIT 1`,
    )
    .get(tokenId);
  if (!row || row.revoked_at !== null || row.expires_at <= now || row.disabled_at !== null) {
    return null;
  }
  return parseStoredScopes(row.scopes);
}

/** Revokes immediately and permanently. Another User's PAT is indistinguishable from a missing one. */
export function revokePersonalAccessToken(
  connection: OpenStudyDatabase,
  userId: string,
  tokenId: string,
  now: number = Date.now(),
): RevokePersonalAccessTokenResult {
  connection.sqlite
    .query(
      "UPDATE personal_access_token SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .run(now, tokenId, userId);
  const row = readOwnedRow(connection, userId, tokenId);
  if (!row) {
    return { ok: false, status: 404, error: "Personal access token not found." };
  }
  return { ok: true, token: mapSummary(row, now) };
}
