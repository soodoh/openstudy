import {
  applyThemeToDocument,
  getSystemPrefersDark,
  parseThemePreference,
  type ResolvedTheme,
  readStoredThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
  writeStoredThemePreference,
} from "@openstudy/ui/lib/theme";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export interface ThemeContextValue {
  readonly preference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
  readonly setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  readonly children: ReactNode;
  readonly defaultPreference?: ThemePreference;
}

export function ThemeProvider({ children, defaultPreference = "system" }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(defaultPreference);
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);

  // Sync from localStorage & matchMedia after mount without overriding the
  // pre-hydration THEME_INIT_SCRIPT class on initial render.
  useEffect(() => {
    const stored = readStoredThemePreference();
    const initialPref =
      stored === "system" && defaultPreference !== "system" ? defaultPreference : stored;
    const prefersDark = getSystemPrefersDark();
    setPreferenceState(initialPref);
    setSystemPrefersDark(prefersDark);
    applyThemeToDocument(initialPref);

    if (typeof window === "undefined") {
      return;
    }

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;

    const handleMediaChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
      const current = readStoredThemePreference();
      if (current === "system") {
        applyThemeToDocument("system");
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) {
        return;
      }
      const next = parseThemePreference(event.newValue);
      setPreferenceState(next);
      applyThemeToDocument(next);
    };

    mediaQuery?.addEventListener("change", handleMediaChange);
    window.addEventListener("storage", handleStorage);
    return () => {
      mediaQuery?.removeEventListener("change", handleMediaChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, [defaultPreference]);

  const setPreference = useCallback((next: ThemePreference) => {
    const normalized = parseThemePreference(next);
    setPreferenceState(normalized);
    writeStoredThemePreference(normalized);
    applyThemeToDocument(normalized);
  }, []);

  const resolvedTheme = resolveTheme(preference, systemPrefersDark);

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      resolvedTheme,
      setPreference,
    }),
    [preference, resolvedTheme, setPreference],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
