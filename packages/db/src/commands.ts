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
import { applyCollectionPresetCommand } from "./commands/collection-presets";
import { applyDeckCommand } from "./commands/decks";
import { applyNoteTypeCommand } from "./commands/note-types";
import { applyNoteCommand } from "./commands/notes";
import { type CommandExecutionContext, CommandExecutionError } from "./commands/shared";
import { applyStudyCommand } from "./commands/study";
import { collections, commandReceipts } from "./schema";

export interface ExecuteCommandOptions {
  /** When set, verifies that envelope.collectionId is owned by this authenticated User. */
  readonly actorUserId?: string;
  readonly now?: number;
}

function canonicalStringify(value: unknown): string {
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
  const canonical = canonicalStringify({
    schemaVersion: envelope.schemaVersion,
    command: envelope.command,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function applyCommand(ctx: CommandExecutionContext, command: DomainCommand): string[] {
  switch (command.type) {
    case "collection.update_preferences":
    case "deck_preset.create":
    case "deck_preset.update":
    case "deck_preset.delete":
      return applyCollectionPresetCommand(ctx, command);

    case "deck.create":
    case "deck.rename":
    case "deck.move":
    case "deck.update":
    case "deck.trash":
    case "deck.restore":
      return applyDeckCommand(ctx, command);

    case "note_type.create":
    case "note_type.update":
      return applyNoteTypeCommand(ctx, command);

    case "note.create":
    case "note.update":
    case "note.trash":
    case "note.restore":
      return applyNoteCommand(ctx, command);

    case "card.update_scheduling":
    case "card.batch_update_scheduling":
    case "attempt.create":
    case "review.record":
    case "review.undo":
      return applyStudyCommand(ctx, command);
  }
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

  const payloadHash = hashCommandPayload(envelope);
  const now = options?.now ?? Date.now();
  const baseRevision = envelope.baseRevision ?? null;

  const runTx = connection.sqlite.transaction((): DomainCommandResult => {
    const col = connection.db
      .select({
        id: collections.id,
        userId: collections.userId,
        revision: collections.revision,
      })
      .from(collections)
      .where(eq(collections.id, envelope.collectionId))
      .get();

    if (!col) {
      return {
        ok: false,
        code: "COLLECTION_NOT_FOUND",
        message: `Collection "${envelope.collectionId}" not found.`,
      };
    }

    if (options?.actorUserId !== undefined && col.userId !== options.actorUserId) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "You do not have access to this Collection.",
      };
    }

    // 1. Check receipt ledger BEFORE baseRevision so legitimate retries after commit replay cleanly
    const existingReceipt = connection.db
      .select()
      .from(commandReceipts)
      .where(
        and(
          eq(commandReceipts.collectionId, col.id),
          eq(commandReceipts.operationId, envelope.operationId),
        ),
      )
      .get();

    if (existingReceipt) {
      if (existingReceipt.payloadHash !== payloadHash) {
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Operation ID "${envelope.operationId}" was already used with a different command payload.`,
          currentRevision: col.revision,
        };
      }

      const saved = JSON.parse(existingReceipt.resultJson) as DomainCommandReceipt;
      return {
        ok: true,
        receipt: {
          ...saved,
          replayed: true,
        },
      };
    }

    // 2. Check optional optimistic baseRevision
    if (baseRevision !== null && baseRevision !== col.revision) {
      return {
        ok: false,
        code: "STALE_BASE_REVISION",
        message: `Expected Collection revision ${baseRevision}, but current revision is ${col.revision}.`,
        currentRevision: col.revision,
      };
    }

    // 3. Apply mutation atomically
    const entityIds = applyCommand({ connection, collectionId: col.id, now }, envelope.command);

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
        payloadHash,
        resultJson: JSON.stringify(receipt),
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
      };
    }
    throw error;
  }
}
