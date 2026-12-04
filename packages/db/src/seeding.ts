import { randomUUID } from "node:crypto";
import {
  type Collection,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_NAME,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_DECK_PRESET_NAME,
  DEFAULT_TIMEZONE,
  isValidIanaTimezone,
  type NoteFieldDefinition,
  STANDARD_BUILTIN_NOTE_TYPES,
  type StandardBuiltInNoteTypeKind,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { cardTemplates, collections, deckPresets, decks, noteTypes } from "./schema";

export interface SeedUserCollectionOptions {
  readonly timezone?: string;
  readonly dayRolloverHour?: number;
  readonly now?: number;
}

export interface SeedUserCollectionResult {
  readonly seeded: boolean;
  readonly collectionId: string;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly standardNoteTypeIds: Readonly<Record<StandardBuiltInNoteTypeKind, string>>;
}

function resolveTimezone(raw?: string): string {
  if (raw && isValidIanaTimezone(raw)) {
    return raw;
  }
  return DEFAULT_TIMEZONE;
}

function resolveRolloverHour(raw?: number): number {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 23) {
    return raw;
  }
  return DEFAULT_DAY_ROLLOVER_HOUR;
}

export function getCollectionByUserId(
  connection: OpenStudyDatabase,
  userId: string,
): Collection | null {
  const row = connection.db.select().from(collections).where(eq(collections.userId, userId)).get();
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    userId: row.userId,
    timezone: row.timezone,
    dayRolloverHour: row.dayRolloverHour,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Idempotently seeds a User's isolated Collection with a Default Deck Preset,
 * Default Deck, and per-User copies of the 4 Standard built-in Note Types.
 * Safe to invoke standalone or nested inside an existing SQLite transaction.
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

    if (!col) {
      const collectionId = randomUUID();
      const timezone = resolveTimezone(options?.timezone);
      const dayRolloverHour = resolveRolloverHour(options?.dayRolloverHour);

      connection.db
        .insert(collections)
        .values({
          id: collectionId,
          userId,
          timezone,
          dayRolloverHour,
          revision: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      col = {
        id: collectionId,
        userId,
        timezone,
        dayRolloverHour,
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

    // 3. Per-User copies of the 4 Standard built-in Note Types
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

    const standardNoteTypeIds = {} as Record<StandardBuiltInNoteTypeKind, string>;

    for (const spec of STANDARD_BUILTIN_NOTE_TYPES) {
      const existingId = byKind.get(spec.builtInKind);
      if (existingId) {
        standardNoteTypeIds[spec.builtInKind] = existingId;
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

      standardNoteTypeIds[spec.builtInKind] = noteTypeId;
      seeded = true;
    }

    return {
      seeded,
      collectionId,
      defaultPresetId: defaultPreset.id,
      defaultDeckId: defaultDeck.id,
      standardNoteTypeIds,
    };
  });

  return runTx();
}
