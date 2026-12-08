import { randomUUID } from "node:crypto";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionByUserId,
  hasMissingBuiltInNoteTypes,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandResult,
} from "@openstudy/domain";

export interface CommandRunOptions {
  /** Trimmed; empty or absent gets a new UUID. Pass the client's ID so a retry replays. */
  readonly operationId?: string;
  /** Absent means null (no Collection-wide revision check). */
  readonly baseRevision?: number | null;
  /** Overrides the context's request time for this command (tests, offline answer times). */
  readonly now?: number;
}

/** One User's Collection, resolved for one call. */
export interface CollectionContext {
  readonly database: OpenStudyDatabase;
  readonly userId: string;
  readonly collectionId: string;
  /** Request time (epoch ms): the default `now` of every command `run` executes. */
  readonly now: number;
  /**
   * Runs one domain command in this Collection as this User. The envelope always names
   * `collectionId`, and `actorUserId` is always `userId`, so a context cannot write to another
   * User's Collection. Inside a transaction (`atomically`, `runConditionalWrite`, another
   * command) it nests as a savepoint.
   */
  run(command: DomainCommand, options?: CommandRunOptions): DomainCommandResult;
  /**
   * Runs `work` in one immediate transaction, or a savepoint when nested. A returned result
   * with `ok: false` rolls back everything `work` wrote and is returned unchanged. A throw
   * rolls back and rethrows.
   */
  atomically<R extends { readonly ok: boolean }>(work: () => R): R;
}

export interface CollectionAccessRefused {
  readonly ok: false;
  readonly code: "FORBIDDEN";
  readonly message: "Active User required.";
}

export const COLLECTION_ACCESS_REFUSED: CollectionAccessRefused = Object.freeze({
  ok: false,
  code: "FORBIDDEN",
  message: "Active User required.",
});

export function readUserAccessStatus(
  database: OpenStudyDatabase,
  userId: string,
): "missing" | "active" | "disabled" {
  const row = database.sqlite
    .query<{ disabled_at: number | null }, [string]>(
      "SELECT disabled_at FROM user WHERE id = ? LIMIT 1",
    )
    .get(userId);
  return !row ? "missing" : row.disabled_at === null ? "active" : "disabled";
}

export function isUserActive(database: OpenStudyDatabase, userId: string): boolean {
  return readUserAccessStatus(database, userId) === "active";
}

/** Carries a failed result out of a transaction callback so the transaction rolls back. */
class RollbackWith {
  constructor(readonly result: unknown) {}
}

/**
 * Resolves the User's Collection for one call: refuses a missing or disabled User; seeds a
 * missing Collection; repairs missing built-in Note Types. May write (seeding). Never cache the
 * context across requests: an Anki Replace import can rotate Collection state, and a stale
 * context fails closed because `run` is actor-checked.
 */
export function openCollectionContext(
  database: OpenStudyDatabase,
  userId: string,
  options?: { readonly now?: number },
): { readonly ok: true; readonly context: CollectionContext } | CollectionAccessRefused {
  if (!isUserActive(database, userId)) return COLLECTION_ACCESS_REFUSED;
  const existing = getCollectionByUserId(database, userId);
  let collectionId: string;
  if (existing) {
    if (hasMissingBuiltInNoteTypes(database, existing.id)) {
      ensureUserCollectionSeeded(database, userId);
    }
    collectionId = existing.id;
  } else {
    collectionId = ensureUserCollectionSeeded(database, userId).collectionId;
  }
  const now = options?.now ?? Date.now();

  const context: CollectionContext = Object.freeze({
    database,
    userId,
    collectionId,
    now,
    run(command: DomainCommand, runOptions?: CommandRunOptions): DomainCommandResult {
      return executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: runOptions?.operationId?.trim() || randomUUID(),
          collectionId,
          baseRevision: runOptions?.baseRevision ?? null,
          command,
        },
        { actorUserId: userId, now: runOptions?.now ?? now },
      );
    },
    atomically<R extends { readonly ok: boolean }>(work: () => R): R {
      try {
        return database.sqlite
          .transaction((): R => {
            const result = work();
            if (!result.ok) throw new RollbackWith(result);
            return result;
          })
          .immediate();
      } catch (error) {
        if (error instanceof RollbackWith) return error.result as R;
        throw error;
      }
    },
  });
  return { ok: true, context };
}
