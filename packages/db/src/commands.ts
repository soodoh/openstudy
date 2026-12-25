import { createHash } from "node:crypto";
import {
  type DomainCommand,
  type DomainCommandEnvelope,
  type DomainCommandReceipt,
  type DomainCommandResult,
  validateDomainCommandEnvelope,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { cardActionCommandHandlers } from "./commands/card-actions";
import { collectionPresetCommandHandlers } from "./commands/collection-presets";
import { deckCommandHandlers } from "./commands/decks";
import { filteredDeckCommandHandlers } from "./commands/filtered-decks";
import { mediaCommandHandlers } from "./commands/media";
import { noteTypeCommandHandlers } from "./commands/note-types";
import { noteCommandHandlers } from "./commands/notes";
import { offlineDeckHandlers } from "./commands/offline-deck";
import { offlineRatingHandlers } from "./commands/offline-rating";
import { offlineStudySettingsHandlers } from "./commands/offline-study-settings";
import { offlineTrashHandlers } from "./commands/offline-trash";
import { offlineUndoHandlers } from "./commands/offline-undo";
import { ratingCommandHandlers } from "./commands/rating";
import { checkpointRulesFor, recordsReviews, replicaRecorderFor } from "./commands/registry";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  TIMEZONE_CHOICE_REQUIRED,
} from "./commands/shared";
import { studyCommandHandlers } from "./commands/study";
import { trashCommandHandlers } from "./commands/trash";
import { readSyncEpoch } from "./replica-epoch";
import { normalizeReplicaChanges, type ReplicaChangeIds } from "./replica-history";
import { collections, commandReceipts } from "./schema";

export interface ExecuteCommandOptions {
  /** When set, verifies that envelope.collectionId is owned by this authenticated User. */
  readonly actorUserId?: string;
  readonly now?: number;
  /** Required for private offline commands; checked in the same transaction as execution. */
  readonly offlineSyncEpoch?: string;
  /** Staged Anki imports only: do not synthesize Sibling Cards absent from the archive. */
  readonly importNoteCardsOnly?: boolean;
  /** Upgrade migration only: marks a one-time UTC-to-TZ move in receipt metadata. */
  readonly serverTimezoneMove?: boolean;
}

const HANDLERS: CommandHandlerMap = {
  ...cardActionCommandHandlers,
  ...collectionPresetCommandHandlers,
  ...deckCommandHandlers,
  ...filteredDeckCommandHandlers,
  ...mediaCommandHandlers,
  ...noteTypeCommandHandlers,
  ...noteCommandHandlers,
  ...offlineRatingHandlers,
  ...offlineUndoHandlers,
  ...offlineStudySettingsHandlers,
  ...offlineTrashHandlers,
  ...offlineDeckHandlers,
  ...ratingCommandHandlers,
  ...studyCommandHandlers,
  ...trashCommandHandlers,
};

/** Deterministic JSON: object keys sorted, `undefined` members dropped. */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryVal]) => entryVal !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, entryVal]) => `${JSON.stringify(key)}:${canonicalStringify(entryVal)}`)
    .join(",")}}`;
}

function hashCommandPayload(envelope: DomainCommandEnvelope): string {
  const checkpoint = checkpointRulesFor(envelope.command.type);
  const canonical = canonicalStringify({
    schemaVersion: envelope.schemaVersion,
    command: envelope.command,
    // A saved offline operation is immutable, including its original checkpoint.
    ...(checkpoint.hashBaseRevision ? { baseRevision: envelope.baseRevision } : {}),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** Checks the exact payload, without authorizing or executing a write. Caller pins Collection scope. */
export function lookupCollectionCommandReceipt(
  connection: OpenStudyDatabase,
  envelope: DomainCommandEnvelope,
  currentRevision: number,
): DomainCommandResult | null {
  const existing = connection.db
    .select()
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, envelope.collectionId),
        eq(commandReceipts.operationId, envelope.operationId),
      ),
    )
    .get();
  if (!existing) return null;
  if (existing.payloadHash !== hashCommandPayload(envelope)) {
    return {
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      message: `Operation ID "${envelope.operationId}" was already used with a different command payload.`,
      currentRevision,
    };
  }
  const receipt = JSON.parse(existing.resultJson) as DomainCommandReceipt;
  return { ok: true, receipt: { ...receipt, replayed: true } };
}

function applyCommand(ctx: CommandExecutionContext, command: DomainCommand): string[] {
  const handler = HANDLERS[command.type] as (
    context: CommandExecutionContext,
    payload: DomainCommand["payload"],
  ) => string[];
  return handler(ctx, command.payload);
}

/**
 * Executes a Collection-scoped domain command atomically in SQLite with:
 * - idempotent receipt replay by (collectionId, operationId)
 * - payload-hash conflict detection on mismatched retries
 * - optional optimistic baseRevision checking
 * - monotonic per-Collection revision increment & receipt ledger persistence
 */
export function executeCollectionCommand(
  connection: OpenStudyDatabase,
  envelope: DomainCommandEnvelope,
  options?: ExecuteCommandOptions,
): DomainCommandResult {
  const validated = validateDomainCommandEnvelope(envelope);
  if (!validated.ok) {
    const firstIssue = validated.issues[0];
    return {
      ok: false,
      code: "INVALID_COMMAND",
      message: firstIssue
        ? `Invalid command at ${firstIssue.path}: ${firstIssue.message}`
        : "Invalid domain command.",
    };
  }

  const now = options?.now ?? Date.now();
  const baseRevision = envelope.baseRevision ?? null;
  const checkpoint = checkpointRulesFor(envelope.command.type);

  const runTx = connection.sqlite.transaction((): DomainCommandResult => {
    const col = connection.db
      .select({
        id: collections.id,
        userId: collections.userId,
        revision: collections.revision,
        timezoneAwaitingChoice: collections.timezoneAwaitingChoice,
      })
      .from(collections)
      .where(eq(collections.id, envelope.collectionId))
      .get();

    // An actor gets one answer for every Collection that is not theirs, so it cannot tell
    // another User's Collection from one that does not exist.
    if (options?.actorUserId !== undefined && col?.userId !== options.actorUserId) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "You do not have access to this Collection.",
      };
    }

    if (!col) {
      return {
        ok: false,
        code: "COLLECTION_NOT_FOUND",
        message: `Collection "${envelope.collectionId}" not found.`,
      };
    }

    if (
      checkpoint.requireOfflineEpoch &&
      options?.offlineSyncEpoch !== readSyncEpoch(connection, col.id)
    ) {
      return {
        ok: false,
        code: "STALE_BASE_REVISION",
        message: "The offline Collection checkpoint is no longer valid.",
      };
    }

    // 1. Check receipt ledger BEFORE baseRevision so legitimate retries after commit replay cleanly.
    const existing = lookupCollectionCommandReceipt(connection, envelope, col.revision);
    if (existing) return existing;

    // 2. Check optional optimistic baseRevision
    // Offline changes check field/Tag/Note preconditions in their handler instead.
    if (
      checkpoint.rejectStaleBaseRevision &&
      baseRevision !== null &&
      baseRevision !== col.revision
    ) {
      return {
        ok: false,
        code: "STALE_BASE_REVISION",
        message: `Expected Collection revision ${baseRevision}, but current revision is ${col.revision}.`,
        currentRevision: col.revision,
      };
    }

    if (
      col.timezoneAwaitingChoice &&
      (recordsReviews(envelope.command.type) ||
        (envelope.command.type === "collection.update_preferences" &&
          envelope.command.payload.automaticUpdate === true))
    ) {
      return {
        ok: false,
        code: "INVARIANT_VIOLATION",
        message: TIMEZONE_CHOICE_REQUIRED,
        currentRevision: col.revision,
      };
    }

    // 3. Apply mutation atomically
    let reviewOutcome:
      | Pick<
          DomainCommandReceipt,
          "reviewDue" | "reviewAdjustment" | "reviewBurial" | "reviewUndo" | "reviewRating"
        >
      | undefined;
    let replicaChanges: ReplicaChangeIds | undefined;
    const entityIds = applyCommand(
      {
        connection,
        collectionId: col.id,
        now,
        baseRevision,
        currentRevision: col.revision,
        importNoteCardsOnly: options?.importNoteCardsOnly,
        serverTimezoneMove: options?.serverTimezoneMove,
        recordReviewOutcome: (outcome) => {
          reviewOutcome = outcome;
        },
        recordReplicaChanges: replicaRecorderFor(envelope.command.type, (changes) => {
          replicaChanges = normalizeReplicaChanges(changes);
        }),
      },
      envelope.command,
    );

    // 4. Advance monotonic Collection revision & record receipt
    const resultingRevision = col.revision + 1;
    connection.db
      .update(collections)
      .set({ revision: resultingRevision, updatedAt: now })
      .where(eq(collections.id, col.id))
      .run();

    const receipt: DomainCommandReceipt = {
      operationId: envelope.operationId,
      collectionId: col.id,
      commandType: envelope.command.type,
      baseRevision,
      resultingRevision,
      appliedAt: now,
      entityIds,
      replayed: false,
      ...reviewOutcome,
    };

    connection.db
      .insert(commandReceipts)
      .values({
        collectionId: col.id,
        operationId: envelope.operationId,
        commandType: envelope.command.type,
        commandSchemaVersion: envelope.schemaVersion,
        baseRevision,
        resultingRevision,
        payloadHash: hashCommandPayload(envelope),
        resultJson: JSON.stringify(receipt),
        replicaChangesJson:
          replicaChanges && !options?.importNoteCardsOnly ? JSON.stringify(replicaChanges) : null,
        appliedAt: now,
      })
      .run();

    return { ok: true, receipt };
  });

  try {
    return runTx.immediate();
  } catch (error) {
    if (error instanceof CommandExecutionError) {
      const current = connection.db
        .select({ revision: collections.revision })
        .from(collections)
        .where(eq(collections.id, envelope.collectionId))
        .get();
      return {
        ok: false,
        code: error.code,
        message: error.message,
        ...(current ? { currentRevision: current.revision } : {}),
        ...(error.impact ? { impact: error.impact } : {}),
      };
    }
    throw error;
  }
}
