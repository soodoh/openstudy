import {
  containsMathJax,
  OPENSTUDY_MEDIA_SCHEME,
  rewriteMediaAssetUris,
} from "@openstudy/card-runtime";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  buildCardSandboxCsp,
  buildCardSandboxSrcdoc,
  CARD_SANDBOX_POLICY,
  type CardSandboxFrameMessage,
  type CardSandboxHostMessage,
  type CardSandboxMediaBlobs,
  type CardSandboxThemeTokens,
  DEFAULT_DARK_CARD_THEME_TOKENS,
  DEFAULT_LIGHT_CARD_THEME_TOKENS,
  OPENSTUDY_CARD_THEME_TOKENS,
  validateExternalHref,
} from "../lib/card-sandbox";
import { hasOpenModal, subscribeModalStackEmpty } from "../lib/focus-trap";
import { useFrameFocused } from "../lib/frame-focus";
import { loadMathJaxBundleBlob } from "../lib/mathjax";
import type { ResolvedTheme } from "../lib/theme";
import { cn } from "../lib/utils";

export type CardStageSide = "front" | "back";

export interface CardStageShortcutEvent {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export interface CardStageExternalLinkEvent {
  readonly href: string;
}

export interface CardStageBlockedLinkEvent {
  readonly rawHref: string;
}

export interface CardStageAudioEvent {
  readonly index: number;
}

export interface CardStageHintRevealedEvent {
  readonly label: string;
  readonly remainingHidden: number;
}

export interface CardStageMediaErrorEvent {
  readonly tagName: string;
  readonly src: string;
}

export interface CardStageIoInteractionEvent {
  readonly zoomed: boolean;
  readonly panning: boolean;
}

/**
 * Coordinates are iframe-local at `start`; later phases add the pointer's screen-space movement
 * so deltas stay correct while the host scrolls or translates the iframe mid-gesture.
 */
export interface CardStageSwipeGestureEvent {
  readonly phase: "start" | "move" | "end" | "cancel";
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface CardStageHandle {
  toggleIoMasks(): void;
  revealNextHint(): void;
  scrollTypeInputIntoView(): void;
}

export interface CardStageProps {
  /**
   * Stable identity for the active Card instance (e.g. `${cardId}:${seed}`).
   * Changing `cardKey` mounts a fresh opaque `srcdoc` iframe with a new nonce.
   */
  readonly cardKey: string;
  readonly side: CardStageSide;
  /**
   * Front face HTML rendered on mount. Must never contain back-only HTML or expected answers.
   */
  readonly frontHtml: string;
  /**
   * Back face HTML transmitted over `MessageChannel` ONLY when `side === "back"`.
   */
  readonly backHtml?: string | null;
  /**
   * Shared Note Type CSS.
   */
  readonly css?: string;
  /**
   * Optional back-specific CSS override.
   */
  readonly backCss?: string;
  /**
   * Explicit theme override. When omitted, automatically tracks `<html>.dark` / `data-resolved-theme`.
   */
  readonly resolvedTheme?: ResolvedTheme;
  /**
   * Optional same-instance origin allowed for signed capability media URLs.
   */
  readonly allowedMediaOrigin?: string | null;
  /**
   * Optional map of `mediaAssetId -> signed capability URL` used to rewrite
   * `openstudy-media://<id>` references on the host and refresh expiring URLs
   * in-place over `MessageChannel` without remounting the iframe.
   */
  readonly mediaUrls?: Readonly<Record<string, string>>;
  /**
   * Offline Media Asset Blobs keyed by `mediaAssetId`, transferred over `MessageChannel` with each
   * face. The opaque iframe mints and revokes its own `blob:` URLs (ADR-0010). When set, any
   * `openstudy-media://` element without a Blob renders an inline "Media unavailable offline"
   * placeholder instead of loading.
   */
  readonly mediaBlobs?: CardSandboxMediaBlobs;
  /**
   * Optional override URL for the self-hosted MathJax static bundle (defaults to `/mathjax/tex-svg-full.js`).
   */
  readonly mathJaxAssetUrl?: string;
  /**
   * Automatically focus `[data-openstudy-type-input]` when Front mounts.
   */
  readonly autoFocusTypeInput?: boolean;
  /**
   * Move programmatic reading focus to `#qa` inside the opaque iframe when a non-Type-in Front mounts.
   */
  readonly autoFocusFront?: boolean;
  /**
   * Move programmatic reading focus inside the opaque iframe when Back reveals: targets the first
   * readable non-interactive sibling after `<hr id="answer">` (or `#answer` itself when rendered
   * and followed by text or interactive content), or the first visible `.cloze` span,
   * `.openstudy-io-stage`, or `#qa`.
   */
  readonly focusAnswerOnReveal?: boolean;
  /**
   * Enable opt-in post-reveal horizontal swipe forwarding from inside the iframe.
   */
  readonly swipeGesturesEnabled?: boolean;
  /**
   * Minimum iframe height in pixels.
   */
  readonly minHeight?: number;
  /**
   * Optional maximum iframe height in pixels (enables scrolling inside the iframe).
   */
  readonly maxHeight?: number;
  /**
   * Top offset in pixels (or dynamic getter) below which host scrolling aligns `#answer`
   * after Back renders when `maxHeight` is unset. Omit to disable host scrolling.
   */
  readonly answerScrollOffsetTop?: number | (() => number);
  readonly className?: string;
  readonly onHeightChange?: (height: number) => void;
  readonly onTypeInputChange?: (value: string) => void;
  readonly onTypeSubmit?: (value: string) => void;
  readonly onExternalLink?: (event: CardStageExternalLinkEvent) => void;
  readonly onBlockedLink?: (event: CardStageBlockedLinkEvent) => void;
  readonly onShortcut?: (event: CardStageShortcutEvent) => void;
  readonly onPlayAudio?: (event: CardStageAudioEvent) => void;
  readonly onHintRevealed?: (event: CardStageHintRevealedEvent) => void;
  readonly onMediaError?: (event: CardStageMediaErrorEvent) => void;
  readonly onIoInteractionChange?: (event: CardStageIoInteractionEvent) => void;
  readonly onSwipeGesture?: (event: CardStageSwipeGestureEvent) => void;
}

function generateSandboxNonce(): string {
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

function readHostTheme(explicitTheme?: ResolvedTheme): {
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
function hasTransientUserActivation(): boolean {
  return navigator.userActivation?.isActive ?? true;
}

/**
 * Opaque-origin `srcdoc` iframes cannot take focus on their own in Chromium
 * (`focus-without-user-activation` Permissions Policy). Before the host delegates focus,
 * ensure no modal dialog is open so a late handshake never steals focus from it.
 */
function canDelegateReadingFocus(iframe: HTMLIFrameElement | null): boolean {
  if (!iframe || typeof document === "undefined") {
    return false;
  }
  return !hasOpenModal() && !document.querySelector('[role="dialog"], [role="alertdialog"]');
}

function scrollHostToAnswerAnchor(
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

function cancelAnimationFrameRef(rafRef: { current: number | null }): void {
  if (rafRef.current !== null && typeof window !== "undefined") {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }
}

function clampHeight(height: number, minHeight: number, maxHeight?: number): number {
  const withMin = Math.max(minHeight, height);
  return maxHeight !== undefined ? Math.min(maxHeight, withMin) : withMin;
}

function rewriteWithMediaUrls(
  content: string,
  mediaUrls: Readonly<Record<string, string>> | undefined,
): string {
  if (!mediaUrls || !content.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return content;
  }
  return rewriteMediaAssetUris(content, (id) => mediaUrls[id] ?? null);
}

function buildMediaUrlReplacements(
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

const CardStageFrame = forwardRef<CardStageHandle, Omit<CardStageProps, "cardKey">>(
  function CardStageFrame(
    {
      side,
      frontHtml,
      backHtml,
      css = "",
      backCss,
      resolvedTheme: explicitTheme,
      allowedMediaOrigin,
      mediaUrls,
      mediaBlobs,
      mathJaxAssetUrl,
      autoFocusTypeInput = false,
      autoFocusFront = false,
      focusAnswerOnReveal = false,
      swipeGesturesEnabled = false,
      minHeight = 140,
      maxHeight,
      answerScrollOffsetTop,
      className,
      onHeightChange,
      onTypeInputChange,
      onTypeSubmit,
      onExternalLink,
      onBlockedLink,
      onShortcut,
      onPlayAudio,
      onHintRevealed,
      onMediaError,
      onIoInteractionChange,
      onSwipeGesture,
    },
    ref,
  ) {
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const frameFocused = useFrameFocused(iframeRef);
    const portRef = useRef<MessagePort | null>(null);
    const [portReady, setPortReady] = useState(false);
    const [readingFocusActive, setReadingFocusActive] = useState(false);
    const [contentHeight, setContentHeight] = useState<number>(minHeight);
    const answerScrollRafRef = useRef<number | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        toggleIoMasks() {
          const port = portRef.current;
          if (!port) {
            return;
          }
          const msg: CardSandboxHostMessage = { type: "toggleIoMasks" };
          port.postMessage(msg);
        },
        revealNextHint() {
          const port = portRef.current;
          if (!port) {
            return;
          }
          const msg: CardSandboxHostMessage = { type: "revealNextHint" };
          port.postMessage(msg);
        },
        scrollTypeInputIntoView() {
          const port = portRef.current;
          if (!port) {
            return;
          }
          const msg: CardSandboxHostMessage = { type: "scrollTypeInputIntoView" };
          port.postMessage(msg);
        },
      }),
      [],
    );

    // Generate a fresh per-mount cryptographic nonce client-side so SSR hydration never mismatches
    // and Front -> Back / theme updates NEVER reload the iframe.
    const [nonce, setNonce] = useState<string | null>(null);
    useEffect(() => {
      setNonce(generateSandboxNonce());
    }, []);

    const csp = useMemo(() => buildCardSandboxCsp({ allowedMediaOrigin }), [allowedMediaOrigin]);
    const initialThemeSnapshotRef = useRef<{
      resolvedTheme: ResolvedTheme;
      themeTokens: CardSandboxThemeTokens;
    } | null>(null);
    if (nonce !== null && initialThemeSnapshotRef.current === null) {
      initialThemeSnapshotRef.current = readHostTheme(explicitTheme);
    }

    const srcdoc = useMemo(
      () =>
        nonce
          ? buildCardSandboxSrcdoc({
              nonce,
              csp,
              resolvedTheme: initialThemeSnapshotRef.current?.resolvedTheme ?? "light",
              themeTokens: initialThemeSnapshotRef.current?.themeTokens,
            })
          : undefined,
      [nonce, csp],
    );

    // Keep latest props in refs for MessageChannel handlers without re-establishing the channel.
    const latestPropsRef = useRef({
      side,
      frontHtml,
      backHtml,
      css,
      backCss,
      mediaUrls,
      mediaBlobs,
      explicitTheme,
      autoFocusTypeInput,
      autoFocusFront,
      focusAnswerOnReveal,
      swipeGesturesEnabled,
      minHeight,
      maxHeight,
      answerScrollOffsetTop,
      onHeightChange,
      onTypeInputChange,
      onTypeSubmit,
      onExternalLink,
      onBlockedLink,
      onShortcut,
      onPlayAudio,
      onHintRevealed,
      onMediaError,
      onIoInteractionChange,
      onSwipeGesture,
    });
    latestPropsRef.current = {
      side,
      frontHtml,
      backHtml,
      css,
      backCss,
      mediaUrls,
      mediaBlobs,
      explicitTheme,
      autoFocusTypeInput,
      autoFocusFront,
      focusAnswerOnReveal,
      swipeGesturesEnabled,
      minHeight,
      maxHeight,
      answerScrollOffsetTop,
      onHeightChange,
      onTypeInputChange,
      onTypeSubmit,
      onExternalLink,
      onBlockedLink,
      onShortcut,
      onPlayAudio,
      onHintRevealed,
      onMediaError,
      onIoInteractionChange,
      onSwipeGesture,
    };

    // Track last sent front/back payloads, active media URLs, and whether MathJax Blob was sent to this iframe.
    const lastSentFrontRef = useRef<{ html: string; css: string } | null>(null);
    const lastSentBackRef = useRef<{ html: string; css: string } | null>(null);
    const lastSentMediaUrlsRef = useRef<Record<string, string>>({});
    const mathJaxSentRef = useRef(false);
    const pendingInitialFrontFocusRef = useRef(false);

    // Establish nonce-checked MessageChannel handshake once per Card mount.
    useEffect(() => {
      if (!nonce) {
        return;
      }
      let closed = false;

      const handleFrameMessage = (event: MessageEvent<CardSandboxFrameMessage>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") {
          return;
        }
        const callbacks = latestPropsRef.current;

        if (msg.type === "mounted" || msg.type === "resize") {
          if (typeof msg.height === "number" && Number.isFinite(msg.height) && msg.height > 0) {
            setContentHeight(msg.height);
            callbacks.onHeightChange?.(msg.height);
          }
          if (msg.type === "mounted" && pendingInitialFrontFocusRef.current) {
            pendingInitialFrontFocusRef.current = false;
            const iframe = iframeRef.current;
            const port = portRef.current;
            if (
              !closed &&
              !callbacks.autoFocusTypeInput &&
              callbacks.side === "front" &&
              callbacks.autoFocusFront &&
              port &&
              iframe?.isConnected &&
              canDelegateReadingFocus(iframe)
            ) {
              iframe.focus({ preventScroll: true });
              const focusMsg: CardSandboxHostMessage = { type: "focusReadingTarget" };
              port.postMessage(focusMsg);
            }
          }
        } else if (msg.type === "backRendered") {
          if (typeof msg.height === "number" && Number.isFinite(msg.height) && msg.height > 0) {
            setContentHeight(msg.height);
            callbacks.onHeightChange?.(msg.height);
            // Apply the expanded iframe height directly on the DOM node before scheduling host
            // scroll so document scroll height is never clamped by pre-reveal height and
            // equal-height Front -> Back transitions still scroll cleanly.
            if (iframeRef.current) {
              iframeRef.current.style.height = `${clampHeight(msg.height, callbacks.minHeight, callbacks.maxHeight)}px`;
            }
          }
          if (
            callbacks.maxHeight === undefined &&
            callbacks.answerScrollOffsetTop !== undefined &&
            msg.hasAnswerAnchor &&
            msg.answerOffsetTop !== null &&
            typeof window !== "undefined"
          ) {
            cancelAnimationFrameRef(answerScrollRafRef);
            const answerOffsetTop = msg.answerOffsetTop;
            answerScrollRafRef.current = window.requestAnimationFrame(() => {
              answerScrollRafRef.current = null;
              const iframe = iframeRef.current;
              const current = latestPropsRef.current;
              if (
                closed ||
                !iframe?.isConnected ||
                current.side !== "back" ||
                current.maxHeight !== undefined ||
                current.answerScrollOffsetTop === undefined
              ) {
                return;
              }
              const rawOffset =
                typeof current.answerScrollOffsetTop === "function"
                  ? current.answerScrollOffsetTop()
                  : current.answerScrollOffsetTop;
              const scrollOffsetTop = Number.isFinite(rawOffset) ? rawOffset : 0;
              scrollHostToAnswerAnchor(iframe, answerOffsetTop, scrollOffsetTop);
            });
          }
        } else if (msg.type === "typeInput") {
          callbacks.onTypeInputChange?.(msg.value);
        } else if (msg.type === "typeSubmit") {
          callbacks.onTypeSubmit?.(msg.value);
        } else if (msg.type === "openLink") {
          // A Card script can post on its own port, so the host opens a link only while the
          // User's click is still active; otherwise any template could open a tracking URL.
          if (!hasTransientUserActivation()) return;
          const validated = validateExternalHref(msg.href);
          if (validated) {
            if (callbacks.onExternalLink) {
              callbacks.onExternalLink({ href: validated });
            } else {
              window.open(validated, "_blank", "noopener,noreferrer");
            }
          } else {
            callbacks.onBlockedLink?.({ rawHref: msg.href });
          }
        } else if (msg.type === "shortcut") {
          callbacks.onShortcut?.({
            key: msg.key,
            code: msg.code,
            ctrlKey: msg.ctrlKey,
            metaKey: msg.metaKey,
            shiftKey: msg.shiftKey,
            altKey: msg.altKey,
          });
        } else if (msg.type === "playAudio") {
          callbacks.onPlayAudio?.({ index: msg.index });
        } else if (msg.type === "hintRevealed") {
          callbacks.onHintRevealed?.({
            label: msg.label,
            remainingHidden: msg.remainingHidden,
          });
        } else if (msg.type === "mediaError") {
          callbacks.onMediaError?.({
            tagName: msg.tagName,
            src: msg.src,
          });
        } else if (msg.type === "ioInteractionState") {
          callbacks.onIoInteractionChange?.({
            zoomed: Boolean(msg.zoomed),
            panning: Boolean(msg.panning),
          });
        } else if (msg.type === "readingFocusChange") {
          setReadingFocusActive(Boolean(msg.active));
        } else if (msg.type === "swipeGesture") {
          callbacks.onSwipeGesture?.({
            phase: msg.phase,
            pointerId: msg.pointerId,
            clientX: msg.clientX,
            clientY: msg.clientY,
          });
        }
      };

      const handleWindowMessage = (event: MessageEvent) => {
        if (closed || portRef.current) {
          return;
        }
        const iframe = iframeRef.current;
        if (!iframe || event.source !== iframe.contentWindow) {
          return;
        }
        const data = event.data as { type?: string; nonce?: string } | null;
        if (data?.type !== "openstudy:ready" || data.nonce !== nonce) {
          return;
        }

        const channel = new MessageChannel();
        portRef.current = channel.port1;
        channel.port1.onmessage = handleFrameMessage;
        channel.port1.start();

        const props = latestPropsRef.current;
        const hostTheme = readHostTheme(props.explicitTheme);
        const rewrittenFrontHtml = rewriteWithMediaUrls(props.frontHtml, props.mediaUrls);
        // Wait until the iframe confirms `mounted` over MessageChannel before delegating focus:
        // calling `iframe.focus()` before `openstudy:init` runs focuses the iframe while `port`
        // is still null, so shortcuts pressed in that window are dropped instead of forwarded.
        pendingInitialFrontFocusRef.current =
          !props.autoFocusTypeInput &&
          props.side === "front" &&
          Boolean(props.autoFocusFront) &&
          canDelegateReadingFocus(iframe);
        const initialMessage: CardSandboxHostMessage = {
          type: "renderFront",
          html: rewrittenFrontHtml,
          css: rewriteWithMediaUrls(props.css, props.mediaUrls),
          resolvedTheme: hostTheme.resolvedTheme,
          themeTokens: hostTheme.themeTokens,
          autoFocusTypeInput: props.autoFocusTypeInput,
          autoFocusFront: false,
          swipeEnabled: props.swipeGesturesEnabled,
          hasMath: containsMathJax(rewrittenFrontHtml),
          ...(props.mediaBlobs ? { mediaBlobs: props.mediaBlobs } : {}),
        };
        lastSentFrontRef.current = { html: props.frontHtml, css: props.css };
        lastSentMediaUrlsRef.current = { ...(props.mediaUrls ?? {}) };

        iframe.contentWindow?.postMessage({ type: "openstudy:init", nonce, initialMessage }, "*", [
          channel.port2,
        ]);
        setPortReady(true);
      };

      window.addEventListener("message", handleWindowMessage);
      // Ping the iframe in case its inline script fired openstudy:ready before this effect attached.
      iframeRef.current?.contentWindow?.postMessage({ type: "openstudy:ping", nonce }, "*");

      return () => {
        closed = true;
        pendingInitialFrontFocusRef.current = false;
        cancelAnimationFrameRef(answerScrollRafRef);
        window.removeEventListener("message", handleWindowMessage);
        if (portRef.current) {
          try {
            const cleanupMsg: CardSandboxHostMessage = { type: "cleanup" };
            portRef.current.postMessage(cleanupMsg);
          } catch {
            // Ignore if port is already closed
          }
          portRef.current.onmessage = null;
          portRef.current.close();
          portRef.current = null;
        }
      };
    }, [nonce]);

    // Restore silent reading focus inside the opaque iframe after all modal dialogs close
    // without overriding focus restored to a persistent host trigger.
    useEffect(() => {
      return subscribeModalStackEmpty(() => {
        const port = portRef.current;
        const iframe = iframeRef.current;
        const current = latestPropsRef.current;
        const ownsReadingFocus =
          current.side === "back"
            ? Boolean(current.focusAnswerOnReveal)
            : Boolean(current.autoFocusFront) && !current.autoFocusTypeInput;
        if (
          !ownsReadingFocus ||
          !port ||
          !iframe?.isConnected ||
          !canDelegateReadingFocus(iframe)
        ) {
          return;
        }
        const active = document.activeElement;
        if (
          !active ||
          active === document.body ||
          active === document.documentElement ||
          active === iframe
        ) {
          iframe.focus({ preventScroll: true });
          const msg: CardSandboxHostMessage = { type: "focusReadingTarget" };
          port.postMessage(msg);
        }
      });
    }, []);

    // Transmit Front updates (e.g. live preview edits) or Back reveal over the established port.
    useEffect(() => {
      if (side === "front") {
        cancelAnimationFrameRef(answerScrollRafRef);
      }
      const port = portRef.current;
      if (!portReady || !port) {
        return;
      }

      if (side === "back") {
        pendingInitialFrontFocusRef.current = false;
        if (typeof backHtml === "string") {
          const effectiveCss = backCss ?? css;
          if (
            !lastSentBackRef.current ||
            lastSentBackRef.current.html !== backHtml ||
            lastSentBackRef.current.css !== effectiveCss
          ) {
            lastSentBackRef.current = { html: backHtml, css: effectiveCss };
            const latestMediaUrls = latestPropsRef.current.mediaUrls;
            const rewrittenBackHtml = rewriteWithMediaUrls(backHtml, latestMediaUrls);
            const shouldFocusOnReveal =
              Boolean(latestPropsRef.current.focusAnswerOnReveal) &&
              canDelegateReadingFocus(iframeRef.current);
            if (shouldFocusOnReveal) {
              iframeRef.current?.focus({ preventScroll: true });
            }
            const msg: CardSandboxHostMessage = {
              type: "revealBack",
              html: rewrittenBackHtml,
              css: rewriteWithMediaUrls(effectiveCss, latestMediaUrls),
              hasMath: containsMathJax(rewrittenBackHtml),
              scrollToAnswerInternally: maxHeight !== undefined,
              focusOnReveal: shouldFocusOnReveal,
              ...(latestPropsRef.current.mediaBlobs
                ? { mediaBlobs: latestPropsRef.current.mediaBlobs }
                : {}),
            };
            if (latestMediaUrls) {
              lastSentMediaUrlsRef.current = {
                ...lastSentMediaUrlsRef.current,
                ...latestMediaUrls,
              };
            }
            port.postMessage(msg);
          }
        }
        return;
      }

      // side === "front": reset back tracking and send updated front HTML if changed or returning from back
      const wasShowingBack = lastSentBackRef.current !== null;
      lastSentBackRef.current = null;
      if (
        wasShowingBack ||
        !lastSentFrontRef.current ||
        lastSentFrontRef.current.html !== frontHtml ||
        lastSentFrontRef.current.css !== css
      ) {
        lastSentFrontRef.current = { html: frontHtml, css };
        const latestMediaUrls = latestPropsRef.current.mediaUrls;
        const hostTheme = readHostTheme(explicitTheme);
        const rewrittenFrontHtml = rewriteWithMediaUrls(frontHtml, latestMediaUrls);
        const shouldAutoFocusFront =
          wasShowingBack &&
          !autoFocusTypeInput &&
          Boolean(latestPropsRef.current.autoFocusFront) &&
          canDelegateReadingFocus(iframeRef.current);
        if (shouldAutoFocusFront) {
          iframeRef.current?.focus({ preventScroll: true });
        }
        const msg: CardSandboxHostMessage = {
          type: "renderFront",
          html: rewrittenFrontHtml,
          css: rewriteWithMediaUrls(css, latestMediaUrls),
          resolvedTheme: hostTheme.resolvedTheme,
          themeTokens: hostTheme.themeTokens,
          autoFocusTypeInput,
          autoFocusFront: shouldAutoFocusFront,
          swipeEnabled: latestPropsRef.current.swipeGesturesEnabled,
          hasMath: containsMathJax(rewrittenFrontHtml),
          ...(latestPropsRef.current.mediaBlobs
            ? { mediaBlobs: latestPropsRef.current.mediaBlobs }
            : {}),
        };
        if (latestMediaUrls) {
          lastSentMediaUrlsRef.current = {
            ...lastSentMediaUrlsRef.current,
            ...latestMediaUrls,
          };
        }
        port.postMessage(msg);
      }
    }, [
      portReady,
      side,
      frontHtml,
      backHtml,
      css,
      backCss,
      explicitTheme,
      autoFocusTypeInput,
      maxHeight,
    ]);

    // Lazily fetch & transfer bundled MathJax as a Blob over MessageChannel ONLY when the active
    // card face contains MathJax delimiters/environments (ADR-0010).
    const activeFaceHasMath = useMemo(() => {
      if (side === "back") {
        return typeof backHtml === "string" && containsMathJax(backHtml);
      }
      return containsMathJax(frontHtml);
    }, [side, frontHtml, backHtml]);

    useEffect(() => {
      const port = portRef.current;
      if (!portReady || !port || !activeFaceHasMath || mathJaxSentRef.current) {
        return;
      }

      let cancelled = false;
      void loadMathJaxBundleBlob({ assetUrl: mathJaxAssetUrl })
        .then((bundle) => {
          if (cancelled || mathJaxSentRef.current || !portRef.current) {
            return;
          }
          mathJaxSentRef.current = true;
          const msg: CardSandboxHostMessage = {
            type: "loadMathJax",
            bundle,
          };
          portRef.current.postMessage(msg);
        })
        .catch(() => {
          // Leave mathJaxSentRef false so a later retry or card update can recover.
        });

      return () => {
        cancelled = true;
      };
    }, [portReady, activeFaceHasMath, mathJaxAssetUrl]);

    // Refresh expiring signed capability URLs in-place inside the iframe without remounting or losing JS state.
    useEffect(() => {
      const port = portRef.current;
      if (!portReady || !port || !mediaUrls) {
        return;
      }
      const replacements = buildMediaUrlReplacements(lastSentMediaUrlsRef.current, mediaUrls);
      if (replacements.length === 0) {
        return;
      }
      lastSentMediaUrlsRef.current = {
        ...lastSentMediaUrlsRef.current,
        ...mediaUrls,
      };
      const msg: CardSandboxHostMessage = {
        type: "refreshMediaUrls",
        replacements,
      };
      port.postMessage(msg);
    }, [portReady, mediaUrls]);

    // Live swipe-gestures toggle sync over MessageChannel without remounting the iframe.
    useEffect(() => {
      const port = portRef.current;
      if (!portReady || !port) {
        return;
      }
      const msg: CardSandboxHostMessage = {
        type: "setSwipeEnabled",
        enabled: swipeGesturesEnabled,
      };
      port.postMessage(msg);
    }, [portReady, swipeGesturesEnabled]);

    // Live theme sync (.nightMode + OpenStudy tokens) without remounting the iframe.
    useEffect(() => {
      const port = portRef.current;
      if (!portReady || !port) {
        return;
      }

      const pushTheme = () => {
        const hostTheme = readHostTheme(explicitTheme);
        const msg: CardSandboxHostMessage = {
          type: "updateTheme",
          resolvedTheme: hostTheme.resolvedTheme,
          themeTokens: hostTheme.themeTokens,
        };
        port.postMessage(msg);
      };

      pushTheme();

      if (typeof MutationObserver === "undefined" || typeof document === "undefined") {
        return;
      }
      const observer = new MutationObserver(() => {
        pushTheme();
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-resolved-theme", "style"],
      });

      return () => {
        observer.disconnect();
      };
    }, [portReady, explicitTheme]);

    const appliedHeight = clampHeight(contentHeight, minHeight, maxHeight);

    return (
      <section
        aria-label={side === "back" ? "Card back stage" : "Card front stage"}
        className={cn(
          "w-full overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xs",
          className,
        )}
        data-card-side={side}
        tabIndex={-1}
      >
        <iframe
          className="block w-full border-0 bg-transparent transition-none data-[frame-focused=true]:outline-2 data-[frame-focused=true]:-outline-offset-2 data-[frame-focused=true]:outline-ring"
          data-content-height={contentHeight}
          data-frame-focused={frameFocused && !readingFocusActive}
          data-side={side}
          onLoad={() => {
            if (nonce && !portRef.current) {
              iframeRef.current?.contentWindow?.postMessage({ type: "openstudy:ping", nonce }, "*");
            }
          }}
          ref={iframeRef}
          sandbox={CARD_SANDBOX_POLICY}
          srcDoc={srcdoc}
          style={{ height: `${appliedHeight}px` }}
          title={side === "back" ? "Card back" : "Card front"}
        />
      </section>
    );
  },
);

/**
 * Universal opaque-origin `<iframe sandbox="allow-scripts">` card stage host component (ADR-0010).
 * Mounts a fresh `srcdoc` per `cardKey` and transitions Front -> Back inside the same iframe
 * over a nonce-checked `MessageChannel`.
 */
export const CardStage = forwardRef<CardStageHandle, CardStageProps>(function CardStage(
  { cardKey, ...rest },
  ref,
) {
  return <CardStageFrame key={cardKey} ref={ref} {...rest} />;
});
