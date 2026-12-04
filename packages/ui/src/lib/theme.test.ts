import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { parseThemePreference, resolveTheme, THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "./theme";

// Independent OKLCH -> sRGB -> WCAG 2.1 relative luminance converter
// (https://bottosson.github.io/posts/oklab/ and WCAG 2.1 §1.4.3)
function oklchToSrgb(L: number, C: number, hDeg: number): [number, number, number] {
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const linR = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const linG = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const linB = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [
    Math.min(1, Math.max(0, linR)),
    Math.min(1, Math.max(0, linG)),
    Math.min(1, Math.max(0, linB)),
  ];
}

function relativeLuminance(linRgb: [number, number, number]): number {
  return 0.2126 * linRgb[0] + 0.7152 * linRgb[1] + 0.0722 * linRgb[2];
}

function contrastRatio(fg: string, bg: string): number {
  const parseOklch = (val: string): [number, number, number] => {
    const match = val.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/);
    if (!match) {
      throw new Error(`Expected solid oklch(...) token, got: ${val}`);
    }
    return oklchToSrgb(Number(match[1]), Number(match[2]), Number(match[3]));
  };
  const l1 = relativeLuminance(parseOklch(fg));
  const l2 = relativeLuminance(parseOklch(bg));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockTokens(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "m"));
  if (!match?.[1]) {
    throw new Error(`Could not find CSS block for "${selector}"`);
  }
  const tokens: Record<string, string> = {};
  for (const line of match[1].split(";")) {
    const varMatch = line.match(/--([a-z0-9-]+)\s*:\s*(.+)$/);
    if (varMatch?.[1] && varMatch[2]) {
      tokens[varMatch[1]] = varMatch[2].trim();
    }
  }
  return tokens;
}

describe("3-way theme helpers & no-flash init script", () => {
  test("parses theme preferences with System as default", () => {
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference(undefined)).toBe("system");
    expect(parseThemePreference("invalid")).toBe("system");
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
  });

  test("resolves theme preference against OS color-scheme", () => {
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  test("THEME_INIT_SCRIPT synchronously applies .dark class and color-scheme without throwing", () => {
    const runInit = (stored: string | null, prefersDark: boolean, throwStorage = false) => {
      const classes = new Set<string>();
      const attrs: Record<string, string> = {};
      const style: { colorScheme: string } = { colorScheme: "" };
      const fakeDoc = {
        documentElement: {
          classList: {
            toggle: (name: string, force?: boolean) => {
              if (force) {
                classes.add(name);
              } else {
                classes.delete(name);
              }
            },
          },
          setAttribute: (k: string, v: string) => {
            attrs[k] = v;
          },
          style,
        },
      };
      const fakeWin = {
        localStorage: {
          getItem: (key: string) => {
            if (throwStorage) {
              throw new Error("storage disabled");
            }
            return key === THEME_STORAGE_KEY ? stored : null;
          },
        },
        matchMedia: () => ({ matches: prefersDark }),
      };

      const fn = new Function("window", "document", THEME_INIT_SCRIPT);
      fn(fakeWin, fakeDoc);
      return { classes, attrs, style };
    };

    const sysDark = runInit(null, true);
    expect(sysDark.classes.has("dark")).toBe(true);
    expect(sysDark.attrs["data-theme-preference"]).toBe("system");
    expect(sysDark.attrs["data-resolved-theme"]).toBe("dark");
    expect(sysDark.style.colorScheme).toBe("dark");

    const explicitLight = runInit("light", true);
    expect(explicitLight.classes.has("dark")).toBe(false);
    expect(explicitLight.attrs["data-theme-preference"]).toBe("light");
    expect(explicitLight.attrs["data-resolved-theme"]).toBe("light");
    expect(explicitLight.style.colorScheme).toBe("light");

    const explicitDark = runInit("dark", false);
    expect(explicitDark.classes.has("dark")).toBe(true);
    expect(explicitDark.attrs["data-theme-preference"]).toBe("dark");
    expect(explicitDark.attrs["data-resolved-theme"]).toBe("dark");

    const storageBlockedLight = runInit("dark", false, true);
    expect(storageBlockedLight.classes.has("dark")).toBe(false);
    expect(storageBlockedLight.attrs["data-theme-preference"]).toBe("system");

    const storageBlockedDark = runInit("light", true, true);
    expect(storageBlockedDark.classes.has("dark")).toBe(true);
    expect(storageBlockedDark.attrs["data-theme-preference"]).toBe("system");
    expect(storageBlockedDark.attrs["data-resolved-theme"]).toBe("dark");
    expect(storageBlockedDark.style.colorScheme).toBe("dark");
  });
});

describe("WCAG 2.1 AA contrast tokens in theme.css", () => {
  test("all semantic text/surface pairs meet >= 4.5:1 and focus rings meet >= 3:1 in both Light and Dark themes", async () => {
    const cssPath = resolve(import.meta.dir, "../styles/theme.css");
    const css = await Bun.file(cssPath).text();

    const light = extractCssBlockTokens(css, ":root");
    const dark = extractCssBlockTokens(css, ".dark");

    const textPairs: ReadonlyArray<readonly [string, string]> = [
      ["foreground", "background"],
      ["card-foreground", "card"],
      ["primary-foreground", "primary"],
      ["secondary-foreground", "secondary"],
      ["muted-foreground", "background"],
      ["muted-foreground", "card"],
      ["muted-foreground", "muted"],
      ["accent-foreground", "accent"],
      ["destructive-foreground", "destructive"],
      ["destructive-text", "background"],
      ["destructive-text", "card"],
      ["sidebar-foreground", "sidebar"],
      ["sidebar-accent-foreground", "sidebar-accent"],
    ];

    for (const [themeName, tokens] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      for (const [fgKey, bgKey] of textPairs) {
        const fg = tokens[fgKey];
        const bg = tokens[bgKey];
        expect(fg, `Missing --${fgKey} in ${themeName} theme`).toBeDefined();
        expect(bg, `Missing --${bgKey} in ${themeName} theme`).toBeDefined();
        const ratio = contrastRatio(fg ?? "", bg ?? "");
        expect(
          ratio,
          `${themeName} contrast for --${fgKey} on --${bgKey} was ${ratio.toFixed(2)}:1 (requires >= 4.5:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const ringRatio = contrastRatio(tokens.ring ?? "", tokens.background ?? "");
      expect(
        ringRatio,
        `${themeName} focus ring contrast --ring on --background was ${ringRatio.toFixed(2)}:1 (requires >= 3.0:1)`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });
});
