import { describe, expect, test } from "bun:test";
import { MATHJAX_SKIP_HTML_TAGS } from "@openstudy/card-runtime";
import {
  buildCardSandboxCsp,
  buildCardSandboxSrcdoc,
  CARD_SANDBOX_POLICY,
  validateExternalHref,
} from "./card-sandbox";

describe("card-sandbox protocol & security helpers", () => {
  test("exports strict opaque-origin sandbox policy (allow-scripts only, no allow-same-origin or allow-popups)", () => {
    expect(CARD_SANDBOX_POLICY).toBe("allow-scripts");
    expect(CARD_SANDBOX_POLICY).not.toContain("allow-same-origin");
    expect(CARD_SANDBOX_POLICY).not.toContain("allow-popups");
  });

  test("buildCardSandboxCsp produces zero-exfiltration CSP directives", () => {
    const csp = buildCardSandboxCsp();

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("img-src blob: data:");
    expect(csp).toContain("media-src blob: data:");
    expect(csp).toContain("font-src blob: data:");
    expect(csp).not.toContain("https:");

    const withOrigin = buildCardSandboxCsp({
      allowedMediaOrigin: "https://study.example.org/ignored",
    });
    expect(withOrigin).toContain("img-src blob: data: https://study.example.org/api/media/;");
    expect(withOrigin).toContain("connect-src 'none'");

    // Rejects unsafe media origin strings
    const withBadOrigin = buildCardSandboxCsp({ allowedMediaOrigin: "javascript:alert(1)" });
    expect(withBadOrigin).not.toContain("javascript:");
    expect(withBadOrigin).toContain("img-src blob: data:;");
  });

  test("validateExternalHref permits only http:, https:, and mailto: schemes", () => {
    expect(validateExternalHref("https://openstudy.example/docs?q=1")).toBe(
      "https://openstudy.example/docs?q=1",
    );
    expect(validateExternalHref("http://localhost:3000/help")).toBe("http://localhost:3000/help");
    expect(validateExternalHref("mailto:support@openstudy.example")).toBe(
      "mailto:support@openstudy.example",
    );

    expect(validateExternalHref("javascript:alert(1)")).toBeNull();
    expect(validateExternalHref("JAVASCRIPT:alert(1)")).toBeNull();
    expect(validateExternalHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(validateExternalHref("vbscript:msgbox(1)")).toBeNull();
    expect(validateExternalHref("file:///etc/passwd")).toBeNull();
    expect(validateExternalHref("blob:https://example.com/123")).toBeNull();
    expect(validateExternalHref("")).toBeNull();
    expect(validateExternalHref("not a url")).toBeNull();
  });

  test("buildCardSandboxSrcdoc embeds CSP, nonce, .card/.nightMode, sessionStorage shim, and template CSS slot", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-abc-123",
      resolvedTheme: "dark",
      themeTokens: {
        "--card": "oklch(0.2 0.01 255)",
        "--card-foreground": "oklch(0.96 0.005 255)",
      },
    });

    expect(srcdoc).toContain('http-equiv="Content-Security-Policy"');
    expect(srcdoc).toContain("connect-src &#39;none&#39;");
    expect(srcdoc).toContain('"nonce-abc-123"');
    expect(srcdoc).toContain('class="card nightMode dark"');
    expect(srcdoc).toContain("sessionStorage");
    expect(srcdoc).not.toContain('Object.defineProperty(window, "localStorage"');
    expect(srcdoc).toContain('id="openstudy-template-css"');
    expect(srcdoc).toContain('id="qa"');
    expect(srcdoc).toContain("refreshMediaUrls");
    expect(srcdoc).toContain("applyMediaUrlReplacements");
    expect(srcdoc).toContain('"p", "P"');
    expect(srcdoc).toContain(".openstudy-audio-replay");
    expect(srcdoc).toContain(".openstudy-inline-video");
  });

  test("buildCardSandboxSrcdoc configures lazy MessageChannel Blob MathJax with strict \\(\\) / \\[\\] delimiters and blob revocation", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-math-1",
      resolvedTheme: "light",
    });

    // Strict Anki delimiters only; no external CDN URLs
    expect(srcdoc).toContain('inlineMath: [["\\\\(", "\\\\)"]]');
    expect(srcdoc).toContain('displayMath: [["\\\\[", "\\\\]"]]');
    expect(srcdoc).toContain("processEscapes: false");
    expect(srcdoc).toContain("enableMenu: false");
    expect(srcdoc).toContain("loadMathJax");
    expect(srcdoc).toContain("URL.createObjectURL");
    expect(srcdoc).toContain("URL.revokeObjectURL");
    expect(srcdoc).toContain("typesetPromise");
    expect(srcdoc).toContain(`skipHtmlTags: ${JSON.stringify(MATHJAX_SKIP_HTML_TAGS)}`);
    expect(srcdoc).toContain("pagehide");
    expect(srcdoc).not.toContain('addEventListener("unload"');
    expect(srcdoc).toContain("mjx-container");
    expect(srcdoc).not.toContain("cdn.jsdelivr.net");
    expect(srcdoc).not.toContain("cdnjs.cloudflare.com");
  });

  test("buildCardSandboxSrcdoc owns data-openstudy-mathjax lifecycle transitions across renderHtml, loadMathJaxBundle, and scheduleMathTypeset", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-math-lifecycle",
      resolvedTheme: "light",
    });

    // renderHtml synchronously marks error (preserving prior load failure), loading, or clears attribute for non-math faces
    expect(srcdoc).toMatch(
      /if\s*\(mathJaxState === "error"\)\s*\{\s*pendingMathTypeset = false;\s*document\.documentElement\.dataset\.openstudyMathjax = "error";\s*\}/,
    );
    expect(srcdoc).toContain('document.documentElement.dataset.openstudyMathjax = "loading"');
    expect(srcdoc).toContain("delete document.documentElement.dataset.openstudyMathjax");
    // scheduleMathTypeset fails fast into .catch() -> "error" when typesetPromise is missing
    expect(srcdoc).toContain('throw new Error("MathJax typesetPromise unavailable")');
    // loadMathJaxBundle guards loading/error/ready DOM mutations with pendingMathTypeset so non-math faces are never polluted
    expect(srcdoc).toContain(
      'if (document.documentElement.dataset.openstudyMathjax === "loading")',
    );
    expect(srcdoc).toMatch(
      /script\.onerror = function \(\)\s*\{\s*mathJaxState = "error";\s*if\s*\(pendingMathTypeset\)\s*\{\s*pendingMathTypeset = false;\s*document\.documentElement\.dataset\.openstudyMathjax = "error";\s*\}\s*\};/,
    );
  });

  test("buildCardSandboxSrcdoc embeds prefers-reduced-motion, prefers-contrast, hint reveal (H), mediaError reporting, and full Active Review + Global shortcut forwarding", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-a11y-1",
      resolvedTheme: "light",
    });

    // Motion & contrast media query parity inside opaque iframe
    expect(srcdoc).toContain("@media (prefers-reduced-motion: reduce)");
    expect(srcdoc).toContain("@media (prefers-contrast: more)");
    expect(srcdoc).toContain("prefers-reduced-motion: reduce");
    expect(srcdoc).toContain('behavior: reducedMotion ? "auto" : "smooth"');

    // Hint reveal (H), IO toggle, and media error reporting
    expect(srcdoc).toContain("revealNextHint");
    expect(srcdoc).toContain("hintRevealed");
    expect(srcdoc).toContain("mediaError");

    // Global & Active Review shortcut forwarding (Cmd/Ctrl+K, ?, Escape, chords, Cmd/Ctrl+Shift+D, Cmd/Ctrl+Alt+N, H)
    expect(srcdoc).toContain('"?"');
    expect(srcdoc).toContain('"Escape"');
    expect(srcdoc).toContain('"h", "H"');
    expect(srcdoc).toContain('"KeyK"');
    expect(srcdoc).toContain('"KeyD"');
    expect(srcdoc).toContain('"KeyN"');
  });

  test("buildCardSandboxSrcdoc bridges post-reveal swipe gestures, IO pan/zoom suppression, Type-in scroll-into-view, and 44px touch targets", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-mobile-58",
      resolvedTheme: "light",
    });

    // IO pan/zoom state reporting & post-reveal swipe bridge
    expect(srcdoc).toContain("ioInteractionState");
    expect(srcdoc).toContain("setSwipeEnabled");
    expect(srcdoc).toContain("swipeGesture");
    expect(srcdoc).toContain("scrollTypeInputIntoView");

    // 44px minimum touch hit targets on interactive card controls
    expect(srcdoc).toContain("min-height: 44px");
    // Exposes the actually rendered side on <html> after renderFront / revealBack DOM updates
    expect(srcdoc).toContain('dataset.openstudySide = "front"');
    expect(srcdoc).toContain('dataset.openstudySide = "back"');
  });

  test("buildCardSandboxSrcdoc supports programmatic reading focus on front and reveal targets while keeping valid script syntax", () => {
    const srcdoc = buildCardSandboxSrcdoc({
      nonce: "nonce-sr-278",
      resolvedTheme: "light",
    });

    expect(srcdoc).toContain("[data-openstudy-reading-focus]:focus");
    expect(srcdoc).toContain("autoFocusFront");
    expect(srcdoc).toContain("focusOnReveal");
    expect(srcdoc).toContain("readingFocusChange");
    expect(srcdoc).toContain("findRevealFocusTargets");
    expect(srcdoc).toContain("findFirstVisibleCloze");
    expect(srcdoc).toContain("isElementRendered");
    expect(srcdoc).toContain("READABLE_MEDIA_SELECTOR");
    expect(srcdoc).toContain("el.matches(READABLE_MEDIA_SELECTOR)");
    expect(srcdoc).toContain("hasReadableContent");
    expect(srcdoc).toContain("focusReadingTarget");
    expect(srcdoc).toContain('msg.type === "focusReadingTarget"');
    expect(srcdoc).toContain("syncReadingFocusAfterRender");
    expect(srcdoc).toContain("isRefocusingReadingTarget");
    expect(srcdoc).not.toContain("pendingRestoreReadingFocusEl");
    expect(srcdoc).not.toContain('window.addEventListener("focus"');
    expect(srcdoc).toContain("document.activeElement === el");
    expect(srcdoc).toContain('getAttribute("aria-hidden") === "true"');
    expect(srcdoc).toContain("focusout");
    expect(srcdoc).toContain("pendingShortcuts");

    const scriptMatch = srcdoc.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch?.[1] ?? "")).not.toThrow();
  });
});
