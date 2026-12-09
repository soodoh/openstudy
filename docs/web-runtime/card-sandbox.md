# Card sandbox host & Media Asset capabilities

- Every document that renders a `CardStage` (the SSR root in `__root.tsx`, the offline shell from `vite-offline.ts`, and the story gallery) carries `CARD_HOST_CSP` (`frame-src 'none'`) from `@openstudy/card-runtime`.
  - The iframe sandbox cannot stop a Card from navigating its own frame (`location`, meta refresh, or a link); the embedder's `frame-src` refuses those navigations in every engine, and the `srcdoc` document still loads. A new host page must carry it too.
- The Card frame forwards only trusted link clicks, scrolls `#fragment` links itself (a `srcdoc` document resolves them against the host URL), and the host opens a forwarded link only during transient user activation.
  - Card `img-src`/`media-src`/`font-src` allow the Instance only under `/api/media/`.
- Signed capability URLs (`/api/media/{id}?u&s&exp&sig`) are bound to the browser session that minted them: every fetch checks the live active User and that session (`serveSignedMediaAsset`).
  - Signing out ends that session's capabilities; disabling the User ends all of them.
  - Bound handle methods that mint capabilities sign them for the admitted browser session; `MediaViewer` is internal to `media-service.ts`.
  - [`card-sandbox-security.spec.ts`](../../apps/e2e/tests/card-sandbox-security.spec.ts) is the regression suite.
