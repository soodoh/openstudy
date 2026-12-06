import { createHmac, timingSafeEqual } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import {
  OFFLINE_EXISTING_SESSION_COOKIE,
  OFFLINE_REVOKED_COOKIE,
  OFFLINE_USER_MAX_AGE,
  offlineGrantUserId,
  readBrowserGrant,
  readCookieValue,
} from "../offline/identity";

function signature(key: string, payload: string): string {
  return createHmac("sha256", key)
    .update("openstudy:offline-grant:v1\0")
    .update(payload)
    .digest("base64url");
}

function verifyGrantUser(key: string, grant: string): string | undefined {
  const separator = grant.lastIndexOf(".");
  if (separator < 0 || grant.length - separator !== 44) return undefined;
  const payload = grant.slice(0, separator);
  const tag = grant.slice(separator + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(tag)) return undefined;
  return timingSafeEqual(Buffer.from(tag), Buffer.from(signature(key, payload)))
    ? offlineGrantUserId(payload)
    : undefined;
}

export function issueOfflineGrant(key: string, userId: string, previous?: string | null): string {
  if (previous && verifyGrantUser(key, previous) === userId) return previous;
  const payload = `${userId}:${crypto.randomUUID()}`;
  return `${payload}.${signature(key, payload)}`;
}

function offlineCookie(name: string, value: string): string {
  return `${name}=${encodeURIComponent(value)}; Max-Age=${OFFLINE_USER_MAX_AGE}; Path=/; Secure; SameSite=Lax`;
}

export function getOfflineGrantCookieUpdate(
  database: OpenStudyDatabase,
  key: string,
  headers: Headers,
  activeUserId?: string,
): string | null {
  const cookies = headers.get("cookie") ?? "";
  const grant = readBrowserGrant(cookies);
  if (grant === undefined && activeUserId) {
    return offlineCookie(OFFLINE_EXISTING_SESSION_COOKIE, issueOfflineGrant(key, activeUserId));
  }
  if (!grant || readCookieValue(cookies, OFFLINE_REVOKED_COOKIE) === grant) return null;
  const userId = verifyGrantUser(key, grant);
  if (!userId) return null;
  const owner = database.sqlite
    .query<{ disabled_at: number | null }, [string]>(
      "SELECT disabled_at FROM user WHERE id = ? LIMIT 1",
    )
    .get(userId);
  // Missing/expired sessions aren't evidence of revocation. Only a confirmed disabled
  // User invalidates this signed grant, and cannot revoke a newer grant in another tab.
  return owner && owner.disabled_at !== null ? offlineCookie(OFFLINE_REVOKED_COOKIE, grant) : null;
}
