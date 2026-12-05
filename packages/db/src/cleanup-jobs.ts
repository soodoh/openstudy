import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import {
  DEFAULT_TIMEZONE,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type NoteFieldDefinition,
} from "@openstudy/domain";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { executeCollectionCommand } from "./commands";
import { resolveMediaTempDir } from "./media-queries";
import { deleteMediaAsset } from "./media-storage";
import { mapCardTemplateRow, mapCollectionRow, mapNoteTypeRow, parseJsonSafe } from "./row-mappers";
import { cards, cardTemplates, collections, decks, mediaAssets, notes, noteTypes } from "./schema";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
export const DEFAULT_ABANDONED_TEMP_MAX_AGE_MS = MS_PER_HOUR;

export interface TrashAutoPurgeOptions {
  readonly now?: number;
  readonly collectionId?: string;
}

export interface TrashAutoPurgeSummary {
  readonly collectionsChecked: number;
  readonly collectionsPurged: number;
  readonly purgedEntityCount: number;
}

export interface UnusedMediaCleanupOptions {
  readonly now?: number;
  readonly collectionId?: string;
  /** When true, runs regardless of configured local hour (useful for manual trigger/tests). */
  readonly force?: boolean;
  /** Optional mutable map tracking last local YYYY-MM-DD date each Collection ran cleanup. */
  readonly lastRunLocalDateByCollection?: Map<string, string>;
}

export interface UnusedMediaCleanupSummary {
  readonly collectionsChecked: number;
  readonly collectionsExecuted: number;
  readonly deletedAssetCount: number;
  readonly deletedAssetIds: readonly string[];
}

export interface SweepTempFilesOptions {
  readonly now?: number;
  readonly maxAgeMs?: number;
}

export interface SweepTempFilesSummary {
  readonly sweptCount: number;
  readonly sweptFilenames: readonly string[];
}

function getLocalDateAndHour(
  nowMs: number,
  timezone: string,
): { readonly localDate: string; readonly localHour: number } {
  let tz = timezone || DEFAULT_TIMEZONE;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(nowMs));
  } catch {
    tz = DEFAULT_TIMEZONE;
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(nowMs));
  }

  let year = "1970";
  let month = "01";
  let day = "01";
  let hour = 0;
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = Number.parseInt(part.value, 10) % 24;
  }

  return {
    localDate: `${year}-${month}-${day}`,
    localHour: Number.isFinite(hour) ? hour : 0,
  };
}

function hasExpiredTrashInCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
  cutoff: number,
): boolean {
  const expiredDeck = connection.db
    .select({ id: decks.id })
    .from(decks)
    .where(
      and(
        eq(decks.collectionId, collectionId),
        isNotNull(decks.trashedAt),
        lte(decks.trashedAt, cutoff),
      ),
    )
    .get();
  if (expiredDeck) return true;

  const expiredNote = connection.db
    .select({ id: notes.id })
    .from(notes)
    .where(
      and(
        eq(notes.collectionId, collectionId),
        isNotNull(notes.trashedAt),
        lte(notes.trashedAt, cutoff),
      ),
    )
    .get();
  if (expiredNote) return true;

  const expiredCard = connection.db
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        isNotNull(cards.trashedAt),
        lte(cards.trashedAt, cutoff),
      ),
    )
    .get();
  return Boolean(expiredCard);
}

/**
 * Purges expired Trash items older than each Collection's configurable `trashRetentionDays`
 * through the `trash.empty` command seam (preserving all historical Reviews and Attempts).
 */
export function runScheduledTrashAutoPurge(
  connection: OpenStudyDatabase,
  options?: TrashAutoPurgeOptions,
): TrashAutoPurgeSummary {
  const now = options?.now ?? Date.now();
  const colRows = options?.collectionId
    ? connection.db.select().from(collections).where(eq(collections.id, options.collectionId)).all()
    : connection.db.select().from(collections).all();

  let collectionsPurged = 0;
  let purgedEntityCount = 0;

  for (const row of colRows) {
    const col = mapCollectionRow(row);
    const cutoff = now - col.trashRetentionDays * MS_PER_DAY;
    if (!hasExpiredTrashInCollection(connection, col.id, cutoff)) {
      continue;
    }

    const res = executeCollectionCommand(
      connection,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: `sched-trash-purge-${col.id}-${randomUUID()}`,
        collectionId: col.id,
        command: {
          type: "trash.empty",
          payload: { olderThanOrEqualTo: cutoff },
        },
      },
      { now },
    );

    if (res.ok && res.receipt.entityIds.length > 0) {
      collectionsPurged += 1;
      purgedEntityCount += res.receipt.entityIds.length;
    }
  }

  return {
    collectionsChecked: colRows.length,
    collectionsPurged,
    purgedEntityCount,
  };
}

function collectReferencedMediaAssetIdsInCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
): Set<string> {
  const referenced = new Set<string>();

  const noteTypeRows = connection.db
    .select()
    .from(noteTypes)
    .where(eq(noteTypes.collectionId, collectionId))
    .all();

  const templateRows = connection.db
    .select()
    .from(cardTemplates)
    .where(eq(cardTemplates.collectionId, collectionId))
    .all();

  const templatesByNtId = new Map<string, ReturnType<typeof mapCardTemplateRow>[]>();
  for (const row of templateRows) {
    const mapped = mapCardTemplateRow(row);
    const list = templatesByNtId.get(row.noteTypeId);
    if (list) list.push(mapped);
    else templatesByNtId.set(row.noteTypeId, [mapped]);
  }

  const fieldDefsByNtId = new Map<string, readonly NoteFieldDefinition[]>();
  for (const ntRow of noteTypeRows) {
    const nt = mapNoteTypeRow(ntRow, templatesByNtId.get(ntRow.id) ?? []);
    fieldDefsByNtId.set(nt.id, nt.fields);
    for (const mediaId of extractMediaAssetIdsFromNoteType(nt)) {
      referenced.add(mediaId);
    }
  }

  // Scan ALL Notes in the Collection — BOTH active AND trashed (ADR-0005, ADR-0008).
  const noteRows = connection.db
    .select({
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
    })
    .from(notes)
    .where(eq(notes.collectionId, collectionId))
    .all();

  for (const noteRow of noteRows) {
    const fields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
    const fieldDefs = fieldDefsByNtId.get(noteRow.noteTypeId) ?? [];
    for (const mediaId of extractMediaAssetIdsFromNote({ fields: fieldDefs }, fields)) {
      referenced.add(mediaId);
    }
  }

  return referenced;
}

/**
 * Deletes published Media Assets unreferenced by BOTH active and trashed Notes and Note Types
 * once past each Collection's configurable upload grace window (`unusedMediaGraceHours`, default 24h),
 * running on each Collection's configured daily local hour (`unusedMediaCleanupHour`, default 0 = midnight).
 */
export function runScheduledUnusedMediaCleanup(
  connection: OpenStudyDatabase,
  options?: UnusedMediaCleanupOptions,
): UnusedMediaCleanupSummary {
  const now = options?.now ?? Date.now();
  const force = options?.force === true;
  const tracker = options?.lastRunLocalDateByCollection;

  const colRows = options?.collectionId
    ? connection.db.select().from(collections).where(eq(collections.id, options.collectionId)).all()
    : connection.db.select().from(collections).all();

  let collectionsExecuted = 0;
  const deletedAssetIds: string[] = [];

  for (const row of colRows) {
    const col = mapCollectionRow(row);
    if (!force) {
      if (!col.unusedMediaCleanupEnabled) {
        continue;
      }
      const { localDate, localHour } = getLocalDateAndHour(now, col.timezone);
      if (localHour !== col.unusedMediaCleanupHour) {
        continue;
      }
      if (tracker && tracker.get(col.id) === localDate) {
        continue;
      }
      if (tracker) {
        tracker.set(col.id, localDate);
      }
    }

    collectionsExecuted += 1;

    const graceCutoff = now - col.unusedMediaGraceHours * MS_PER_HOUR;
    const candidateAssets = connection.db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.collectionId, col.id), lte(mediaAssets.createdAt, graceCutoff)))
      .all();

    if (candidateAssets.length === 0) {
      continue;
    }

    const referencedIds = collectReferencedMediaAssetIdsInCollection(connection, col.id);

    for (const candidate of candidateAssets) {
      if (referencedIds.has(candidate.id)) {
        continue;
      }
      const deleted = deleteMediaAsset(connection, {
        collectionId: col.id,
        mediaAssetId: candidate.id,
        operationId: `sched-media-gc-${col.id}-${candidate.id}-${randomUUID()}`,
        now,
      });
      if (deleted.ok) {
        deletedAssetIds.push(candidate.id);
      }
    }
  }

  return {
    collectionsChecked: colRows.length,
    collectionsExecuted,
    deletedAssetCount: deletedAssetIds.length,
    deletedAssetIds,
  };
}

/**
 * Sweeps abandoned unpublished `.part` temp files inside `<mediaDir>/.tmp` independently of
 * published Media Asset GC and its 24-hour upload grace window (ADR-0008).
 */
export function sweepAbandonedMediaTempFiles(
  mediaDir: string,
  options?: SweepTempFilesOptions,
): SweepTempFilesSummary {
  const now = options?.now ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_ABANDONED_TEMP_MAX_AGE_MS;
  const tempDir = resolveMediaTempDir(mediaDir);

  if (!existsSync(tempDir)) {
    return { sweptCount: 0, sweptFilenames: [] };
  }

  const cutoff = now - maxAgeMs;
  const sweptFilenames: string[] = [];

  let entries: string[];
  try {
    entries = readdirSync(tempDir);
  } catch {
    return { sweptCount: 0, sweptFilenames: [] };
  }

  for (const name of entries) {
    if (!name.endsWith(".part")) {
      continue;
    }
    const fullPath = join(tempDir, name);
    try {
      const stat = statSync(fullPath);
      if (!stat.isFile()) {
        continue;
      }
      if (stat.mtimeMs <= cutoff) {
        unlinkSync(fullPath);
        sweptFilenames.push(name);
      }
    } catch {
      // Ignore concurrent deletion or transient ENOENT.
    }
  }

  return {
    sweptCount: sweptFilenames.length,
    sweptFilenames,
  };
}
