import { randomUUID } from "node:crypto";
import type { DomainCommand, DomainCommandErrorCode, SchedulingState } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { tags } from "../schema";

export interface CommandExecutionContext {
  readonly connection: OpenStudyDatabase;
  readonly collectionId: string;
  readonly now: number;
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

  constructor(code: DomainCommandErrorCode, message: string) {
    super(message);
    this.name = "CommandExecutionError";
    this.code = code;
  }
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
): string {
  const { connection, collectionId, now } = ctx;
  const nameNormalized = normalizedTagName.toLowerCase();
  const existing = connection.db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, nameNormalized)))
    .get();
  if (existing) {
    return existing.id;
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
  return tagId;
}
