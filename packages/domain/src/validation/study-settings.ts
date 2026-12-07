import type {
  OfflineDeckPresetSettings,
  OfflineDeckSettings,
  OfflineStudySettingsPayload,
} from "../offline-study-settings";
import { validateCollectionPreferences, validateDeckPresetConfig } from "./collection-presets";
import { validateDeckOverrides } from "./decks";
import { type CommandValidatorMap, isValidEntityId } from "./primitives";

const MAX_OFFLINE_SETTINGS_DECKS = 10_000;
const MAX_OFFLINE_SETTINGS_DEPENDENCIES = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasKeys<K extends string>(
  value: unknown,
  keys: readonly K[],
): value is Record<K, unknown> {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isUniqueIdList(value: unknown, max: number): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every(isValidEntityId) &&
    new Set(value).size === value.length
  );
}

function isPresetSettings(value: unknown): value is OfflineDeckPresetSettings {
  return (
    hasKeys(value, ["name", "config"]) &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    value.name.length <= 256 &&
    isRecord(value.config) &&
    validateDeckPresetConfig(value.config as never).ok
  );
}

function isDeckSettings(value: unknown): value is OfflineDeckSettings {
  return (
    hasKeys(value, ["presetId", "overrides"]) &&
    isValidEntityId(value.presetId) &&
    isRecord(value.overrides) &&
    validateDeckOverrides(value.overrides).ok
  );
}

function isPreferences(value: unknown): boolean {
  return (
    hasKeys(value, ["timezone", "dayRolloverHour"]) &&
    validateCollectionPreferences(value as never).ok
  );
}

function isSubtreeAssignment(value: unknown, deckId: string): boolean {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.length <= MAX_OFFLINE_SETTINGS_DECKS &&
    Object.hasOwn(value, deckId) &&
    entries.every(([id, presetId]) => isValidEntityId(id) && isValidEntityId(presetId))
  );
}

/** Strict shape check for an offline study-settings Pending Change payload. */
export function isOfflineStudySettingsPayload(
  value: unknown,
): value is OfflineStudySettingsPayload {
  if (
    !hasKeys(value, ["change", "dependsOn"]) ||
    !isUniqueIdList(value.dependsOn, MAX_OFFLINE_SETTINGS_DEPENDENCIES)
  )
    return false;
  const { change } = value;
  if (!isRecord(change)) return false;
  switch (change.kind) {
    case "collection_preferences":
      return (
        hasKeys(change, ["kind", "before", "after"]) &&
        isPreferences(change.before) &&
        isPreferences(change.after)
      );
    case "deck_preset_create":
      return (
        hasKeys(change, ["kind", "presetId", "after"]) &&
        isValidEntityId(change.presetId) &&
        isPresetSettings(change.after)
      );
    case "deck_preset_update":
      return (
        hasKeys(change, ["kind", "presetId", "before", "after"]) &&
        isValidEntityId(change.presetId) &&
        isPresetSettings(change.before) &&
        isPresetSettings(change.after)
      );
    case "deck_preset_delete":
      return (
        hasKeys(change, ["kind", "presetId", "before", "reassignedDeckIds"]) &&
        isValidEntityId(change.presetId) &&
        isPresetSettings(change.before) &&
        isUniqueIdList(change.reassignedDeckIds, MAX_OFFLINE_SETTINGS_DECKS)
      );
    case "deck_settings":
      return (
        hasKeys(change, ["kind", "deckId", "before", "after"]) &&
        isValidEntityId(change.deckId) &&
        isDeckSettings(change.before) &&
        isDeckSettings(change.after)
      );
    case "deck_preset_apply_to_subdecks":
      return (
        hasKeys(change, ["kind", "deckId", "presetId", "before"]) &&
        isValidEntityId(change.deckId) &&
        isValidEntityId(change.presetId) &&
        isSubtreeAssignment(change.before, change.deckId)
      );
    default:
      return false;
  }
}

export const studySettingsCommandValidators: CommandValidatorMap<"study_settings.offline_change"> =
  {
    "study_settings.offline_change"(payload, issues) {
      if (!isOfflineStudySettingsPayload(payload)) {
        issues.push({ path: "command.payload", message: "Invalid offline study settings change." });
      }
    },
  };
