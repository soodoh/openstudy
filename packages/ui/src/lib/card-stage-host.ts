import { OPENSTUDY_MEDIA_SCHEME, rewriteMediaAssetUris } from "@openstudy/card-runtime";
import {
  type CardSandboxThemeTokens,
  DEFAULT_DARK_CARD_THEME_TOKENS,
  DEFAULT_LIGHT_CARD_THEME_TOKENS,
  OPENSTUDY_CARD_THEME_TOKENS,
} from "./card-sandbox";
import { hasOpenModal } from "./focus-trap";
import type { ResolvedTheme } from "./theme";

export function generateSandboxNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `nonce-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

export function readHostTheme(explicitTheme?: ResolvedTheme): {
  resolvedTheme: ResolvedTheme;
  themeTokens: CardSandboxThemeTokens;
} {
  if (typeof document === "undefined" || typeof window === "undefined") {
    const resolved = explicitTheme ?? "light";
    return {
      resolvedTheme: resolved,
      themeTokens:
        resolved === "dark" ? DEFAULT_DARK_CARD_THEME_TOKENS : DEFAULT_LIGHT_CARD_THEME_TOKENS,
    };
  }

  const root = document.documentElement;
  const hostTheme: ResolvedTheme =
    root.dataset.resolvedTheme === "dark" || root.classList.contains("dark") ? "dark" : "light";
  const resolvedTheme: ResolvedTheme = explicitTheme ?? hostTheme;

  // If the caller explicitly overrides Light/Dark opposite to the host document theme
  // (e.g. Note Type Editor live preview toggle), apply the canonical palette for that theme
  // instead of leaking the host document's opposite-mode CSS custom properties.
  if (explicitTheme && explicitTheme !== hostTheme) {
    return {
      resolvedTheme,
      themeTokens:
        resolvedTheme === "dark" ? DEFAULT_DARK_CARD_THEME_TOKENS : DEFAULT_LIGHT_CARD_THEME_TOKENS,
    };
  }

  const computed = window.getComputedStyle(root);
  const tokens: Record<string, string> = {};
  for (const token of OPENSTUDY_CARD_THEME_TOKENS) {
    const val = computed.getPropertyValue(token).trim();
    if (val) {
      tokens[token] = val;
    }
  }

  return { resolvedTheme, themeTokens: tokens };
}

/**
 * A click inside the Card frame activates every ancestor document, so the host can tell a
 * User's click from a message a Card script sent on its own. Browsers without the User
 * Activation API fall back to their popup blocker.
 */
export function hasTransientUserActivation(): boolean {
  return navigator.userActivation?.isActive ?? true;
}

/**
 * Opaque-origin `srcdoc` iframes cannot take focus on their own in Chromium
 * (`focus-without-user-activation` Permissions Policy). Before the host delegates focus,
 * ensure no modal dialog is open so a late handshake never steals focus from it.
 */
export function canDelegateReadingFocus(iframe: HTMLIFrameElement | null): boolean {
  if (!iframe || typeof document === "undefined") {
    return false;
  }
  return !hasOpenModal() && !document.querySelector('[role="dialog"], [role="alertdialog"]');
}

export function scrollHostToAnswerAnchor(
  iframe: HTMLIFrameElement,
  answerOffsetTop: number,
  scrollOffsetTop: number,
): void {
  const prefersReducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = prefersReducedMotion ? "auto" : "smooth";
  const iframeRect = iframe.getBoundingClientRect();

  let scrollContainer: HTMLElement | null = iframe.parentElement;
  while (scrollContainer && scrollContainer !== document.documentElement) {
    const style = window.getComputedStyle(scrollContainer);
    const overflowY = style.overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      scrollContainer.scrollHeight > scrollContainer.clientHeight + 1
    ) {
      break;
    }
    scrollContainer = scrollContainer.parentElement;
  }

  if (scrollContainer && scrollContainer !== document.documentElement) {
    const containerRect = scrollContainer.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      scrollContainer.scrollTop +
        (iframeRect.top - containerRect.top) +
        answerOffsetTop -
        scrollOffsetTop,
    );
    scrollContainer.scrollTo({ top: targetTop, behavior });
  } else {
    const targetTop = Math.max(
      0,
      window.scrollY + iframeRect.top + answerOffsetTop - scrollOffsetTop,
    );
    window.scrollTo({ top: targetTop, behavior });
  }
}

export function cancelAnimationFrameRef(rafRef: { current: number | null }): void {
  if (rafRef.current !== null && typeof window !== "undefined") {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }
}

export function clampHeight(height: number, minHeight: number, maxHeight?: number): number {
  const withMin = Math.max(minHeight, height);
  return maxHeight !== undefined ? Math.min(maxHeight, withMin) : withMin;
}

export function rewriteWithMediaUrls(
  content: string,
  mediaUrls: Readonly<Record<string, string>> | undefined,
): string {
  if (!mediaUrls || !content.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return content;
  }
  return rewriteMediaAssetUris(content, (id) => mediaUrls[id] ?? null);
}

export function buildMediaUrlReplacements(
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>> | undefined,
): Array<readonly [string, string]> {
  if (!next) {
    return [];
  }
  const replacements: Array<readonly [string, string]> = [];
  for (const [assetId, nextUrl] of Object.entries(next)) {
    if (!nextUrl) {
      continue;
    }
    const prevUrl = previous[assetId] ?? `${OPENSTUDY_MEDIA_SCHEME}${assetId}`;
    if (prevUrl !== nextUrl) {
      replacements.push([prevUrl, nextUrl]);
    }
  }
  return replacements;
}
