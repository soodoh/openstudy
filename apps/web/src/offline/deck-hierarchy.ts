import {
  type CollectionSnapshot,
  type Deck,
  getDeckAncestorIds,
  normalizeDeckSegment,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineDeckChange,
  type PendingDeckChange,
  wouldCreateDeckCycle,
} from "@openstudy/domain";
import { createOperationId } from "../lib/operation-id";
import { pendingStudySettings, studySettingsPlacePreset } from "./study-settings";
import type { OfflinePendingChange } from "./sync-ledger";

export type OfflineDeckInput =
  | { readonly kind: "create"; readonly name: string; readonly parentDeckId: string | null }
  | { readonly kind: "rename"; readonly deckId: string; readonly name: string }
  | { readonly kind: "move"; readonly deckId: string; readonly parentDeckId: string | null };

export type OfflineDeckPlan =
  | {
      readonly status: "planned";
      readonly id: string;
      readonly change: OfflineDeckChange;
      readonly requires: readonly string[];
    }
  | { readonly status: "invalid"; readonly message: string };

const invalidName = 'Deck name must be non-empty and cannot contain "::".';

function invalid(message: string): OfflineDeckPlan {
  return { status: "invalid", message };
}

function activeDecks(snapshot: Pick<CollectionSnapshot, "decks">) {
  return new Map(
    snapshot.decks.filter(({ trashedAt }) => trashedAt === null).map((deck) => [deck.id, deck]),
  );
}

function deckChangeOf(entry: OfflinePendingChange): PendingDeckChange | undefined {
  return entry.edit.version === OFFLINE_DECK_CHANGE_VERSION ? entry.edit : undefined;
}

/** Only an earlier device-local result that this change reads is a dependency. */
function deckChangeDependencies(
  pending: readonly OfflinePendingChange[],
  id: string,
  change: OfflineDeckChange,
): string[] {
  const parentDeckId = change.kind === "rename" ? null : change.parentDeckId;
  return pending.flatMap((entry) => {
    // A local Trash change can make this Deck or its new parent active, or reparent it.
    if (entry.edit.version === OFFLINE_TRASH_VERSION)
      return entry.localTrash?.deckIds.some((deckId) => deckId === id || deckId === parentDeckId)
        ? [entry.id]
        : [];
    // A new Deck takes the Deck Preset this device created or assigned to its parent.
    const settings = pendingStudySettings(entry);
    if (settings)
      return change.kind === "create" &&
        studySettingsPlacePreset(settings, change.presetId, change.parentDeckId)
        ? [entry.id]
        : [];
    const earlier = deckChangeOf(entry)?.command.payload;
    if (!earlier) return [];
    const reads =
      (earlier.change.kind === "create" && (earlier.id === id || earlier.id === parentDeckId)) ||
      (earlier.id === id && earlier.change.kind === change.kind);
    return reads ? [entry.id] : [];
  });
}

/** Validate one Deck change against the local view with the same rules as the online commands. */
export function planOfflineDeckChange(
  local: CollectionSnapshot,
  pending: readonly OfflinePendingChange[],
  input: OfflineDeckInput,
): OfflineDeckPlan {
  const decks = activeDecks(local);
  let id: string;
  let change: OfflineDeckChange;
  switch (input.kind) {
    case "create": {
      const name = normalizeDeckSegment(input.name);
      if (!name) return invalid(invalidName);
      const parent = input.parentDeckId === null ? null : decks.get(input.parentDeckId);
      if (parent === undefined) return invalid("The parent Deck is no longer available.");
      // Matches online creation: inherit the parent's Deck Preset, else the Collection default.
      const presetId = parent?.presetId ?? local.deckPresets.find(({ isDefault }) => isDefault)?.id;
      const operationId = createOperationId();
      if (!presetId || !operationId) return invalid("This Deck cannot be created offline.");
      id = operationId;
      change = { kind: "create", parentDeckId: input.parentDeckId, name, presetId };
      break;
    }
    case "rename": {
      const deck = decks.get(input.deckId);
      if (!deck) return invalid("This Deck is no longer available.");
      const name = normalizeDeckSegment(input.name);
      if (!name) return invalid(invalidName);
      if (name === deck.name) return invalid("Enter a different Deck name.");
      id = deck.id;
      change = { kind: "rename", before: deck.name, name };
      break;
    }
    case "move": {
      const deck = decks.get(input.deckId);
      if (!deck) return invalid("This Deck is no longer available.");
      const { parentDeckId } = input;
      if (parentDeckId !== null && !decks.has(parentDeckId))
        return invalid("The parent Deck is no longer available.");
      if (wouldCreateDeckCycle(deck.id, parentDeckId, decks))
        return invalid("Cannot move a Deck under itself or one of its subdecks.");
      if (parentDeckId === deck.parentDeckId) return invalid("Choose a different parent Deck.");
      id = deck.id;
      change = { kind: "move", before: deck.parentDeckId, parentDeckId };
      break;
    }
    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
  return { status: "planned", id, change, requires: deckChangeDependencies(pending, id, change) };
}

/**
 * Overlay one saved Deck change. Returns false when the local view can no longer apply
 * it whole, so the change and its dependents are skipped rather than partially shown.
 */
export function projectDeckChange(
  decks: Map<string, Deck>,
  { collectionId, command }: PendingDeckChange,
  authoredAt: number,
): boolean {
  const { id, change } = command.payload;
  const deck = decks.get(id);
  const parentAvailable = (parentDeckId: string | null) =>
    parentDeckId === null || decks.get(parentDeckId)?.trashedAt === null;
  switch (change.kind) {
    case "create": {
      const { parentDeckId, name, presetId } = change;
      // A pull can deliver the canonical Deck before its receipt.
      if (deck) return deck.parentDeckId === parentDeckId && deck.name === name;
      if (!parentAvailable(parentDeckId)) return false;
      decks.set(id, {
        id,
        collectionId,
        parentDeckId,
        name,
        presetId,
        isDefault: false,
        overrides: {},
        trashedAt: null,
        createdAt: authoredAt,
        updatedAt: authoredAt,
      });
      return true;
    }
    case "rename":
      if (!deck || deck.trashedAt !== null) return false;
      decks.set(id, { ...deck, name: change.name });
      return true;
    case "move": {
      const { parentDeckId } = change;
      if (
        !deck ||
        deck.trashedAt !== null ||
        !parentAvailable(parentDeckId) ||
        wouldCreateDeckCycle(id, parentDeckId, decks)
      )
        return false;
      decks.set(id, { ...deck, parentDeckId });
      return true;
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** The same rename or move, checked against the current Instance value instead of the saved one. */
export function resolvedDeckChange(
  canonical: Pick<CollectionSnapshot, "decks">,
  id: string,
  change: OfflineDeckChange,
): OfflineDeckChange | null {
  const decks = activeDecks(canonical);
  const deck = decks.get(id);
  if (!deck) return null;
  switch (change.kind) {
    case "create":
      return null;
    case "rename":
      return deck.name === change.name ? null : { ...change, before: deck.name };
    case "move": {
      const { parentDeckId } = change;
      if (
        deck.parentDeckId === parentDeckId ||
        (parentDeckId !== null && !decks.has(parentDeckId)) ||
        wouldCreateDeckCycle(id, parentDeckId, decks)
      )
        return null;
      return { ...change, before: deck.parentDeckId };
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Deck changes that place a Deck whose effective rules a rating embeds. */
export function deckRuleDependencies(
  pending: readonly OfflinePendingChange[],
  visible: ReadonlySet<string>,
  decks: readonly Deck[],
  deckIds: readonly string[],
): Set<string> {
  const byId = new Map(decks.map((deck) => [deck.id, deck]));
  const chain = new Set(deckIds.flatMap((id) => [id, ...getDeckAncestorIds(id, byId)]));
  return new Set(
    pending.flatMap((entry) => {
      const payload = deckChangeOf(entry)?.command.payload;
      if (!payload || !visible.has(entry.id) || !chain.has(payload.id)) return [];
      const { change } = payload;
      // Only a placement the local view shows shaped the rating's rules.
      const placed =
        change.kind !== "rename" && byId.get(payload.id)?.parentDeckId === change.parentDeckId;
      return placed ? [entry.id] : [];
    }),
  );
}

/**
 * A Note or Card placed in a Deck created or restored from Trash on this device waits for that
 * Deck to be active on the Instance.
 */
export function deckCreationDependencies(
  pending: readonly OfflinePendingChange[],
  deckIds: readonly string[],
): string[] {
  const placed = new Set(deckIds);
  return pending.flatMap((entry) => {
    const payload = deckChangeOf(entry)?.command.payload;
    if (payload)
      return payload.change.kind === "create" && placed.has(payload.id) ? [entry.id] : [];
    return restoresDeck(entry) && entry.localTrash?.deckIds.some((id) => placed.has(id))
      ? [entry.id]
      : [];
  });
}

function restoresDeck({ edit }: OfflinePendingChange): boolean {
  return (
    edit.version === OFFLINE_TRASH_VERSION && edit.command.payload.change.kind === "restore_deck"
  );
}
