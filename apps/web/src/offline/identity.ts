// Offline ownership hints only. The Instance never accepts them as credentials.
export const OFFLINE_USER_COOKIE = "__Host-openstudy-offline-user";
const OFFLINE_REVOKED_COOKIE_PREFIX = "__Host-openstudy-offline-revoked-";
// Bootstrap sessions created before offline browsing shipped. A late response
// cannot overwrite the authoritative cookie from a newer authentication transition.
export const OFFLINE_EXISTING_SESSION_COOKIE = "__Host-openstudy-offline-initial-user";
export const OFFLINE_SIGNED_OUT = "signed-out";
const OFFLINE_USER_MAX_AGE = 60 * 60 * 24 * 365;
export const OFFLINE_COOKIE_OPTIONS = {
  path: "/",
  secure: true,
  sameSite: "lax",
  maxAge: OFFLINE_USER_MAX_AGE,
} as const;

export function offlineGrantUserId(grant: string | undefined): string | undefined {
  const boundary = grant?.lastIndexOf(":") ?? -1;
  return boundary > 0 ? grant?.slice(0, boundary) : undefined;
}

// Separate markers so a delayed response for an older grant cannot unlock a newer one.
export function offlineRevocationCookie(grant: string | null | undefined): string | undefined {
  if (!grant) return undefined;
  const nonce = grant.slice(grant.lastIndexOf(":") + 1, grant.lastIndexOf("."));
  return /^[a-f0-9-]{36}$/.test(nonce) ? OFFLINE_REVOKED_COOKIE_PREFIX + nonce : undefined;
}

function readCookieValue(cookies: string, name: string): string | undefined {
  const prefix = `${name}=`;
  const encoded = cookies
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length);
  if (encoded === undefined) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return "";
  }
}

export function readBrowserGrant(cookies: string): string | undefined {
  return (
    readCookieValue(cookies, OFFLINE_USER_COOKIE) ??
    readCookieValue(cookies, OFFLINE_EXISTING_SESSION_COOKIE)
  );
}

export function readOfflineGrant(): string | undefined {
  const cookies = document.cookie;
  const grant = readBrowserGrant(cookies);
  const revoked = offlineRevocationCookie(grant);
  return revoked && readCookieValue(cookies, revoked) === "1" ? OFFLINE_SIGNED_OUT : grant;
}
