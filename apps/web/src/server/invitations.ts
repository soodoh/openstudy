import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ensureUserCollectionSeeded, type OpenStudyDatabase } from "@openstudy/db";
import { DEFAULT_TIMEZONE, isValidIanaTimezone } from "@openstudy/domain";
import type {
  AdminInvitationStatus,
  AdminInvitationSummary,
  AdminListInvitationsResult,
  AdminRevokeInvitationResult,
  CreateInvitationInput,
  CreateInvitationResult,
  InvitationPreview,
} from "./runtime-registry";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
const DEFAULT_INVITE_TTL_HOURS = 72;
const MIN_INVITE_TTL_HOURS = 1;
const MAX_INVITE_TTL_HOURS = 168;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): string | null {
  const normalized = normalizeEmail(raw);
  if (!normalized || normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    return null;
  }
  return normalized;
}

export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`;
  }
  return null;
}

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

interface InvitationRow {
  readonly id: string;
  readonly email: string;
  readonly expires_at: number;
  readonly redeemed_at: number | null;
  readonly revoked_at: number | null;
}

interface InvitationAdminRow extends InvitationRow {
  readonly created_at: number;
}

function mapInvitationSummary(row: InvitationAdminRow, now: number): AdminInvitationSummary {
  let status: AdminInvitationStatus;
  if (row.revoked_at !== null) {
    status = "revoked";
  } else if (row.redeemed_at !== null) {
    status = "redeemed";
  } else if (row.expires_at <= now) {
    status = "expired";
  } else {
    status = "pending";
  }

  return {
    id: row.id,
    email: row.email,
    status,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    redeemedAt: row.redeemed_at === null ? null : new Date(row.redeemed_at).toISOString(),
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  };
}

export function createLocalInvitation(
  connection: OpenStudyDatabase,
  adminUserId: string,
  input: CreateInvitationInput,
  origin: string,
): CreateInvitationResult {
  const email = validateEmail(input.email);
  if (!email) {
    return { ok: false, status: 400, error: "Valid email address is required." };
  }

  const rawHours = input.expiresInHours ?? DEFAULT_INVITE_TTL_HOURS;
  if (
    typeof rawHours !== "number" ||
    !Number.isFinite(rawHours) ||
    rawHours < MIN_INVITE_TTL_HOURS ||
    rawHours > MAX_INVITE_TTL_HOURS
  ) {
    return {
      ok: false,
      status: 400,
      error: `Invitation expiry must be between ${MIN_INVITE_TTL_HOURS} and ${MAX_INVITE_TTL_HOURS} hours.`,
    };
  }

  const existingUser = connection.sqlite
    .query<{ id: string }, [string]>("SELECT id FROM user WHERE lower(email) = ? LIMIT 1")
    .get(email);
  if (existingUser) {
    return { ok: false, status: 409, error: "A User with this email already exists." };
  }

  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashInvitationToken(token);
  const now = Date.now();
  const expiresAtMs = now + Math.round(rawHours * 60 * 60 * 1000);

  connection.sqlite
    .query(
      "INSERT INTO invitation (id, email, token_hash, created_by_user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(id, email, tokenHash, adminUserId, expiresAtMs, now);

  return {
    ok: true,
    id,
    email,
    token,
    invitePath: `/invite/${token}`,
    inviteUrl: `${origin}/invite/${token}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function previewLocalInvitation(
  connection: OpenStudyDatabase,
  token: string,
): InvitationPreview {
  const trimmed = token.trim();
  if (!trimmed) {
    return { valid: false, reason: "not_found" };
  }

  const tokenHash = hashInvitationToken(trimmed);
  const row = connection.sqlite
    .query<InvitationRow, [string]>(
      "SELECT id, email, expires_at, redeemed_at, revoked_at FROM invitation WHERE token_hash = ? LIMIT 1",
    )
    .get(tokenHash);

  if (!row) {
    return { valid: false, reason: "not_found" };
  }
  if (row.revoked_at !== null) {
    return { valid: false, reason: "revoked" };
  }
  if (row.redeemed_at !== null) {
    return { valid: false, reason: "used" };
  }
  if (row.expires_at <= Date.now()) {
    return { valid: false, reason: "expired" };
  }

  return {
    valid: true,
    email: row.email,
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

export type RedeemLocalInvitationResult =
  | {
      readonly ok: true;
      readonly user: {
        readonly id: string;
        readonly email: string;
        readonly name: string;
        readonly role: "user";
        readonly emailVerified: false;
      };
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export function redeemLocalInvitationRecord(
  connection: OpenStudyDatabase,
  input: {
    readonly token: string;
    readonly name: string;
    readonly passwordHash: string;
    readonly timezone?: string;
  },
): RedeemLocalInvitationResult {
  const trimmedToken = input.token.trim();
  const trimmedName = input.name.trim();
  if (!trimmedToken) {
    return { ok: false, status: 404, error: "Invitation not found." };
  }
  if (!trimmedName || trimmedName.length > 120) {
    return { ok: false, status: 400, error: "Display name must be between 1 and 120 characters." };
  }

  const trimmedTimezone = input.timezone?.trim();
  const resolvedTimezone =
    trimmedTimezone && isValidIanaTimezone(trimmedTimezone) ? trimmedTimezone : DEFAULT_TIMEZONE;

  const tokenHash = hashInvitationToken(trimmedToken);

  const runTx = connection.sqlite.transaction((): RedeemLocalInvitationResult => {
    const now = Date.now();
    const invite = connection.sqlite
      .query<InvitationRow, [string]>(
        "SELECT id, email, expires_at, redeemed_at, revoked_at FROM invitation WHERE token_hash = ? LIMIT 1",
      )
      .get(tokenHash);

    if (!invite) {
      return { ok: false, status: 404, error: "Invitation not found." };
    }
    if (invite.revoked_at !== null) {
      return { ok: false, status: 410, error: "Invitation has been revoked." };
    }
    if (invite.redeemed_at !== null) {
      return { ok: false, status: 410, error: "Invitation has already been used." };
    }
    if (invite.expires_at <= now) {
      return { ok: false, status: 410, error: "Invitation has expired." };
    }

    const existingUser = connection.sqlite
      .query<{ id: string }, [string]>("SELECT id FROM user WHERE lower(email) = ? LIMIT 1")
      .get(invite.email.toLowerCase());
    if (existingUser) {
      return { ok: false, status: 409, error: "A User with this email already exists." };
    }

    const userId = randomUUID();
    const accountId = randomUUID();

    // Redeeming an invitation NEVER marks the mailbox verified (email_verified = 0)
    // and ALWAYS creates an ordinary non-admin User (role = 'user').
    connection.sqlite
      .query(
        "INSERT INTO user (id, name, email, email_verified, image, role, disabled_at, created_at, updated_at) VALUES (?, ?, ?, 0, NULL, 'user', NULL, ?, ?)",
      )
      .run(userId, trimmedName, invite.email, now, now);

    connection.sqlite
      .query(
        "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      )
      .run(accountId, userId, userId, input.passwordHash, now, now);

    const claim = connection.sqlite
      .query(
        "UPDATE invitation SET redeemed_at = ?, redeemed_by_user_id = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
      )
      .run(now, userId, invite.id, now);

    if (claim.changes !== 1) {
      throw new Error("INVITATION_CONCURRENT_REDEEM");
    }

    ensureUserCollectionSeeded(connection, userId, { now, timezone: resolvedTimezone });

    return {
      ok: true,
      user: {
        id: userId,
        email: invite.email,
        name: trimmedName,
        role: "user",
        emailVerified: false,
      },
    };
  });

  try {
    return runTx();
  } catch (error) {
    if (error instanceof Error && error.message === "INVITATION_CONCURRENT_REDEEM") {
      return { ok: false, status: 410, error: "Invitation has already been used." };
    }
    throw error;
  }
}

export function listLocalInvitations(connection: OpenStudyDatabase): AdminListInvitationsResult {
  const now = Date.now();
  const rows = connection.sqlite
    .query<InvitationAdminRow, []>(
      "SELECT id, email, expires_at, redeemed_at, revoked_at, created_at FROM invitation ORDER BY created_at DESC, id DESC",
    )
    .all();

  return {
    ok: true,
    invitations: rows.map((row) => mapInvitationSummary(row, now)),
  };
}

export function revokeLocalInvitation(
  connection: OpenStudyDatabase,
  invitationId: string,
): AdminRevokeInvitationResult {
  const trimmedId = invitationId.trim();
  if (!trimmedId) {
    return { ok: false, status: 400, error: "Invitation ID is required." };
  }

  const runTx = connection.sqlite.transaction((): AdminRevokeInvitationResult => {
    const now = Date.now();
    const existing = connection.sqlite
      .query<InvitationAdminRow, [string]>(
        "SELECT id, email, expires_at, redeemed_at, revoked_at, created_at FROM invitation WHERE id = ? LIMIT 1",
      )
      .get(trimmedId);

    if (!existing) {
      return { ok: false, status: 404, error: "Invitation not found." };
    }
    if (existing.redeemed_at !== null) {
      return { ok: false, status: 409, error: "Invitation has already been redeemed." };
    }
    if (existing.revoked_at !== null) {
      return { ok: true, invitation: mapInvitationSummary(existing, now) };
    }

    connection.sqlite
      .query(
        "UPDATE invitation SET revoked_at = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL",
      )
      .run(now, existing.id);

    const updated = connection.sqlite
      .query<InvitationAdminRow, [string]>(
        "SELECT id, email, expires_at, redeemed_at, revoked_at, created_at FROM invitation WHERE id = ? LIMIT 1",
      )
      .get(existing.id);

    if (!updated) {
      return { ok: false, status: 404, error: "Invitation not found." };
    }

    return { ok: true, invitation: mapInvitationSummary(updated, now) };
  });

  return runTx();
}
