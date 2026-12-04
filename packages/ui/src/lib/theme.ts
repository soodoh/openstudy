export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "openstudy-theme";
export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

export function parseThemePreference(value: unknown): ThemePreference {
  if (value === "light" || value === "dark" || value === "system") {
    return value;
  }
  return "system";
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === "dark") {
    return "dark";
  }
  if (preference === "light") {
    return "light";
  }
  return systemPrefersDark ? "dark" : "light";
}

export function getSystemPrefersDark(
  matchMediaFn?: (query: string) => { matches: boolean },
): boolean {
  const matcher =
    matchMediaFn ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia.bind(window)
      : undefined);
  if (!matcher) {
    return false;
  }
  return matcher("(prefers-color-scheme: dark)").matches;
}

export function readStoredThemePreference(storage?: Pick<Storage, "getItem">): ThemePreference {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    return parseThemePreference(store?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeStoredThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    store?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore storage write errors (private browsing / quota exceeded)
  }
}

export function applyThemeToDocument(
  preference: ThemePreference,
  doc?: Document,
  matchMediaFn?: (query: string) => { matches: boolean },
): ResolvedTheme {
  const resolved = resolveTheme(preference, getSystemPrefersDark(matchMediaFn));
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (targetDoc?.documentElement) {
    const root = targetDoc.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.setAttribute("data-theme-preference", preference);
    root.setAttribute("data-resolved-theme", resolved);
    root.style.colorScheme = resolved;
  }
  return resolved;
}

/**
 * Synchronous inline script for SSR `<head>` to apply the persisted or system theme
 * before first paint, eliminating any light/dark flash on load or hydration.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var s=window.localStorage.getItem("${THEME_STORAGE_KEY}");var p=s==="light"||s==="dark"||s==="system"?s:"system";var d=p==="dark"||(p==="system"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var r=d?"dark":"light";var e=document.documentElement;e.classList.toggle("dark",d);e.setAttribute("data-theme-preference",p);e.setAttribute("data-resolved-theme",r);e.style.colorScheme=r;}catch(_){var e2=document.documentElement;e2.classList.toggle("dark",false);e2.setAttribute("data-theme-preference","system");e2.setAttribute("data-resolved-theme","light");e2.style.colorScheme="light";}})();`;
