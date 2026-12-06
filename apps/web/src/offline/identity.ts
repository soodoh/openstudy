// Offline ownership hints only. The Instance never accepts them as credentials.
// A same-User sign-in preserves a grant across ordinary session expiry; a different
// User or sign-out invalidates it even if the old browser tab never sees the change.
export const OFFLINE_USER_COOKIE = "__Host-openstudy-offline-user";
export const OFFLINE_USER_MAX_AGE = 60 * 60 * 24 * 365;
export const OFFLINE_SIGNED_OUT = "signed-out";
// Bootstrap for sessions created before this feature shipped. A late snapshot
// cannot overwrite the authoritative cookie set by an authentication transition.
export const OFFLINE_EXISTING_SESSION_COOKIE = "__Host-openstudy-offline-initial-user";

export function matchesOfflineUser(grant: string | undefined, userId: string): boolean {
  return grant?.slice(0, grant.lastIndexOf(":")) === userId && grant.includes(":");
}

export function grantForOfflineUser(userId: string, previous: string | null | undefined): string {
  return previous && matchesOfflineUser(previous, userId)
    ? previous
    : `${userId}:${crypto.randomUUID()}`;
}

function readCookie(name: string): string | undefined {
  const prefix = `${name}=`;
  const encoded = document.cookie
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

export function readOfflineGrant(): string | undefined {
  return readCookie(OFFLINE_USER_COOKIE) ?? readCookie(OFFLINE_EXISTING_SESSION_COOKIE);
}

export function bindExistingSession(userId: string): string | undefined {
  if (readOfflineGrant() === undefined) {
    const grant = encodeURIComponent(grantForOfflineUser(userId, undefined));
    // biome-ignore lint/suspicious/noDocumentCookie: Bootstrap the grant synchronously inside the IndexedDB commit, including browsers without Cookie Store.
    document.cookie = `${OFFLINE_EXISTING_SESSION_COOKIE}=${grant}; Max-Age=${OFFLINE_USER_MAX_AGE}; Path=/; Secure; SameSite=Lax`;
  }
  const grant = readOfflineGrant();
  return matchesOfflineUser(grant, userId) ? grant : undefined;
}
