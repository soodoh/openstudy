import {
  type Collection,
  type CollectionPreferences,
  type CollectionSnapshot,
  type Deck,
  type DeckOverrides,
  type DeckPreset,
  type DeckPresetConfig,
  getDeckAncestorIds,
  isSupportedPendingChange,
  mergeDeckOverrides,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineStudySettingsChange,
  sameSettingsValue,
  validateCollectionPreferences,
  validateDeckOverrides,
  validateDeckPresetConfig,
} from "@openstudy/domain";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

/** What a settings screen asks for; `planOfflineStudySettings` adds the displayed base. */
export type OfflineStudySettingsIntent =
  | { readonly kind: "collection_preferences"; readonly after: CollectionPreferences }
  | {
      readonly kind: "deck_preset_create";
      readonly name: string;
      readonly config: DeckPresetConfig;
    }
  | {
      readonly kind: "deck_preset_update";
      readonly presetId: string;
      readonly name: string;
      readonly config: DeckPresetConfig;
    }
  | { readonly kind: "deck_preset_delete"; readonly presetId: string }
  | {
      readonly kind: "deck_settings";
      readonly deckId: string;
      readonly presetId?: string;
      /** A patch for `mergeDeckOverrides`, as sent by the online Deck settings endpoint. */
      readonly overrides?: DeckOverrides;
    }
  | {
      readonly kind: "deck_preset_apply_to_subdecks";
      readonly deckId: string;
      readonly presetId: string;
    };

const labels = {
  collection_preferences: "Change Study Day settings",
  deck_preset_create: "Create Deck Preset",
  deck_preset_update: "Edit Deck Preset",
  deck_preset_delete: "Delete Deck Preset",
  deck_settings: "Change Deck settings",
  deck_preset_apply_to_subdecks: "Apply Deck Preset to subdecks",
} satisfies Record<OfflineStudySettingsChange["kind"], string>;

export function studySettingsLabel(change: OfflineStudySettingsChange): string {
  return labels[change.kind];
}

function invalid(message: string): never {
  throw new Error(message);
}

function firstIssue(result: { ok: boolean; issues?: readonly { message: string }[] }): void {
  if (!result.ok) invalid(result.issues?.[0]?.message ?? "These settings are not valid.");
}

function presetName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) invalid("Preset name is required.");
  return trimmed;
}

function activeSubtree(decks: readonly Deck[], rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const deck of decks) {
    if (deck.trashedAt !== null || deck.parentDeckId === null) continue;
    children.set(deck.parentDeckId, [...(children.get(deck.parentDeckId) ?? []), deck.id]);
  }
  const subtree = [rootId];
  for (let index = 0; index < subtree.length; index += 1) {
    for (const child of children.get(subtree[index] as string) ?? []) {
      if (!subtree.includes(child)) subtree.push(child);
    }
  }
  return subtree;
}

/** Turns a settings screen request into a change against the locally displayed values. */
function buildChange(
  snapshot: CollectionSnapshot,
  intent: OfflineStudySettingsIntent,
  newId: () => string,
): OfflineStudySettingsChange | null {
  const presets = new Map(snapshot.deckPresets.map((preset) => [preset.id, preset]));
  const decks = new Map(snapshot.decks.map((deck) => [deck.id, deck]));
  const presetValues = (id: string) => {
    const preset = presets.get(id) ?? invalid("This Deck Preset is no longer available.");
    return { name: preset.name, config: preset.config };
  };
  switch (intent.kind) {
    case "collection_preferences": {
      firstIssue(validateCollectionPreferences(intent.after));
      const { timezone, dayRolloverHour } = snapshot.collection;
      const before = { timezone, dayRolloverHour };
      const after = {
        timezone: intent.after.timezone,
        dayRolloverHour: intent.after.dayRolloverHour,
      };
      return sameSettingsValue(before, after) ? null : { kind: intent.kind, before, after };
    }
    case "deck_preset_create":
      firstIssue(validateDeckPresetConfig(intent.config));
      return {
        kind: intent.kind,
        presetId: newId(),
        after: { name: presetName(intent.name), config: intent.config },
      };
    case "deck_preset_update": {
      firstIssue(validateDeckPresetConfig(intent.config));
      const before = presetValues(intent.presetId);
      const after = { name: presetName(intent.name), config: intent.config };
      return sameSettingsValue(before, after)
        ? null
        : { kind: intent.kind, presetId: intent.presetId, before, after };
    }
    case "deck_preset_delete": {
      const before = presetValues(intent.presetId);
      if (presets.get(intent.presetId)?.isDefault)
        invalid("Cannot delete the Collection's Default Deck Preset.");
      return {
        kind: intent.kind,
        presetId: intent.presetId,
        before,
        reassignedDeckIds: snapshot.decks
          .filter(({ presetId }) => presetId === intent.presetId)
          .map(({ id }) => id),
      };
    }
    case "deck_settings": {
      const deck = decks.get(intent.deckId) ?? invalid("This Deck is no longer available.");
      if (intent.presetId !== undefined) presetValues(intent.presetId);
      if (intent.overrides) firstIssue(validateDeckOverrides(intent.overrides));
      const before = { presetId: deck.presetId, overrides: deck.overrides };
      const after = {
        presetId: intent.presetId ?? deck.presetId,
        overrides: intent.overrides
          ? mergeDeckOverrides(deck.overrides, intent.overrides)
          : deck.overrides,
      };
      return sameSettingsValue(before, after)
        ? null
        : { kind: intent.kind, deckId: intent.deckId, before, after };
    }
    case "deck_preset_apply_to_subdecks": {
      const deck = decks.get(intent.deckId);
      if (!deck || deck.trashedAt !== null) invalid("This Deck is no longer available.");
      presetValues(intent.presetId);
      return {
        kind: intent.kind,
        deckId: intent.deckId,
        presetId: intent.presetId,
        before: Object.fromEntries(
          activeSubtree(snapshot.decks, intent.deckId).flatMap((id) => {
            const presetId = decks.get(id)?.presetId;
            return presetId ? [[id, presetId] as const] : [];
          }),
        ),
      };
    }
    default: {
      const exhaustive: never = intent;
      return exhaustive;
    }
  }
}

function changedKeys<T extends object>(before: T, after: T): (keyof T)[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !sameSettingsValue(before[key as keyof T], after[key as keyof T]),
  ) as (keyof T)[];
}

/** Keys a change writes; dependents must upload after a change that wrote what they read. */
function settingsAccess(change: OfflineStudySettingsChange): {
  readonly reads: readonly string[];
  readonly writes: readonly string[];
} {
  const deckFields = (deckId: string, before: Deck["overrides"], after: Deck["overrides"]) =>
    changedKeys(before, after).map((key) => `deck:${deckId}.overrides.${key}`);
  switch (change.kind) {
    case "collection_preferences": {
      const writes = changedKeys(change.before, change.after).map((key) => `collection.${key}`);
      return { reads: writes, writes };
    }
    case "deck_preset_create":
      return { reads: [], writes: [`preset:${change.presetId}#`] };
    case "deck_preset_update": {
      const { presetId, before, after } = change;
      return {
        reads: [`preset:${presetId}#`],
        writes: [
          ...(before.name === after.name ? [] : [`preset:${presetId}.name`]),
          ...changedKeys(before.config, after.config).map((key) => `preset:${presetId}.${key}`),
        ],
      };
    }
    case "deck_preset_delete": {
      const preset = [`preset:${change.presetId}`, `preset:${change.presetId}#`];
      const decks = change.reassignedDeckIds.map((id) => `deck:${id}.presetId`);
      return { reads: [...preset, ...decks], writes: [...preset, ...decks] };
    }
    case "deck_settings": {
      const { deckId, before, after } = change;
      const writes = [
        ...(before.presetId === after.presetId ? [] : [`deck:${deckId}.presetId`]),
        ...deckFields(deckId, before.overrides, after.overrides),
      ];
      return {
        reads: before.presetId === after.presetId ? [] : [`preset:${after.presetId}#`],
        writes,
      };
    }
    case "deck_preset_apply_to_subdecks": {
      const decks = Object.keys(change.before).map((id) => `deck:${id}.presetId`);
      return { reads: [`preset:${change.presetId}#`, ...decks], writes: decks };
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

export function pendingStudySettings(
  entry: OfflinePendingChange,
): OfflineStudySettingsChange | undefined {
  const { edit } = entry;
  return isSupportedPendingChange(edit) && edit.version === OFFLINE_STUDY_SETTINGS_VERSION
    ? edit.command.payload.change
    : undefined;
}

/** Decks whose rows a change writes: the Instance must have them before it can apply. */
export function studySettingsDeckIds(change: OfflineStudySettingsChange): readonly string[] {
  switch (change.kind) {
    case "collection_preferences":
    case "deck_preset_create":
    case "deck_preset_update":
      return [];
    case "deck_preset_delete":
      return change.reassignedDeckIds;
    case "deck_settings":
      return [change.deckId];
    case "deck_preset_apply_to_subdecks":
      return [change.deckId, ...Object.keys(change.before)];
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Whether a change wrote a Deck Preset's existence or a Deck's assigned Deck Preset. */
export function studySettingsPlacePreset(
  change: OfflineStudySettingsChange,
  presetId: string,
  deckId: string | null,
): boolean {
  const keys = [`preset:${presetId}#`, ...(deckId === null ? [] : [`deck:${deckId}.presetId`])];
  return settingsAccess(change).writes.some((key) => keys.some((read) => overlaps(key, read)));
}

/**
 * The local base comes from projected changes, so they are the dependencies. A Deck Preset delete
 * also waits for unprojected (for example held) work that still uses the Deck Preset, because the
 * Instance may apply that work later.
 */
export function planOfflineStudySettings(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
  intent: OfflineStudySettingsIntent,
  newId: () => string,
  unprojected: readonly OfflinePendingChange[] = [],
): { readonly change: OfflineStudySettingsChange; readonly requires: string[] } | null {
  const change = buildChange(snapshot, intent, newId);
  if (!change) return null;
  const presetUsers =
    change.kind === "deck_preset_delete"
      ? [...ledger.pending, ...unprojected].flatMap((entry) =>
          usesDeckPreset(entry, change.presetId) ? [entry.id] : [],
        )
      : [];
  const { reads, writes } = settingsAccess(change);
  const touched = [...reads, ...writes];
  // The displayed subtree excludes Decks trashed on this device, so it uploads after them.
  const subtree =
    change.kind === "deck_preset_apply_to_subdecks"
      ? new Set(
          activeSubtree(
            snapshot.decks.map((deck) => ({ ...deck, trashedAt: null })),
            change.deckId,
          ),
        )
      : new Set<string>();
  const named = new Set(studySettingsDeckIds(change));
  const projected = ledger.pending.flatMap((entry) => {
    if (entry.problem?.kind === "held") return [];
    if (entry.localTrash?.deckIds.some((id) => subtree.has(id))) return [entry.id];
    // Settings written to a Deck wait for its Trash or restore on this device.
    if (trashesOrRestoresDeck(entry) && entry.localTrash?.deckIds.some((id) => named.has(id)))
      return [entry.id];
    if (entry.edit.version === OFFLINE_DECK_CHANGE_VERSION) {
      const { id, change: deck } = entry.edit.command.payload;
      // A Deck created on this device, or a subtree it created, renamed, or moved into or
      // out of: the Instance must hold the same Decks before this change applies to them.
      return (deck.kind === "create" && named.has(id)) ||
        subtree.has(id) ||
        (deck.kind !== "rename" && deck.parentDeckId !== null && subtree.has(deck.parentDeckId)) ||
        (deck.kind === "move" && deck.before !== null && subtree.has(deck.before))
        ? [entry.id]
        : [];
    }
    const previous = pendingStudySettings(entry);
    if (!previous) return [];
    return settingsAccess(previous).writes.some((key) =>
      touched.some((read) => overlaps(key, read)),
    )
      ? [entry.id]
      : [];
  });
  return { change, requires: [...new Set([...projected, ...presetUsers])] };
}

function trashesOrRestoresDeck({ edit }: OfflinePendingChange): boolean {
  if (edit.version !== OFFLINE_TRASH_VERSION) return false;
  const { kind } = edit.command.payload.change;
  return kind === "trash_deck" || kind === "restore_deck";
}

/** A Deck creation or settings change that names the Deck Preset (assigns, applies, or edits it). */
function usesDeckPreset(entry: OfflinePendingChange, presetId: string): boolean {
  const { edit } = entry;
  if (edit.version === OFFLINE_DECK_CHANGE_VERSION) {
    const { change } = edit.command.payload;
    return change.kind === "create" && change.presetId === presetId;
  }
  const previous = pendingStudySettings(entry);
  return Boolean(
    previous && settingsAccess(previous).reads.some((key) => overlaps(key, `preset:${presetId}#`)),
  );
}

export interface StudySettingsRows {
  collection: Collection;
  readonly decks: Map<string, Deck>;
  readonly deckPresets: Map<string, DeckPreset>;
}

/** Applies the device's changed fields to the working rows. Returns false to skip. */
export function projectStudySettingsChange(
  rows: StudySettingsRows,
  change: OfflineStudySettingsChange,
  authoredAt: number,
): boolean {
  const { decks, deckPresets } = rows;
  switch (change.kind) {
    case "collection_preferences": {
      const updates = Object.fromEntries(
        changedKeys(change.before, change.after).map((key) => [key, change.after[key]]),
      );
      rows.collection = { ...rows.collection, ...updates };
      return true;
    }
    case "deck_preset_create":
      // A canonical pull can arrive before the receipt. Don't create another copy.
      if (!deckPresets.has(change.presetId))
        deckPresets.set(change.presetId, {
          id: change.presetId,
          collectionId: rows.collection.id,
          ...change.after,
          isDefault: false,
          createdAt: authoredAt,
          updatedAt: authoredAt,
        });
      return true;
    case "deck_preset_update": {
      const preset = deckPresets.get(change.presetId);
      if (!preset) return false;
      const { before, after } = change;
      deckPresets.set(preset.id, {
        ...preset,
        name: before.name === after.name ? preset.name : after.name,
        config: {
          ...preset.config,
          ...Object.fromEntries(
            changedKeys(before.config, after.config).map((key) => [key, after.config[key]]),
          ),
        },
        updatedAt: authoredAt,
      });
      return true;
    }
    case "deck_preset_delete": {
      if (!deckPresets.has(change.presetId)) return true;
      const fallback = [...deckPresets.values()].find(({ isDefault }) => isDefault);
      if (!fallback || fallback.id === change.presetId) return false;
      deckPresets.delete(change.presetId);
      for (const deck of decks.values()) {
        if (deck.presetId === change.presetId)
          decks.set(deck.id, { ...deck, presetId: fallback.id, updatedAt: authoredAt });
      }
      return true;
    }
    case "deck_settings": {
      const deck = decks.get(change.deckId);
      const { before, after } = change;
      const presetChanged = before.presetId !== after.presetId;
      if (!deck || (presetChanged && !deckPresets.has(after.presetId))) return false;
      const patch = Object.fromEntries(
        changedKeys(before.overrides, after.overrides).map((key) => [
          key,
          after.overrides[key] ?? null,
        ]),
      ) as DeckOverrides;
      decks.set(deck.id, {
        ...deck,
        presetId: presetChanged ? after.presetId : deck.presetId,
        overrides: mergeDeckOverrides(deck.overrides, patch),
        updatedAt: authoredAt,
      });
      return true;
    }
    case "deck_preset_apply_to_subdecks": {
      const target = decks.get(change.deckId);
      if (!target || target.trashedAt !== null || !deckPresets.has(change.presetId)) return false;
      for (const id of activeSubtree([...decks.values()], change.deckId)) {
        const deck = decks.get(id);
        if (deck) decks.set(id, { ...deck, presetId: change.presetId, updatedAt: authoredAt });
      }
      return true;
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/**
 * Settings a rating's effective rules read: Study Day settings, the Decks from the Card's
 * home Deck and the studied Deck up to their roots, and their Deck Presets.
 */
export function studyRulesDependencies(
  ledger: OfflineSyncLedger,
  decks: readonly Deck[],
  cardDeckId: string,
  targetDeckId: string,
): string[] {
  const byId = new Map(decks.map((deck) => [deck.id, deck]));
  const deckIds = new Set(
    [cardDeckId, targetDeckId].flatMap((id) => [id, ...getDeckAncestorIds(id, byId)]),
  );
  const presetIds = new Set([...deckIds].flatMap((id) => byId.get(id)?.presetId ?? []));
  return ledger.pending.flatMap((entry) => {
    const change = pendingStudySettings(entry);
    // Rejected or held settings are not part of the local rules.
    if (!change || entry.problem) return [];
    const affects = (() => {
      switch (change.kind) {
        case "collection_preferences":
          return true;
        case "deck_preset_create":
          return false;
        case "deck_preset_update":
          return presetIds.has(change.presetId);
        case "deck_preset_delete":
          return (
            presetIds.has(change.presetId) || change.reassignedDeckIds.some((id) => deckIds.has(id))
          );
        case "deck_settings":
          return deckIds.has(change.deckId);
        case "deck_preset_apply_to_subdecks":
          return Object.keys(change.before).some((id) => deckIds.has(id));
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    })();
    return affects ? [entry.id] : [];
  });
}

export interface StudySettingsRow {
  readonly label: string;
  readonly value: unknown;
}

function changedRows<T extends object>(before: T, after: T): StudySettingsRow[] {
  return changedKeys(before, after).map((key) => ({ label: String(key), value: after[key] }));
}

/** The attempted values, field by field, for Sync Hub. */
export function describeStudySettingsChange(
  change: OfflineStudySettingsChange,
): StudySettingsRow[] {
  switch (change.kind) {
    case "collection_preferences":
      return changedRows(change.before, change.after);
    case "deck_preset_create":
      return [{ label: "name", value: change.after.name }];
    case "deck_preset_update":
      return [
        ...changedRows({ name: change.before.name }, { name: change.after.name }),
        ...changedRows(change.before.config, change.after.config),
      ];
    case "deck_preset_delete":
      return [{ label: "Delete Deck Preset", value: change.before.name }];
    case "deck_settings":
      return [
        ...changedRows({ presetId: change.before.presetId }, { presetId: change.after.presetId }),
        ...changedRows(change.before.overrides, change.after.overrides),
      ];
    case "deck_preset_apply_to_subdecks":
      return Object.keys(change.before).map((label) => ({ label, value: change.presetId }));
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** The Instance's current values for the fields a change attempted, or null if gone. */
export function instanceStudySettings(
  snapshot: CollectionSnapshot,
  change: OfflineStudySettingsChange,
): StudySettingsRow[] | null {
  const pick = (values: object) =>
    describeStudySettingsChange(change).map(({ label }) => ({
      label,
      value: (values as Record<string, unknown>)[label],
    }));
  switch (change.kind) {
    case "collection_preferences":
      return pick(snapshot.collection);
    case "deck_preset_create":
    case "deck_preset_update": {
      const preset = snapshot.deckPresets.find(({ id }) => id === change.presetId);
      return preset ? pick({ name: preset.name, ...preset.config }) : null;
    }
    case "deck_preset_delete": {
      const preset = snapshot.deckPresets.find(({ id }) => id === change.presetId);
      if (!preset) return null;
      return [
        { label: "name", value: preset.name },
        {
          label: "Decks",
          value: snapshot.decks
            .filter(({ presetId }) => presetId === preset.id)
            .map(({ id }) => id),
        },
      ];
    }
    case "deck_settings": {
      const deck = snapshot.decks.find(({ id }) => id === change.deckId);
      return deck ? pick({ presetId: deck.presetId, ...deck.overrides }) : null;
    }
    case "deck_preset_apply_to_subdecks": {
      const decks = new Map(snapshot.decks.map((deck) => [deck.id, deck]));
      const target = decks.get(change.deckId);
      if (!target || target.trashedAt !== null) return null;
      return activeSubtree(snapshot.decks, change.deckId).map((id) => ({
        label: id,
        value: decks.get(id)?.presetId,
      }));
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Reapplies the attempted fields over the Instance values Sync Hub now shows. */
export function rebaseStudySettingsChange(
  snapshot: CollectionSnapshot,
  change: OfflineStudySettingsChange,
): OfflineStudySettingsChange | null {
  if (change.kind === "deck_preset_create") return null;
  const rows: StudySettingsRows = {
    collection: snapshot.collection,
    decks: new Map(snapshot.decks.map((deck) => [deck.id, deck])),
    deckPresets: new Map(snapshot.deckPresets.map((preset) => [preset.id, preset])),
  };
  if (!projectStudySettingsChange(rows, change, 0)) return null;
  const noId = () => invalid("A rebased change never creates a Deck Preset.");
  try {
    switch (change.kind) {
      case "collection_preferences":
        return buildChange(snapshot, { kind: change.kind, after: rows.collection }, noId);
      case "deck_preset_update": {
        const preset = rows.deckPresets.get(change.presetId);
        return preset
          ? buildChange(snapshot, { kind: change.kind, presetId: preset.id, ...preset }, noId)
          : null;
      }
      case "deck_preset_delete":
      case "deck_preset_apply_to_subdecks":
        return buildChange(snapshot, change, noId);
      case "deck_settings": {
        const current = snapshot.decks.find(({ id }) => id === change.deckId);
        const next = rows.decks.get(change.deckId);
        if (!current || !next) return null;
        const before = { presetId: current.presetId, overrides: current.overrides };
        const after = { presetId: next.presetId, overrides: next.overrides };
        return sameSettingsValue(before, after)
          ? null
          : { kind: change.kind, deckId: change.deckId, before, after };
      }
      default: {
        const exhaustive: never = change;
        return exhaustive;
      }
    }
  } catch {
    return null;
  }
}
