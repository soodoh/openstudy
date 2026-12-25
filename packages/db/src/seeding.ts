import { randomUUID } from "node:crypto";
import {
  BUILTIN_NOTE_TYPES,
  type Collection,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_NAME,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_DECK_PRESET_NAME,
  DEFAULT_TIMEZONE,
  DEFAULT_TIMEZONE_AUTOMATIC,
  DEFAULT_TRASH_RETENTION_DAYS,
  DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
  DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
  DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
  isValidIanaTimezone,
  type NoteFieldDefinition,
  type SeededBuiltInNoteTypeKind,
  type StandardBuiltInNoteTypeKind,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { advanceCollectionWithoutReplicaDelta } from "./collection-sync";
import { mapCollectionRow, parseJsonSafe } from "./row-mappers";
import { cardTemplates, collections, deckPresets, decks, noteTypes } from "./schema";

export interface SeedUserCollectionOptions {
  /**
   * The time zone the User chose for the new Collection. Without a valid one it starts on UTC and
   * awaits the User's choice at their first sign-in.
   */
  readonly timezone?: string;
  /** Whether the Collection follows the User's device time zone automatically. Defaults to true. */
  readonly timezoneAutomatic?: boolean;
  readonly dayRolloverHour?: number;
  readonly now?: number;
}

export interface SeedUserCollectionResult {
  readonly seeded: boolean;
  readonly collectionId: string;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly standardNoteTypeIds: Readonly<Record<StandardBuiltInNoteTypeKind, string>>;
  readonly clozeNoteTypeId: string;
  readonly imageOcclusionNoteTypeId: string;
  readonly builtInNoteTypeIds: Readonly<Record<SeededBuiltInNoteTypeKind, string>>;
}

function resolveTimezone(raw?: string): {
  readonly timezone: string;
  readonly timezoneAwaitingChoice: boolean;
} {
  return raw && isValidIanaTimezone(raw)
    ? { timezone: raw, timezoneAwaitingChoice: false }
    : { timezone: DEFAULT_TIMEZONE, timezoneAwaitingChoice: true };
}

function resolveRolloverHour(raw?: number): number {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 23) {
    return raw;
  }
  return DEFAULT_DAY_ROLLOVER_HOUR;
}

const SEEDED_BUILTIN_KINDS: readonly SeededBuiltInNoteTypeKind[] = BUILTIN_NOTE_TYPES.map(
  (spec) => spec.builtInKind,
);

export function getCollectionByUserId(
  connection: OpenStudyDatabase,
  userId: string,
): Collection | null {
  const row = connection.db.select().from(collections).where(eq(collections.userId, userId)).get();
  return row ? mapCollectionRow(row) : null;
}

function parseDeletedBuiltinKinds(rawJson: string | null | undefined): Set<string> {
  const parsed = parseJsonSafe<unknown>(rawJson ?? "[]", []);
  if (!Array.isArray(parsed)) {
    return new Set();
  }
  return new Set(parsed.filter((item): item is string => typeof item === "string"));
}

/**
 * Fast read-only check for whether an existing Collection is missing any seeded built-in
 * Note Types (e.g. an M2 Collection created before the Cloze built-in shipped),
 * excluding built-in Note Types the User intentionally deleted via `note_type.delete`.
 */
export function hasMissingBuiltInNoteTypes(
  connection: OpenStudyDatabase,
  collectionId: string,
): boolean {
  const colRow = connection.db
    .select({ deletedBuiltinKindsJson: collections.deletedBuiltinKindsJson })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return false;
  }
  const deletedKinds = parseDeletedBuiltinKinds(colRow.deletedBuiltinKindsJson);

  const existingRows = connection.db
    .select({ builtInKind: noteTypes.builtInKind })
    .from(noteTypes)
    .where(eq(noteTypes.collectionId, collectionId))
    .all();
  const existingKinds = new Set(
    existingRows
      .map((row) => row.builtInKind)
      .filter((kind): kind is NonNullable<typeof kind> => kind !== null),
  );

  return SEEDED_BUILTIN_KINDS.some((kind) => !existingKinds.has(kind) && !deletedKinds.has(kind));
}

/**
 * Idempotently seeds a User's isolated Collection with a Default Deck Preset,
 * Default Deck, and per-User copies of all built-in Note Types (Standard + Cloze).
 * Safe to invoke standalone, on existing M2 Collections, or nested inside an existing SQLite transaction.
 */
export function ensureUserCollectionSeeded(
  connection: OpenStudyDatabase,
  userId: string,
  options?: SeedUserCollectionOptions,
): SeedUserCollectionResult {
  const runTx = connection.sqlite.transaction((): SeedUserCollectionResult => {
    const now = options?.now ?? Date.now();
    let seeded = false;

    let col = connection.db.select().from(collections).where(eq(collections.userId, userId)).get();

    const isNewCollection = !col;
    if (!col) {
      const collectionId = randomUUID();
      const { timezone, timezoneAwaitingChoice } = resolveTimezone(options?.timezone);
      const timezoneAutomatic =
        typeof options?.timezoneAutomatic === "boolean"
          ? options.timezoneAutomatic
          : DEFAULT_TIMEZONE_AUTOMATIC;
      const dayRolloverHour = resolveRolloverHour(options?.dayRolloverHour);

      connection.db
        .insert(collections)
        .values({
          id: collectionId,
          userId,
          timezone,
          timezoneAutomatic,
          timezoneAwaitingChoice,
          dayRolloverHour,
          trashRetentionDays: DEFAULT_TRASH_RETENTION_DAYS,
          unusedMediaCleanupEnabled: DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
          unusedMediaCleanupHour: DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
          unusedMediaGraceHours: DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
          deletedBuiltinKindsJson: "[]",
          uiPreferencesJson: "{}",
          revision: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      col = {
        id: collectionId,
        userId,
        timezone,
        timezoneAutomatic,
        timezoneAwaitingChoice,
        dayRolloverHour,
        trashRetentionDays: DEFAULT_TRASH_RETENTION_DAYS,
        unusedMediaCleanupEnabled: DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
        unusedMediaCleanupHour: DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
        unusedMediaGraceHours: DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
        deletedBuiltinKindsJson: "[]",
        uiPreferencesJson: "{}",
        revision: 0,
        createdAt: now,
        updatedAt: now,
      };
      seeded = true;
    }

    const collectionId = col.id;

    // 1. Default Deck Preset
    let defaultPreset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.isDefault, true)))
      .get();

    if (!defaultPreset) {
      const presetId = randomUUID();
      connection.db
        .insert(deckPresets)
        .values({
          id: presetId,
          collectionId,
          name: DEFAULT_DECK_PRESET_NAME,
          isDefault: true,
          configJson: JSON.stringify(DEFAULT_DECK_PRESET_CONFIG),
          createdAt: now,
          updatedAt: now,
        })
        .run();
      defaultPreset = { id: presetId };
      seeded = true;
    }

    // 2. Default Deck
    let defaultDeck = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.isDefault, true)))
      .get();

    if (!defaultDeck) {
      const deckId = randomUUID();
      connection.db
        .insert(decks)
        .values({
          id: deckId,
          collectionId,
          parentDeckId: null,
          name: DEFAULT_DECK_NAME,
          presetId: defaultPreset.id,
          isDefault: true,
          overridesJson: "{}",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      defaultDeck = { id: deckId };
      seeded = true;
    }

    // 3. Per-User copies of all seeded built-in Note Types (4 Standard + Cloze)
    const existingBuiltIns = connection.db
      .select({ id: noteTypes.id, builtInKind: noteTypes.builtInKind })
      .from(noteTypes)
      .where(eq(noteTypes.collectionId, collectionId))
      .all();

    const byKind = new Map<string, string>();
    for (const row of existingBuiltIns) {
      if (row.builtInKind) {
        byKind.set(row.builtInKind, row.id);
      }
    }

    const deletedKinds = parseDeletedBuiltinKinds(col.deletedBuiltinKindsJson);
    const builtInNoteTypeIds = {} as Record<SeededBuiltInNoteTypeKind, string>;

    for (const spec of BUILTIN_NOTE_TYPES) {
      const existingId = byKind.get(spec.builtInKind);
      if (existingId) {
        builtInNoteTypeIds[spec.builtInKind] = existingId;
        continue;
      }
      if (deletedKinds.has(spec.builtInKind)) {
        builtInNoteTypeIds[spec.builtInKind] = "";
        continue;
      }

      const noteTypeId = randomUUID();
      const fields: NoteFieldDefinition[] = spec.fields.map((field, ordinal) => ({
        id: randomUUID(),
        name: field.name,
        kind: field.kind,
        ordinal,
        sticky: field.sticky,
        rtl: field.rtl,
        ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
      }));

      connection.db
        .insert(noteTypes)
        .values({
          id: noteTypeId,
          collectionId,
          name: spec.name,
          kind: spec.kind,
          builtInKind: spec.builtInKind,
          css: spec.css,
          fieldsJson: JSON.stringify(fields),
          createdAt: now,
          updatedAt: now,
        })
        .run();

      for (let ordinal = 0; ordinal < spec.cardTemplates.length; ordinal += 1) {
        const tpl = spec.cardTemplates[ordinal];
        if (!tpl) continue;
        connection.db
          .insert(cardTemplates)
          .values({
            id: randomUUID(),
            collectionId,
            noteTypeId,
            name: tpl.name,
            ordinal,
            frontTemplate: tpl.frontTemplate,
            backTemplate: tpl.backTemplate,
            deckOverrideId: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      builtInNoteTypeIds[spec.builtInKind] = noteTypeId;
      seeded = true;
    }

    if (seeded && !isNewCollection) {
      // Repairing seed data has no exact command delta. Make existing checkpoints require reseed.
      advanceCollectionWithoutReplicaDelta(connection, collectionId, now);
    }

    const standardNoteTypeIds: Record<StandardBuiltInNoteTypeKind, string> = {
      basic: builtInNoteTypeIds.basic,
      basic_reversed: builtInNoteTypeIds.basic_reversed,
      basic_optional_reversed: builtInNoteTypeIds.basic_optional_reversed,
      basic_type_in: builtInNoteTypeIds.basic_type_in,
    };

    return {
      seeded,
      collectionId,
      defaultPresetId: defaultPreset.id,
      defaultDeckId: defaultDeck.id,
      standardNoteTypeIds,
      clozeNoteTypeId: builtInNoteTypeIds.cloze,
      imageOcclusionNoteTypeId: builtInNoteTypeIds.image_occlusion,
      builtInNoteTypeIds,
    };
  });

  return runTx();
}
