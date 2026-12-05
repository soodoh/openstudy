import { CARD_SANDBOX_POLICY, escapeHtmlAttribute } from "@openstudy/card-runtime";
import type { ResolvedTheme } from "./theme";

export { CARD_SANDBOX_POLICY };

export const OPENSTUDY_CARD_THEME_TOKENS = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--destructive-text",
  "--border",
  "--input",
  "--ring",
  "--radius",
] as const;

export type CardSandboxThemeTokens = Readonly<Record<string, string>>;

export const DEFAULT_LIGHT_CARD_THEME_TOKENS: CardSandboxThemeTokens = Object.freeze({
  "--background": "oklch(0.995 0 0)",
  "--foreground": "oklch(0.16 0 0)",
  "--card": "oklch(1 0 0)",
  "--card-foreground": "oklch(0.16 0 0)",
  "--primary": "oklch(0.24 0.02 255)",
  "--primary-foreground": "oklch(0.99 0 0)",
  "--secondary": "oklch(0.945 0.005 255)",
  "--secondary-foreground": "oklch(0.2 0.015 255)",
  "--muted": "oklch(0.955 0.003 255)",
  "--muted-foreground": "oklch(0.46 0.01 255)",
  "--accent": "oklch(0.935 0.012 255)",
  "--accent-foreground": "oklch(0.19 0.02 255)",
  "--destructive": "oklch(0.5 0.21 25)",
  "--destructive-foreground": "oklch(0.99 0 0)",
  "--destructive-text": "oklch(0.48 0.21 25)",
  "--border": "oklch(0.88 0.006 255)",
  "--input": "oklch(0.84 0.008 255)",
  "--ring": "oklch(0.48 0.14 255)",
  "--radius": "0.375rem",
});

export const DEFAULT_DARK_CARD_THEME_TOKENS: CardSandboxThemeTokens = Object.freeze({
  "--background": "oklch(0.155 0.008 255)",
  "--foreground": "oklch(0.96 0.005 255)",
  "--card": "oklch(0.2 0.01 255)",
  "--card-foreground": "oklch(0.96 0.005 255)",
  "--primary": "oklch(0.93 0.01 255)",
  "--primary-foreground": "oklch(0.18 0.015 255)",
  "--secondary": "oklch(0.265 0.012 255)",
  "--secondary-foreground": "oklch(0.95 0.005 255)",
  "--muted": "oklch(0.245 0.01 255)",
  "--muted-foreground": "oklch(0.75 0.01 255)",
  "--accent": "oklch(0.29 0.018 255)",
  "--accent-foreground": "oklch(0.96 0.005 255)",
  "--destructive": "oklch(0.54 0.21 25)",
  "--destructive-foreground": "oklch(0.99 0 0)",
  "--destructive-text": "oklch(0.76 0.17 25)",
  "--border": "oklch(0.31 0.012 255)",
  "--input": "oklch(0.36 0.014 255)",
  "--ring": "oklch(0.74 0.14 255)",
  "--radius": "0.375rem",
});

export interface BuildCardSandboxCspOptions {
  /**
   * Optional same-instance origin (e.g. `https://study.example.org`) permitted
   * for signed capability media URLs in `img-src`, `media-src`, and `font-src`.
   */
  readonly allowedMediaOrigin?: string | null;
}

function normalizeAllowedOrigin(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Builds the zero-exfiltration Content-Security-Policy for the opaque card iframe (ADR-0010).
 */
export function buildCardSandboxCsp(options: BuildCardSandboxCspOptions = {}): string {
  const origin = normalizeAllowedOrigin(options.allowedMediaOrigin);
  const mediaSources = origin ? `blob: data: ${origin}` : "blob: data:";

  return `${[
    "default-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    `img-src ${mediaSources}`,
    `media-src ${mediaSources}`,
    `font-src ${mediaSources}`,
    "style-src 'unsafe-inline' blob:",
    "script-src 'unsafe-inline' blob:",
  ].join("; ")};`;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Validates an external link clicked inside the card sandbox (ADR-0010).
 * Accepts only `http:`, `https:`, and `mailto:` schemes.
 */
export function validateExternalHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export interface CardSandboxShortcutMessage {
  readonly type: "shortcut";
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export type CardSandboxHostMessage =
  | {
      readonly type: "renderFront";
      readonly html: string;
      readonly css: string;
      readonly resolvedTheme: ResolvedTheme;
      readonly themeTokens: CardSandboxThemeTokens;
      readonly autoFocusTypeInput: boolean;
      readonly hasMath?: boolean;
    }
  | {
      readonly type: "revealBack";
      readonly html: string;
      readonly css?: string;
      readonly hasMath?: boolean;
    }
  | {
      readonly type: "updateTheme";
      readonly resolvedTheme: ResolvedTheme;
      readonly themeTokens: CardSandboxThemeTokens;
    }
  | {
      readonly type: "refreshMediaUrls";
      readonly replacements: readonly (readonly [string, string])[];
    }
  | {
      readonly type: "focusTypeInput";
    }
  | {
      readonly type: "loadMathJax";
      readonly bundle: Blob;
    }
  | {
      readonly type: "cleanup";
    };

export type CardSandboxFrameMessage =
  | {
      readonly type: "mounted";
      readonly side: "front";
      readonly height: number;
    }
  | {
      readonly type: "backRendered";
      readonly height: number;
      readonly hasAnswerAnchor: boolean;
      readonly answerOffsetTop: number | null;
    }
  | {
      readonly type: "resize";
      readonly height: number;
    }
  | {
      readonly type: "typeInput";
      readonly value: string;
    }
  | {
      readonly type: "typeSubmit";
      readonly value: string;
    }
  | {
      readonly type: "openLink";
      readonly href: string;
    }
  | {
      readonly type: "playAudio";
      readonly index: number;
    }
  | CardSandboxShortcutMessage;

export interface BuildCardSandboxSrcdocOptions {
  readonly nonce: string;
  readonly resolvedTheme: ResolvedTheme;
  readonly themeTokens?: CardSandboxThemeTokens;
  readonly csp?: string;
}

function escapeCspAttribute(csp: string): string {
  return escapeHtmlAttribute(csp).replaceAll("'", "&#39;");
}

function escapeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function serializeInitialThemeStyle(
  resolvedTheme: ResolvedTheme,
  tokens: CardSandboxThemeTokens | undefined,
): string {
  const lines = [`color-scheme: ${resolvedTheme === "dark" ? "dark" : "light"};`];
  if (tokens) {
    for (const [name, value] of Object.entries(tokens)) {
      if (/^--[a-zA-Z0-9-]+$/.test(name) && value && !/[{}<>]/.test(value)) {
        lines.push(`${name}: ${value};`);
      }
    }
  }
  return `:root { ${lines.join(" ")} }`;
}

const BASE_SANDBOX_CSS = `
html {
  height: auto;
  background: transparent;
}
:where(body.card) {
  margin: 0;
  padding: 24px 20px;
  height: auto;
  min-height: 0;
  box-sizing: border-box;
  background-color: var(--card, #ffffff);
  color: var(--card-foreground, #111827);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 18px;
  line-height: 1.55;
  text-align: center;
  word-wrap: break-word;
  overflow-wrap: anywhere;
}
:where(body.card.nightMode) {
  background-color: var(--card, #181a20);
  color: var(--card-foreground, #f3f4f6);
}
#qa {
  width: 100%;
  box-sizing: border-box;
}
hr#answer {
  border: 0;
  border-top: 1px solid var(--border, #d1d5db);
  margin: 20px 0;
}
img, video {
  max-width: 100%;
  height: auto;
}
table {
  margin: 12px auto;
  border-collapse: collapse;
  max-width: 100%;
}
th, td {
  border: 1px solid var(--border, #d1d5db);
  padding: 6px 10px;
}
a {
  color: var(--ring, #2563eb);
}
.openstudy-type-box {
  margin: 16px auto 4px;
  max-width: 440px;
}
input#typeans {
  width: 100%;
  min-height: 44px;
  box-sizing: border-box;
  padding: 10px 14px;
  border-radius: var(--radius, 6px);
  border: 1px solid var(--input, #cbd5e1);
  background-color: var(--background, #ffffff);
  color: var(--foreground, #111827);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 16px;
}
input#typeans:focus {
  outline: 2px solid var(--ring, #3b82f6);
  outline-offset: 2px;
}
code#typeans {
  display: inline-block;
  margin-top: 8px;
  padding: 10px 14px;
  border-radius: var(--radius, 6px);
  border: 1px solid var(--border, #d1d5db);
  background-color: var(--muted, #f3f4f6);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 16px;
  line-height: 1.6;
  text-align: left;
  white-space: pre-wrap;
}
.typeGood {
  background-color: #bbf7d0;
  color: #14532d;
  border-radius: 3px;
  padding: 1px 2px;
}
.typeBad {
  background-color: #fecaca;
  color: #7f1d1d;
  border-radius: 3px;
  padding: 1px 2px;
  text-decoration: line-through;
}
.typeMissed {
  background-color: #e5e7eb;
  color: #374151;
  border-radius: 3px;
  padding: 1px 2px;
}
.nightMode .typeGood {
  background-color: #14532d;
  color: #dcfce7;
}
.nightMode .typeBad {
  background-color: #7f1d1d;
  color: #fee2e2;
}
.nightMode .typeMissed {
  background-color: #374151;
  color: #e5e7eb;
}
#typearrow {
  display: inline-block;
  color: var(--muted-foreground, #6b7280);
  margin: 2px 0;
}
.openstudy-hint {
  display: inline-block;
}
:where(.cloze) {
  font-weight: 700;
  color: #2563eb;
}
:where(.nightMode .cloze) {
  color: #60a5fa;
}
button.hint {
  cursor: pointer;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: var(--radius, 6px);
  border: 1px solid var(--border, #d1d5db);
  background-color: var(--secondary, #f3f4f6);
  color: var(--secondary-foreground, inherit);
  font: inherit;
  font-size: 0.9em;
}
button.hint:focus-visible {
  outline: 2px solid var(--ring, #3b82f6);
  outline-offset: 2px;
}
mjx-container {
  color: inherit;
}
mjx-container[jax="SVG"][display="true"] {
  display: block;
  overflow-x: auto;
  overflow-y: hidden;
  margin: 0.75em 0;
}
mjx-container[jax="SVG"] > svg {
  color: inherit;
}
button.openstudy-audio-replay {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  min-height: 36px;
  margin: 4px 3px;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid var(--border, #d1d5db);
  background-color: var(--secondary, #f3f4f6);
  color: var(--secondary-foreground, inherit);
  font: inherit;
  font-size: 0.85em;
  font-weight: 500;
  line-height: 1.2;
  vertical-align: middle;
}
button.openstudy-audio-replay:hover {
  background-color: var(--accent, #e5e7eb);
  color: var(--accent-foreground, inherit);
}
button.openstudy-audio-replay:focus-visible {
  outline: 2px solid var(--ring, #3b82f6);
  outline-offset: 2px;
}
.openstudy-audio-replay-icon {
  font-size: 0.8em;
  line-height: 1;
}
video.openstudy-inline-video {
  display: block;
  margin: 12px auto;
  max-width: 100%;
  max-height: 420px;
  border-radius: var(--radius, 8px);
  background-color: #000000;
}
`;

/**
 * Generates the fresh per-Card `srcdoc` HTML for the opaque `<iframe sandbox="allow-scripts">`
 * with zero-exfiltration CSP, ephemeral in-memory `sessionStorage` shim, nonce-checked
 * `MessageChannel` handshake, same-iframe Front -> Back transitions, ResizeObserver,
 * theme sync, link interception, Type-in bridging, and study-shortcut forwarding.
 */
export function buildCardSandboxSrcdoc(options: BuildCardSandboxSrcdocOptions): string {
  const csp = options.csp ?? buildCardSandboxCsp();
  const isDark = options.resolvedTheme === "dark";
  const htmlClass = isDark ? "nightMode dark" : "";
  const bodyClass = isDark ? "card nightMode dark" : "card";
  const initialTokensCss = serializeInitialThemeStyle(options.resolvedTheme, options.themeTokens);
  const nonceLiteral = escapeJsonForInlineScript(options.nonce);

  const bootstrapScript = `
(function () {
  "use strict";
  var NONCE = ${nonceLiteral};

  // Ephemeral in-memory sessionStorage shim for Front -> Back state (ADR-0010).
  // Deliberately does NOT shim localStorage or document.cookie.
  (function installSessionStorageShim() {
    var store = new Map();
    var shim = {
      get length() { return store.size; },
      key: function (index) {
        if (index < 0 || index >= store.size) return null;
        return Array.from(store.keys())[index] ?? null;
      },
      getItem: function (key) {
        var k = String(key);
        return store.has(k) ? store.get(k) : null;
      },
      setItem: function (key, value) {
        store.set(String(key), String(value));
      },
      removeItem: function (key) {
        store.delete(String(key));
      },
      clear: function () {
        store.clear();
      }
    };
    try {
      Object.defineProperty(window, "sessionStorage", {
        value: shim,
        configurable: false,
        enumerable: true,
        writable: false
      });
    } catch (_) {
      // Ignore if environment already blocks redefining sessionStorage
    }
  })();

  var port = null;
  var lastReportedHeight = -1;
  var qaEl = document.getElementById("qa");
  var templateStyleEl = document.getElementById("openstudy-template-css");
  var activeSide = "front";
  var renderGeneration = 0;
  var mintedBlobUrls = [];
  var mathJaxState = "idle";
  var pendingMathTypeset = false;
  var mathTypesetQueue = Promise.resolve();

  function revokeAllBlobUrls() {
    while (mintedBlobUrls.length > 0) {
      var url = mintedBlobUrls.pop();
      if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {
          // Ignore revocation errors during teardown
        }
      }
    }
  }

  window.addEventListener("pagehide", revokeAllBlobUrls);
  window.addEventListener("unload", revokeAllBlobUrls);

  function scheduleMathTypeset() {
    if (!qaEl || mathJaxState !== "ready") {
      return;
    }
    var targetGeneration = renderGeneration;
    pendingMathTypeset = false;
    mathTypesetQueue = mathTypesetQueue
      .then(function () {
        if (targetGeneration !== renderGeneration) {
          return;
        }
        var mjx = window.MathJax;
        if (!mjx || typeof mjx.typesetPromise !== "function") {
          return;
        }
        return mjx.typesetPromise([qaEl]);
      })
      .then(function () {
        if (targetGeneration !== renderGeneration) {
          return;
        }
        document.documentElement.dataset.openstudyMathjax = "ready";
        reportHeight(false);
        requestAnimationFrame(function () {
          if (targetGeneration !== renderGeneration) {
            return;
          }
          if (activeSide === "back") {
            scrollToAnswerAnchor();
          }
          reportHeight(false);
        });
      })
      .catch(function () {
        if (targetGeneration === renderGeneration) {
          document.documentElement.dataset.openstudyMathjax = "error";
        }
      });
  }

  function loadMathJaxBundle(bundle) {
    if (mathJaxState === "loading" || mathJaxState === "ready") {
      if (mathJaxState === "ready" && pendingMathTypeset) {
        scheduleMathTypeset();
      }
      return;
    }
    if (!bundle || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      mathJaxState = "error";
      document.documentElement.dataset.openstudyMathjax = "error";
      return;
    }

    mathJaxState = "loading";
    document.documentElement.dataset.openstudyMathjax = "loading";

    // Strictly enable only Anki-standard \\(...\\) and \\[...\\] delimiters (disable $ and $$),
    // disable menu/a11y dynamic CDN fetches, and render self-contained SVGs inheriting currentColor.
    window.MathJax = {
      loader: {
        load: []
      },
      tex: {
        inlineMath: [["\\\\(", "\\\\)"]],
        displayMath: [["\\\\[", "\\\\]"]],
        processEscapes: false,
        processEnvironments: true
      },
      svg: {
        fontCache: "local"
      },
      options: {
        enableMenu: false,
        renderActions: {
          addMenu: []
        },
        menuOptions: {
          settings: {
            assistiveMml: false,
            explorer: false
          }
        },
        skipHtmlTags: [
          "script",
          "noscript",
          "style",
          "textarea",
          "pre",
          "code",
          "annotation",
          "annotation-xml"
        ]
      },
      startup: {
        typeset: false
      }
    };

    var blobUrl = URL.createObjectURL(bundle);
    mintedBlobUrls.push(blobUrl);

    var script = document.createElement("script");
    script.src = blobUrl;
    script.async = false;
    script.setAttribute("data-openstudy-mathjax", "true");
    script.onload = function () {
      var startupPromise =
        window.MathJax && window.MathJax.startup && window.MathJax.startup.promise
          ? window.MathJax.startup.promise
          : Promise.resolve();
      Promise.resolve(startupPromise)
        .then(function () {
          mathJaxState = "ready";
          if (pendingMathTypeset) {
            scheduleMathTypeset();
          } else {
            document.documentElement.dataset.openstudyMathjax = "ready";
          }
        })
        .catch(function () {
          mathJaxState = "error";
          document.documentElement.dataset.openstudyMathjax = "error";
        });
    };
    script.onerror = function () {
      mathJaxState = "error";
      document.documentElement.dataset.openstudyMathjax = "error";
    };
    (document.head || document.documentElement).appendChild(script);
  }

  function measureHeight() {
    var bodyRect = document.body ? document.body.getBoundingClientRect().height : 0;
    var scrollH = document.body ? document.body.scrollHeight : 0;
    var clientH = document.body ? document.body.clientHeight : 0;
    var h = scrollH > clientH + 1 ? Math.max(bodyRect, scrollH) : bodyRect;
    return Math.max(1, Math.ceil(h));
  }

  function reportHeight(force) {
    if (!port) return;
    var height = measureHeight();
    if (force || height !== lastReportedHeight) {
      lastReportedHeight = height;
      port.postMessage({ type: "resize", height: height });
    }
  }

  function applyTheme(resolvedTheme, tokens) {
    var dark = resolvedTheme === "dark";
    var root = document.documentElement;
    root.classList.toggle("nightMode", dark);
    root.classList.toggle("dark", dark);
    root.style.colorScheme = dark ? "dark" : "light";
    if (document.body) {
      document.body.classList.toggle("nightMode", dark);
      document.body.classList.toggle("dark", dark);
    }
    if (tokens && typeof tokens === "object") {
      var keys = Object.keys(tokens);
      for (var i = 0; i < keys.length; i += 1) {
        var key = keys[i];
        var val = tokens[key];
        if (/^--[a-zA-Z0-9-]+$/.test(key) && typeof val === "string") {
          root.style.setProperty(key, val);
        }
      }
    }
  }

  function executeInlineScripts(container) {
    var scripts = container.querySelectorAll("script");
    for (var i = 0; i < scripts.length; i += 1) {
      var orig = scripts[i];
      if (orig.hasAttribute("src")) {
        continue;
      }
      var next = document.createElement("script");
      if (orig.type) {
        next.type = orig.type;
      }
      next.textContent = orig.textContent || "";
      orig.parentNode.replaceChild(next, orig);
    }
  }

  function renderHtml(html, css, hasMath) {
    renderGeneration += 1;
    if (
      mathJaxState === "ready" &&
      qaEl &&
      window.MathJax &&
      typeof window.MathJax.typesetClear === "function"
    ) {
      try {
        window.MathJax.typesetClear([qaEl]);
      } catch (_) {
        // Ignore clear errors before DOM replacement
      }
    }
    if (typeof css === "string" && templateStyleEl) {
      templateStyleEl.textContent = css;
    }
    if (!qaEl) return;
    qaEl.innerHTML = typeof html === "string" ? html : "";
    executeInlineScripts(qaEl);
    if (hasMath) {
      pendingMathTypeset = true;
      if (mathJaxState === "ready") {
        scheduleMathTypeset();
      }
    } else {
      pendingMathTypeset = false;
    }
  }

  function applyMediaUrlReplacements(replacements) {
    if (!Array.isArray(replacements) || replacements.length === 0) return;

    function replaceAllPairs(value) {
      var next = value;
      for (var i = 0; i < replacements.length; i += 1) {
        var pair = replacements[i];
        if (!Array.isArray(pair) || pair.length < 2) continue;
        var from = pair[0];
        var to = pair[1];
        if (typeof from === "string" && typeof to === "string" && from && from !== to && next.indexOf(from) !== -1) {
          next = next.split(from).join(to);
        }
      }
      return next;
    }

    if (templateStyleEl && typeof templateStyleEl.textContent === "string") {
      var nextCss = replaceAllPairs(templateStyleEl.textContent);
      if (nextCss !== templateStyleEl.textContent) {
        templateStyleEl.textContent = nextCss;
      }
    }

    if (!qaEl) return;
    var attrNames = ["src", "poster", "data", "style"];
    var elements = qaEl.querySelectorAll("[src],[poster],[data],[style]");
    for (var e = 0; e < elements.length; e += 1) {
      var el = elements[e];
      for (var a = 0; a < attrNames.length; a += 1) {
        var attr = attrNames[a];
        if (!el.hasAttribute(attr)) continue;
        var current = el.getAttribute(attr);
        if (typeof current !== "string" || !current) continue;
        var updated = replaceAllPairs(current);
        if (updated !== current) {
          el.setAttribute(attr, updated);
        }
      }
    }
    var inlineStyles = qaEl.querySelectorAll("style");
    for (var s = 0; s < inlineStyles.length; s += 1) {
      var styleNode = inlineStyles[s];
      if (typeof styleNode.textContent === "string") {
        var updatedInlineCss = replaceAllPairs(styleNode.textContent);
        if (updatedInlineCss !== styleNode.textContent) {
          styleNode.textContent = updatedInlineCss;
        }
      }
    }
  }

  function focusTypeInput() {
    var input = document.querySelector("[data-openstudy-type-input]");
    if (input && typeof input.focus === "function") {
      input.focus();
    }
  }

  function scrollToAnswerAnchor() {
    var anchor = document.getElementById("answer");
    if (!anchor) {
      return { hasAnswerAnchor: false, answerOffsetTop: null };
    }
    if (typeof anchor.scrollIntoView === "function") {
      anchor.scrollIntoView({ block: "start", behavior: "auto" });
    }
    var scrollingEl = document.scrollingElement || document.documentElement;
    var scrollTop = scrollingEl ? scrollingEl.scrollTop : 0;
    var offsetTop = Math.round(anchor.getBoundingClientRect().top + scrollTop);
    return { hasAnswerAnchor: true, answerOffsetTop: offsetTop };
  }

  function isEditableTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return false;
  }

  var SINGLE_KEY_SHORTCUTS = new Set([
    " ", "Enter", "1", "2", "3", "4", "p", "P", "r", "R", "e", "E", "i", "I", "-", "=", "@", "!"
  ]);

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;

    var hintBtn = target.closest("[data-openstudy-hint-toggle]");
    if (hintBtn) {
      var wrapper = hintBtn.closest("[data-openstudy-hint]");
      var content = wrapper ? wrapper.querySelector("[data-openstudy-hint-content]") : null;
      if (content) {
        content.hidden = false;
        hintBtn.setAttribute("aria-expanded", "true");
        hintBtn.hidden = true;
        reportHeight(true);
      }
      return;
    }

    var audioBtn = target.closest("[data-openstudy-audio-index]");
    if (audioBtn && port) {
      var idx = Number(audioBtn.getAttribute("data-openstudy-audio-index"));
      if (Number.isFinite(idx)) {
        port.postMessage({ type: "playAudio", index: idx });
      }
      return;
    }

    var link = target.closest("a[href]");
    if (link) {
      var href = link.getAttribute("href") || "";
      if (href.startsWith("#")) {
        return;
      }
      event.preventDefault();
      if (port) {
        port.postMessage({ type: "openLink", href: href });
      }
    }
  });

  document.addEventListener("input", function (event) {
    var target = event.target;
    if (!port || !target || typeof target.matches !== "function") return;
    if (target.matches("[data-openstudy-type-input]")) {
      port.postMessage({ type: "typeInput", value: target.value || "" });
    }
  });

  document.addEventListener("keydown", function (event) {
    if (!port || event.defaultPrevented) return;
    var target = event.target;

    if (target && typeof target.matches === "function" && target.matches("[data-openstudy-type-input]")) {
      if (event.key === "Enter") {
        event.preventDefault();
        port.postMessage({ type: "typeSubmit", value: target.value || "" });
      }
      return;
    }

    if (isEditableTarget(target) || isEditableTarget(document.activeElement)) {
      return;
    }

    if (target && target.nodeType === 1 && (target.tagName === "BUTTON" || target.tagName === "A")) {
      if (event.key === "Enter" || event.key === " ") {
        return;
      }
    }

    var isUndo = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z";
    var isTrashNote = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === "Backspace";
    var isSingleStudyKey = !event.metaKey && !event.ctrlKey && !event.altKey && SINGLE_KEY_SHORTCUTS.has(event.key);

    if (isUndo || isTrashNote || isSingleStudyKey) {
      event.preventDefault();
      port.postMessage({
        type: "shortcut",
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey
      });
    }
  });

  if (typeof ResizeObserver === "function") {
    var ro = new ResizeObserver(function () {
      reportHeight(false);
    });
    if (document.body) ro.observe(document.body);
    if (qaEl) ro.observe(qaEl);
  }

  function onPortMessage(event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "renderFront") {
      activeSide = "front";
      applyTheme(msg.resolvedTheme, msg.themeTokens);
      renderHtml(msg.html, msg.css, Boolean(msg.hasMath));
      if (msg.autoFocusTypeInput) {
        focusTypeInput();
      }
      var frontHeight = measureHeight();
      lastReportedHeight = frontHeight;
      port.postMessage({ type: "mounted", side: "front", height: frontHeight });
      requestAnimationFrame(function () { reportHeight(false); });
    } else if (msg.type === "revealBack") {
      activeSide = "back";
      renderHtml(msg.html, msg.css, Boolean(msg.hasMath));
      var backHeight = measureHeight();
      lastReportedHeight = backHeight;
      var anchorInfo = scrollToAnswerAnchor();
      port.postMessage({
        type: "backRendered",
        height: backHeight,
        hasAnswerAnchor: anchorInfo.hasAnswerAnchor,
        answerOffsetTop: anchorInfo.answerOffsetTop
      });
      requestAnimationFrame(function () {
        scrollToAnswerAnchor();
        reportHeight(false);
      });
    } else if (msg.type === "loadMathJax") {
      loadMathJaxBundle(msg.bundle);
    } else if (msg.type === "cleanup") {
      revokeAllBlobUrls();
    } else if (msg.type === "updateTheme") {
      applyTheme(msg.resolvedTheme, msg.themeTokens);
      reportHeight(false);
    } else if (msg.type === "refreshMediaUrls") {
      applyMediaUrlReplacements(msg.replacements);
      reportHeight(false);
    } else if (msg.type === "focusTypeInput") {
      focusTypeInput();
    }
  }

  function onWindowMessage(event) {
    var data = event.data;
    if (!data || data.nonce !== NONCE) {
      return;
    }
    if (data.type === "openstudy:ping") {
      notifyReady();
      return;
    }
    if (data.type !== "openstudy:init") {
      return;
    }
    if (!event.ports || event.ports.length < 1 || port) {
      return;
    }
    window.removeEventListener("message", onWindowMessage);
    port = event.ports[0];
    port.onmessage = onPortMessage;
    if (typeof port.start === "function") {
      port.start();
    }
    if (data.initialMessage) {
      onPortMessage({ data: data.initialMessage });
    }
  }

  window.addEventListener("message", onWindowMessage);

  function notifyReady() {
    if (!port) {
      window.parent.postMessage({ type: "openstudy:ready", nonce: NONCE }, "*");
    }
  }

  notifyReady();
  window.addEventListener("load", notifyReady);
})();
`;

  return [
    "<!DOCTYPE html>",
    `<html lang="en"${htmlClass ? ` class="${htmlClass}"` : ""}>`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeCspAttribute(csp)}">`,
    `<style id="openstudy-theme-tokens">${initialTokensCss}</style>`,
    `<style id="openstudy-base-css">${BASE_SANDBOX_CSS}</style>`,
    '<style id="openstudy-template-css"></style>',
    "</head>",
    `<body class="${bodyClass}">`,
    '<main id="qa"></main>',
    `<script>${bootstrapScript}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}
