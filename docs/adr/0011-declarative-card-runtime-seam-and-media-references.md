# Unify card generation and rendering behind CardRuntime with openstudy-media:// references

`@openstudy/card-runtime` owns **Card** generation (`listCards`), render preparation (`prepare`), and deterministic evaluation (`grade`) behind one pure, isomorphic, async-capable **interface** dispatched by `NoteType.kind`, with v1 declarative adapters and a clean post-v1 slot for QuickJS-WASM programmable cards. All internal **Media Asset** references inside **Note** fields (`Rich Text`, `Cloze Text`, `[sound:]`) and **Note Type** CSS use the canonical `openstudy-media://<mediaAssetId>` URI scheme. **Note** fields are HTML-sanitized on write, whereas **Card Templates** remain unsanitized and isolated exclusively by the opaque-origin iframe sandbox.

## Considered Options

- **Splitting `listCards` into `@openstudy/domain`**: Keeps rendering separate from generation, but duplicates Mustache conditional and Cloze emptiness rules across two modules and breaks locality across web, offline replica, REST API, and `.apkg` import.
- **Filename-based media URLs or `data-media-id` attributes**: Filenames collide and break immutability/renaming; `data-media-id` attributes do not cover CSS `@font-face` `url(...)` or `[sound:]` references uniformly.
- **Skipping Note field sanitization and relying solely on the iframe sandbox**: Risks host-side XSS in the WYSIWYG editor and browser preview snippets and blurs the boundary between authored content and template code.

## Consequences

- One reference extractor across HTML, `[sound:]`, CSS, and structured **Image Occlusion** `imageAssetId`s governs unused-media garbage collection (including static template assets and **Trash** pins), offline deck preparation, and `.apkg` filename rewriting.
- Every caller (web app, offline sync engine, public REST API, and `.apkg` ACL) shares identical **Card** generation and **Orphaned Card** rules without coupling to DOM or database layers.
- Keeping the seam async-capable lets post-v1 QuickJS-WASM programmable cards plug in without rewriting callers.

Decision details: [Design card runtime, declarative templates, sandbox security & rich authoring](https://github.com/soodoh/openstudy/issues/13).
