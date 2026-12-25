// Which earlier local changes a new Pending Change depends on, run through the queue's pure core
// (`stagePendingChanges`), the same entry point `enqueue` uses. The matrix is a characterization:
// a refactor of dependency inference must leave it unchanged.
import { describe, expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG, OFFLINE_NOTE_CHANGE_VERSION } from "@openstudy/domain";
import { getStudyDay, LEECH_TAG } from "@openstudy/scheduler";
import {
  dependencySnapshot,
  NOW,
  namedWriter,
  outcome,
  queuedAsset,
  READERS,
  type Reader,
  rate,
  readerOutcome,
  replicaView,
  reversed,
  save,
  stage,
  WRITERS,
  type Writer,
} from "./dependency-fixtures";
import {
  type DependencyRead,
  entriesRead,
  NO_REQUIRES,
  dependenciesFor as resolve,
} from "./pending-dependencies";
import { PENDING_FIXTURES } from "./pending-fixtures";
import { projectPendingSnapshot } from "./pending-overlay";
import {
  planAutomaticTimezone,
  planDeckChange,
  planNoteAuthoring,
  planNoteChange,
  planStudySettings,
  planTrashChanges,
} from "./pending-plans";
import type { PendingPlanner } from "./pending-queue";
import type { OfflineReplicaView } from "./replica-access";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

/**
 * Per reader, the writers whose ledger changes the reader's outcome from `BASE`: the names of the
 * entries it requires, or `stale`/`invalid`/`unavailable`/`none`. A missing cell means the same
 * outcome as with an empty ledger.
 */
type Matrix = Partial<Record<Reader, Partial<Record<Writer, string>>>>;

/** Each reader saved on an empty ledger: it requires nothing (authoring's own new upload aside). */
const BASE: Record<Reader, string> = {
  "note-back": "",
  "note-front": "",
  "note-tags-leech": "",
  "note-tags-x": "",
  "note-trash": "",
  "author-edit": "",
  "author-convert": "",
  "author-create": "new",
  "trash-card": "",
  "trash-deck": "",
  "restore-deck": "",
  "deck-create": "",
  "deck-rename": "",
  "deck-move": "",
  "settings-deck": "",
  "settings-subdecks": "",
  "settings-preset-delete": "",
  "settings-collection": "",
  "automatic-timezone": "",
  rating: "",
  undo: "unavailable",
};

const CLEAN: Matrix = {
  "note-back": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v6-trash-card": "v6-trash-card",
  },
  "note-front": {
    "v2-front": "v2-front",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v6-trash-card": "v6-trash-card",
  },
  "note-tags-leech": {
    "v2-tags-leech": "v2-tags-leech",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v4-rate-leech": "v4-rate-leech",
    "v5-undo-leech": "v5-undo-leech~0 v5-undo-leech",
    "v6-trash-card": "v6-trash-card",
  },
  "note-tags-x": {
    "v2-tags-x": "v2-tags-x",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v6-trash-card": "v6-trash-card",
  },
  "note-trash": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-front": "v2-front",
    "v2-tags-leech": "v2-tags-leech",
    "v2-tags-x": "v2-tags-x",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v4-rate-leech": "v4-rate-leech",
    "v5-undo-leech": "v5-undo-leech~0 v5-undo-leech",
    "v6-trash-card": "v6-trash-card",
  },
  "author-edit": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-front": "v2-front",
    "v2-tags-leech": "v2-tags-leech",
    "v2-tags-x": "v2-tags-x",
    "v2-trash": "unavailable",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v4-rate-leech": "v4-rate-leech",
    "v5-undo-leech": "v5-undo-leech~0 v5-undo-leech",
    "v6-trash-card": "v6-trash-card",
  },
  "author-convert": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-front": "v2-front",
    "v2-trash": "invalid",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v6-trash-card": "v6-trash-card",
  },
  "author-create": {
    "v6-restore-deck": "v6-restore-deck new",
    "v7-create": "v7-create new",
    "v9-upload": "v9-upload",
  },
  "trash-card": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-front": "v2-front",
    "v2-tags-leech": "v2-tags-leech",
    "v2-tags-x": "v2-tags-x",
    "v2-trash": "stale",
    "v3-update": "v3-update",
    "v3-convert": "v3-convert",
    "v4-rate": "v4-rate",
    "v4-rate-leech": "v4-rate-leech",
    "v4-rate-sibling": "v4-rate-sibling",
    "v5-undo": "v5-undo~0 v5-undo",
    "v5-undo-leech": "v5-undo-leech~0 v5-undo-leech",
    "v6-trash-card": "v6-trash-card",
    "v7-move": "v7-move",
    "v8-subdecks": "v8-subdecks",
  },
  "trash-deck": {
    "v6-trash-deck": "stale",
    "v7-create": "v7-create",
    "v7-rename": "v7-rename",
    "v7-move": "v7-move",
    "v8-deck-settings": "v8-deck-settings",
    "v8-subdecks": "v8-subdecks",
  },
  "restore-deck": {
    "v6-restore-deck": "stale",
  },
  "deck-create": {
    "v6-trash-deck": "invalid",
    "v8-deck-settings": "v8-deck-settings",
    "v8-subdecks": "v8-subdecks",
  },
  "deck-rename": {
    "v6-trash-deck": "invalid",
    "v7-rename": "v7-rename",
  },
  "deck-move": {
    "v6-trash-deck": "invalid",
    "v7-move": "v7-move",
  },
  "settings-deck": {
    "v6-trash-deck": "v6-trash-deck",
  },
  "settings-subdecks": {
    "v6-trash-card": "v6-trash-card",
    "v6-trash-deck": "v6-trash-deck",
    "v7-create": "v7-create",
    "v7-rename": "v7-rename",
    "v7-move": "v7-move",
    "v8-deck-settings": "v8-deck-settings",
    "v8-subdecks": "v8-subdecks",
  },
  "settings-preset-delete": {
    "v8-deck-settings": "v8-deck-settings",
    "v8-preset-update": "v8-preset-update",
    "v8-subdecks": "v8-subdecks",
  },
  "settings-collection": {
    "v8-collection": "v8-collection",
  },
  "automatic-timezone": {
    "v8-collection": "v8-collection",
  },
  rating: {
    "v3-convert": "v3-convert",
    "v5-undo": "v5-undo~0 v5-undo",
    "v5-undo-leech": "v5-undo-leech~0 v5-undo-leech",
    "v6-trash-card": "v6-trash-card",
    "v8-subdecks": "v8-subdecks",
    "v8-collection": "v8-collection",
    // A change this version cannot read blocks every rating while it stays queued. The study
    // screen says a newer version saved it; Sync Hub can discard it, online or offline.
    unsupported: "stale",
  },
  undo: {
    "v4-rate": "v4-rate",
    "v4-rate-leech": "v4-rate-leech",
    "v4-rate-sibling": "v4-rate-sibling",
  },
};

const CONFLICT: Matrix = {
  "note-back": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
  },
  "note-front": {
    "v2-front": "v2-front",
  },
  "note-tags-leech": {
    "v2-tags-leech": "v2-tags-leech",
    "v5-undo-leech": "v5-undo-leech~0",
  },
  "note-tags-x": {
    "v2-tags-x": "v2-tags-x",
  },
  "note-trash": {
    "v1-back": "v1-back",
    "v2-back": "v2-back",
    "v2-front": "v2-front",
    "v2-tags-leech": "v2-tags-leech",
    "v2-tags-x": "v2-tags-x",
    "v5-undo-leech": "v5-undo-leech~0",
  },
  "author-edit": {
    "v1-back": "invalid",
    "v2-back": "invalid",
    "v2-front": "invalid",
    "v2-tags-leech": "invalid",
    "v2-tags-x": "invalid",
    "v5-undo-leech": "v5-undo-leech~0",
  },
  "author-convert": {
    "v1-back": "invalid",
    "v2-back": "invalid",
    "v2-front": "invalid",
  },
  "author-create": {
    "v9-upload": "v9-upload",
  },
  "trash-card": {
    "v1-back": "stale",
    "v2-back": "stale",
    "v2-front": "stale",
    "v2-tags-leech": "stale",
    "v2-tags-x": "stale",
    "v5-undo": "v5-undo~0",
    "v5-undo-leech": "v5-undo-leech~0",
  },
  "settings-preset-delete": {
    "v8-deck-settings": "v8-deck-settings",
    "v8-preset-update": "v8-preset-update",
    "v8-subdecks": "v8-subdecks",
  },
  rating: {
    "v4-rate": "stale",
    "v4-rate-leech": "stale",
    "v6-trash-card": "stale",
    unsupported: "stale",
  },
};

const readers = Object.keys(READERS) as Reader[];
const writers = Object.keys(WRITERS) as Writer[];

function matrix(problem?: OfflinePendingChange["problem"]) {
  const table: Record<string, Record<string, string>> = {};
  for (const reader of readers) {
    const row: Record<string, string> = {};
    for (const writer of writers) {
      const { ledger, names } = namedWriter(writer, problem);
      const result = readerOutcome(ledger, reader, names);
      if (result !== BASE[reader]) row[writer] = result;
    }
    if (Object.keys(row).length) table[reader] = row;
  }
  return table;
}

describe("which earlier local change a new change reads", () => {
  test("with an empty ledger, nothing is required", () => {
    const empty: OfflineSyncLedger = { pending: [], verified: [] };
    expect(
      Object.fromEntries(
        readers.map((reader) => [reader, readerOutcome(empty, reader, new Map())]),
      ),
    ).toEqual(BASE);
  });

  test("after each kind of local change", () => {
    expect(matrix()).toEqual(CLEAN);
  });

  // A conflicting writer is not clean: Trash and ratings that read it are stale, Note authoring
  // is refused, and Note changes, settings and Deck changes wait for it.
  test("after each kind of local change, held in Sync Hub as a conflict", () => {
    expect(matrix({ kind: "conflict", message: "Rejected" })).toEqual(CONFLICT);
  });
});

type Step = (view: OfflineReplicaView) => PendingPlanner<unknown>;

/** Saves named steps in order, then reports what `reader` requires after them. */
function after(
  steps: readonly (readonly [
    name: string,
    step: Step,
    problem?: OfflinePendingChange["problem"],
  ])[],
  reader: Step,
  snapshot = dependencySnapshot,
): string {
  let ledger: OfflineSyncLedger = { pending: [], verified: [] };
  const names = new Map<string, string>();
  for (const [name, step, problem] of steps) {
    const next = save(ledger, step(replicaView(ledger, snapshot)), snapshot);
    const added = next.pending.slice(ledger.pending.length);
    for (const entry of added) names.set(entry.id, name);
    ledger = problem
      ? {
          ...next,
          pending: next.pending.map((entry) =>
            added.includes(entry) ? { ...entry, problem } : entry,
          ),
        }
      : next;
  }
  const view = replicaView(ledger, snapshot);
  return outcome(view, reader(view), names);
}

const sorted = (requires: string) => requires.split(" ").sort().join(" ");
const held = { kind: "held", message: "Waiting" } as const;

const local = (view: OfflineReplicaView) => projectPendingSnapshot(view.snapshot, view.sync);

/** The Deck Preset created on this device, in the local view. */
function localPreset(view: OfflineReplicaView): string {
  const known = new Set(dependencySnapshot.deckPresets.map(({ id }) => id));
  return local(view).deckPresets.find(({ id }) => !known.has(id))?.id ?? "missing";
}

/** The Deck named `name` in the local view. */
function deckNamed(view: OfflineReplicaView, name: string): string {
  return local(view).decks.find((deck) => deck.name === name)?.id ?? "missing";
}

const createPreset: Step = () =>
  planStudySettings({
    kind: "deck_preset_create",
    name: "Local",
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
const retention =
  (deckId: (view: OfflineReplicaView) => string): Step =>
  (view) =>
    planStudySettings({
      kind: "deck_settings",
      deckId: deckId(view),
      overrides: { desiredRetention: 0.95 },
    });

describe("chains of local changes", () => {
  test("deleting a Deck Preset requires its creation and its assignments, in ledger order", () => {
    const steps = [
      ["create", createPreset],
      [
        "apply",
        (view: OfflineReplicaView) =>
          planStudySettings({
            kind: "deck_preset_apply_to_subdecks",
            deckId: "deck",
            presetId: localPreset(view),
          }),
      ],
      ["unrelated", retention(() => "other")],
    ] as const;
    expect(after(steps.slice(0, 1), steps[1][1])).toBe("create");
    expect(after(steps.slice(0, 2), steps[2][1])).toBe("");
    expect(
      after(steps, (view) =>
        planStudySettings({ kind: "deck_preset_delete", presetId: localPreset(view) }),
      ),
    ).toBe("create apply");
  });

  test("deleting a Deck Preset waits for a held Deck creation or assignment that uses it", () => {
    // Held work is not in the local view, but the Instance may still apply it later.
    expect(
      after(
        [
          [
            "create-held",
            () => planDeckChange({ kind: "create", name: "Held", parentDeckId: "other" }),
            held,
          ],
          [
            "assign-held",
            () => planStudySettings({ kind: "deck_settings", deckId: "child", presetId: "second" }),
            held,
          ],
          [
            "unrelated",
            () => planDeckChange({ kind: "create", name: "Elsewhere", parentDeckId: "deck" }),
            held,
          ],
        ],
        () => planStudySettings({ kind: "deck_preset_delete", presetId: "second" }),
      ),
    ).toBe("create-held assign-held");
  });

  test("applying a Deck Preset to subdecks waits for a Deck moved into the subtree", () => {
    expect(
      after(
        [
          [
            "move-in",
            () => planDeckChange({ kind: "move", deckId: "other", parentDeckId: "child" }),
          ],
          ["elsewhere", () => planDeckChange({ kind: "create", name: "Root", parentDeckId: null })],
        ],
        () =>
          planStudySettings({
            kind: "deck_preset_apply_to_subdecks",
            deckId: "deck",
            presetId: "second",
          }),
      ),
    ).toBe("move-in");
  });

  test("settings for a Deck created on this device wait for its creation", () => {
    expect(
      after(
        [
          ["create", () => planDeckChange({ kind: "create", name: "Sub", parentDeckId: "deck" })],
          ["elsewhere", () => planDeckChange({ kind: "create", name: "Root", parentDeckId: null })],
        ],
        retention((view) => deckNamed(view, "Sub")),
      ),
    ).toBe("create");
  });

  test("a new Deck waits for the local Deck Preset it inherits from its parent", () => {
    const steps = [
      ["create", createPreset],
      [
        "assign",
        (view: OfflineReplicaView) =>
          planStudySettings({ kind: "deck_settings", deckId: "deck", presetId: localPreset(view) }),
      ],
      ["unrelated", retention(() => "other")],
    ] as const;
    expect(
      after(steps, () => planDeckChange({ kind: "create", name: "Nested", parentDeckId: "deck" })),
    ).toBe("create assign");
    expect(after(steps, () => planDeckChange({ kind: "rename", deckId: "deck", name: "P" }))).toBe(
      "",
    );
  });

  test("per-Deck settings wait for that Deck's restore on this device", () => {
    const restore = [
      ["restore", () => planTrashChanges([{ kind: "restore_deck", id: "trashed" }])],
    ] as const;
    expect(
      after(
        restore,
        retention(() => "trashed"),
      ),
    ).toBe("restore");
    expect(
      after(
        restore,
        retention(() => "other"),
      ),
    ).toBe("");
  });

  test("a Deck change waits for the creation of its Deck or new parent", () => {
    const create = [
      ["create", () => planDeckChange({ kind: "create", name: "Created", parentDeckId: null })],
      ["unrelated", () => planDeckChange({ kind: "create", name: "Other", parentDeckId: null })],
    ] as const;
    expect(
      after(create, (view) =>
        planDeckChange({ kind: "move", deckId: "child", parentDeckId: deckNamed(view, "Created") }),
      ),
    ).toBe("create");
    expect(
      after(create, (view) =>
        planDeckChange({ kind: "rename", deckId: deckNamed(view, "Created"), name: "Renamed" }),
      ),
    ).toBe("create");
    // Creating under a Deck doesn't read where that Deck is.
    expect(
      after(
        [["move", () => planDeckChange({ kind: "move", deckId: "child", parentDeckId: "other" })]],
        () => planDeckChange({ kind: "create", name: "Nested", parentDeckId: "child" }),
      ),
    ).toBe("");
  });

  test("a Deck change waits for a restore that made its new parent active", () => {
    const restore = [
      ["restore", () => planTrashChanges([{ kind: "restore_deck", id: "trashed" }])],
    ] as const;
    expect(
      after(restore, () =>
        planDeckChange({ kind: "move", deckId: "child", parentDeckId: "trashed" }),
      ),
    ).toBe("restore");
    expect(
      after(restore, () => planDeckChange({ kind: "rename", deckId: "deck", name: "Inbox" })),
    ).toBe("");
  });

  test("a rating depends only on settings that change its effective rules", () => {
    expect(
      after(
        [
          [
            "preset",
            () =>
              planStudySettings({
                kind: "deck_preset_update",
                presetId: "default",
                name: "Default",
                config: {
                  ...DEFAULT_DECK_PRESET_CONFIG,
                  easyDays: { ...DEFAULT_DECK_PRESET_CONFIG.easyDays, sun: 0 },
                },
              }),
          ],
          ["other-deck", retention(() => "other")],
          [
            "other-preset",
            () =>
              planStudySettings({
                kind: "deck_preset_update",
                presetId: "second",
                name: "Renamed",
                config: DEFAULT_DECK_PRESET_CONFIG,
              }),
          ],
          [
            "rollover",
            () =>
              planStudySettings({
                kind: "collection_preferences",
                after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 2 },
              }),
          ],
        ],
        (view) => rate(view),
      ),
    ).toBe("preset rollover");
  });

  test("an automatic time zone change does not depend on earlier ratings, and later ratings depend on it", () => {
    const laSnapshot = {
      ...dependencySnapshot,
      collection: {
        ...dependencySnapshot.collection,
        timezone: "America/Los_Angeles",
        timezoneAutomatic: true,
      },
      studyUsage: {
        studyDay: getStudyDay(NOW, { timezone: "America/Los_Angeles", dayRolloverHour: 4 }),
        byCardId: {},
      },
    };
    expect(
      after(
        [["before-rating", (view) => rate(view)]],
        () => planAutomaticTimezone("Asia/Tokyo"),
        laSnapshot,
      ),
    ).toBe("");
    expect(
      after(
        [
          ["before-rating", (view) => rate(view)],
          ["auto-tz", () => planAutomaticTimezone("Asia/Tokyo")],
        ],
        (view) => rate(view, { deckId: "child" }),
        laSnapshot,
      ),
    ).toBe("auto-tz");
  });

  test("a Fixed -> Automatic same-zone toggle does not block ratings, while an Automatic -> Fixed pin chains on timezone", () => {
    const fixedSnapshot = {
      ...dependencySnapshot,
      collection: {
        ...dependencySnapshot.collection,
        timezone: "UTC",
        timezoneAutomatic: false,
      },
    };
    // Fixed -> Automatic keeping UTC writes only timezoneAutomatic, so a rating does not wait.
    expect(
      after(
        [
          [
            "enable-auto",
            () =>
              planStudySettings({
                kind: "collection_preferences",
                after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
              }),
          ],
        ],
        (view) => rate(view),
        fixedSnapshot,
      ),
    ).toBe("");

    // Automatic -> Fixed pinning depends on an earlier auto-move, and a later fixed zone edit
    // depends on that pin.
    const laSnapshot = {
      ...dependencySnapshot,
      collection: {
        ...dependencySnapshot.collection,
        timezone: "America/Los_Angeles",
        timezoneAutomatic: true,
      },
      studyUsage: {
        studyDay: getStudyDay(NOW, { timezone: "America/Los_Angeles", dayRolloverHour: 4 }),
        byCardId: {},
      },
    };
    expect(
      after(
        [["auto-tz", () => planAutomaticTimezone("Asia/Tokyo")]],
        () =>
          planStudySettings({
            kind: "collection_preferences",
            after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
          }),
        laSnapshot,
      ),
    ).toBe("auto-tz");
    expect(
      after(
        [
          ["auto-tz", () => planAutomaticTimezone("Asia/Tokyo")],
          [
            "pin-fixed",
            () =>
              planStudySettings({
                kind: "collection_preferences",
                after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
              }),
          ],
        ],
        () =>
          planStudySettings({
            kind: "collection_preferences",
            after: { timezone: "Europe/Paris", timezoneAutomatic: false, dayRolloverHour: 4 },
          }),
        laSnapshot,
      ),
    ).toBe("auto-tz pin-fixed");
  });

  test("a rating waits for Deck changes that place its Home Deck, not for renames", () => {
    expect(
      after(
        [
          ["move", () => planDeckChange({ kind: "move", deckId: "child", parentDeckId: "other" })],
          ["rename", () => planDeckChange({ kind: "rename", deckId: "child", name: "Child" })],
          ["rename-parent", () => planDeckChange({ kind: "rename", deckId: "other", name: "O" })],
        ],
        (view) => rate(view, { deckId: "child" }),
      ),
    ).toBe("move");
  });

  test("a rating doesn't wait for a Deck move the local view couldn't apply", () => {
    // `other` was pulled under `child`, so moving `child` under `other` would be a cycle.
    const pulled = {
      ...dependencySnapshot,
      decks: dependencySnapshot.decks.map((deck) =>
        deck.id === "other" ? { ...deck, parentDeckId: "child" } : deck,
      ),
    };
    const ledger = save(
      { pending: [], verified: [] },
      planDeckChange({ kind: "move", deckId: "child", parentDeckId: "other" }),
    );
    const view = replicaView(ledger, pulled);
    expect(outcome(view, rate(view, { deckId: "child" }), new Map())).toBe("");
  });

  test("a rating that triggers leech requires the local changes that flipped the leech Tag", () => {
    const due = {
      ...dependencySnapshot,
      cards: dependencySnapshot.cards.map((card) =>
        card.id === "card"
          ? {
              ...card,
              scheduling: {
                ...card.scheduling,
                state: "review" as const,
                dueDay: "2049-12-30",
                stability: 5,
                difficulty: 7,
                reps: 15,
                lapses: 7,
                scheduledDays: 5,
                lastReviewAt: NOW - 5 * 86_400_000,
                lastReviewStudyDay: "2049-12-27",
              },
            }
          : card,
      ),
    };
    const tags =
      (add: string[], remove: string[]): Step =>
      () =>
        planNoteChange("note", { kind: "tags", add, remove });
    expect(
      after(
        [
          ["add", tags([LEECH_TAG], [])],
          ["unrelated", tags(["x"], [])],
          ["remove", tags([], [LEECH_TAG])],
        ],
        (view) => rate(view, { rating: 1 }),
        due,
      ),
    ).toBe("add remove");
  });

  test("a rating requires an earlier Sibling rating whose burial it reads", () => {
    // Yesterday's rating of the Sibling buried this Card until today.
    expect(
      after(
        [["sibling", (view) => rate(view, { skipped: new Set(["card"]), at: NOW - 86_400_000 })]],
        (view) => rate(view),
      ),
    ).toBe("sibling");
  });

  test("authoring requires the Deck it places Cards in and the uploads its fields show", () => {
    const fresh = { ...queuedAsset, id: "fresh-asset" };
    const result = after(
      [
        [
          "upload",
          () =>
            planNoteAuthoring(
              {
                noteTypeId: reversed.id,
                deckId: "deck",
                fields: { Front: `<img src="openstudy-media://${queuedAsset.id}">`, Back: "" },
                tags: [],
                confirmOrphanCards: false,
              },
              new Map([[queuedAsset.id, queuedAsset]]),
            ),
        ],
        ["create", () => planDeckChange({ kind: "create", name: "Created", parentDeckId: null })],
      ],
      (view) =>
        planNoteAuthoring(
          {
            noteTypeId: reversed.id,
            deckId: deckNamed(view, "Created"),
            fields: {
              Front: `<img src="openstudy-media://${queuedAsset.id}">`,
              Back: `<img src="openstudy-media://${fresh.id}">`,
            },
            tags: [],
            confirmOrphanCards: false,
          },
          new Map([[fresh.id, fresh]]),
        ),
    );
    // The upload step saved an upload and a Note; only the upload is read.
    expect(sorted(result)).toBe("create new upload");
  });
});

describe("a rating blocked by a change this version cannot read", () => {
  test("is stale, and says why", () => {
    const blocked = WRITERS.unsupported();
    const staged = stage(replicaView(blocked), rate(replicaView(blocked)));
    expect(staged).toEqual({ status: "stale", reason: "unsupported-pending-change" });
  });

  test("is plain stale when only another change blocks it", () => {
    const { ledger: blocked } = namedWriter("v6-trash-card", {
      kind: "conflict",
      message: "Rejected",
    });
    const staged = stage(replicaView(blocked), rate(replicaView(blocked)));
    expect(staged).toEqual({ status: "stale" });
  });
});

describe("dependenciesFor", () => {
  // Compared as plain values: `requires` is branded only at compile time.
  const dependenciesFor = (...args: Parameters<typeof resolve>): unknown => resolve(...args);
  const { edit } = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
  const conflict = { kind: "conflict", message: "Rejected" } as const;
  function entry(id: string, extra: Partial<OfflinePendingChange> = {}): OfflinePendingChange {
    return {
      id,
      edit: { ...edit, operationId: id },
      requires: [],
      releasesDependents: true,
      ...extra,
    };
  }
  // A clean change, a conflict, a held change, a proposed resolution, and one behind the held one.
  const ledger: OfflineSyncLedger = {
    pending: [
      entry("clean"),
      entry("conflict", { problem: conflict }),
      entry("held", { problem: held }),
      entry("proposed", { original: edit }),
      entry("behind", { requires: ["held"] }),
    ],
    verified: [],
  };
  const all = (
    scope: "clean" | "pending" | "projected",
    whenBlocked: Extract<DependencyRead, { scope: string }>["whenBlocked"] = { kind: "wait" },
    ids?: readonly string[],
  ): DependencyRead => ({
    scope,
    whenBlocked,
    reads: (_footprint, { id }) => !ids || ids.includes(id),
  });
  const stale = { kind: "stale" } as const;
  const invalid = { kind: "invalid", message: "Resolve it first." } as const;

  test("a read sees the entries of its scope", () => {
    expect(entriesRead(ledger, all("pending")).map(({ id }) => id)).toEqual([
      "clean",
      "conflict",
      "held",
      "proposed",
      "behind",
    ]);
    expect(dependenciesFor(ledger, [all("projected")])).toEqual({
      status: "ok",
      requires: ["clean", "conflict", "proposed"],
    });
    expect(dependenciesFor(ledger, [all("clean")])).toEqual({ status: "ok", requires: ["clean"] });
  });

  test("a read entry that is not clean blocks by the read's policy, the strictest winning", () => {
    expect(dependenciesFor(ledger, [all("projected", stale)])).toEqual({ status: "stale" });
    expect(dependenciesFor(ledger, [all("projected", invalid)])).toEqual({
      status: "invalid",
      message: "Resolve it first.",
    });
    expect(dependenciesFor(ledger, [all("projected", stale, ["clean"])])).toEqual({
      status: "ok",
      requires: ["clean"],
    });
    expect(
      dependenciesFor(ledger, [all("projected", stale, ["clean"]), all("projected", invalid)]),
    ).toEqual({ status: "invalid", message: "Resolve it first." });
    expect(
      dependenciesFor(ledger, [all("pending", invalid, ["held"]), all("pending", stale, ["held"])]),
    ).toEqual({ status: "stale" });
  });

  test("a stale policy's reason is reported, the first blocked entry's winning", () => {
    const reason = "unsupported-pending-change";
    expect(dependenciesFor(ledger, [all("pending", { kind: "stale", reason }, ["held"])])).toEqual({
      status: "stale",
      reason,
    });
    expect(
      dependenciesFor(ledger, [
        all("pending", { kind: "stale", reason }, ["held"]),
        all("pending", stale, ["conflict"]),
      ]),
    ).toEqual({ status: "stale", reason });
    expect(
      dependenciesFor(ledger, [
        all("pending", { kind: "stale", reason }, ["clean"]),
        all("pending", stale, ["held"]),
      ]),
    ).toEqual({ status: "stale" });
  });

  test("an entry the overlay skipped is blocked", () => {
    expect(dependenciesFor(ledger, [all("clean", stale)], { skipped: new Set(["clean"]) })).toEqual(
      { status: "stale" },
    );
  });

  test("requires lists each entry once, in ledger order, then named IDs", () => {
    expect(
      dependenciesFor(ledger, [
        all("pending", undefined, ["proposed"]),
        all("projected", undefined, ["clean", "proposed"]),
        { named: ["verified-rating", "clean"] },
      ]),
    ).toEqual({ status: "ok", requires: ["clean", "proposed", "verified-rating"] });
  });

  test("a planner reads earlier changes of its own plan", () => {
    const view = replicaView(ledger);
    const staged = stage(view, {
      plan(planning) {
        const first = { edit: { ...edit, operationId: "first" }, requires: NO_REQUIRES };
        const deps = planning.dependencies([all("clean")], { after: [first] });
        if (deps.status !== "ok") return deps;
        return {
          status: "planned",
          changes: [first, { edit: { ...edit, operationId: "second" }, requires: deps.requires }],
          result: undefined,
        };
      },
    });
    expect(staged.status === "saved" && staged.ledger?.pending.at(-1)?.requires).toEqual([
      "clean",
      "first",
    ]);
  });
});
