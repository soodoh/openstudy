export const OFFLINE_SHELL_QUERY = "offline";

export function requestsOfflineShell(url: URL): boolean {
  return url.searchParams.has(OFFLINE_SHELL_QUERY);
}

/** Keep navigation on the standalone offline shell even with a live connection. */
export function offlineShellPath(path: string): string {
  const url = new URL(path, "https://openstudy.invalid");
  url.searchParams.set(OFFLINE_SHELL_QUERY, "1");
  return `${url.pathname}${url.search}${url.hash}`;
}

export const offlineDecksPath = offlineShellPath("/app");

export function signOutPath(returnTo: string): string {
  return `/sign-out?returnTo=${encodeURIComponent(returnTo)}`;
}

export function signOutReturnPath(currentUrl: URL): string {
  const value = currentUrl.searchParams.get("returnTo");
  if (value) {
    try {
      const url = new URL(value, currentUrl.origin);
      if (
        url.origin === currentUrl.origin &&
        (url.pathname === "/app" || url.pathname.startsWith("/app/"))
      ) {
        return `${url.pathname}${url.search}${url.hash}`;
      }
    } catch {
      // A malformed return path must not prevent cancellation.
    }
  }
  return "/app";
}
