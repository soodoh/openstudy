import { createHmac, timingSafeEqual } from "node:crypto";
import type { OpenStudyDatabase } from "@openstudy/db";
import {
  OFFLINE_COOKIE_OPTIONS,
  OFFLINE_EXISTING_SESSION_COOKIE,
  offlineGrantUserId,
  offlineRevocationCookie,
  readBrowserGrant,
} from "../offline/identity";
import { readUserAccessStatus } from "./collection-context";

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
  return new Bun.Cookie(name, value, OFFLINE_COOKIE_OPTIONS).serialize();
}

export function getOfflineGrantCookieUpdate(
  database: OpenStudyDatabase,
  key: string,
  headers: Headers,
  evidence?: { readonly activeUserId?: string; readonly passwordResetUserId?: string },
): string | null {
  const cookies = headers.get("cookie") ?? "";
  const grant = readBrowserGrant(cookies);
  if (grant === undefined && evidence?.activeUserId) {
    return offlineCookie(
      OFFLINE_EXISTING_SESSION_COOKIE,
      issueOfflineGrant(key, evidence.activeUserId),
    );
  }
  if (!grant) return null;
  const revocation = offlineRevocationCookie(grant);
  const userId = verifyGrantUser(key, grant);
  if (!userId || !revocation) return null;
  // A missing session isn't evidence of revocation. Only confirmed disablement or
  // a successful password reset for the grant's owner can write this marker.
  return userId === evidence?.passwordResetUserId ||
    readUserAccessStatus(database, userId) === "disabled"
    ? offlineCookie(revocation, "1")
    : null;
}
