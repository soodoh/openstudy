import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DECK_PRESET_CONFIG,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingVersion,
} from "@openstudy/domain";
import {
  checkpoint,
  fixtureRevision,
  fixtureSnapshot,
  noteResolution,
  PENDING_FIXTURES,
  pendingFixtures,
  receiptFor,
} from "./pending-fixtures";
import {
  describePendingChange,
  type OfflineResolution,
  pendingQueueStatus,
  type ResolutionView,
  resolutionOptions,
  resolvePendingChange,
} from "./pending-resolution";
import type { OfflinePendingChange } from "./sync-ledger";

const conflictAt = (revision = fixtureRevision) =>
  ({ kind: "conflict", revision, message: "Changed on the Instance." }) as const;

const tagsChange: OfflinePendingChange = {
  ...PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION],
  id: "tags",
  edit: {
    ...PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION].edit,
    ...checkpoint("tags"),
    command: {
      type: "note.offline_change",
      payload: {
        id: "note",
        resolution: false,
        dependsOn: [],
        change: { kind: "tags", add: ["device"], remove: [] },
      },
    },
  },
};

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
        before: { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 5 },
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

  test("a change this version cannot read is discarded offline, before any upload holds it", () => {
    const entry = {
      ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION],
      requires: [],
      edit: { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION].edit, version: 99 },
    } as unknown as OfflinePendingChange;
    expect(entry.problem).toBeUndefined();
    expect(resolutionOptions({ ...view(entry), online: false }, entry).dismiss).toBe(
      "Discard this change",
    );
    expect(resolvePendingChange(view(entry), entry, { kind: "keep" })?.pending).toEqual([]);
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

const presetCreate = {
  ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION],
  id: "create-preset",
  edit: {
    ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION].edit,
    ...checkpoint("create-preset"),
    command: {
      type: "study_settings.offline_change",
      payload: {
        change: {
          kind: "deck_preset_create",
          presetId: "exam",
          after: { name: "Exam", config: DEFAULT_DECK_PRESET_CONFIG },
        },
        dependsOn: [],
      },
    },
  },
} as const satisfies OfflinePendingChange;

describe("offered resolutions can be written", () => {
  test("a rejected Deck Preset creation offers no Apply mine", () => {
    const entry = inConflict(presetCreate);
    const options = resolutionOptions({ ...view(entry), online: true }, entry);
    expect(options).toMatchObject({ dismiss: "Keep Instance", apply: false, merge: false });
  });

  test("a conflict whose prerequisite no longer releases dependents offers no Apply mine", () => {
    const entry = { ...inConflict(PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION]), requires: ["p"] };
    const ledger = {
      pending: [entry],
      verified: [
        {
          id: "p",
          label: "Prerequisite",
          receipt: receiptFor(PENDING_FIXTURES[OFFLINE_TRASH_VERSION].edit),
          releasesDependents: false,
          previousHistory: true,
        },
      ],
    };
    const options = resolutionOptions({ ...view(entry, { ledger }), online: true }, entry);
    expect(options).toMatchObject({ dismiss: "Keep Instance", apply: false, merge: false });
  });

  const problems = {
    "a current conflict": conflictAt(),
    "a conflict ahead of the replica": conflictAt(fixtureRevision + 1),
    "a held change": { kind: "held", message: "Held." },
    "no problem": undefined,
  } as const;
  const snapshots = {
    "its target present": fixtureSnapshot,
    "its target gone": {
      ...fixtureSnapshot,
      notes: [],
      cards: [],
      decks: fixtureSnapshot.decks.filter(({ id }) => id !== "other"),
    },
    "its field no longer editable": {
      ...fixtureSnapshot,
      noteTypes: fixtureSnapshot.noteTypes.map((type) => ({
        ...type,
        fields: type.fields.map((field) => ({ ...field, kind: "cloze_text" as const })),
      })),
    },
    "a changed Instance value": {
      ...fixtureSnapshot,
      notes: fixtureSnapshot.notes.map((note) => ({
        ...note,
        fields: { ...note.fields, Back: "Newer answer" },
      })),
      decks: fixtureSnapshot.decks.map((deck) => ({ ...deck, name: `${deck.name} 2` })),
      collection: { ...fixtureSnapshot.collection, timezone: "Europe/Paris" },
    },
  } as const;
  const prerequisites = { none: undefined, releasing: true, "not releasing": false } as const;
  const kinds = [
    ...pendingFixtures.map(([version, entry]) => [String(version), entry] as const),
    ["V2 resolution", noteResolution] as const,
    ["V2 tags", tagsChange] as const,
    ["Deck Preset creation", presetCreate] as const,
  ];

  for (const [kind, fixture] of kinds) {
    test(`kind ${kind}: a choice is offered exactly when it can be written`, () => {
      let cases = 0;
      for (const [problemName, problem] of Object.entries(problems))
        for (const [snapshotName, snapshot] of Object.entries(snapshots))
          for (const [prerequisiteName, releases] of Object.entries(prerequisites))
            for (const writesAllowed of [true, false])
              for (const needsReseed of [false, true]) {
                const entry: OfflinePendingChange = {
                  ...fixture,
                  problem,
                  requires: releases === undefined ? [] : ["p"],
                };
                const resolution = {
                  snapshot,
                  writesAllowed,
                  ledger: {
                    pending: [entry],
                    needsReseed,
                    verified:
                      releases === undefined
                        ? []
                        : [
                            {
                              id: "p",
                              label: "Prerequisite",
                              receipt: receiptFor(PENDING_FIXTURES[OFFLINE_TRASH_VERSION].edit),
                              releasesDependents: releases,
                            },
                          ],
                  },
                };
                const options = resolutionOptions({ ...resolution, online: true }, entry);
                const offered: [OfflineResolution, boolean][] = [
                  [{ kind: "keep" }, options.dismiss !== null],
                  [{ kind: "apply" }, options.apply],
                  [{ kind: "merge", value: options.mergeDraft ?? "Mine" }, options.merge],
                  [{ kind: "merge", value: "An edited merge" }, options.merge],
                ];
                for (const [choice, isOffered] of offered) {
                  const where = `${problemName}, ${snapshotName}, prerequisite ${prerequisiteName}, writes ${writesAllowed}, reseed ${needsReseed}: ${choice.kind}`;
                  expect({
                    where,
                    written: resolvePendingChange(resolution, entry, choice) !== null,
                  }).toEqual({
                    where,
                    written: isOffered,
                  });
                  cases += 1;
                }
                expect(options.merge).toBe(options.merge && options.apply);
              }
      expect(cases).toBe(4 * 4 * 3 * 2 * 2 * 4);
    });
  }
});

describe("Sync Hub descriptions", () => {
  const text = (value: string) => ({ shape: "text", text: value }) as const;
  const rated = PENDING_FIXTURES[OFFLINE_RATING_VERSION].edit.command.payload;
  const expected = {
    [OFFLINE_NOTE_EDIT_VERSION]: {
      title: "Edit Back · question",
      attempt: text("Back: Legacy answer"),
      instance: text("Instance answer"),
    },
    [OFFLINE_NOTE_CHANGE_VERSION]: {
      title: "Edit Back · question",
      attempt: text("Back: Mine"),
      instance: text("Instance answer"),
    },
    [OFFLINE_NOTE_AUTHOR_VERSION]: {
      title: "Edit Note and Cards · question",
      attempt: {
        shape: "note" as const,
        noteTypeName: "Basic",
        fields: { Front: "New question", Back: "New answer" },
        tags: ["authored"],
        footer: "Planned Card changes: 0 new, 0 Orphaned.",
      },
      instance: {
        shape: "note" as const,
        noteTypeName: "Basic",
        fields: { Front: "Question", Back: "Instance answer" },
        tags: [],
      },
      hint: "To try again, copy your attempted values and make a new edit using the current Note Type and Cards.",
    },
    [OFFLINE_RATING_VERSION]: {
      title: "Rate Card: Good",
      attempt: text(
        `Answered ${new Date(rated.reviewedAt).toLocaleString()} · Study Day ${rated.studyDay}`,
      ),
      instance: text("This rating was not verified. Dismiss it before starting a fresh Review."),
    },
    [OFFLINE_REVIEW_UNDO_VERSION]: {
      title: "Undo Review",
      attempt: text("Undo Review review."),
      instance: text(
        "The Instance kept its current Scheduling State. Dismiss Undo to keep that state.",
      ),
    },
    [OFFLINE_TRASH_VERSION]: {
      title: "Move Card to Trash",
      attempt: text("Move this Card to Trash."),
      instance: text("This Card is active."),
    },
    [OFFLINE_DECK_CHANGE_VERSION]: {
      title: "Rename Deck",
      attempt: "Rename “Other” to “Renamed”.",
      instance: text("Named “Other”."),
    },
    [OFFLINE_STUDY_SETTINGS_VERSION]: {
      title: "Change Study Day settings",
      attempt: {
        shape: "study-settings" as const,
        rows: [{ label: "dayRolloverHour", value: 5 }],
      },
      instance: {
        shape: "study-settings" as const,
        rows: [{ label: "dayRolloverHour", value: 4 }],
      },
    },
    [OFFLINE_MEDIA_UPLOAD_VERSION]: {
      title: "Attach diagram.png",
      attempt: text(
        "diagram.png · image/png · 4 bytes, saved on this device until the Instance verifies the upload.",
      ),
      instance: text("This file is not on the Instance."),
    },
  } satisfies Record<PendingVersion, object>;

  test.each(pendingFixtures)("kind %p", (version, fixture) => {
    const entry = inConflict(fixture);
    const { attempt, ...description } = describePendingChange(view(entry), entry);
    const { attempt: wanted, ...rest } = expected[version];
    expect({ hint: undefined, ...description }).toEqual({ hint: undefined, ...rest });
    if (typeof wanted === "string") {
      expect(attempt?.shape === "deck" && attempt.text(new Map())).toBe(wanted);
    } else expect(attempt).toEqual(wanted);
  });

  test("the Instance value waits for a replica at the rejecting revision", () => {
    const entry = {
      ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION],
      problem: conflictAt(fixtureRevision + 1),
    };
    expect(describePendingChange(view(entry), entry).instance).toBeNull();
  });

  test("a proposed merged edit is described beside the original", () => {
    expect(describePendingChange(view(noteResolution), noteResolution)).toMatchObject({
      attempt: text("Back: Mine"),
      proposed: text("Back: Merged"),
    });
  });

  test("Trash describes a purged target", () => {
    const entry = inConflict(PENDING_FIXTURES[OFFLINE_TRASH_VERSION]);
    const purged = view(entry, { snapshot: { ...fixtureSnapshot, cards: [] } });
    expect(describePendingChange(purged, entry).instance).toEqual(
      text("This Card was permanently deleted. It will not be recreated."),
    );
  });

  test.each([
    ["queued", [], []],
    ["waiting", ["queued"], []],
    ["prerequisite-discarded", ["gone"], []],
  ] as const)("a change is %p", (status, requires) => {
    const queued = PENDING_FIXTURES[OFFLINE_DECK_CHANGE_VERSION];
    const entry = { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION], requires };
    const ledger = { pending: [{ ...queued, id: "queued" }, entry], verified: [] };
    expect(pendingQueueStatus(ledger, entry)).toBe(status);
  });

  // Sync Hub shows Discard for every status but "queued", so an unheld unsupported change that
  // reads as queued would hide the button an offline User needs.
  test.each([[[]], [["queued"]]] as const)(
    "a change this version cannot read is unsupported, requiring %p",
    (requires) => {
      const queued = PENDING_FIXTURES[OFFLINE_DECK_CHANGE_VERSION];
      const entry = {
        ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION],
        requires,
        edit: { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION].edit, version: 99 },
      } as unknown as OfflinePendingChange;
      const ledger = { pending: [{ ...queued, id: "queued" }, entry], verified: [] };
      expect(pendingQueueStatus(ledger, entry)).toBe("unsupported");
    },
  );

  test("conflicted Automatic -> Fixed pin offers Apply mine and reapplies the pinned timezone", () => {
    const pinEntry = inConflict({
      ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION],
      id: "pin-la",
      edit: {
        ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION].edit,
        ...checkpoint("pin-la"),
        command: {
          type: "study_settings.offline_change",
          payload: {
            change: {
              kind: "collection_preferences",
              before: {
                timezone: "America/Los_Angeles",
                timezoneAutomatic: true,
                dayRolloverHour: 4,
              },
              after: {
                timezone: "America/Los_Angeles",
                timezoneAutomatic: false,
                dayRolloverHour: 4,
              },
            },
            dependsOn: [],
          },
        },
      },
    });
    const fixedParisSnapshot = {
      ...fixtureSnapshot,
      collection: {
        ...fixtureSnapshot.collection,
        timezone: "Europe/Paris",
        timezoneAutomatic: false,
      },
    };
    const conflictView = view(pinEntry, { snapshot: fixedParisSnapshot });
    expect(resolutionOptions({ ...conflictView, online: true }, pinEntry).apply).toBe(true);
    expect(describePendingChange(conflictView, pinEntry)).toMatchObject({
      attempt: {
        shape: "study-settings",
        rows: [
          { label: "timezone", value: "America/Los_Angeles" },
          { label: "timezoneAutomatic", value: false },
        ],
      },
      instance: {
        shape: "study-settings",
        rows: [
          { label: "timezone", value: "Europe/Paris" },
          { label: "timezoneAutomatic", value: false },
        ],
      },
    });
    const rebased = resolvePendingChange(conflictView, pinEntry, { kind: "apply" });
    expect(rebased?.pending[0]?.edit).toMatchObject({
      command: {
        payload: {
          change: {
            before: { timezone: "Europe/Paris", timezoneAutomatic: false, dayRolloverHour: 4 },
            after: {
              timezone: "America/Los_Angeles",
              timezoneAutomatic: false,
              dayRolloverHour: 4,
            },
          },
        },
      },
    });
  });

  test("conflicted Fixed -> Fixed timezone edit over an Automatic Instance preserves Fixed mode in Sync Hub and Apply mine", () => {
    const fixedEditEntry = inConflict({
      ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION],
      id: "fixed-la",
      edit: {
        ...PENDING_FIXTURES[OFFLINE_STUDY_SETTINGS_VERSION].edit,
        ...checkpoint("fixed-la"),
        command: {
          type: "study_settings.offline_change",
          payload: {
            change: {
              kind: "collection_preferences",
              before: {
                timezone: "Asia/Tokyo",
                timezoneAutomatic: false,
                dayRolloverHour: 4,
              },
              after: {
                timezone: "America/Los_Angeles",
                timezoneAutomatic: false,
                dayRolloverHour: 4,
              },
            },
            dependsOn: [],
          },
        },
      },
    });
    const autoParisSnapshot = {
      ...fixtureSnapshot,
      collection: {
        ...fixtureSnapshot.collection,
        timezone: "Europe/Paris",
        timezoneAutomatic: true,
      },
    };
    const conflictView = view(fixedEditEntry, { snapshot: autoParisSnapshot });
    expect(resolutionOptions({ ...conflictView, online: true }, fixedEditEntry).apply).toBe(true);
    expect(describePendingChange(conflictView, fixedEditEntry)).toMatchObject({
      attempt: {
        shape: "study-settings",
        rows: [
          { label: "timezone", value: "America/Los_Angeles" },
          { label: "timezoneAutomatic", value: false },
        ],
      },
      instance: {
        shape: "study-settings",
        rows: [
          { label: "timezone", value: "Europe/Paris" },
          { label: "timezoneAutomatic", value: true },
        ],
      },
    });
    const rebased = resolvePendingChange(conflictView, fixedEditEntry, { kind: "apply" });
    expect(rebased?.pending[0]?.edit).toMatchObject({
      command: {
        payload: {
          change: {
            before: { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 4 },
            after: {
              timezone: "America/Los_Angeles",
              timezoneAutomatic: false,
              dayRolloverHour: 4,
            },
          },
        },
      },
    });
  });
});
