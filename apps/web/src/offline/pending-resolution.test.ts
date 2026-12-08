import { describe, expect, test } from "bun:test";
import {
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
} from "@openstudy/domain";
import {
  checkpoint,
  fixtureRevision,
  fixtureSnapshot,
  PENDING_FIXTURES,
  pendingFixtures,
} from "./pending-fixtures";
import { type ResolutionView, resolutionOptions, resolvePendingChange } from "./pending-resolution";
import type { OfflinePendingChange } from "./sync-ledger";

const conflictAt = (revision = fixtureRevision) =>
  ({ kind: "conflict", revision, message: "Changed on the Instance." }) as const;

function inConflict(entry: OfflinePendingChange): OfflinePendingChange {
  return { ...entry, requires: [], problem: conflictAt() };
}

function view(entry: OfflinePendingChange, overrides: Partial<ResolutionView> = {}) {
  return {
    snapshot: fixtureSnapshot,
    ledger: { pending: [entry], verified: [] },
    writesAllowed: true,
    ...overrides,
  };
}

describe("Apply mine", () => {
  test("rewrites a Note field change against the Instance value as a resolution", () => {
    const fixture = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
    const entry = inConflict(fixture);
    const ledger = resolvePendingChange(view(entry), entry, { kind: "apply" }, "new-op");
    expect(ledger?.pending).toEqual([
      {
        ...entry,
        original: fixture.edit,
        problem: undefined,
        releasesDependents: true,
        edit: {
          version: OFFLINE_NOTE_CHANGE_VERSION,
          ...checkpoint("new-op"),
          command: {
            type: "note.offline_change",
            payload: {
              id: "note",
              resolution: true,
              dependsOn: [],
              change: {
                kind: "field",
                fieldName: "Back",
                before: "Instance answer",
                value: "Mine",
              },
            },
          },
        },
      },
    ]);
  });

  test("a merged value that replaces the attempted one holds dependent work", () => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION]);
    const ledger = resolvePendingChange(
      view(entry),
      entry,
      { kind: "merge", value: "Both" },
      "new-op",
    );
    const [resolved] = ledger?.pending ?? [];
    expect(resolved?.releasesDependents).toBe(false);
    expect(resolved?.edit.command.payload).toMatchObject({
      change: { value: "Both", before: "Instance answer" },
    });
  });

  test("rewrites a Deck rename from the current name", () => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_DECK_CHANGE_VERSION]);
    const snapshot = {
      ...fixtureSnapshot,
      decks: fixtureSnapshot.decks.map((deck) =>
        deck.id === "other" ? { ...deck, name: "Elsewhere" } : deck,
      ),
    };
    const ledger = resolvePendingChange(view(entry, { snapshot }), entry, { kind: "apply" }, "op");
    expect(ledger?.pending[0]?.edit.command.payload).toEqual({
      id: "other",
      change: { kind: "rename", before: "Elsewhere", name: "Renamed" },
      dependsOn: [],
    });
    expect(ledger?.pending[0]?.problem).toBeUndefined();
  });

  test("rewrites study settings over the Instance values", () => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION]);
    const snapshot = {
      ...fixtureSnapshot,
      collection: { ...fixtureSnapshot.collection, timezone: "Europe/Paris" },
    };
    const ledger = resolvePendingChange(view(entry, { snapshot }), entry, { kind: "apply" }, "op");
    expect(ledger?.pending[0]?.edit.command.payload).toEqual({
      change: {
        kind: "collection_preferences",
        before: { timezone: "Europe/Paris", dayRolloverHour: 4 },
        after: { timezone: "Europe/Paris", dayRolloverHour: 5 },
      },
      dependsOn: [],
    });
  });

  test.each([
    ["the replica is read-only", { writesAllowed: false }],
    ["the replica needs a reseed", { ledger: undefined, needsReseed: true }],
  ])("is not written when %s", (_name, overrides) => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION]);
    const base = view(entry);
    const resolution = {
      ...base,
      ...("writesAllowed" in overrides ? { writesAllowed: false } : {}),
      ledger: { ...base.ledger, needsReseed: "needsReseed" in overrides },
    };
    expect(resolvePendingChange(resolution, entry, { kind: "apply" })).toBeNull();
    expect(resolutionOptions({ ...resolution, online: true }, entry).apply).toBe(false);
  });

  test("is not written before the replica reaches the rejecting revision", () => {
    const entry = {
      ...PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION],
      problem: conflictAt(fixtureRevision + 1),
    };
    expect(resolvePendingChange(view(entry), entry, { kind: "apply" })).toBeNull();
    expect(resolutionOptions({ ...view(entry), online: true }, entry).apply).toBe(false);
  });

  test("is offered only online", () => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION]);
    expect(resolutionOptions({ ...view(entry), online: false }, entry)).toEqual({
      dismiss: "Keep Instance",
      apply: false,
      merge: false,
      mergeDraft: "Mine",
    });
    expect(resolutionOptions({ ...view(entry), online: true }, entry)).toEqual({
      dismiss: "Keep Instance",
      apply: true,
      merge: true,
      mergeDraft: "Mine",
    });
  });
});

describe("dismissing", () => {
  test.each(pendingFixtures)("kind %p drops a held change", (_version, fixture) => {
    const entry = { ...fixture, problem: { kind: "held", message: "Held." } } as const;
    const ledger = resolvePendingChange(view(entry), entry, { kind: "keep" });
    expect(ledger?.pending).toEqual([]);
  });

  test("is not offered for queued work that may be in flight", () => {
    const entry = PENDING_FIXTURES[OFFLINE_TRASH_VERSION];
    expect(resolutionOptions({ ...view(entry), online: true }, entry).dismiss).toBeNull();
    expect(resolvePendingChange(view(entry), entry, { kind: "keep" })).toBeNull();
  });

  test.each([
    [OFFLINE_RATING_VERSION, "Dismiss rating"],
    [OFFLINE_REVIEW_UNDO_VERSION, "Dismiss Undo"],
    [OFFLINE_TRASH_VERSION, "Keep Instance"],
  ] as const)("kind %p in conflict is dismissed as %p", (version, label) => {
    const entry = inConflict(PENDING_FIXTURES[version]);
    expect(resolutionOptions({ ...view(entry), online: true }, entry).dismiss).toBe(label);
  });

  test("a held change is discarded", () => {
    const entry = {
      ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION],
      problem: { kind: "held", message: "x" },
    } as const;
    expect(resolutionOptions({ ...view(entry), online: true }, entry).dismiss).toBe(
      "Discard this change",
    );
  });
});
