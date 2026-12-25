import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type {
  AnkiImportMode,
  AnkiImportPreflight,
  AnkiImportReport,
  StagedAnkiArchive,
} from "@openstudy/anki-interop";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { and, eq, lte } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { advanceCollectionWithoutReplicaDelta } from "../collection-sync";
import { executeCollectionCommand } from "../commands";
import { TIMEZONE_CHOICE_REQUIRED } from "../commands/shared";
import { computeStudyDay } from "../deck-counts";
import {
  ankiCardProvenance,
  ankiDeckProvenance,
  ankiImportSessions,
  ankiNoteProvenance,
  ankiNoteTypeProvenance,
  ankiPresetProvenance,
  collections,
} from "../schema";
import { parseObservedCardGenerationKeys } from "./card-observations";
import { markImportedStaticMediaAssets } from "./media";
import { promoteAnkiMediaAsset, removeStagedAnkiMedia, stageAnkiMedia } from "./media-storage";
import { type AnkiImportOptions, type AnkiImportPlan, planAnkiImport } from "./plan";
import { clearReplacedStudyData, restoreReplacementDefaults } from "./replacement";
import { persistAnkiReviews, persistAnkiScheduleBaseline } from "./reviews";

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
      timezoneAwaitingChoice: collections.timezoneAwaitingChoice,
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
      timezoneAwaitingChoice: collection.timezoneAwaitingChoice,
      studyDay: computeStudyDay(now, collection.timezone, collection.dayRolloverHour),
      preferences: { timezone: collection.timezone, dayRolloverHour: collection.dayRolloverHour },
    }
  );
}

export function stageAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: StagedAnkiArchive,
  mode: AnkiImportMode,
  now: number,
  options: AnkiImportOptions = {},
): ImportResult<AnkiImportPreflight> {
  if (mode === "replace" && options.archiveKind !== "colpkg")
    return { ok: false, status: 400, error: "Collection replacement requires a .colpkg archive." };
  const sessionId = randomUUID();
  const { mediaDir } = connection.paths;
  try {
    return connection.sqlite
      .transaction((): ImportResult<AnkiImportPreflight> => {
        const context = collectionImportContext(connection, collectionId, now);
        if (!context) return COLLECTION_NOT_FOUND;
        // The plan stamps imported Reviews and due dates with this Collection's Study Days.
        if (context.timezoneAwaitingChoice) {
          return { ok: false, status: 409, error: TIMEZONE_CHOICE_REQUIRED };
        }
        const derivedPayloads = new Map<string, Uint8Array>();
        const plan = planAnkiImport(
          connection,
          collectionId,
          archive,
          mode,
          now,
          context.studyDay,
          context.preferences,
          options,
          derivedPayloads,
        );
        const planJson = JSON.stringify(plan);
        if (Buffer.byteLength(planJson) > MAX_STAGED_PLAN_BYTES) {
          return {
            ok: false,
            status: 413,
            error: "The preflight is too large to stage. Split the archive and try again.",
          };
        }
        stageAnkiMedia(mediaDir, sessionId, archive, plan.media?.newAssets ?? [], derivedPayloads);
        const expiresAt = now + IMPORT_TTL_MS;
        // Keep only the latest preflight per Collection, even across browser tabs.
        const previous = connection.db
          .delete(ankiImportSessions)
          .where(eq(ankiImportSessions.collectionId, collectionId))
          .returning({ id: ankiImportSessions.id })
          .all();
        connection.db
          .insert(ankiImportSessions)
          .values({
            collectionId,
            id: sessionId,
            revision: context.revision,
            studyDay: context.studyDay,
            expiresAt,
            planJson,
          })
          .run();
        for (const { id } of previous) removeStagedAnkiMedia(mediaDir, id);
        return { ok: true, data: { sessionId, expiresAt, report: plan.report } };
      })
      .immediate();
  } catch (error) {
    removeStagedAnkiMedia(mediaDir, sessionId);
    throw error;
  }
}

export function cleanupExpiredAnkiImports(connection: OpenStudyDatabase, now: number): void {
  connection.sqlite
    .transaction(() => {
      const expired = connection.db
        .delete(ankiImportSessions)
        .where(lte(ankiImportSessions.expiresAt, now))
        .returning({ id: ankiImportSessions.id })
        .all();
      for (const { id } of expired) removeStagedAnkiMedia(connection.paths.mediaDir, id);
    })
    .immediate();
}

export function cancelAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  sessionId: string,
): void {
  connection.sqlite
    .transaction(() => {
      const cancelled = connection.db
        .delete(ankiImportSessions)
        .where(sessionScope(collectionId, sessionId))
        .returning({ id: ankiImportSessions.id })
        .get();
      if (cancelled) removeStagedAnkiMedia(connection.paths.mediaDir, cancelled.id);
    })
    .immediate();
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
  const newlyBoundKeys = new Map<string, string[]>();
  for (const { guid, generationKey } of plan.cardBindings) {
    const keys = newlyBoundKeys.get(guid) ?? [];
    keys.push(generationKey);
    newlyBoundKeys.set(guid, keys);
  }
  for (const { guid, noteId, hashes } of plan.noteBindings) {
    const keys = newlyBoundKeys.get(guid);
    let observedCardGenerationKeysJson: string | undefined;
    let cardGenerationObservationsComplete: false | undefined;
    if (keys) {
      const previous = connection.db
        .select({ json: ankiNoteProvenance.observedCardGenerationKeysJson })
        .from(ankiNoteProvenance)
        .where(
          and(eq(ankiNoteProvenance.collectionId, collectionId), eq(ankiNoteProvenance.guid, guid)),
        )
        .get();
      const observed = previous && parseObservedCardGenerationKeys(previous.json);
      if (previous && !observed) cardGenerationObservationsComplete = false;
      const allKeys = observed ?? new Set();
      for (const key of keys) allKeys.add(key);
      observedCardGenerationKeysJson = JSON.stringify([...allKeys]);
    }
    const changes = { fieldHashesJson: JSON.stringify(hashes), observedCardGenerationKeysJson };
    connection.db
      .insert(ankiNoteProvenance)
      .values({ collectionId, guid, noteId, ...changes, cardGenerationObservationsComplete: true })
      .onConflictDoUpdate({
        target: [ankiNoteProvenance.collectionId, ankiNoteProvenance.guid],
        set: { ...changes, cardGenerationObservationsComplete },
      })
      .run();
  }
  for (const binding of plan.cardBindings) {
    connection.db
      .insert(ankiCardProvenance)
      .values({ collectionId, ...binding })
      .run();
  }
}

export function confirmAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  sessionId: string,
  actorUserId: string,
  now: number,
  confirmReplacement = false,
): ImportResult<AnkiImportReport> {
  const { mediaDir } = connection.paths;
  const promotedPaths: string[] = [];
  let discardOnFailure = false;
  let committed = false;
  try {
    const result = connection.sqlite
      .transaction((): ImportResult<AnkiImportReport> => {
        const scope = sessionScope(collectionId, sessionId);
        const session = connection.db.select().from(ankiImportSessions).where(scope).get();
        if (!session) return SESSION_NOT_FOUND;
        const context = collectionImportContext(connection, collectionId, now, actorUserId);
        if (!context) return COLLECTION_NOT_FOUND;
        discardOnFailure = true;
        if (session.expiresAt <= now) return SESSION_NOT_FOUND;
        const plan = JSON.parse(session.planJson) as AnkiImportPlan;
        const replacing = plan.report.mode === "replace";
        if (
          context.revision !== session.revision ||
          context.studyDay !== session.studyDay ||
          !Array.isArray(plan.reviews) ||
          (replacing && !Array.isArray(plan.reviewAliases)) ||
          (plan.sourceStudyDayEndsAt !== undefined && now >= plan.sourceStudyDayEndsAt)
        ) {
          return {
            ok: false,
            status: 409,
            error: "The Collection or Study Day changed. Refresh preflight before confirming.",
          };
        }
        if (replacing && confirmReplacement !== true) {
          discardOnFailure = false;
          return { ok: false, status: 400, error: "Confirm Collection replacement separately." };
        }
        const newAssets = plan.media?.newAssets ?? [];
        discardOnFailure = replacing || newAssets.length > 0;
        if (replacing) clearReplacedStudyData(connection, collectionId);
        const commands = [
          ...newAssets.map(({ payload }) => ({ type: "media_asset.create" as const, payload })),
          ...plan.commands,
        ];
        let revision = context.revision;
        for (const [index, command] of commands.entries()) {
          if (index < newAssets.length && command.type === "media_asset.create") {
            promotedPaths.push(
              promoteAnkiMediaAsset(mediaDir, collectionId, session.id, command.payload.id),
            );
          }
          const result = executeCollectionCommand(
            connection,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `anki:${session.id}:${index}`,
              collectionId,
              baseRevision: revision,
              command,
            },
            { actorUserId, now, importNoteCardsOnly: true },
          );
          if (!result.ok) throw new Error(`Could not apply import command: ${result.code}`);
          revision = result.receipt.resultingRevision;
        }
        markImportedStaticMediaAssets(
          connection,
          collectionId,
          plan.media?.markStaticAssetIds ?? [],
        );
        persistImportProvenance(connection, collectionId, plan);
        persistAnkiReviews(
          connection,
          collectionId,
          plan.reviews,
          plan.reviewAliases,
          plan.detachedImportCardIdentities,
        );
        for (const cardId of plan.scheduleBaselineCardIds)
          persistAnkiScheduleBaseline(connection, collectionId, cardId);
        if (replacing) restoreReplacementDefaults(connection, collectionId, actorUserId, now);
        if (
          commands.length === 0 &&
          (replacing ||
            plan.media?.markStaticAssetIds.length ||
            plan.reviews.length > 0 ||
            plan.detachedImportCardIdentities?.length)
        ) {
          advanceCollectionWithoutReplicaDelta(connection, collectionId, now);
        }
        removeStagedAnkiMedia(mediaDir, session.id);
        connection.db.delete(ankiImportSessions).where(scope).run();
        return { ok: true, data: plan.report };
      })
      .immediate();
    committed = result.ok;
    return result;
  } finally {
    if (!committed) {
      try {
        for (const path of promotedPaths) rmSync(path, { force: true });
      } finally {
        if (discardOnFailure) cancelAnkiImport(connection, collectionId, sessionId);
      }
    }
  }
}
