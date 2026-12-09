# Better Auth v1.7 server invariants (`apps/web/src/server/auth.ts`)

- **`hooks.before` receives route templates**: `ctx.path` is the route pattern (e.g. `"/callback/:id"`), not the concrete URL (`"/callback/oidc"`). Match the template and inspect `ctx.params?.id`.
- **`databaseHooks.*.update.before` merges return values**: Better Auth spreads `{ ...actualData, ...result.data }`. To strip a field from an `UPDATE`, explicitly assign `field: undefined` rather than using `delete`.
- **Active-User enforcement**: Better Auth's `getSessionFromCtx` calls `getSession()` directly, bypassing `/get-session`'s `hooks.after`. Enforce live `user.disabled_at IS NULL` in `hooks.before` via `ctx.getSignedCookie(...)` + SQLite lookup across authenticated endpoints, as well as in `getActiveSession` and `databaseHooks.session.create.before`.
- **Reset-password token fallback**: Better Auth resolves `ctx.body.token || ctx.query?.token` (truthy fallback), so treat empty strings `""` as absent when inspecting reset tokens in hooks.
