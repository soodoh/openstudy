import { randomUUID } from "node:crypto";
import type {
  AnkiDecodedArchive,
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
} from "@openstudy/anki-interop";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { and, eq, lte } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { executeCollectionCommand } from "../commands";
import { computeStudyDay } from "../deck-counts";
import { mapCardSchedulingRow } from "../row-mappers";
import {
  ankiCardProvenance,
  ankiDeckProvenance,
  ankiImportBaselines,
  ankiImportSessions,
  ankiNoteProvenance,
  ankiNoteTypeProvenance,
  ankiPresetProvenance,
  cards,
  collections,
} from "../schema";
import { type AnkiImportPlan, importHash, planAnkiImport } from "./plan";

const IMPORT_TTL_MS = 30 * 60 * 1000;
const MAX_STAGED_PLAN_BYTES = 32 * 1024 * 1024;

type ImportResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };
const COLLECTION_NOT_FOUND = { ok: false, status: 404, error: "Collection not found." } as const;
const SESSION_NOT_FOUND = {
  ok: false,
  status: 404,
  error: "Preflight not found or expired. Review the archive again.",
} as const;

function collectionImportContext(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
  actorUserId?: string,
) {
  const collection = connection.db
    .select({
      revision: collections.revision,
      timezone: collections.timezone,
      dayRolloverHour: collections.dayRolloverHour,
    })
    .from(collections)
    .where(
      and(
        eq(collections.id, collectionId),
        actorUserId === undefined ? undefined : eq(collections.userId, actorUserId),
      ),
    )
    .get();
  return (
    collection && {
      revision: collection.revision,
      studyDay: computeStudyDay(now, collection.timezone, collection.dayRolloverHour),
    }
  );
}

export function stageAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: AnkiDecodedArchive,
  mode: AnkiImportMode,
  now: number,
): ImportResult<AnkiImportPreflight> {
  return connection.sqlite
    .transaction((): ImportResult<AnkiImportPreflight> => {
      const context = collectionImportContext(connection, collectionId, now);
      if (!context) return COLLECTION_NOT_FOUND;
      const plan = planAnkiImport(connection, collectionId, archive, mode, now, context.studyDay);
      const planJson = JSON.stringify(plan);
      if (Buffer.byteLength(planJson) > MAX_STAGED_PLAN_BYTES) {
        return {
          ok: false,
          status: 413,
          error: "The preflight is too large to stage. Split the archive and try again.",
        };
      }
      const sessionId = randomUUID();
      const expiresAt = now + IMPORT_TTL_MS;
      // Keep only the latest preflight per Collection, even across browser tabs.
      connection.db
        .delete(ankiImportSessions)
        .where(eq(ankiImportSessions.collectionId, collectionId))
        .run();
      connection.db
        .insert(ankiImportSessions)
        .values({ collectionId, id: sessionId, ...context, expiresAt, planJson })
        .run();
      return { ok: true, data: { sessionId, expiresAt, report: plan.report } };
    })
    .immediate();
}

export function cleanupExpiredAnkiImports(connection: OpenStudyDatabase, now: number): void {
  connection.db.delete(ankiImportSessions).where(lte(ankiImportSessions.expiresAt, now)).run();
}

export function cancelAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  sessionId: string,
): void {
  connection.db.delete(ankiImportSessions).where(sessionScope(collectionId, sessionId)).run();
}

function sessionScope(collectionId: string, sessionId: string) {
  return and(
    eq(ankiImportSessions.collectionId, collectionId),
    eq(ankiImportSessions.id, sessionId),
  );
}

function persistImportProvenance(
  connection: OpenStudyDatabase,
  collectionId: string,
  plan: AnkiImportPlan,
): void {
  for (const binding of plan.deckBindings) {
    connection.db
      .insert(ankiDeckProvenance)
      .values({ collectionId, ...binding })
      .onConflictDoUpdate({
        target: [ankiDeckProvenance.collectionId, ankiDeckProvenance.sourceKey],
        set: { deckId: binding.deckId },
      })
      .run();
  }
  for (const binding of plan.presetBindings ?? []) {
    connection.db
      .insert(ankiPresetProvenance)
      .values({ collectionId, ...binding })
      .onConflictDoUpdate({
        target: [ankiPresetProvenance.collectionId, ankiPresetProvenance.sourceKey],
        set: { presetId: binding.presetId },
      })
      .run();
  }
  for (const { schema, ...binding } of plan.typeBindings) {
    connection.db
      .insert(ankiNoteTypeProvenance)
      .values({ collectionId, ...binding, schemaJson: JSON.stringify(schema) })
      .run();
  }
  for (const { guid, noteId, hashes } of plan.noteBindings) {
    const fieldHashesJson = JSON.stringify(hashes);
    connection.db
      .insert(ankiNoteProvenance)
      .values({ collectionId, guid, noteId, fieldHashesJson })
      .onConflictDoUpdate({
        target: [ankiNoteProvenance.collectionId, ankiNoteProvenance.guid],
        set: { fieldHashesJson },
      })
      .run();
  }
  for (const { isNew, ...binding } of plan.cardBindings) {
    connection.db
      .insert(ankiCardProvenance)
      .values({ collectionId, ...binding })
      .run();
    if (!isNew) continue;
    const card = connection.db
      .select()
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, binding.cardId)))
      .get();
    if (!card) throw new Error("Committed Card is missing");
    connection.db
      .insert(ankiImportBaselines)
      .values({
        collectionId,
        cardId: card.id,
        schedulingHash: importHash(mapCardSchedulingRow(card)),
        reviewHistoryHash: importHash([]),
      })
      .run();
  }
}

export function confirmAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  sessionId: string,
  actorUserId: string,
  now: number,
): ImportResult<AnkiImportReport> {
  return connection.sqlite
    .transaction((): ImportResult<AnkiImportReport> => {
      const scope = sessionScope(collectionId, sessionId);
      const session = connection.db.select().from(ankiImportSessions).where(scope).get();
      if (!session || session.expiresAt <= now) return SESSION_NOT_FOUND;
      const context = collectionImportContext(connection, collectionId, now, actorUserId);
      if (!context) return COLLECTION_NOT_FOUND;
      const plan = JSON.parse(session.planJson) as AnkiImportPlan;
      if (
        context.revision !== session.revision ||
        context.studyDay !== session.studyDay ||
        (plan.sourceTransientEndsAt !== undefined && now >= plan.sourceTransientEndsAt)
      ) {
        return {
          ok: false,
          status: 409,
          error: "The Collection or Study Day changed. Refresh preflight before confirming.",
        };
      }
      let revision = context.revision;
      for (const [index, command] of plan.commands.entries()) {
        const result = executeCollectionCommand(
          connection,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `anki:${session.id}:${index}`,
            collectionId,
            baseRevision: revision,
            command,
          },
          { actorUserId, now },
        );
        if (!result.ok) throw new Error(`Could not apply import command: ${result.code}`);
        revision = result.receipt.resultingRevision;
      }
      persistImportProvenance(connection, collectionId, plan);
      connection.db.delete(ankiImportSessions).where(scope).run();
      return { ok: true, data: plan.report };
    })
    .immediate();
}
