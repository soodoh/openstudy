import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import type { RequestEmailVerificationResult, VerifyEmailResult } from "./runtime-types/auth-admin";
import type { MailSender } from "./smtp";

/** Prefix in Better Auth's `verification.identifier` column for OpenStudy email verification rows. */
export const EMAIL_VERIFICATION_IDENTIFIER_PREFIX = "verify-email:";

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1_000; // 24 hours
export const EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS = 3;
export const EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1_000; // 15 minutes

interface VerificationUserRow {
  readonly id: string;
  readonly email: string;
  readonly email_verified: number;
  readonly disabled_at: number | null;
}

interface VerificationRow {
  readonly id: string;
  readonly value: string;
  readonly expires_at: number;
}

export function hashEmailVerificationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function buildIdentifier(token: string): string {
  return `${EMAIL_VERIFICATION_IDENTIFIER_PREFIX}${hashEmailVerificationToken(token)}`;
}

function readVerificationUser(
  connection: OpenStudyDatabase,
  userId: string,
): VerificationUserRow | null {
  return (
    connection.sqlite
      .query<VerificationUserRow, [string]>(
        "SELECT id, email, email_verified, disabled_at FROM user WHERE id = ? LIMIT 1",
      )
      .get(userId) ?? null
  );
}

interface PerUserRateLimiter {
  /**
   * Records one request for `userId` at `now` and returns `null`, or returns the whole number
   * of seconds until room opens in the sliding window without recording the rejected attempt.
   */
  consume(userId: string, now: number): number | null;
}

function createPerUserRateLimiter(options: {
  readonly maxRequests: number;
  readonly windowMs: number;
}): PerUserRateLimiter {
  const attemptsByUser = new Map<string, number[]>();
  let lastSweep = Number.NEGATIVE_INFINITY;

  function prune(timestamps: number[], now: number): number {
    let expired = 0;
    while (
      expired < timestamps.length &&
      (timestamps[expired] as number) <= now - options.windowMs
    ) {
      expired += 1;
    }
    if (expired > 0) timestamps.splice(0, expired);
    return timestamps.length;
  }

  function sweep(now: number): void {
    if (now - lastSweep < options.windowMs) return;
    lastSweep = now;
    for (const [userId, timestamps] of attemptsByUser) {
      if (prune(timestamps, now) === 0) attemptsByUser.delete(userId);
    }
  }

  return {
    consume(userId, now) {
      sweep(now);
      let timestamps = attemptsByUser.get(userId);
      if (!timestamps) {
        timestamps = [];
        attemptsByUser.set(userId, timestamps);
      }
      if (prune(timestamps, now) >= options.maxRequests) {
        const oldest = timestamps[0] as number;
        return Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1_000));
      }
      timestamps.push(now);
      return null;
    },
  };
}

function formatRetryAfter(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export interface EmailVerificationService {
  requestEmailVerification(userId: string): Promise<RequestEmailVerificationResult>;
  verifyEmail(token: string): VerifyEmailResult;
}

export interface CreateEmailVerificationServiceOptions {
  readonly database: OpenStudyDatabase;
  readonly authMode: "local" | "oidc";
  readonly origin: string;
  readonly mailSender: MailSender | null;
  readonly now?: () => number;
}

const UNAVAILABLE_ERROR = "Email verification is not available on this Instance.";

export function createEmailVerificationService(
  options: CreateEmailVerificationServiceOptions,
): EmailVerificationService {
  const { database, authMode, origin, mailSender } = options;
  const nowFn = options.now ?? Date.now;
  const enabled = authMode === "local" && mailSender !== null;
  const rateLimiter = createPerUserRateLimiter({
    maxRequests: EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS,
    windowMs: EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS,
  });

  return {
    async requestEmailVerification(userId: string): Promise<RequestEmailVerificationResult> {
      if (!enabled || !mailSender) {
        return { ok: false, status: 404, error: UNAVAILABLE_ERROR };
      }

      const liveUser = readVerificationUser(database, userId);
      if (!liveUser || liveUser.disabled_at !== null) {
        return { ok: false, status: 403, error: "Active User required." };
      }

      if (liveUser.email_verified) {
        return { ok: false, status: 409, error: "Your email address is already verified." };
      }

      const now = nowFn();
      const retryAfterSeconds = rateLimiter.consume(liveUser.id, now);
      if (retryAfterSeconds !== null) {
        return {
          ok: false,
          status: 429,
          error: `Too many verification email requests. Try again in ${formatRetryAfter(retryAfterSeconds)}.`,
          retryAfterSeconds,
        };
      }

      const id = randomUUID();
      const token = randomBytes(32).toString("base64url");
      const identifier = buildIdentifier(token);
      const expiresAtMs = now + EMAIL_VERIFICATION_TTL_MS;

      database.sqlite
        .transaction(() => {
          database.sqlite
            .query(
              "DELETE FROM verification WHERE identifier LIKE ? AND value = ? AND expires_at <= ?",
            )
            .run(`${EMAIL_VERIFICATION_IDENTIFIER_PREFIX}%`, liveUser.id, now);
          database.sqlite
            .query(
              "INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .run(id, identifier, liveUser.id, expiresAtMs, now, now);
        })
        .immediate();

      const verificationUrl = `${origin}/verify-email/${token}`;
      try {
        await mailSender({
          to: liveUser.email,
          subject: "Verify your OpenStudy email address",
          text:
            `Verify your OpenStudy email address using this link:\n\n` +
            `${verificationUrl}\n\n` +
            `This link expires in 24 hours and can only be used once.\n\n` +
            `If you did not request this, you can ignore this email.`,
        });
      } catch {
        try {
          database.sqlite.query("DELETE FROM verification WHERE id = ?").run(id);
        } catch {
          // Database may already be closed during shutdown.
        }
        return {
          ok: false,
          status: 502,
          error:
            "Could not send the verification email. Please try again later or contact your Instance Admin.",
        };
      }

      return {
        ok: true,
        email: liveUser.email,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
    },

    verifyEmail(token: string): VerifyEmailResult {
      if (!enabled) {
        return {
          ok: false,
          status: 404,
          reason: "unavailable",
          error: UNAVAILABLE_ERROR,
        };
      }

      const trimmed = token.trim();
      if (!trimmed) {
        return {
          ok: false,
          status: 404,
          reason: "invalid",
          error: "This verification link is invalid or has already been used.",
        };
      }

      const identifier = buildIdentifier(trimmed);
      const now = nowFn();

      const runTx = database.sqlite.transaction((): VerifyEmailResult => {
        const row = database.sqlite
          .query<VerificationRow, [string]>(
            "SELECT id, value, expires_at FROM verification WHERE identifier = ? LIMIT 1",
          )
          .get(identifier);

        if (!row) {
          return {
            ok: false,
            status: 404,
            reason: "invalid",
            error: "This verification link is invalid or has already been used.",
          };
        }

        if (row.expires_at <= now) {
          database.sqlite.query("DELETE FROM verification WHERE id = ?").run(row.id);
          return {
            ok: false,
            status: 410,
            reason: "expired",
            error:
              "This verification link has expired. Request a new verification email from Settings.",
          };
        }

        const liveUser = readVerificationUser(database, row.value);
        if (!liveUser) {
          database.sqlite.query("DELETE FROM verification WHERE id = ?").run(row.id);
          return {
            ok: false,
            status: 404,
            reason: "invalid",
            error: "This verification link is invalid or has already been used.",
          };
        }

        if (liveUser.disabled_at !== null) {
          return {
            ok: false,
            status: 403,
            reason: "disabled",
            error: "This User is disabled.",
          };
        }

        const claim = database.sqlite
          .query("DELETE FROM verification WHERE id = ? AND expires_at > ?")
          .run(row.id, now);
        if (claim.changes !== 1) {
          return {
            ok: false,
            status: 404,
            reason: "invalid",
            error: "This verification link is invalid or has already been used.",
          };
        }

        // Remove any other outstanding verification tokens for this User once verified.
        database.sqlite
          .query("DELETE FROM verification WHERE identifier LIKE ? AND value = ?")
          .run(`${EMAIL_VERIFICATION_IDENTIFIER_PREFIX}%`, liveUser.id);

        database.sqlite
          .query(
            "UPDATE user SET email_verified = 1, updated_at = ? WHERE id = ? AND disabled_at IS NULL",
          )
          .run(now, liveUser.id);

        return { ok: true };
      });

      return runTx.immediate();
    },
  };
}
