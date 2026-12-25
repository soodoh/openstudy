# Collection context

- Every Collection read and write runs on a context from `openCollectionContext(database, userId, { now? })` in [`collection-context.ts`](../../apps/web/src/server/collection-context.ts).
- Opening checks that the User is active (else `FORBIDDEN` "Active User required."), seeds a missing Collection, repairs missing built-in Note Types, and fixes `now` for the call.
- A Collection seeded without a valid time zone (OIDC first sign-in, `create-local-admin`, lazy seeding, an invitation redeemed without one) starts on UTC with `collections.timezone_awaiting_choice` set, until the User saves any time zone, UTC included, online or through a Pending Change.
  - While it is set, `/app` renders only [`TimezoneChoice`](../../apps/web/src/components/timezone-choice.tsx), `executeCollectionCommand` refuses every command the catalog marks `recordsReviews`, and staging an Anki import is refused.
  - A new command that inserts Reviews must set `recordsReviews` in `COMMAND_CATALOG`.
  - Collections from before the marker never have it. The upgrade that added it moves those on UTC to the server's `TZ` once (`moveUtcCollectionsToServerTimezone` in [`migrations.ts`](../../packages/db/src/migrations.ts)).
- Services take the context first and never resolve a Collection or build a command envelope themselves: `ctx.run(command, { operationId?, baseRevision?, now? })` builds the envelope (a new operation ID unless one is given, trimmed; `baseRevision` defaults to `null`) with `actorUserId` set to the context's User, and `ctx.atomically(work)` runs several commands in one immediate SQLite transaction (a savepoint when nested), rolling back on a thrown error or a returned failure.
- `/api/v1` builds its `PublicApiContext` on the same context.
- The one exception is `applyUserOfflineChange`, which replays a Pending Change with the device's own envelope (operation ID and checkpoint).
- A Deck patch (rename, move, Deck Preset and overrides) is one shared `patchCollectionDeck` for the app and `/api/v1`: it runs its steps atomically with suffixed operation IDs (`<operationId>:rename`, `:move`, `:update`) when it has more than one.
