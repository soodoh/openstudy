# Render all cards in an opaque iframe with dual-path media and MathJax SVG

Every **Card** face—including built-in Basic, Cloze, and Image Occlusion **Note Types**—renders inside a fresh opaque-origin `<iframe sandbox="allow-scripts">` (no `allow-same-origin` or `allow-popups`) under a zero-external-network CSP, transitioning Front to Back inside that same iframe over a dedicated `MessageChannel`. Online **Media Assets** load through 15-minute HMAC-SHA256 capability URLs that check live **User** status; offline cached/pending **Media Assets** and bundled self-hosted **MathJax (SVG + `mhchem`)** transfer as `Blob`s over `MessageChannel` so the iframe mints same-origin `blob:null/...` URLs. Audio and Web Speech TTS playback stays in the host app.

## Considered Options

- **Hybrid rendering (native React for built-ins, iframe only for imported templates)**: Avoids an in-frame Image Occlusion viewer, but breaks CSS/XSS isolation as soon as a **User** edits their per-User copy of a built-in **Note Type** and splits the rendering path needed for post-v1 programmable cards.
- **Service Worker interception for offline `srcdoc` media & KaTeX**: Lighter bundle size (~300 KB vs. ~1.5–2.5 MiB), but opaque `srcdoc` iframes do not reliably route through the host Service Worker across browsers, KaTeX requires delivering ~20 webfont files into the opaque origin, and KaTeX drops valid Anki MathJax macros and AMS environments.
- **Remounting `srcdoc` on Front → Back reveal**: Simplifies back-side script execution, but flashes Image Occlusion base images and breaks Front → Back JS state used by imported Anki templates.

## Consequences

- Each new **Card** mounts a fresh `srcdoc` iframe so globals never leak across cards, while keeping Front → Back state (plus an ephemeral in-memory `sessionStorage` shim) alive within one review without sending back HTML or Type-in answer keys before reveal.
- Imported decks with external `https://` images, fonts, or tracking pixels are blocked by CSP rather than exfiltrating study data; `<a href>` clicks are forwarded to the host for scheme validation (`http:`/`https:`/`mailto:`) and opened with `noopener,noreferrer`.
- Offline PWA study works identically across Chromium, Firefox, and Safari without depending on Service Worker interception of opaque `srcdoc` frames; missing offline media degrades to an explicit placeholder.

Decision details: [Design card runtime, declarative templates, sandbox security & rich authoring](https://github.com/soodoh/openstudy/issues/13).
