# App API (`/api/**` outside `/api/v1` and `/api/auth`)

- Each file under `routes/api` is a one-liner: `server: { handlers: appApiHandlers("<its route ID>") }`.
- The operations live in the table in [`server/app-api/`](../../apps/web/src/server/app-api/), one resource module per concern (`decks.ts`, `notes.ts`, `study.ts`, `sync.ts`, `account.ts`, `admin.ts`, ...), registered in `index.ts` (`APP_API_OPERATIONS`).
- Only `app-api/index` may be imported by these route files; the two splat routes, `auth/$.ts` and `v1/$.ts`, forward to `runtime-registry` and import nothing else (`workspace-boundaries.ts`).
- [`pipeline.test.ts`](../../apps/web/src/server/app-api/pipeline.test.ts) checks that every route file is exactly that one-liner and every table path has a file.

- **Declaring an operation** ([`operation.ts`](../../apps/web/src/server/app-api/operation.ts)): `queryOp` answers `200 { [key]: data }` or `{ error }` with the result's status; `mutationOp` answers a command failure with `commandErrorResponse` (`error`, `code`, and any `currentRevision` and `impact`) and a success with `{ ...body, receipt, ...views }`, re-reading the views it names (`overview`, `noteTypes`, `trash`, `noteDetail`) in order and only on success; `customOp` builds its own response (headers, multipart, forwarded runtime calls).
  - `parse` reads the request with `request.json()` (`object`, `whenDeclared`, or `optional`), `request.jsonValue()`, `request.param()`, `readOperation`, `stringArray`, and `mediaUploadForm`, and refuses with `reject(status, message)`.
- **Order** ([`pipeline.ts`](../../apps/web/src/server/app-api/pipeline.ts)): the gate, then the operation's `guard`, then `parse`, then the work.
  - Gates: `none` (the session probe, invitation preview and redeem, and signed Media Asset reads, which authorize by URL signature), `session`, `browser_session` (refuses any `Authorization` header with `401` first, so a PAT cannot manage PATs), and `admin` (`403 { error: "forbidden" }` for a learner).
  - A gate answers `503` (not ready) before `403` (cross-origin) before `401` (no session).
  - `verifyOrigin` defaults to true for every method except `GET`, `HEAD`, and `OPTIONS`; the offline sync pull and snapshot set it on their `GET`s.
  - A thrown `AppApiRejection` answers its own status and body; any other exception propagates, as from a route handler.
- **Tests** call the same handlers a route file binds, in process: `createAppApiHarnessTracker` in [`test-harness.ts`](../../apps/web/src/server/app-api/test-harness.ts) registers the runtime globally, matches a concrete path against the table's `$param` templates, and offers `signedInUser`; `callAppApi(request)` sends a raw `Request` once a runtime is registered.
