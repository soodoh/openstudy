# Collection isolation

- [`server/collection-isolation/`](../../apps/web/src/server/collection-isolation/) seeds two Users and checks every entry point: runtime handle methods, Collection commands (every online command, run through a Collection context with `commandsAs`), Pending Change versions, `/api/v1` operations, Media Asset capability URLs, and Anki export.
- Naming the other User's item must answer exactly as a missing item, with IDs redacted, and leave both Collections unchanged.
- Reusing an Instance-unique ID that another User owns must answer exactly as reusing your own.
- IDs are unique across the Instance, so creating an item with an ID another User holds fails with `ENTITY_ALREADY_EXISTS`.
- This is an accepted limitation, not a leak to close with per-Collection keys: clients generate random UUIDs, so a collision means the caller already knew the ID, and the refusal reveals only that some User holds it, never whose item it is or what it contains.
- Each matrix is keyed by the full list of methods, command types, versions, or operations, so typechecking or the coverage test fails until a new one is probed or given a reason.
- Routes and server functions cannot act as another User: no member of `InstanceRuntimeHandle` or of the session-bound handles takes a User or a Media viewer, and the only binder routes can reach is `admit`, which reads the session cookie.
- `InstanceRuntime.actAs` binds a User without a session for tests and in-process tooling; it lives in `runtime.ts`, which route-reachable modules cannot import.
- No ingress accepts a raw domain command except Pending Change upload (`POST /api/collection/sync`), which accepts only a `SupportedPendingChange`; every other command runs from a service.
- The runtime matrix ([`app-runtime.test.ts`](../../apps/web/src/server/collection-isolation/app-runtime.test.ts)) probes Alice's bound `CollectionHandle` with Bob's IDs and classifies every member of each handle.
- Every command a service runs goes through `ctx.run`, which always passes the context's User as `actorUserId`, and the `collection*` capability constructors open that context from the bound User, so a service never chooses whose Collection it acts on.
- Route-level behaviour is tested through the app API harness, which sends requests through the same handlers the route files bind.
