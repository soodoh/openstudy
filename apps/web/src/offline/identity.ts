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

export interface OfflineGrantOwner {
  readonly grant: string;
  readonly userId: string;
}

export function offlineGrantUserId(grant: string | undefined): string | undefined {
  const boundary = grant?.lastIndexOf(":") ?? -1;
  return boundary > 0 ? grant?.slice(0, boundary) : undefined;
}

export const OFFLINE_SIGN_OUT_GUARD = "x-openstudy-offline-grant";
const localSignOutPrefix = "__Host-openstudy-offline-local-sign-out-";

// Separate markers so a delayed response for an older grant cannot affect a newer one.
function grantCookie(prefix: string, grant: string | null | undefined): string | undefined {
  if (!grant) return undefined;
  const nonce = grant.slice(grant.lastIndexOf(":") + 1, grant.lastIndexOf("."));
  return /^[a-f0-9-]{36}$/.test(nonce) ? prefix + nonce : undefined;
}

export function offlineRevocationCookie(grant: string | null | undefined): string | undefined {
  return grantCookie(OFFLINE_REVOKED_COOKIE_PREFIX, grant);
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

export function localSignOutCookie(grant: string | undefined): string | undefined {
  return grantCookie(localSignOutPrefix, grant);
}

export function isLocallySignedOut(cookies: string, grant = readBrowserGrant(cookies)): boolean {
  const name = localSignOutCookie(grant);
  return Boolean(name && readCookieValue(cookies, name) === "1");
}

export function markLocalSignOut(grant: string): void {
  const name = localSignOutCookie(grant);
  if (!name || readBrowserGrant(document.cookie) !== grant) throw new Error("User changed.");
  // biome-ignore lint/suspicious/noDocumentCookie: Offline sign-out also supports browsers without the Cookie Store API; name is validated above.
  document.cookie = `${name}=1; Path=/; Secure; SameSite=Lax; Max-Age=${OFFLINE_USER_MAX_AGE}`;
  if (!isLocallySignedOut(document.cookie, grant)) throw new Error("Could not sign out locally.");
}

export interface OfflineBrowserIdentity {
  readonly grant?: string;
  readonly userId?: string;
  readonly signedOut: boolean;
  readonly locked: boolean;
}

export function readOfflineIdentity(cookies = document.cookie): OfflineBrowserIdentity {
  const grant = readBrowserGrant(cookies);
  const revoked = offlineRevocationCookie(grant);
  const signedOut = grant === OFFLINE_SIGNED_OUT || isLocallySignedOut(cookies, grant);
  return {
    grant,
    userId: offlineGrantUserId(grant),
    signedOut,
    locked: !signedOut && Boolean(revoked && readCookieValue(cookies, revoked) === "1"),
  };
}

export function readOfflineGrant(): string | undefined {
  const identity = readOfflineIdentity();
  return identity.locked || identity.signedOut ? undefined : identity.grant;
}
