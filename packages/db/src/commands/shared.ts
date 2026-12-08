import { randomUUID } from "node:crypto";
import type { NativeReviewTransition } from "@openstudy/anki-interop";
import { findFallbackActiveDeckId } from "@openstudy/card-runtime";
import {
  type DomainCommand,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  type NoteFieldDefinition,
  normalizeSortField,
  type OrphanConfirmationImpact,
  type SchedulingState,
} from "@openstudy/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import type { ReplicaChanges } from "../collection-sync";
import { cards, commandReceipts, decks, tags } from "../schema";

export interface CommandExecutionContext {
  readonly connection: OpenStudyDatabase;
  readonly collectionId: string;
  readonly now: number;
  readonly baseRevision: number | null;
  readonly currentRevision: number;
  readonly importNoteCardsOnly?: boolean;
  readonly recordReviewOutcome: (
    outcome: Pick<
      DomainCommandReceipt,
      "reviewDue" | "reviewAdjustment" | "reviewBurial" | "reviewUndo"
    >,
  ) => void;
  /**
   * Record every row the command changed so browser replicas can pull it; a command that
   * never calls this forces replicas to reseed and breaks offline history checks. Whether a
   * command calls it is declared by `replica` in the command catalog; a command declared
   * `untracked` throws if it does.
   */
  readonly recordReplicaChanges: (changes: ReplicaChanges) => void;
}

export type CommandPayloadHandler<K extends DomainCommand["type"]> = (
  ctx: CommandExecutionContext,
  payload: Extract<DomainCommand, { type: K }>["payload"],
) => string[];

export type CommandHandlerMap<K extends DomainCommand["type"] = DomainCommand["type"]> = {
  readonly [T in K]: CommandPayloadHandler<T>;
};

export class CommandExecutionError extends Error {
  readonly code: DomainCommandErrorCode;
  readonly impact?: OrphanConfirmationImpact;

  constructor(code: DomainCommandErrorCode, message: string, impact?: OrphanConfirmationImpact) {
    super(message);
    this.name = "CommandExecutionError";
    this.code = code;
    this.impact = impact;
  }
}

/**
 * Card IDs are unique across the Instance. A caller-chosen ID already in use, in this or any
 * other Collection, fails the command with the same answer.
 */
export function requireUnusedCardIds(
  connection: OpenStudyDatabase,
  cardIds: readonly string[],
): void {
  if (cardIds.length === 0) return;
  const taken = connection.db
    .select({ id: cards.id })
    .from(cards)
    .where(inArray(cards.id, [...cardIds]))
    .get();
  if (taken) {
    throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Card "${taken.id}" already exists.`);
  }
}

/** Every Pending Change an offline command depends on must already have a receipt here. */
export function requireVerifiedDependencies(
  { connection, collectionId }: CommandExecutionContext,
  dependsOn: readonly string[],
): void {
  if (!dependsOn.length) return;
  const verified = connection.db
    .select({ id: commandReceipts.operationId })
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, collectionId),
        inArray(commandReceipts.operationId, [...dependsOn]),
      ),
    )
    .all();
  if (verified.length !== new Set(dependsOn).size) {
    throw new CommandExecutionError(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
      "A required Pending Change has not been verified.",
    );
  }
}

export function captureReviewTransition(
  action: "rate" | "set_due" | "reschedule",
  { state, dueAt, scheduledDays, difficulty, filteredCramDueAt }: SchedulingState,
  filtered = false,
): NativeReviewTransition {
  return {
    action,
    after: { state, dueAt, scheduledDays, difficulty, filteredCramDueAt },
    filtered,
  };
}

export function collectDeckSubtreeIds(
  ctx: Pick<CommandExecutionContext, "connection" | "collectionId">,
  rootDeckId: string,
  options?: { readonly activeOnly?: boolean },
): string[] {
  const { connection, collectionId } = ctx;
  const allDecks = connection.db
    .select({ id: decks.id, parentDeckId: decks.parentDeckId })
    .from(decks)
    .where(
      options?.activeOnly
        ? and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt))
        : eq(decks.collectionId, collectionId),
    )
    .all();

  const childrenByParent = new Map<string, string[]>();
  for (const deck of allDecks) {
    if (deck.parentDeckId) {
      const list = childrenByParent.get(deck.parentDeckId);
      if (list) {
        list.push(deck.id);
      } else {
        childrenByParent.set(deck.parentDeckId, [deck.id]);
      }
    }
  }

  const visited = new Set<string>([rootDeckId]);
  const queue = [rootDeckId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited];
}

export function schedulingColumns(scheduling: SchedulingState) {
  return {
    state: scheduling.state,
    dueAt: scheduling.dueAt,
    dueDay: scheduling.dueDay,
    newPosition: scheduling.newPosition,
    stepIndex: scheduling.stepIndex,
    stability: scheduling.stability,
    difficulty: scheduling.difficulty,
    reps: scheduling.reps,
    lapses: scheduling.lapses,
    scheduledDays: scheduling.scheduledDays,
    lastReviewAt: scheduling.lastReviewAt,
    lastReviewStudyDay: scheduling.lastReviewStudyDay,
    suspended: scheduling.suspended,
    buriedUntilDay: scheduling.buriedUntilDay,
    buryKind: scheduling.buryKind,
    filteredDeckId: scheduling.filteredDeckId,
    filteredOrder: scheduling.filteredOrder,
    filteredCramDueAt: scheduling.filteredCramDueAt,
  };
}

export function upsertCollectionTag(
  ctx: CommandExecutionContext,
  normalizedTagName: string,
): { readonly id: string; readonly created: boolean } {
  const { connection, collectionId, now } = ctx;
  const nameNormalized = normalizedTagName.toLowerCase();
  const existing = connection.db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, nameNormalized)))
    .get();
  if (existing) {
    return { id: existing.id, created: false };
  }
  const tagId = randomUUID();
  connection.db
    .insert(tags)
    .values({
      id: tagId,
      collectionId,
      name: normalizedTagName,
      nameNormalized,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return { id: tagId, created: true };
}

export function resolveSortFieldNormalized(
  definitions: readonly NoteFieldDefinition[],
  fieldValues: Readonly<Record<string, string>>,
): string {
  const sortField =
    definitions.find((field) => field.isSortField) ??
    [...definitions].sort((a, b) => a.ordinal - b.ordinal)[0];
  if (!sortField) {
    return "";
  }
  const rawValue = fieldValues[sortField.name] ?? "";
  return normalizeSortField(rawValue);
}

export function nextNewCardPosition(
  ctx: Pick<CommandExecutionContext, "connection" | "collectionId">,
): number {
  const { connection, collectionId } = ctx;
  const row = connection.db
    .select({ maxPos: sql<number | null>`max(${cards.newPosition})` })
    .from(cards)
    .where(eq(cards.collectionId, collectionId))
    .get();
  return (row?.maxPos ?? -1) + 1;
}

export function loadActiveDeckSet(ctx: CommandExecutionContext): {
  readonly activeIds: Set<string>;
  readonly defaultDeckId: string | null;
} {
  const rows = ctx.connection.db
    .select({ id: decks.id, isDefault: decks.isDefault })
    .from(decks)
    .where(and(eq(decks.collectionId, ctx.collectionId), isNull(decks.trashedAt)))
    .all();
  const activeIds = new Set<string>();
  let defaultDeckId: string | null = null;
  for (const row of rows) {
    activeIds.add(row.id);
    if (row.isDefault) {
      defaultDeckId = row.id;
    }
  }
  if (!defaultDeckId && rows[0]) {
    defaultDeckId = [...activeIds].sort()[0] ?? null;
  }
  return { activeIds, defaultDeckId };
}

export function resolveFallbackActiveDeckId(
  preferredDeckId: string | undefined,
  siblingDeckIds: readonly string[],
  activeDeckIds: ReadonlySet<string>,
  defaultDeckId: string | null,
): string {
  const id = findFallbackActiveDeckId(
    preferredDeckId,
    siblingDeckIds,
    activeDeckIds,
    defaultDeckId,
  );
  if (id) return id;
  throw new CommandExecutionError(
    "INVARIANT_VIOLATION",
    "No active Home Deck is available in this Collection.",
  );
}
