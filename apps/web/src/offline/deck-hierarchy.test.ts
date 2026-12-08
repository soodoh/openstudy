import { expect, test } from "bun:test";
import {
  type Collection,
  type CollectionSnapshot,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckPreset,
  type OfflineDeckChange,
  type PendingDeckChange,
  resolveDeckPath,
} from "@openstudy/domain";
import {
  deckCreationDependencies,
  deckRuleDependencies,
  planOfflineDeckChange,
  resolvedDeckChange,
} from "./deck-hierarchy";
import { trashChangeDependencies } from "./offline-trash";
import { projectPendingSnapshot } from "./pending-overlay";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

const collectionId = "collection";
const base = { collectionId, createdAt: 1, updatedAt: 1 };

function deck(id: string, parentDeckId: string | null = null, presetId = "default-preset"): Deck {
  return {
    ...base,
    id,
    parentDeckId,
    name: id.replace("deck-", ""),
    isDefault: id === "deck-default",
    presetId,
    overrides: {},
    trashedAt: null,
  };
}

function preset(id: string, isDefault: boolean): DeckPreset {
  return { ...base, id, name: id, isDefault, config: DEFAULT_DECK_PRESET_CONFIG };
}

const snapshot: CollectionSnapshot = {
  version: 1,
  instanceOrigin: "https://openstudy.test",
  cursor: { collectionId, revision: 10, syncEpoch: "epoch" },
  collection: { id: collectionId, userId: "learner" } as Collection,
  decks: [deck("deck-default"), deck("deck-french", null, "french-preset"), deck("deck-verbs")],
  deckPresets: [preset("default-preset", true), preset("french-preset", false)],
  filteredDecks: [],
  noteTypes: [],
  notes: [],
  cards: [],
  tags: [],
  mediaAssets: [],
};

function pending(
  id: string,
  deckId: string,
  change: OfflineDeckChange,
  requires: string[] = [],
  problem?: OfflinePendingChange["problem"],
): OfflinePendingChange {
  const edit: PendingDeckChange = {
    version: 7,
    operationId: id,
    collectionId,
    baseRevision: 10,
    syncEpoch: "epoch",
    command: { type: "deck.offline_change", payload: { id: deckId, change, dependsOn: [] } },
  };
  return { id, edit, requires, releasesDependents: true, ...(problem ? { problem } : {}) };
}

function ledger(...entries: OfflinePendingChange[]): OfflineSyncLedger {
  return { pending: entries, verified: [] };
}

function paths(local: CollectionSnapshot) {
  const byId = new Map(local.decks.map((row) => [row.id, row]));
  return Object.fromEntries(
    local.decks
      .filter(({ trashedAt }) => trashedAt === null)
      .map(({ id }) => [id, resolveDeckPath(id, byId)]),
  );
}

const nested = ledger(
  pending("create-languages", "deck-languages", {
    kind: "create",
    parentDeckId: null,
    name: "Languages",
    presetId: "default-preset",
  }),
  pending(
    "create-romance",
    "deck-romance",
    { kind: "create", parentDeckId: "deck-languages", name: "Romance", presetId: "default-preset" },
    ["create-languages"],
  ),
  pending(
    "move-french",
    "deck-french",
    { kind: "move", before: null, parentDeckId: "deck-romance" },
    ["create-romance"],
  ),
  pending("rename-verbs", "deck-verbs", { kind: "rename", before: "verbs", name: "Verbs" }),
);

test("the overlay shows nested offline Decks, a moved subtree, and a rename before sync", () => {
  expect(paths(projectPendingSnapshot(snapshot, nested))).toEqual({
    "deck-default": "default",
    "deck-languages": "Languages",
    "deck-romance": "Languages::Romance",
    "deck-french": "Languages::Romance::french",
    "deck-verbs": "Verbs",
  });
});

test("a conflicting Deck change and its dependents show the Instance hierarchy, not part of the change", () => {
  const conflict = { kind: "conflict", message: "Moved on the Instance", revision: 11 } as const;
  const local = projectPendingSnapshot(
    snapshot,
    ledger(
      pending(
        "move-french",
        "deck-french",
        { kind: "move", before: null, parentDeckId: "deck-verbs" },
        [],
        conflict,
      ),
      pending(
        "create-grammar",
        "deck-grammar",
        { kind: "create", parentDeckId: "deck-french", name: "Grammar", presetId: "french-preset" },
        [],
        conflict,
      ),
      pending(
        "create-irregular",
        "deck-irregular",
        {
          kind: "create",
          parentDeckId: "deck-grammar",
          name: "Irregular",
          presetId: "french-preset",
        },
        ["create-grammar"],
      ),
    ),
  );
  expect(paths(local)).toEqual({
    "deck-default": "default",
    "deck-french": "french",
    "deck-verbs": "verbs",
  });
});

test("a move that a pulled Instance change turned into a cycle is not projected", () => {
  const pulled = {
    ...snapshot,
    decks: [deck("deck-default"), deck("deck-french"), deck("deck-verbs", "deck-french")],
  };
  const local = projectPendingSnapshot(
    pulled,
    ledger(
      pending("move-french", "deck-french", {
        kind: "move",
        before: null,
        parentDeckId: "deck-verbs",
      }),
    ),
  );
  expect(paths(local)["deck-french"]).toBe("french");
});

test("planning applies the online naming, preset, and hierarchy rules to the local view", () => {
  const local = projectPendingSnapshot(snapshot, nested);
  const pendingChanges = nested.pending;

  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "create",
      name: "  Grammar ",
      parentDeckId: "deck-french",
    }),
  ).toMatchObject({
    status: "planned",
    change: {
      kind: "create",
      name: "Grammar",
      parentDeckId: "deck-french",
      presetId: "french-preset",
    },
    // Creating under French doesn't read where French is.
    requires: [],
  });
  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "create",
      name: "Top",
      parentDeckId: null,
    }),
  ).toMatchObject({ status: "planned", change: { presetId: "default-preset" }, requires: [] });
  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "create",
      name: "A::B",
      parentDeckId: null,
    }),
  ).toMatchObject({ status: "invalid" });

  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "move",
      deckId: "deck-languages",
      parentDeckId: "deck-french",
    }),
  ).toEqual({
    status: "invalid",
    message: "Cannot move a Deck under itself or one of its subdecks.",
  });
  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "move",
      deckId: "deck-verbs",
      parentDeckId: "deck-romance",
    }),
  ).toMatchObject({
    status: "planned",
    id: "deck-verbs",
    change: { kind: "move", before: null, parentDeckId: "deck-romance" },
    requires: ["create-romance"],
  });
  expect(
    planOfflineDeckChange(local, pendingChanges, {
      kind: "rename",
      deckId: "deck-romance",
      name: "Romance languages",
    }),
  ).toMatchObject({
    status: "planned",
    change: { kind: "rename", before: "Romance", name: "Romance languages" },
    requires: ["create-romance"],
  });
});

test("a rating depends on queued Deck changes that place its Home Deck or study target, not on renames", () => {
  const local = projectPendingSnapshot(snapshot, nested);
  const visible = new Set(nested.pending.map(({ id }) => id));
  expect([
    ...deckRuleDependencies(nested.pending, visible, local.decks, ["deck-french", "deck-french"]),
  ]).toEqual(["create-languages", "create-romance", "move-french"]);
  expect([
    ...deckRuleDependencies(nested.pending, visible, local.decks, ["deck-verbs", "deck-default"]),
  ]).toEqual([]);
});

test("a rating doesn't wait for a Deck move the local view couldn't apply", () => {
  const pulled = {
    ...snapshot,
    decks: [deck("deck-default"), deck("deck-french"), deck("deck-verbs", "deck-french")],
  };
  const cyclic = ledger(
    pending("move-french", "deck-french", {
      kind: "move",
      before: null,
      parentDeckId: "deck-verbs",
    }),
  );
  const local = projectPendingSnapshot(pulled, cyclic);
  expect([
    ...deckRuleDependencies(cyclic.pending, new Set(["move-french"]), local.decks, ["deck-french"]),
  ]).toEqual([]);
});

test("a Note placed in an offline-created Deck waits for that Deck's creation", () => {
  expect(deckCreationDependencies(nested.pending, ["deck-romance", "deck-french"])).toEqual([
    "create-romance",
  ]);
});

test("Apply mine re-checks a conflicting rename or move against the current Instance value", () => {
  const pulled = {
    ...snapshot,
    decks: [
      deck("deck-default"),
      { ...deck("deck-french"), name: "Français" },
      deck("deck-verbs", "deck-default"),
    ],
  };
  expect(
    resolvedDeckChange(pulled, "deck-french", { kind: "rename", before: "french", name: "French" }),
  ).toEqual({ kind: "rename", before: "Français", name: "French" });
  expect(
    resolvedDeckChange(pulled, "deck-verbs", {
      kind: "move",
      before: null,
      parentDeckId: "deck-french",
    }),
  ).toEqual({ kind: "move", before: "deck-default", parentDeckId: "deck-french" });
  expect(
    resolvedDeckChange(pulled, "deck-default", {
      kind: "move",
      before: null,
      parentDeckId: "deck-verbs",
    }),
  ).toBeNull();
});

test("Deck hierarchy and Trash changes on the same Decks wait for each other", () => {
  // Restoring Romance from Trash on this device made it a possible parent again.
  const restore: OfflinePendingChange = {
    id: "restore-romance",
    edit: {
      version: 6,
      operationId: "restore-romance",
      collectionId,
      baseRevision: 10,
      syncEpoch: "epoch",
      command: {
        type: "trash.offline_change",
        payload: { change: { kind: "restore_deck", id: "deck-romance" }, dependsOn: [] },
      },
    },
    requires: [],
    releasesDependents: true,
    localTrash: { deckIds: ["deck-romance"], noteIds: [], cardIds: [] },
  };
  const restored = ledger(...nested.pending, restore);
  const local = projectPendingSnapshot(snapshot, restored);
  expect(
    planOfflineDeckChange(local, restored.pending, {
      kind: "move",
      deckId: "deck-verbs",
      parentDeckId: "deck-romance",
    }),
  ).toMatchObject({ status: "planned", requires: ["create-romance", "restore-romance"] });
  expect(
    planOfflineDeckChange(local, restored.pending, {
      kind: "rename",
      deckId: "deck-default",
      name: "Inbox",
    }),
  ).toMatchObject({ status: "planned", requires: [] });

  // Trashing Romance reads its creation and the move that placed French inside it.
  expect(
    trashChangeDependencies(nested.pending, {
      deckIds: ["deck-romance", "deck-french"],
      noteIds: [],
      cardIds: [],
    }),
  ).toEqual(["create-romance", "move-french"]);
  expect(
    trashChangeDependencies(nested.pending, {
      deckIds: ["deck-default"],
      noteIds: [],
      cardIds: [],
    }),
  ).toEqual([]);
});

test("a Note placed in a Deck restored from Trash on this device waits for that restore", () => {
  const restore: OfflinePendingChange = {
    id: "restore-french",
    requires: [],
    releasesDependents: true,
    localTrash: { deckIds: ["deck-french", "deck-verbs"], noteIds: [], cardIds: [] },
    edit: {
      version: 6,
      operationId: "restore-french",
      collectionId,
      baseRevision: 10,
      syncEpoch: "epoch",
      command: {
        type: "trash.offline_change",
        payload: { change: { kind: "restore_deck", id: "deck-french" }, dependsOn: [] },
      },
    },
  };
  expect(deckCreationDependencies([restore], ["deck-verbs"])).toEqual(["restore-french"]);
  expect(deckCreationDependencies([restore], ["deck-default"])).toEqual([]);
});
