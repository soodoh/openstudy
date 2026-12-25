import {
  CARD_HOST_CSP,
  CARD_SANDBOX_POLICY,
  escapeHtmlAttribute,
  MATHJAX_SKIP_HTML_TAGS,
} from "@openstudy/card-runtime";
import type { ResolvedTheme } from "./theme";

export { CARD_HOST_CSP, CARD_SANDBOX_POLICY };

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
   * Optional same-instance origin (e.g. `https://study.example.org`) whose signed capability
   * media route (`/api/media/`) is permitted in `img-src`, `media-src`, and `font-src`.
   * No other path of the Instance is reachable from the Card.
   */
  readonly allowedMediaOrigin?: string | null;
}

/** Path prefix of the Instance's signed Media Asset capability route (ADR-0010). */
const CARD_MEDIA_CAPABILITY_PATH = "/api/media/";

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
  const mediaSources = origin
    ? `blob: data: ${origin}${CARD_MEDIA_CAPABILITY_PATH}`
    : "blob: data:";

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

/** Inline stand-in for a Media Asset that is not downloaded on this device. */
export const MISSING_MEDIA_PLACEHOLDER_HTML =
  '<span class="openstudy-missing-media" data-openstudy-missing-media role="img" aria-label="Media unavailable offline">Media unavailable offline</span>';

/**
 * Offline Media Asset bytes keyed by `mediaAssetId`. The frame mints `blob:` URLs in its own
 * opaque origin, rewrites `openstudy-media://` references, and revokes them on cleanup.
 */
export type CardSandboxMediaBlobs = Readonly<Record<string, Blob>>;

export type CardSandboxHostMessage =
  | {
      readonly type: "renderFront";
      readonly html: string;
      readonly css: string;
      readonly resolvedTheme: ResolvedTheme;
      readonly themeTokens: CardSandboxThemeTokens;
      readonly autoFocusTypeInput: boolean;
      readonly autoFocusFront?: boolean;
      readonly swipeEnabled?: boolean;
      readonly hasMath?: boolean;
      readonly mediaBlobs?: CardSandboxMediaBlobs;
    }
  | {
      readonly type: "revealBack";
      readonly html: string;
      readonly css?: string;
      readonly hasMath?: boolean;
      readonly scrollToAnswerInternally?: boolean;
      readonly focusOnReveal?: boolean;
      readonly mediaBlobs?: CardSandboxMediaBlobs;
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
      readonly type: "scrollTypeInputIntoView";
    }
  | {
      readonly type: "setSwipeEnabled";
      readonly enabled: boolean;
    }
  | {
      readonly type: "toggleIoMasks";
    }
  | {
      readonly type: "revealNextHint";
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
  | {
      readonly type: "hintRevealed";
      readonly label: string;
      readonly remainingHidden: number;
    }
  | {
      readonly type: "mediaError";
      readonly tagName: string;
      readonly src: string;
    }
  | {
      readonly type: "ioInteractionState";
      readonly zoomed: boolean;
      readonly panning: boolean;
    }
  | {
      readonly type: "readingFocusChange";
      readonly active: boolean;
    }
  | {
      readonly type: "swipeGesture";
      readonly phase: "start" | "move" | "end" | "cancel";
      readonly pointerId: number;
      readonly clientX: number;
      readonly clientY: number;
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
[data-openstudy-reading-focus]:focus {
  outline: none;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  min-height: 44px;
  min-width: 44px;
  padding: 8px 14px;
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
.openstudy-missing-media {
  display: inline-flex;
  align-items: center;
  margin: 4px 3px;
  padding: 6px 12px;
  border-radius: var(--radius, 0.375rem);
  border: 1px dashed var(--border, #d1d5db);
  background-color: var(--muted, #f3f4f6);
  color: var(--muted-foreground, inherit);
  font-size: 0.85em;
  line-height: 1.2;
  vertical-align: middle;
}
button.openstudy-audio-replay {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  min-height: 44px;
  min-width: 44px;
  margin: 4px 3px;
  padding: 6px 14px;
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
.openstudy-io-stage {
  margin: 8px auto;
  max-width: 100%;
  border-radius: var(--radius, 8px);
  border: 1px solid var(--border, #d1d5db);
  background-color: var(--muted, #f8fafc);
  overflow: hidden;
  text-align: left;
}
.nightMode .openstudy-io-stage {
  background-color: var(--muted, #111318);
}
.openstudy-io-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border, #d1d5db);
  background-color: var(--card, #ffffff);
  font-size: 13px;
}
.nightMode .openstudy-io-controls {
  background-color: var(--card, #181a20);
}
.openstudy-io-zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.openstudy-io-zoom-label {
  min-width: 44px;
  text-align: center;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  color: var(--muted-foreground, #6b7280);
}
button.openstudy-io-btn[hidden] {
  display: none;
}
button.openstudy-io-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  min-height: 44px;
  min-width: 44px;
  padding: 6px 12px;
  border-radius: var(--radius, 6px);
  border: 1px solid var(--border, #d1d5db);
  background-color: var(--secondary, #f3f4f6);
  color: var(--secondary-foreground, inherit);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
}
body.openstudy-swipe-ready {
  touch-action: pan-y;
}
button.openstudy-io-btn:hover {
  background-color: var(--accent, #e5e7eb);
}
button.openstudy-io-btn:focus-visible {
  outline: 2px solid var(--ring, #3b82f6);
  outline-offset: 2px;
}
button.openstudy-io-toggle-btn[aria-pressed="true"] {
  border-color: var(--primary, #2563eb);
  background-color: var(--primary, #2563eb);
  color: var(--primary-foreground, #ffffff);
}
button.openstudy-io-btn kbd {
  padding: 1px 4px;
  border-radius: 3px;
  border: 1px solid currentColor;
  opacity: 0.75;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
}
.openstudy-io-viewport {
  position: relative;
  width: 100%;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  display: flex;
  align-items: center;
  justify-content: center;
}
.openstudy-io-stage[data-openstudy-io-zoom]:not([data-openstudy-io-zoom="1"]) .openstudy-io-viewport {
  cursor: grab;
}
.openstudy-io-stage[data-openstudy-io-panning="true"] .openstudy-io-viewport {
  cursor: grabbing;
}
.openstudy-io-canvas {
  position: relative;
  width: 100%;
  max-width: 100%;
  transform-origin: center center;
  will-change: transform;
}
.openstudy-io-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  user-select: none;
  -webkit-user-drag: none;
  pointer-events: none;
}
.openstudy-io-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.openstudy-io-mask {
  vector-effect: non-scaling-stroke;
  transition: fill 120ms ease, opacity 120ms ease;
}
.openstudy-io-mask-target[data-io-visible="true"] {
  fill: #e11d48;
  stroke: #881337;
  stroke-width: 2;
  opacity: 0.96;
}
.openstudy-io-mask-target[data-io-visible="false"] {
  fill: rgba(225, 29, 72, 0.08);
  stroke: #e11d48;
  stroke-width: 2;
  stroke-dasharray: 6 4;
  opacity: 1;
}
.openstudy-io-mask-sibling[data-io-visible="true"] {
  fill: #f59e0b;
  stroke: #78350f;
  stroke-width: 2;
  opacity: 0.94;
}
.openstudy-io-mask-sibling[data-io-visible="false"] {
  fill: transparent;
  stroke: transparent;
  opacity: 0;
}
.nightMode .openstudy-io-mask-target[data-io-visible="true"] {
  fill: #f43f5e;
  stroke: #ffe4e6;
}
.nightMode .openstudy-io-mask-target[data-io-visible="false"] {
  fill: rgba(244, 63, 94, 0.14);
  stroke: #fb7185;
}
.nightMode .openstudy-io-mask-sibling[data-io-visible="true"] {
  fill: #d97706;
  stroke: #fef3c7;
}
@media (prefers-contrast: more) {
  :root {
    --foreground: oklch(0.1 0 0);
    --card-foreground: oklch(0.1 0 0);
    --muted-foreground: oklch(0.35 0 0);
    --border: oklch(0.55 0 0);
    --input: oklch(0.45 0 0);
  }
  :root.dark,
  body.nightMode {
    --foreground: oklch(0.99 0 0);
    --card-foreground: oklch(0.99 0 0);
    --muted-foreground: oklch(0.84 0 0);
    --border: oklch(0.62 0 0);
    --input: oklch(0.68 0 0);
  }
  input#typeans,
  button.hint,
  button.openstudy-audio-replay,
  button.openstudy-io-btn,
  .openstudy-io-stage,
  code#typeans {
    border-width: 2px;
  }
  a {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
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
  var swipeEnabled = false;
  var lastReportedIoZoomed = false;
  var lastReportedIoPanning = false;
  var activeReadingFocusEl = null;
  var pendingRestoreReadingFocusEl = null;
  var isRefocusingReadingTarget = false;
  var readingFocusReported = false;
  var iframeSwipe = {
    activePointerId: null,
    pointers: new Set(),
    originClientX: 0,
    originClientY: 0,
    originScreenX: 0,
    originScreenY: 0
  };
  var renderGeneration = 0;
  var mintedBlobUrls = [];
  // Offline Media Asset Blobs minted in this opaque origin, keyed by mediaAssetId (ADR-0010).
  var offlineMediaUrls = null;
  var MEDIA_SCHEME = "openstudy-media://";
  var MEDIA_URI_PATTERN = /openstudy-media:\\/\\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})/g;
  var mathJaxState = "idle";
  var pendingMathTypeset = false;
  var mathTypesetQueue = Promise.resolve();
  var ioPanZoom = {
    scale: 1,
    tx: 0,
    ty: 0,
    pointers: new Map(),
    dragPointerId: null,
    dragStartX: 0,
    dragStartY: 0,
    dragOrigTx: 0,
    dragOrigTy: 0,
    pinchStartDist: 0,
    pinchStartScale: 1
  };

  function getActiveIoStage() {
    return qaEl ? qaEl.querySelector("[data-openstudy-io-stage]") : null;
  }

  function applyIoPanZoom(stage) {
    if (!stage) return;
    var canvas = stage.querySelector("[data-openstudy-io-canvas]");
    var viewport = stage.querySelector("[data-openstudy-io-viewport]");
    var zoomLabel = stage.querySelector("[data-openstudy-io-zoom-label]");
    var clampedScale = Math.max(1, Math.min(5, ioPanZoom.scale));
    if (clampedScale <= 1.005) {
      ioPanZoom.scale = 1;
      ioPanZoom.tx = 0;
      ioPanZoom.ty = 0;
    } else {
      ioPanZoom.scale = Math.round(clampedScale * 100) / 100;
      if (viewport) {
        var rect = viewport.getBoundingClientRect();
        var maxX = (rect.width * (ioPanZoom.scale - 1)) / 2;
        var maxY = (rect.height * (ioPanZoom.scale - 1)) / 2;
        ioPanZoom.tx = Math.max(-maxX, Math.min(maxX, ioPanZoom.tx));
        ioPanZoom.ty = Math.max(-maxY, Math.min(maxY, ioPanZoom.ty));
      }
    }
    if (canvas) {
      if (ioPanZoom.scale === 1 && ioPanZoom.tx === 0 && ioPanZoom.ty === 0) {
        canvas.style.transform = "";
      } else {
        canvas.style.transform = "translate3d(" + Math.round(ioPanZoom.tx) + "px, " + Math.round(ioPanZoom.ty) + "px, 0) scale(" + ioPanZoom.scale + ")";
      }
    }
    stage.setAttribute("data-openstudy-io-zoom", String(ioPanZoom.scale));
    if (zoomLabel) {
      zoomLabel.textContent = Math.round(ioPanZoom.scale * 100) + "%";
    }
    reportIoInteractionState();
  }

  function reportIoInteractionState() {
    if (!port) return;
    var zoomed = ioPanZoom.scale > 1.005;
    var panning = ioPanZoom.dragPointerId !== null || ioPanZoom.pointers.size >= 2;
    if (zoomed !== lastReportedIoZoomed || panning !== lastReportedIoPanning) {
      lastReportedIoZoomed = zoomed;
      lastReportedIoPanning = panning;
      port.postMessage({
        type: "ioInteractionState",
        zoomed: zoomed,
        panning: panning
      });
    }
  }

  // The host moves this iframe during a swipe (smooth scroll toward #answer, drag translation), so
  // clientX/Y drift under a still pointer. Anchor the gesture at pointerdown and add screen-space
  // movement, which the iframe's position does not affect.
  function swipePoint(event) {
    return {
      x: iframeSwipe.originClientX + (event.screenX - iframeSwipe.originScreenX),
      y: iframeSwipe.originClientY + (event.screenY - iframeSwipe.originScreenY)
    };
  }

  function syncBodySwipeClass() {
    if (!document.body) return;
    var ready = swipeEnabled && activeSide === "back" && !getActiveIoStage();
    document.body.classList.toggle("openstudy-swipe-ready", ready);
  }

  function isSwipeSuppressedTarget(el) {
    var curr = el && el.nodeType === 1 ? el : el && el.parentElement ? el.parentElement : null;
    while (curr && curr !== document.body) {
      var tag = curr.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "OPTION" ||
        tag === "BUTTON" ||
        tag === "A" ||
        tag === "AUDIO" ||
        tag === "VIDEO" ||
        curr.isContentEditable
      ) {
        return true;
      }
      var role = curr.getAttribute ? curr.getAttribute("role") : null;
      if (role && (role === "button" || role === "link" || role === "slider" || role === "textbox")) {
        return true;
      }
      if (
        curr.hasAttribute &&
        (curr.hasAttribute("data-openstudy-io-stage") ||
          curr.hasAttribute("data-openstudy-io-viewport") ||
          curr.hasAttribute("data-openstudy-no-swipe"))
      ) {
        return true;
      }
      if (curr.scrollWidth > curr.clientWidth + 2) {
        try {
          var ox = window.getComputedStyle(curr).overflowX;
          if (ox === "auto" || ox === "scroll") {
            return true;
          }
        } catch (_) {
          // Ignore computed style errors
        }
      }
      curr = curr.parentElement;
    }
    return false;
  }

  function resetIoPanZoom(stage) {
    ioPanZoom.scale = 1;
    ioPanZoom.tx = 0;
    ioPanZoom.ty = 0;
    ioPanZoom.dragPointerId = null;
    ioPanZoom.pointers.clear();
    applyIoPanZoom(stage || getActiveIoStage());
  }

  function toggleIoMasks() {
    var stage = getActiveIoStage();
    if (!stage) return;
    if (stage.getAttribute("data-openstudy-io-side") !== "back") return;
    var nextToggled = stage.getAttribute("data-openstudy-io-masks-toggled") !== "true";
    stage.setAttribute("data-openstudy-io-masks-toggled", nextToggled ? "true" : "false");
    var toggleBtn = stage.querySelector("[data-openstudy-io-toggle-masks]");
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-pressed", nextToggled ? "true" : "false");
    }
    var revealMode = stage.getAttribute("data-openstudy-io-reveal-mode") || "hide-all-guess-one";
    var shapes = stage.querySelectorAll("[data-io-shape-id]");
    for (var i = 0; i < shapes.length; i += 1) {
      var shapeEl = shapes[i];
      var role = shapeEl.getAttribute("data-io-role");
      var visible;
      if (revealMode === "hide-one-guess-one") {
        visible = role === "target" ? nextToggled : false;
      } else {
        visible = nextToggled ? false : role === "sibling";
      }
      shapeEl.setAttribute("data-io-visible", visible ? "true" : "false");
    }
  }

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

  function registerMediaBlobs(blobs) {
    if (!blobs || typeof blobs !== "object") return;
    if (!offlineMediaUrls) offlineMediaUrls = Object.create(null);
    var ids = Object.keys(blobs);
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      var blob = blobs[id];
      if (offlineMediaUrls[id] || !(blob instanceof Blob)) continue;
      var url = URL.createObjectURL(blob);
      mintedBlobUrls.push(url);
      offlineMediaUrls[id] = url;
    }
  }

  function resolveOfflineMedia(text) {
    if (!offlineMediaUrls || typeof text !== "string" || text.indexOf(MEDIA_SCHEME) === -1) {
      return text;
    }
    return text.replace(MEDIA_URI_PATTERN, function (match, id) {
      return offlineMediaUrls[id] || match;
    });
  }

  function createMissingMediaPlaceholder() {
    var holder = document.createElement("template");
    holder.innerHTML = ${escapeJsonForInlineScript(MISSING_MEDIA_PLACEHOLDER_HTML)};
    return holder.content.firstChild;
  }

  // Offline faces resolve downloaded Blobs before insertion and swap media elements whose
  // Media Asset is unavailable for an inline placeholder, so nothing tries to load them.
  function prepareOfflineHtml(html) {
    var resolved = resolveOfflineMedia(html);
    if (!offlineMediaUrls || typeof resolved !== "string" || resolved.indexOf(MEDIA_SCHEME) === -1) {
      return resolved;
    }
    var tpl = document.createElement("template");
    tpl.innerHTML = resolved;
    var nodes = tpl.content.querySelectorAll("[src],[srcset],[data],[poster]");
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      var poster = el.getAttribute("poster");
      if (poster && poster.indexOf(MEDIA_SCHEME) !== -1) el.removeAttribute("poster");
      var ref = el.getAttribute("src") || el.getAttribute("srcset") || el.getAttribute("data") || "";
      if (ref.indexOf(MEDIA_SCHEME) === -1) continue;
      var target = (el.tagName === "SOURCE" || el.tagName === "TRACK") && el.parentElement
        ? el.parentElement
        : el;
      if (target.parentNode) {
        target.parentNode.replaceChild(createMissingMediaPlaceholder(), target);
      }
    }
    return tpl.innerHTML;
  }

  function offlineFace(msg) {
    registerMediaBlobs(msg.mediaBlobs);
    if (!offlineMediaUrls) return { html: msg.html, css: msg.css };
    return { html: prepareOfflineHtml(msg.html), css: resolveOfflineMedia(msg.css) };
  }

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
          throw new Error("MathJax typesetPromise unavailable");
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
      if (pendingMathTypeset) {
        pendingMathTypeset = false;
        document.documentElement.dataset.openstudyMathjax = "error";
      }
      return;
    }

    mathJaxState = "loading";
    if (pendingMathTypeset) {
      document.documentElement.dataset.openstudyMathjax = "loading";
    }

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
        skipHtmlTags: ${escapeJsonForInlineScript(MATHJAX_SKIP_HTML_TAGS)}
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
          } else if (document.documentElement.dataset.openstudyMathjax === "loading") {
            delete document.documentElement.dataset.openstudyMathjax;
          }
        })
        .catch(function () {
          mathJaxState = "error";
          if (pendingMathTypeset) {
            pendingMathTypeset = false;
            document.documentElement.dataset.openstudyMathjax = "error";
          }
        });
    };
    script.onerror = function () {
      mathJaxState = "error";
      if (pendingMathTypeset) {
        pendingMathTypeset = false;
        document.documentElement.dataset.openstudyMathjax = "error";
      }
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

  function syncIoStageInPlace(existingStage, incomingStage) {
    var attrs = [
      "data-openstudy-io-side",
      "data-openstudy-io-reveal-mode",
      "data-openstudy-io-active-group",
      "data-openstudy-io-masks-toggled"
    ];
    for (var i = 0; i < attrs.length; i += 1) {
      var attr = attrs[i];
      var val = incomingStage.getAttribute(attr);
      if (val !== null) {
        existingStage.setAttribute(attr, val);
      }
    }

    var existingToggle = existingStage.querySelector("[data-openstudy-io-toggle-masks]");
    var incomingToggle = incomingStage.querySelector("[data-openstudy-io-toggle-masks]");
    if (existingToggle && incomingToggle) {
      existingToggle.hidden = incomingToggle.hidden;
      existingToggle.setAttribute("aria-pressed", incomingToggle.getAttribute("aria-pressed") || "false");
    }

    var existingOverlay = existingStage.querySelector("[data-openstudy-io-overlay]");
    var incomingOverlay = incomingStage.querySelector("[data-openstudy-io-overlay]");
    if (existingOverlay && incomingOverlay) {
      var incomingViewBox = incomingOverlay.getAttribute("viewBox");
      if (incomingViewBox !== null) {
        existingOverlay.setAttribute("viewBox", incomingViewBox);
      }
      var existingShapes = existingOverlay.querySelectorAll("[data-io-shape-id]");
      var incomingShapes = incomingOverlay.querySelectorAll("[data-io-shape-id]");
      var sameOrder = existingShapes.length === incomingShapes.length;
      if (sameOrder) {
        for (var s = 0; s < existingShapes.length; s += 1) {
          if (
            existingShapes[s].getAttribute("data-io-shape-id") !==
              incomingShapes[s].getAttribute("data-io-shape-id") ||
            existingShapes[s].tagName !== incomingShapes[s].tagName
          ) {
            sameOrder = false;
            break;
          }
        }
      }
      if (sameOrder) {
        var syncedShapeAttrs = [
          "x",
          "y",
          "width",
          "height",
          "cx",
          "cy",
          "rx",
          "ry",
          "points",
          "transform",
          "data-io-group-id",
          "data-io-role",
          "data-io-visible",
          "class"
        ];
        for (var k = 0; k < existingShapes.length; k += 1) {
          var ex = existingShapes[k];
          var inc = incomingShapes[k];
          for (var a = 0; a < syncedShapeAttrs.length; a += 1) {
            var shapeAttr = syncedShapeAttrs[a];
            if (inc.hasAttribute(shapeAttr)) {
              ex.setAttribute(shapeAttr, inc.getAttribute(shapeAttr) || "");
            } else {
              ex.removeAttribute(shapeAttr);
            }
          }
        }
      } else {
        existingOverlay.replaceWith(incomingOverlay.cloneNode(true));
      }
    }
    applyIoPanZoom(existingStage);
  }

  function renderHtml(html, css, hasMath, preserveIoStage) {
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

    var incomingHtml = typeof html === "string" ? html : "";
    var preserved = false;
    if (preserveIoStage) {
      var existingStage = getActiveIoStage();
      var existingAssetId = existingStage
        ? existingStage.getAttribute("data-openstudy-io-asset-id")
        : null;
      if (existingStage && existingAssetId && existingStage.parentNode === qaEl) {
        var tpl = document.createElement("template");
        tpl.innerHTML = incomingHtml;
        var incomingStage = tpl.content.querySelector("[data-openstudy-io-stage]");
        if (
          incomingStage &&
          incomingStage.parentNode === tpl.content &&
          incomingStage.getAttribute("data-openstudy-io-asset-id") === existingAssetId
        ) {
          syncIoStageInPlace(existingStage, incomingStage);

          // Remove all direct children of #qa EXCEPT the live existingStage so the base <img> is NEVER detached
          var cursor = qaEl.firstChild;
          while (cursor) {
            var nextSibling = cursor.nextSibling;
            if (cursor !== existingStage) {
              qaEl.removeChild(cursor);
            }
            cursor = nextSibling;
          }

          var beforeNodes = [];
          var afterNodes = [];
          var seenStage = false;
          var child = tpl.content.firstChild;
          while (child) {
            var nextChild = child.nextSibling;
            if (child === incomingStage) {
              seenStage = true;
            } else if (!seenStage) {
              beforeNodes.push(child);
            } else {
              afterNodes.push(child);
            }
            child = nextChild;
          }

          for (var b = 0; b < beforeNodes.length; b += 1) {
            qaEl.insertBefore(beforeNodes[b], existingStage);
            if (beforeNodes[b].nodeType === 1) {
              executeInlineScripts(beforeNodes[b]);
            }
          }
          for (var a = 0; a < afterNodes.length; a += 1) {
            qaEl.appendChild(afterNodes[a]);
            if (afterNodes[a].nodeType === 1) {
              executeInlineScripts(afterNodes[a]);
            }
          }
          preserved = true;
        }
      }
    }

    if (!preserved) {
      qaEl.innerHTML = incomingHtml;
      resetIoPanZoom(getActiveIoStage());
      executeInlineScripts(qaEl);
    }

    if (hasMath) {
      if (mathJaxState === "error") {
        pendingMathTypeset = false;
        document.documentElement.dataset.openstudyMathjax = "error";
      } else {
        pendingMathTypeset = true;
        document.documentElement.dataset.openstudyMathjax = "loading";
        if (mathJaxState === "ready") {
          scheduleMathTypeset();
        }
      }
    } else {
      pendingMathTypeset = false;
      delete document.documentElement.dataset.openstudyMathjax;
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

  function isInteractiveElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isEditableTarget(el)) return true;
    var tag = el.tagName;
    if (tag === "BUTTON" || tag === "A" || tag === "DETAILS" || tag === "SUMMARY") {
      return true;
    }
    if ((tag === "AUDIO" || tag === "VIDEO") && el.hasAttribute("controls")) {
      return true;
    }
    var role = el.getAttribute("role");
    if (
      role === "button" ||
      role === "link" ||
      role === "textbox" ||
      role === "checkbox" ||
      role === "radio" ||
      role === "switch" ||
      role === "slider" ||
      role === "combobox" ||
      role === "listbox" ||
      role === "menuitem" ||
      role === "tab"
    ) {
      return true;
    }
    if (el.hasAttribute("tabindex")) {
      var ti = Number(el.getAttribute("tabindex"));
      if (Number.isFinite(ti) && ti >= 0) return true;
    }
    return false;
  }

  function isElementRendered(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    if (typeof window.getComputedStyle === "function") {
      var style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
      return false;
    }
    return true;
  }

  function hasReadableContent(el) {
    if (!el || el.nodeType !== 1) return false;
    if ((el.textContent || "").trim().length > 0) return true;
    return Boolean(el.querySelector("img,svg,video,audio,code,math,mjx-container"));
  }

  function findFirstVisibleCloze(container) {
    if (!container) return null;
    var selectors = [".cloze[data-ordinal]", ".cloze"];
    for (var s = 0; s < selectors.length; s += 1) {
      var nodes = container.querySelectorAll(selectors[s]);
      for (var i = 0; i < nodes.length; i += 1) {
        var node = nodes[i];
        if (isElementRendered(node) && !isInteractiveElement(node) && hasReadableContent(node)) {
          return node;
        }
      }
    }
    return null;
  }

  function stripReadingFocusAttrs(el) {
    if (!el) return;
    el.removeAttribute("data-openstudy-reading-focus");
    if (el.getAttribute("data-openstudy-added-tabindex") === "true") {
      el.removeAttribute("tabindex");
      el.removeAttribute("data-openstudy-added-tabindex");
    }
  }

  function reportReadingFocus(active) {
    var next = Boolean(active);
    if (next === readingFocusReported) return;
    readingFocusReported = next;
    if (port) {
      port.postMessage({ type: "readingFocusChange", active: next });
    }
  }

  function clearPendingReadingFocus() {
    if (!pendingRestoreReadingFocusEl) return;
    var pending = pendingRestoreReadingFocusEl;
    pendingRestoreReadingFocusEl = null;
    if (pending !== activeReadingFocusEl) {
      stripReadingFocusAttrs(pending);
    }
  }

  function clearReadingFocus(notify) {
    if (!activeReadingFocusEl) {
      if (notify) reportReadingFocus(false);
      return;
    }
    var prev = activeReadingFocusEl;
    activeReadingFocusEl = null;
    stripReadingFocusAttrs(prev);
    if (notify) reportReadingFocus(false);
  }

  function syncReadingFocusAfterRender() {
    if (
      activeReadingFocusEl &&
      (!activeReadingFocusEl.isConnected || document.activeElement !== activeReadingFocusEl)
    ) {
      clearReadingFocus(true);
    }
    if (
      pendingRestoreReadingFocusEl &&
      (!pendingRestoreReadingFocusEl.isConnected || !isElementRendered(pendingRestoreReadingFocusEl))
    ) {
      clearPendingReadingFocus();
    }
  }

  function focusReadingTarget(candidates, options) {
    var list = Array.isArray(candidates) ? candidates : [candidates];
    var forceRefocus = Boolean(options && options.forceRefocus);
    clearPendingReadingFocus();
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (!el || typeof el.focus !== "function" || !el.isConnected || !isElementRendered(el)) {
        continue;
      }
      if (activeReadingFocusEl && activeReadingFocusEl !== el) {
        clearReadingFocus(false);
      }
      if (!el.hasAttribute("tabindex") && !isInteractiveElement(el)) {
        el.setAttribute("tabindex", "-1");
        el.setAttribute("data-openstudy-added-tabindex", "true");
      }
      el.setAttribute("data-openstudy-reading-focus", "true");
      activeReadingFocusEl = el;
      if (forceRefocus && document.activeElement === el) {
        isRefocusingReadingTarget = true;
        try {
          if (typeof el.blur === "function") el.blur();
        } finally {
          isRefocusingReadingTarget = false;
        }
      }
      try {
        el.focus({ preventScroll: true });
      } catch (_) {
        el.focus();
      }
      if (document.activeElement === el) {
        reportReadingFocus(true);
        return true;
      }
      clearReadingFocus(false);
    }
    clearReadingFocus(true);
    return false;
  }

  function findFirstReadableSibling(startNode) {
    var node = startNode;
    while (node) {
      if (node.nodeType === 3) {
        if ((node.textContent || "").trim().length > 0) {
          return { kind: "text" };
        }
        node = node.nextSibling;
        continue;
      }
      if (node.nodeType === 8) {
        node = node.nextSibling;
        continue;
      }
      if (node.nodeType === 1) {
        var tag = node.tagName;
        if (tag === "BR" || tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE") {
          node = node.nextSibling;
          continue;
        }
        if (!isElementRendered(node)) {
          node = node.nextSibling;
          continue;
        }
        if (isInteractiveElement(node)) {
          return { kind: "interactive" };
        }
        if (hasReadableContent(node)) {
          return { kind: "element", el: node };
        }
      }
      node = node.nextSibling;
    }
    return { kind: "none" };
  }

  function findRevealFocusTargets() {
    var ioStage = getActiveIoStage();
    var anchor = document.getElementById("answer");
    if (!anchor) {
      return [findFirstVisibleCloze(qaEl), ioStage, qaEl];
    }
    if (anchor.tagName !== "HR") {
      if (isElementRendered(anchor) && !isInteractiveElement(anchor)) {
        return [anchor, qaEl];
      }
      var afterAnchor = findFirstReadableSibling(anchor.nextSibling);
      if (afterAnchor.kind === "element") {
        return [afterAnchor.el, qaEl];
      }
      return [ioStage, qaEl];
    }
    var following = findFirstReadableSibling(anchor.nextSibling);
    if (following.kind === "element") {
      return [following.el, anchor, qaEl];
    }
    if (following.kind === "text" || following.kind === "interactive") {
      return [anchor, qaEl];
    }
    // Nothing readable follows <hr id="answer"> (e.g. Image Occlusion with empty Back Extra/Comments):
    // target the content above it instead of the trailing separator.
    return [ioStage, qaEl];
  }

  function focusTypeInput() {
    clearPendingReadingFocus();
    clearReadingFocus(true);
    var input = document.querySelector("[data-openstudy-type-input]");
    if (input && typeof input.focus === "function") {
      input.focus();
    }
  }

  function scrollTypeInputIntoView() {
    var input = document.querySelector("[data-openstudy-type-input]");
    if (input && typeof input.scrollIntoView === "function") {
      input.scrollIntoView({ block: "center", behavior: "auto" });
    }
  }

  function scrollToAnswerAnchor(shouldScroll) {
    var anchor = document.getElementById("answer");
    if (!anchor) {
      return { hasAnswerAnchor: false, answerOffsetTop: null };
    }
    var scrollingEl = document.scrollingElement || document.documentElement;
    var scrollTop = scrollingEl ? scrollingEl.scrollTop : 0;
    var offsetTop = Math.max(0, Math.round(anchor.getBoundingClientRect().top + scrollTop));
    if (shouldScroll) {
      var reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (scrollingEl && scrollingEl.scrollHeight > scrollingEl.clientHeight + 1) {
        window.scrollTo({ top: offsetTop, behavior: reducedMotion ? "auto" : "smooth" });
      }
    }
    return { hasAnswerAnchor: true, answerOffsetTop: offsetTop };
  }

  function revealHintWrapper(wrapper) {
    if (!wrapper) return null;
    var content = wrapper.querySelector("[data-openstudy-hint-content]");
    var hintBtn = wrapper.querySelector("[data-openstudy-hint-toggle]");
    if (!content || !content.hidden) {
      return null;
    }
    content.hidden = false;
    var label = "";
    if (hintBtn) {
      label = (hintBtn.textContent || "").trim();
      hintBtn.setAttribute("aria-expanded", "true");
      hintBtn.hidden = true;
    }
    reportHeight(true);
    var remaining = qaEl
      ? qaEl.querySelectorAll("[data-openstudy-hint] [data-openstudy-hint-content][hidden]").length
      : 0;
    if (port) {
      port.postMessage({
        type: "hintRevealed",
        label: label || "Hint",
        remainingHidden: remaining
      });
    }
    return { label: label || "Hint", remainingHidden: remaining };
  }

  function revealNextHint() {
    if (!qaEl) return false;
    var wrappers = qaEl.querySelectorAll("[data-openstudy-hint]");
    for (var i = 0; i < wrappers.length; i += 1) {
      var content = wrappers[i].querySelector("[data-openstudy-hint-content]");
      if (content && content.hidden) {
        revealHintWrapper(wrappers[i]);
        return true;
      }
    }
    return false;
  }

  function isEditableTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return false;
  }

  var SINGLE_KEY_SHORTCUTS = new Set([
    " ", "Enter", "1", "2", "3", "4", "p", "P", "r", "R", "e", "E", "i", "I", "h", "H", "-", "=", "@", "!", "?", "Escape"
  ]);
  var G_CHORD_SECOND_KEYS = new Set(["d", "D", "b", "B", "s", "S", "y", "Y", "t", "T"]);
  var gChordExpiresAt = 0;

  document.addEventListener("error", function (event) {
    if (!port) return;
    var target = event.target;
    if (!target || target.nodeType !== 1 || !qaEl || !qaEl.contains(target)) return;
    var tag = target.tagName;
    if (tag === "IMG" || tag === "VIDEO" || tag === "AUDIO") {
      port.postMessage({
        type: "mediaError",
        tagName: tag,
        src: target.getAttribute("src") || ""
      });
    }
  }, true);

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;

    var ioToggleBtn = target.closest("[data-openstudy-io-toggle-masks]");
    if (ioToggleBtn) {
      toggleIoMasks();
      return;
    }

    var ioZoomInBtn = target.closest("[data-openstudy-io-zoom-in]");
    if (ioZoomInBtn) {
      ioPanZoom.scale = Math.min(5, ioPanZoom.scale * 1.25);
      applyIoPanZoom(getActiveIoStage());
      return;
    }

    var ioZoomOutBtn = target.closest("[data-openstudy-io-zoom-out]");
    if (ioZoomOutBtn) {
      ioPanZoom.scale = Math.max(1, ioPanZoom.scale / 1.25);
      applyIoPanZoom(getActiveIoStage());
      return;
    }

    var ioZoomResetBtn = target.closest("[data-openstudy-io-zoom-reset]");
    if (ioZoomResetBtn) {
      resetIoPanZoom(getActiveIoStage());
      return;
    }

    var hintBtn = target.closest("[data-openstudy-hint-toggle]");
    if (hintBtn) {
      var wrapper = hintBtn.closest("[data-openstudy-hint]");
      revealHintWrapper(wrapper);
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
      // Every link is handled here: a srcdoc document resolves "#id" against the host page's
      // URL, so following it would navigate the Card frame away (and the host CSP blocks that).
      event.preventDefault();
      // Only a real click opens a link; a Card script cannot open one by calling click().
      if (!event.isTrusted) return;
      if (href.startsWith("#")) {
        var anchorId = decodeURIComponent(href.slice(1));
        var anchorTarget = anchorId ? document.getElementById(anchorId) : null;
        if (anchorTarget) anchorTarget.scrollIntoView();
        return;
      }
      if (port) {
        port.postMessage({ type: "openLink", href: href });
      }
    }
  });

  document.addEventListener("dblclick", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var viewport = target.closest("[data-openstudy-io-viewport]");
    if (!viewport) return;
    var stage = viewport.closest("[data-openstudy-io-stage]");
    if (!stage) return;
    if (ioPanZoom.scale > 1.05) {
      resetIoPanZoom(stage);
    } else {
      ioPanZoom.scale = 2;
      applyIoPanZoom(stage);
    }
  });

  document.addEventListener("wheel", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var viewport = target.closest("[data-openstudy-io-viewport]");
    if (!viewport) return;
    if (!event.ctrlKey && !event.metaKey && ioPanZoom.scale <= 1.005) {
      return;
    }
    event.preventDefault();
    var stage = viewport.closest("[data-openstudy-io-stage]");
    var factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    ioPanZoom.scale = Math.max(1, Math.min(5, ioPanZoom.scale * factor));
    applyIoPanZoom(stage);
  }, { passive: false });

  document.addEventListener("pointerdown", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var viewport = target.closest("[data-openstudy-io-viewport]");
    if (!viewport) {
      if (
        port &&
        swipeEnabled &&
        activeSide === "back" &&
        event.isPrimary !== false &&
        (event.pointerType !== "mouse" || event.button === 0) &&
        ioPanZoom.scale <= 1.005 &&
        ioPanZoom.pointers.size === 0 &&
        !isSwipeSuppressedTarget(target)
      ) {
        iframeSwipe.pointers.add(event.pointerId);
        if (iframeSwipe.pointers.size > 1) {
          if (iframeSwipe.activePointerId !== null) {
            port.postMessage({
              type: "swipeGesture",
              phase: "cancel",
              pointerId: iframeSwipe.activePointerId,
              clientX: event.clientX,
              clientY: event.clientY
            });
            iframeSwipe.activePointerId = null;
          }
          return;
        }
        iframeSwipe.activePointerId = event.pointerId;
        iframeSwipe.originClientX = event.clientX;
        iframeSwipe.originClientY = event.clientY;
        iframeSwipe.originScreenX = event.screenX;
        iframeSwipe.originScreenY = event.screenY;
        if (document.documentElement && typeof document.documentElement.setPointerCapture === "function") {
          try {
            document.documentElement.setPointerCapture(event.pointerId);
          } catch (_) {
            // Ignore pointer capture errors on synthetic events
          }
        }
        port.postMessage({
          type: "swipeGesture",
          phase: "start",
          pointerId: event.pointerId,
          clientX: event.clientX,
          clientY: event.clientY
        });
      }
      return;
    }
    var stage = viewport.closest("[data-openstudy-io-stage]");
    if (!stage) return;

    ioPanZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (ioPanZoom.pointers.size === 2) {
      var pts = Array.from(ioPanZoom.pointers.values());
      var dx = pts[0].x - pts[1].x;
      var dy = pts[0].y - pts[1].y;
      ioPanZoom.pinchStartDist = Math.hypot(dx, dy) || 1;
      ioPanZoom.pinchStartScale = ioPanZoom.scale;
      ioPanZoom.dragPointerId = null;
      reportIoInteractionState();
      return;
    }

    if (ioPanZoom.pointers.size === 1 && ioPanZoom.scale > 1.005) {
      ioPanZoom.dragPointerId = event.pointerId;
      ioPanZoom.dragStartX = event.clientX;
      ioPanZoom.dragStartY = event.clientY;
      ioPanZoom.dragOrigTx = ioPanZoom.tx;
      ioPanZoom.dragOrigTy = ioPanZoom.ty;
      stage.setAttribute("data-openstudy-io-panning", "true");
      reportIoInteractionState();
      if (typeof viewport.setPointerCapture === "function") {
        try {
          viewport.setPointerCapture(event.pointerId);
        } catch (_) {
          // Ignore capture errors on synthetic events
        }
      }
    }
  });

  document.addEventListener("pointermove", function (event) {
    if (iframeSwipe.activePointerId === event.pointerId && port) {
      var movePoint = swipePoint(event);
      if (!swipeEnabled || activeSide !== "back" || ioPanZoom.scale > 1.005 || ioPanZoom.pointers.size > 0) {
        port.postMessage({
          type: "swipeGesture",
          phase: "cancel",
          pointerId: event.pointerId,
          clientX: movePoint.x,
          clientY: movePoint.y
        });
        iframeSwipe.activePointerId = null;
      } else {
        port.postMessage({
          type: "swipeGesture",
          phase: "move",
          pointerId: event.pointerId,
          clientX: movePoint.x,
          clientY: movePoint.y
        });
      }
    }
    if (!ioPanZoom.pointers.has(event.pointerId)) return;
    ioPanZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    var stage = getActiveIoStage();
    if (!stage) return;

    if (ioPanZoom.pointers.size === 2) {
      var pts = Array.from(ioPanZoom.pointers.values());
      var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (ioPanZoom.pinchStartDist > 0) {
        ioPanZoom.scale = Math.max(1, Math.min(5, ioPanZoom.pinchStartScale * (dist / ioPanZoom.pinchStartDist)));
        applyIoPanZoom(stage);
      }
      return;
    }

    if (ioPanZoom.dragPointerId === event.pointerId && ioPanZoom.scale > 1.005) {
      ioPanZoom.tx = ioPanZoom.dragOrigTx + (event.clientX - ioPanZoom.dragStartX);
      ioPanZoom.ty = ioPanZoom.dragOrigTy + (event.clientY - ioPanZoom.dragStartY);
      applyIoPanZoom(stage);
    }
  });

  function endIoPointer(event) {
    iframeSwipe.pointers.delete(event.pointerId);
    if (iframeSwipe.activePointerId === event.pointerId && port) {
      var phase = event.type === "pointercancel" ? "cancel" : "end";
      var endPoint = swipePoint(event);
      port.postMessage({
        type: "swipeGesture",
        phase: phase,
        pointerId: event.pointerId,
        clientX: endPoint.x,
        clientY: endPoint.y
      });
      iframeSwipe.activePointerId = null;
    }
    ioPanZoom.pointers.delete(event.pointerId);
    if (ioPanZoom.dragPointerId === event.pointerId) {
      ioPanZoom.dragPointerId = null;
      var stage = getActiveIoStage();
      if (stage) {
        stage.removeAttribute("data-openstudy-io-panning");
      }
    }
    reportIoInteractionState();
  }

  document.addEventListener("pointerup", endIoPointer);
  document.addEventListener("pointercancel", endIoPointer);
  window.addEventListener("blur", function () {
    if (iframeSwipe.activePointerId !== null && port) {
      port.postMessage({
        type: "swipeGesture",
        phase: "cancel",
        pointerId: iframeSwipe.activePointerId,
        clientX: 0,
        clientY: 0
      });
    }
    iframeSwipe.activePointerId = null;
    iframeSwipe.pointers.clear();
  });

  document.addEventListener("input", function (event) {
    var target = event.target;
    if (!port || !target || typeof target.matches !== "function") return;
    if (target.matches("[data-openstudy-type-input]")) {
      port.postMessage({ type: "typeInput", value: target.value || "" });
    }
  });

  function forwardShortcut(event) {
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

  document.addEventListener("focusin", function (event) {
    if (isRefocusingReadingTarget) return;
    if (activeReadingFocusEl && event.target !== activeReadingFocusEl) {
      clearReadingFocus(true);
    }
    if (pendingRestoreReadingFocusEl && event.target !== pendingRestoreReadingFocusEl) {
      clearPendingReadingFocus();
    }
  });
  document.addEventListener("focusout", function (event) {
    if (isRefocusingReadingTarget) return;
    if (
      activeReadingFocusEl &&
      event.target === activeReadingFocusEl &&
      event.relatedTarget !== activeReadingFocusEl
    ) {
      if (!event.relatedTarget) {
        // Focus left the iframe (e.g. a host dialog or window blur); keep the target focusable
        // so returning focus to the iframe restores the reader's position cleanly.
        pendingRestoreReadingFocusEl = activeReadingFocusEl;
        activeReadingFocusEl = null;
        reportReadingFocus(false);
      } else {
        clearPendingReadingFocus();
        clearReadingFocus(true);
      }
    }
  });
  window.addEventListener("focus", function () {
    if (
      pendingRestoreReadingFocusEl &&
      pendingRestoreReadingFocusEl.isConnected &&
      (!document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === document.documentElement)
    ) {
      var target = pendingRestoreReadingFocusEl;
      pendingRestoreReadingFocusEl = null;
      focusReadingTarget([target, qaEl], { forceRefocus: false });
    }
  });

  document.addEventListener("keydown", function (event) {
    if (!port || event.defaultPrevented) return;
    var target = event.target;
    var mod = Boolean(event.metaKey || event.ctrlKey);
    var lower = (event.key || "").toLowerCase();

    // Global Command Palette (Cmd/Ctrl+K) works even when focused inside card inputs
    var isCommandPalette = mod && !event.altKey && !event.shiftKey && (lower === "k" || event.code === "KeyK");
    if (isCommandPalette) {
      event.preventDefault();
      forwardShortcut(event);
      return;
    }

    if (target && typeof target.matches === "function" && target.matches("[data-openstudy-type-input]")) {
      if (event.key === "Enter" && !mod && !event.altKey) {
        event.preventDefault();
        port.postMessage({ type: "typeSubmit", value: target.value || "" });
      } else if (event.key === "Escape") {
        target.blur();
        forwardShortcut(event);
      }
      return;
    }

    if (isEditableTarget(target) || isEditableTarget(document.activeElement)) {
      if (event.key === "Escape") {
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        forwardShortcut(event);
      }
      return;
    }

    if (target && target.nodeType === 1 && (target.tagName === "BUTTON" || target.tagName === "A")) {
      if (event.key === "Enter" || event.key === " ") {
        return;
      }
    }

    // In-card H reveals the next hidden hint directly (and reports hintRevealed to host)
    if (!mod && !event.altKey && (event.key === "h" || event.key === "H")) {
      event.preventDefault();
      revealNextHint();
      return;
    }

    // In-card G toggles Image Occlusion masks on Back when an IO stage is active;
    // otherwise starts Global g-chord and forwards to host
    if (!mod && !event.altKey && (event.key === "g" || event.key === "G")) {
      if (activeSide === "back" && getActiveIoStage()) {
        event.preventDefault();
        toggleIoMasks();
        return;
      }
      gChordExpiresAt = Date.now() + 1000;
      event.preventDefault();
      forwardShortcut(event);
      return;
    }

    // Second key of a Global g-chord (g d, g b, g s, g y, g t)
    if (!mod && !event.altKey && Date.now() <= gChordExpiresAt && G_CHORD_SECOND_KEYS.has(event.key)) {
      gChordExpiresAt = 0;
      event.preventDefault();
      forwardShortcut(event);
      return;
    }

    var isUndo = mod && !event.altKey && !event.shiftKey && (lower === "z" || event.code === "KeyZ");
    var isTrashNote = mod && !event.altKey && !event.shiftKey && event.key === "Backspace";
    var isSetDueDate = mod && !event.altKey && event.shiftKey && (lower === "d" || event.code === "KeyD");
    var isResetCard = mod && event.altKey && !event.shiftKey && (lower === "n" || event.code === "KeyN");
    var isSingleStudyOrGlobalKey = !mod && !event.altKey && SINGLE_KEY_SHORTCUTS.has(event.key);

    if (isUndo || isTrashNote || isSetDueDate || isResetCard || isSingleStudyOrGlobalKey) {
      event.preventDefault();
      forwardShortcut(event);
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
      iframeSwipe.activePointerId = null;
      iframeSwipe.pointers.clear();
      if (typeof msg.swipeEnabled === "boolean") {
        swipeEnabled = msg.swipeEnabled;
      }
      applyTheme(msg.resolvedTheme, msg.themeTokens);
      var face = offlineFace(msg);
      renderHtml(face.html, face.css, Boolean(msg.hasMath), true);
      document.documentElement.dataset.openstudySide = "front";
      syncBodySwipeClass();
      reportIoInteractionState();
      if (msg.autoFocusTypeInput) {
        focusTypeInput();
      } else if (msg.autoFocusFront) {
        focusReadingTarget([qaEl], { forceRefocus: false });
      } else {
        syncReadingFocusAfterRender();
      }
      var frontHeight = measureHeight();
      lastReportedHeight = frontHeight;
      port.postMessage({ type: "mounted", side: "front", height: frontHeight });
      requestAnimationFrame(function () { reportHeight(false); });
    } else if (msg.type === "revealBack") {
      activeSide = "back";
      iframeSwipe.activePointerId = null;
      iframeSwipe.pointers.clear();
      var backFace = offlineFace(msg);
      renderHtml(backFace.html, backFace.css, Boolean(msg.hasMath), true);
      document.documentElement.dataset.openstudySide = "back";
      syncBodySwipeClass();
      reportIoInteractionState();
      var backHeight = measureHeight();
      lastReportedHeight = backHeight;
      var scrollInternally = msg.scrollToAnswerInternally !== false;
      var anchorInfo = scrollToAnswerAnchor(scrollInternally);
      if (msg.focusOnReveal) {
        focusReadingTarget(findRevealFocusTargets(), { forceRefocus: true });
      } else {
        syncReadingFocusAfterRender();
      }
      port.postMessage({
        type: "backRendered",
        height: backHeight,
        hasAnswerAnchor: anchorInfo.hasAnswerAnchor,
        answerOffsetTop: anchorInfo.answerOffsetTop
      });
      requestAnimationFrame(function () {
        if (scrollInternally) {
          scrollToAnswerAnchor(true);
        }
        reportHeight(false);
      });
    } else if (msg.type === "setSwipeEnabled") {
      swipeEnabled = Boolean(msg.enabled);
      syncBodySwipeClass();
    } else if (msg.type === "scrollTypeInputIntoView") {
      scrollTypeInputIntoView();
    } else if (msg.type === "toggleIoMasks") {
      toggleIoMasks();
    } else if (msg.type === "revealNextHint") {
      revealNextHint();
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
