import { DEFAULT_TIMEZONE_AUTOMATIC } from "./defaults";
import type { CollectionPreferences, DeckOverrides, DeckPresetConfig } from "./models";

/**
 * Study Day preferences carried in an offline settings change. Older replicas omit
 * `timezoneAutomatic` and merge only `timezone` and `dayRolloverHour`.
 */
export interface OfflineCollectionPreferences {
  readonly timezone: string;
  readonly timezoneAutomatic?: boolean;
  readonly dayRolloverHour: number;
}

export interface OfflineDeckPresetSettings {
  readonly name: string;
  readonly config: DeckPresetConfig;
}

export interface OfflineDeckSettings {
  readonly presetId: string;
  readonly overrides: DeckOverrides;
}

/**
 * One offline study-settings operation. `before` is what the device displayed when the
 * change was made; the Instance applies only fields the device changed and rejects a field
 * that changed concurrently to a different value.
 */
export type OfflineStudySettingsChange =
  | {
      readonly kind: "collection_preferences";
      readonly before: OfflineCollectionPreferences;
      readonly after: OfflineCollectionPreferences;
      /** True when queued automatically by device time zone following rather than in Settings. */
      readonly automatic?: true;
    }
  | {
      readonly kind: "deck_preset_create";
      readonly presetId: string;
      readonly after: OfflineDeckPresetSettings;
    }
  | {
      readonly kind: "deck_preset_update";
      readonly presetId: string;
      readonly before: OfflineDeckPresetSettings;
      readonly after: OfflineDeckPresetSettings;
    }
  | {
      readonly kind: "deck_preset_delete";
      readonly presetId: string;
      readonly before: OfflineDeckPresetSettings;
      /** Decks the device reassigned to the Default Deck Preset. */
      readonly reassignedDeckIds: readonly string[];
    }
  | {
      readonly kind: "deck_settings";
      readonly deckId: string;
      readonly before: OfflineDeckSettings;
      readonly after: OfflineDeckSettings;
    }
  | {
      readonly kind: "deck_preset_apply_to_subdecks";
      readonly deckId: string;
      readonly presetId: string;
      /** Every active Deck in the subtree and the Deck Preset the device displayed for it. */
      readonly before: Readonly<Record<string, string>>;
    };

export interface OfflineStudySettingsPayload {
  readonly change: OfflineStudySettingsChange;
  readonly dependsOn: readonly string[];
}

const OVERRIDE_KEYS = [
  "dailyLimits",
  "todayDailyLimits",
  "desiredRetention",
  "examDeadline",
] as const satisfies readonly (keyof DeckOverrides)[];

function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item)
            .filter(([, entry]) => entry !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
}

export function sameSettingsValue(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

export type OfflineSettingsMerge<T> =
  | { readonly ok: true; readonly changes: Partial<T> }
  | { readonly ok: false; readonly fields: readonly string[] };

/** Fields the device changed that still need writing, or the fields changed concurrently. */
function mergeFields(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  current: Readonly<Record<string, unknown>>,
): OfflineSettingsMerge<Record<string, unknown>> {
  const changes: Record<string, unknown> = {};
  const conflicts: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (sameSettingsValue(before[key], after[key]) || sameSettingsValue(current[key], after[key]))
      continue;
    if (sameSettingsValue(current[key], before[key])) changes[key] = after[key] ?? null;
    else conflicts.push(key);
  }
  return conflicts.length ? { ok: false, fields: conflicts } : { ok: true, changes };
}

/**
 * Whether an offline Collection preferences change switches from Automatic to Fixed, which
 * explicitly pins `after.timezone` even when `before.timezone === after.timezone`.
 */
export function pinsFixedTimezone(
  before: OfflineCollectionPreferences,
  after: OfflineCollectionPreferences,
): boolean {
  const includeAutomatic =
    before.timezoneAutomatic !== undefined || after.timezoneAutomatic !== undefined;
  if (!includeAutomatic) return false;
  const beforeAutomatic = before.timezoneAutomatic ?? DEFAULT_TIMEZONE_AUTOMATIC;
  const afterAutomatic = after.timezoneAutomatic ?? DEFAULT_TIMEZONE_AUTOMATIC;
  return beforeAutomatic && !afterAutomatic;
}

export function mergeOfflineCollectionPreferences(
  before: OfflineCollectionPreferences,
  after: OfflineCollectionPreferences,
  current: CollectionPreferences,
): OfflineSettingsMerge<CollectionPreferences> {
  const includeAutomatic =
    before.timezoneAutomatic !== undefined || after.timezoneAutomatic !== undefined;
  const pinningFixedZone = pinsFixedTimezone(before, after);
  const pick = ({
    timezone,
    timezoneAutomatic,
    dayRolloverHour,
  }: OfflineCollectionPreferences) => ({
    timezone,
    ...(includeAutomatic
      ? { timezoneAutomatic: timezoneAutomatic ?? DEFAULT_TIMEZONE_AUTOMATIC }
      : {}),
    dayRolloverHour,
  });
  const result = mergeFields(
    pick(before),
    pick(after),
    pick(current),
  ) as OfflineSettingsMerge<CollectionPreferences>;
  if (!pinningFixedZone) return result;
  // Switching from Automatic to Fixed explicitly pins `after.timezone`, even when it matched
  // `before.timezone` on the device; reject if another User changed the zone concurrently.
  if (
    !sameSettingsValue(current.timezone, before.timezone) &&
    !sameSettingsValue(current.timezone, after.timezone)
  ) {
    if (!result.ok) {
      return result.fields.includes("timezone")
        ? result
        : { ok: false, fields: ["timezone", ...result.fields] };
    }
    return { ok: false, fields: ["timezone"] };
  }
  if (!result.ok) return result;
  return {
    ok: true,
    changes: {
      ...result.changes,
      ...(sameSettingsValue(current.timezone, after.timezone) ? {} : { timezone: after.timezone }),
    },
  };
}

function presetFields({ name, config }: OfflineDeckPresetSettings): Record<string, unknown> {
  return {
    name,
    ...Object.fromEntries(Object.entries(config).map(([key, value]) => [`config.${key}`, value])),
  };
}

/** Field-level merge of a Deck Preset; the result is a full name and config to write. */
export function mergeOfflineDeckPresetSettings(
  before: OfflineDeckPresetSettings,
  after: OfflineDeckPresetSettings,
  current: OfflineDeckPresetSettings,
): OfflineSettingsMerge<OfflineDeckPresetSettings> {
  const merged = mergeFields(presetFields(before), presetFields(after), presetFields(current));
  if (!merged.ok) return merged;
  const entries = Object.entries(merged.changes);
  const config = entries.filter(([key]) => key.startsWith("config."));
  const changes: { name?: string; config?: DeckPresetConfig } = {};
  if (Object.hasOwn(merged.changes, "name")) changes.name = merged.changes.name as string;
  if (config.length)
    changes.config = {
      ...current.config,
      ...Object.fromEntries(config.map(([key, value]) => [key.slice("config.".length), value])),
    } as DeckPresetConfig;
  return { ok: true, changes };
}

function deckFields({ presetId, overrides }: OfflineDeckSettings): Record<string, unknown> {
  return {
    presetId,
    ...Object.fromEntries(OVERRIDE_KEYS.map((key) => [`overrides.${key}`, overrides[key] ?? null])),
  };
}

/**
 * Field-level merge of a Deck's Preset assignment and overrides. `overrides` is a patch
 * for `mergeDeckOverrides`, where `null` clears a field.
 */
export function mergeOfflineDeckSettings(
  before: OfflineDeckSettings,
  after: OfflineDeckSettings,
  current: OfflineDeckSettings,
): OfflineSettingsMerge<OfflineDeckSettings> {
  const merged = mergeFields(deckFields(before), deckFields(after), deckFields(current));
  if (!merged.ok) return merged;
  const overrides = Object.entries(merged.changes).filter(([key]) => key.startsWith("overrides."));
  const changes: { presetId?: string; overrides?: DeckOverrides } = {};
  if (Object.hasOwn(merged.changes, "presetId"))
    changes.presetId = merged.changes.presetId as string;
  if (overrides.length)
    changes.overrides = Object.fromEntries(
      overrides.map(([key, value]) => [key.slice("overrides.".length), value]),
    ) as DeckOverrides;
  return { ok: true, changes };
}
