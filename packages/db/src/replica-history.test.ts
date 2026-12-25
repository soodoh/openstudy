import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMAND_CATALOG, type CommandType, isDeviceAuthoredCommand } from "@openstudy/domain";
import { eq, sql } from "drizzle-orm";
import { openDatabase } from "./client";
import { migrateDatabase } from "./migrations";
import {
  noteEdit,
  openChangesSince,
  openOfflineBase,
  type ReplicaChanges,
  readReplicaHistory,
  requireVerifiedDependencies,
  timezoneMovedWithoutUserSinceCheckpoint,
} from "./replica-history";
import { collections, commandReceipts, user } from "./schema";
import { ensureUserCollectionSeeded } from "./seeding";

const dirs: string[] = [];
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOTE = "note-1";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-replica-history-"));
  dirs.push(dir);
  const connection = openDatabase({ dataDir: dir });
  connections.push(connection);
  migrateDatabase(connection);
  connection.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "learner@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .run();
  const { collectionId } = ensureUserCollectionSeeded(connection, "learner");
  const revision = () =>
    connection.db
      .select({ revision: collections.revision })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get()?.revision ?? 0;
  const checkpoint = revision();
  /** Advance the Collection with no receipt, as an untracked write does. */
  const gap = () =>
    connection.db
      .update(collections)
      .set({ revision: sql`${collections.revision} + 1` })
      .where(eq(collections.id, collectionId))
      .run();
  /** Record one receipt at the next revision. `changes` may be raw JSON for legacy shapes. */
  const receipt = (
    operationId: string,
    commandType: CommandType,
    changes: ReplicaChanges | string | null,
    result = JSON.stringify({ entityIds: [] }),
  ) => {
    gap();
    connection.db
      .insert(commandReceipts)
      .values({
        collectionId,
        operationId,
        commandType,
        resultingRevision: revision(),
        payloadHash: operationId,
        resultJson: result,
        replicaChangesJson:
          changes === null || typeof changes === "string"
            ? changes
            : JSON.stringify({ noteIds: [], cardIds: [], tagIds: [], ...changes }),
        appliedAt: 1_000 + revision(),
      })
      .run();
  };
  const ctx = (baseRevision: number | null = checkpoint) => ({
    connection,
    collectionId,
    baseRevision,
    currentRevision: revision(),
  });
  return { connection, collectionId, checkpoint, revision, gap, receipt, ctx };
}

type Fixture = ReturnType<typeof setup>;

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

const fieldEdit = (fields: string[]): ReplicaChanges => ({
  noteIds: [NOTE],
  noteEdits: [noteEdit.values(NOTE, { fields })],
});
const tagEdit = (tagKeys: string[]): ReplicaChanges => ({
  noteIds: [NOTE],
  noteEdits: [noteEdit.tags(NOTE, tagKeys)],
});

describe("openOfflineBase checkpoint", () => {
  test("a missing base, a gap, an unreadable receipt, a base ahead and a long history are stale", () => {
    const cases: ((fixture: Fixture) => ReturnType<Fixture["ctx"]>)[] = [
      ({ ctx }) => ctx(null),
      ({ ctx, gap }) => {
        gap();
        return ctx();
      },
      ({ ctx, receipt }) => {
        receipt("bad-json", "note.update", "not json");
        return ctx();
      },
      ({ ctx, receipt }) => {
        receipt("null-json", "note.update", null);
        return ctx();
      },
      ({ ctx, receipt }) => {
        receipt("bad-shape", "note.update", JSON.stringify({ noteIds: [NOTE] }));
        return ctx();
      },
      ({ ctx, checkpoint }) => ctx(checkpoint + 1),
      ({ ctx, receipt }) => {
        for (let index = 0; index < 501; index++) receipt(`op-${index}`, "deck.update", {});
        return ctx();
      },
    ];
    for (const build of cases) {
      const fixture = setup();
      expect(errorCode(() => openOfflineBase(build(fixture), []))).toBe("STALE_BASE_REVISION");
    }
  });

  test("more than 2000 changed rows is stale", () => {
    const { receipt, ctx } = setup();
    receipt("large", "note.bulk_trash", {
      noteIds: Array.from({ length: 2001 }, (_, index) => `note-${index}`),
    });
    expect(errorCode(() => openOfflineBase(ctx(), []))).toBe("STALE_BASE_REVISION");
  });

  test("a stale base is reported before an unverified dependency", () => {
    const { gap, ctx } = setup();
    gap();
    expect(errorCode(() => openOfflineBase(ctx(), ["never-uploaded"]))).toBe("STALE_BASE_REVISION");
  });

  test("an unverified dependency is rejected", () => {
    const { receipt, ctx } = setup();
    receipt("verified", "note.offline_change", fieldEdit(["Front"]));
    expect(errorCode(() => openOfflineBase(ctx(), ["verified", "never-uploaded"]))).toBe(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
    );
  });
});

describe("requireVerifiedDependencies", () => {
  test("returns each verified receipt once, with its result parsed", () => {
    const { receipt, ctx } = setup();
    receipt("author", "note.offline_author", {}, JSON.stringify({ entityIds: ["card-1"] }));
    receipt("broken", "review.offline_rate", {}, "not json");
    const dependencies = requireVerifiedDependencies(ctx(), ["author", "broken", "author"]);
    expect(
      [...dependencies].sort((left, right) => left.operationId.localeCompare(right.operationId)),
    ).toEqual([
      {
        operationId: "author",
        commandType: "note.offline_author",
        appliedAt: expect.any(Number),
        receipt: expect.objectContaining({ entityIds: ["card-1"] }),
      },
      {
        operationId: "broken",
        commandType: "review.offline_rate",
        appliedAt: expect.any(Number),
        receipt: null,
      },
    ]);
  });

  test("no dependencies need no receipts", () => {
    const { ctx } = setup();
    expect(requireVerifiedDependencies(ctx(), [])).toEqual([]);
  });

  test("a missing receipt is unverified", () => {
    const { ctx } = setup();
    expect(errorCode(() => requireVerifiedDependencies(ctx(), ["missing"]))).toBe(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
    );
  });
});

describe("OfflineBase: who else wrote this since the checkpoint", () => {
  test("queued: nothing since the checkpoint", () => {
    const { ctx } = setup();
    const base = openOfflineBase(ctx(), []);
    expect(base.changedExternally("note", NOTE)).toBe(false);
    expect(base.changedExternally("card", "card-1")).toBe(false);
    expect(base.changedExternally("deck", "deck-1")).toBe(false);
    expect(base.noteChangedBeyondTagsExternally(NOTE)).toBe(false);
    expect(base.noteTypeChangedExternally(NOTE)).toBe(false);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(false);
    expect(base.tagChangedExternally(NOTE, "leech")).toBe(false);
  });

  test("applied: a verified device-authored dependency accounts for the row, field and Tag", () => {
    const { receipt, ctx } = setup();
    receipt("field", "note.offline_change", fieldEdit(["Front"]));
    receipt("tag", "note.offline_change", tagEdit(["study"]));
    receipt("card", "trash.offline_change", { cardIds: ["card-1"], deckIds: ["deck-1"] });
    const base = openOfflineBase(ctx(), ["field", "tag", "card"]);
    expect(base.changedExternally("note", NOTE)).toBe(false);
    expect(base.changedExternally("card", "card-1")).toBe(false);
    expect(base.changedExternally("deck", "deck-1")).toBe(false);
    expect(base.noteChangedBeyondTagsExternally(NOTE)).toBe(false);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(false);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(false);
  });

  test("an online command is external even when the device names it as a dependency", () => {
    const { receipt, ctx } = setup();
    receipt("online", "note.update", fieldEdit(["Front"]));
    const base = openOfflineBase(ctx(), ["online"]);
    expect(base.changedExternally("note", NOTE)).toBe(true);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(true);
  });

  test("a device-authored receipt that is not a dependency is external", () => {
    const { receipt, ctx } = setup();
    receipt("other-device", "note.offline_change", tagEdit(["study"]));
    const base = openOfflineBase(ctx(), []);
    expect(base.changedExternally("note", NOTE)).toBe(true);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(true);
  });

  test("converged: a later accounted writer clears an earlier external one", () => {
    const { receipt, ctx } = setup();
    receipt("online-field", "note.update", fieldEdit(["Front"]));
    receipt("online-tag", "note.bulk_update_tags", tagEdit(["study"]));
    receipt("device-field", "note.offline_change", fieldEdit(["Front"]));
    receipt("device-tag", "note.offline_change", tagEdit(["study"]));
    const base = openOfflineBase(ctx(), ["device-field", "device-tag"]);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(false);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(false);
    // The Note row itself was still written by someone else.
    expect(base.changedExternally("note", NOTE)).toBe(true);
  });

  test("an external writer after an accounted one wins", () => {
    const { receipt, ctx } = setup();
    receipt("device-field", "note.offline_change", fieldEdit(["Front"]));
    receipt("device-tag", "note.offline_change", tagEdit(["study"]));
    receipt("online-field", "note.update", fieldEdit(["Front"]));
    receipt("online-tag", "note.bulk_update_tags", tagEdit(["study"]));
    const base = openOfflineBase(ctx(), ["device-field", "device-tag"]);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(true);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(true);
  });

  test("conflicting: an external write to another field or Tag leaves this one unchanged", () => {
    const { receipt, ctx } = setup();
    receipt("online", "note.update", {
      noteIds: [NOTE],
      noteEdits: [noteEdit.values(NOTE, { fields: ["Back"], tagKeys: ["other"] })],
    });
    const base = openOfflineBase(ctx(), []);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(false);
    expect(base.fieldChangedExternally(NOTE, "Back")).toBe(true);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(false);
    expect(base.tagChangedExternally(NOTE, "other")).toBe(true);
  });

  test("Note questions only consider receipts that recorded the Note", () => {
    const { receipt, ctx } = setup();
    receipt("elsewhere", "note.update", {
      noteIds: ["note-2"],
      noteEdits: [noteEdit.values(NOTE, { fields: ["Front"], tagKeys: ["study"] })],
    });
    receipt("elsewhere-conversion", "note.bulk_change_note_type", {
      noteIds: ["note-2"],
      noteEdits: [noteEdit.noteType(NOTE, true)],
    });
    const base = openOfflineBase(ctx(), []);
    expect(base.changedExternally("note", NOTE)).toBe(false);
    expect(base.noteTypeChangedExternally(NOTE)).toBe(false);
    expect(base.fieldChangedExternally(NOTE, "Front")).toBe(false);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(false);
  });

  test("a Note Type change counts only when an external receipt converted the Note", () => {
    const conversion = (changed: boolean): ReplicaChanges => ({
      noteIds: [NOTE],
      cardIds: ["card-1"],
      noteEdits: [noteEdit.noteType(NOTE, changed)],
    });
    const { receipt, ctx } = setup();
    receipt("same-type", "note.bulk_change_note_type", conversion(false));
    expect(openOfflineBase(ctx(), []).noteTypeChangedExternally(NOTE)).toBe(false);
    receipt("device", "note.offline_author", conversion(true));
    expect(openOfflineBase(ctx(), ["device"]).noteTypeChangedExternally(NOTE)).toBe(false);
    receipt("online", "note.bulk_change_note_type", conversion(true));
    expect(openOfflineBase(ctx(), ["device"]).noteTypeChangedExternally(NOTE)).toBe(true);
  });

  test.each([
    { commandType: "note.bulk_update_tags", changes: { noteIds: [NOTE] }, beyond: false },
    {
      commandType: "review.record",
      changes: { ...tagEdit(["leech"]), cardIds: ["card-1"] },
      beyond: false,
    },
    {
      commandType: "review.rate",
      changes: { ...tagEdit(["leech"]), cardIds: ["card-1"] },
      beyond: false,
    },
    {
      commandType: "review.offline_rate",
      changes: { ...tagEdit(["leech"]), cardIds: ["card-1"] },
      beyond: false,
    },
    {
      commandType: "note.update",
      changes: { ...tagEdit(["study"]), cardIds: ["card-1"] },
      beyond: true,
    },
    {
      commandType: "review.offline_undo",
      changes: { ...tagEdit(["leech"]), cardIds: ["card-1"] },
      beyond: true,
    },
    {
      commandType: "note.bulk_change_note_type",
      changes: {
        noteIds: [NOTE],
        noteEdits: [noteEdit.noteType(NOTE, true)],
      },
      beyond: true,
    },
    { commandType: "note.update", changes: fieldEdit(["Front"]), beyond: true },
    { commandType: "note.offline_change", changes: tagEdit(["study"]), beyond: false },
  ] as const satisfies readonly {
    commandType: CommandType;
    changes: ReplicaChanges;
    beyond: boolean;
  }[])(
    "an external $commandType changes the Note beyond its Tags: $beyond",
    ({ commandType, changes, beyond }) => {
      const { receipt, ctx } = setup();
      receipt("external", commandType, changes);
      expect(openOfflineBase(ctx(), []).noteChangedBeyondTagsExternally(NOTE)).toBe(beyond);
    },
  );

  test("every device-authored command can account for the base as a verified dependency", () => {
    const deviceAuthored = (Object.keys(COMMAND_CATALOG) as CommandType[]).filter(
      isDeviceAuthoredCommand,
    );
    expect(deviceAuthored).toContain("review.offline_undo");
    for (const commandType of deviceAuthored) {
      const { receipt, ctx } = setup();
      receipt("dependency", commandType, {
        ...fieldEdit(["Front"]),
        cardIds: ["card-1"],
        deckIds: ["deck-1"],
      });
      const base = openOfflineBase(ctx(), ["dependency"]);
      expect([
        commandType,
        base.changedExternally("note", NOTE),
        base.changedExternally("card", "card-1"),
        base.changedExternally("deck", "deck-1"),
        base.noteChangedBeyondTagsExternally(NOTE),
        base.fieldChangedExternally(NOTE, "Front"),
      ]).toEqual([commandType, false, false, false, false, false]);
    }
  });
});

describe("openChangesSince", () => {
  test("every receipt after the revision is external", () => {
    const { receipt, ctx, revision } = setup();
    receipt("rating", "review.offline_rate", { ...tagEdit(["leech"]), cardIds: ["card-1"] });
    const since = revision();
    receipt("device", "note.offline_change", tagEdit(["study"]));
    receipt("card", "trash.offline_change", { cardIds: ["card-2"] });
    const changes = openChangesSince(ctx(), since);
    expect(changes?.changedExternally("card", "card-1")).toBe(false);
    expect(changes?.changedExternally("card", "card-2")).toBe(true);
    expect(changes?.tagChangedExternally(NOTE, "study")).toBe(true);
  });

  test("a gap is null", () => {
    const { gap, ctx, revision } = setup();
    const since = revision();
    gap();
    expect(openChangesSince(ctx(), since)).toBeNull();
  });

  test("a Tag may have changed when a receipt recorded it or did not say what it changed", () => {
    const cases = [
      { changes: { noteIds: [NOTE] }, leech: true },
      { changes: tagEdit(["study"]), leech: false },
      { changes: tagEdit(["leech"]), leech: true },
      {
        changes: {
          noteIds: [NOTE],
          noteEdits: [noteEdit.values("note-2", { tagKeys: ["leech"] })],
        },
        leech: true,
      },
      { changes: { noteIds: ["note-2"] }, leech: false },
    ] as const;
    for (const { changes, leech } of cases) {
      const { receipt, ctx, revision } = setup();
      const since = revision();
      receipt("external", "note.update", changes);
      expect([
        changes,
        openChangesSince(ctx(), since)?.tagMayHaveChangedExternally(NOTE, "leech"),
      ]).toEqual([changes, leech]);
    }
  });
});

describe("readReplicaHistory", () => {
  test("returns the union of rows changed after the revision", () => {
    const { receipt, connection, collectionId, checkpoint, revision } = setup();
    receipt("one", "note.update", { ...fieldEdit(["Front"]), cardIds: ["card-1"] });
    receipt("two", "deck.update", { deckIds: ["deck-1"], cardIds: ["card-1"], collection: true });
    expect(readReplicaHistory(connection, collectionId, checkpoint, revision())).toEqual({
      touched: {
        noteIds: [NOTE],
        cardIds: ["card-1"],
        tagIds: [],
        deckIds: ["deck-1"],
        deckPresetIds: [],
        mediaAssetIds: [],
        collection: true,
      },
    });
  });

  test("is null for a gap", () => {
    const { gap, connection, collectionId, checkpoint, revision } = setup();
    gap();
    expect(readReplicaHistory(connection, collectionId, checkpoint, revision())).toBeNull();
  });
});

describe("Note edit format", () => {
  test("constructors write the persisted shape", () => {
    const stored = (changes: ReplicaChanges) => JSON.parse(JSON.stringify(changes.noteEdits));
    expect(
      stored({
        noteEdits: [
          noteEdit.values(NOTE, { fields: ["Front"], tagKeys: ["study"] }),
          noteEdit.values(NOTE, {}),
          noteEdit.tags(NOTE, ["leech"]),
          noteEdit.tags(NOTE, []),
          noteEdit.noteType(NOTE, true),
          noteEdit.noteType(NOTE, false),
        ],
      }),
    ).toEqual([
      { id: NOTE, fields: ["Front"], tagKeys: ["study"] },
      { id: NOTE, fields: [], tagKeys: [] },
      { id: NOTE, fields: [], tagKeys: ["leech"], tagsOnly: true },
      { id: NOTE, fields: [], tagKeys: [], tagsOnly: true },
      { id: NOTE, fields: [], tagKeys: [], noteTypeChanged: true },
      { id: NOTE, fields: [], tagKeys: [], noteTypeChanged: false },
    ]);
  });

  test("a convergent Tag-only edit is an independent Tag change but writes no Tag", () => {
    const { receipt, ctx } = setup();
    receipt("converged", "note.offline_change", {
      noteIds: [NOTE],
      noteEdits: [noteEdit.tags(NOTE, [])],
    });
    const base = openOfflineBase(ctx(), []);
    expect(base.changedExternally("note", NOTE)).toBe(true);
    expect(base.noteChangedBeyondTagsExternally(NOTE)).toBe(false);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(false);
  });

  test("receipts recorded before newer row kinds, Note edits and tagsOnly still read the same", () => {
    const { receipt, connection, collectionId, checkpoint, revision, ctx } = setup();
    // Before deckIds, deckPresetIds, mediaAssetIds, collection and noteEdits existed.
    receipt(
      "no-edits",
      "note.update",
      JSON.stringify({ noteIds: ["note-2"], cardIds: ["card-2"], tagIds: ["tag-2"] }),
    );
    // Before tagsOnly existed: a Review's leech Tag and an online Tag edit.
    receipt(
      "leech",
      "review.record",
      JSON.stringify({
        noteIds: [NOTE],
        cardIds: ["card-1"],
        tagIds: [],
        noteEdits: [{ id: NOTE, fields: [], tagKeys: ["leech"] }],
      }),
    );
    receipt(
      "tags",
      "note.update",
      JSON.stringify({
        noteIds: [NOTE],
        cardIds: [],
        tagIds: [],
        noteEdits: [{ id: NOTE, fields: [], tagKeys: ["study"] }],
      }),
    );
    expect(readReplicaHistory(connection, collectionId, checkpoint, revision())?.touched).toEqual({
      noteIds: ["note-2", NOTE],
      cardIds: ["card-2", "card-1"],
      tagIds: ["tag-2"],
      deckIds: [],
      deckPresetIds: [],
      mediaAssetIds: [],
      collection: false,
    });
    const base = openOfflineBase(ctx(), []);
    expect(base.noteChangedBeyondTagsExternally(NOTE)).toBe(false);
    expect(base.tagChangedExternally(NOTE, "leech")).toBe(true);
    expect(base.tagChangedExternally(NOTE, "study")).toBe(true);
    expect(base.noteChangedBeyondTagsExternally("note-2")).toBe(true);
    expect(
      openChangesSince(ctx(), checkpoint)?.tagMayHaveChangedExternally("note-2", "leech"),
    ).toBe(true);
  });

  test("a Note edit that does not match the stored shape makes the history unreadable", () => {
    const { receipt, ctx } = setup();
    receipt(
      "malformed",
      "note.update",
      JSON.stringify({
        noteIds: [NOTE],
        cardIds: [],
        tagIds: [],
        noteEdits: [{ id: NOTE, fields: [], tagKeys: [], tagsOnly: "yes" }],
      }),
    );
    expect(errorCode(() => openOfflineBase(ctx(), []))).toBe("STALE_BASE_REVISION");
  });

  test("malformed timezoneChange metadata makes the history unreadable", () => {
    for (const timezoneChange of [
      { by: "server-move" },
      { by: "automatic", timezone: "Asia/Tokyo" },
      { by: "automatic-deferred", from: "UTC" },
      { by: "user", timezone: "UTC" },
      { by: "other" },
    ]) {
      const { receipt, ctx } = setup();
      receipt(
        "malformed-tz",
        "collection.update_preferences",
        JSON.stringify({ noteIds: [], cardIds: [], tagIds: [], collection: true, timezoneChange }),
      );
      expect(errorCode(() => openOfflineBase(ctx(), []))).toBe("STALE_BASE_REVISION");
    }
  });
});

describe("timezoneMovedWithoutUserSinceCheckpoint", () => {
  test("tracks chains of automatic moves and deferred automatic dependencies until an external user write", () => {
    const { receipt, ctx } = setup();
    receipt("auto-1", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "automatic", from: "America/Los_Angeles", timezone: "Europe/London" },
    });
    receipt("auto-2", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "automatic", from: "Europe/London", timezone: "Asia/Tokyo" },
    });
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "America/Los_Angeles",
        current: "Asia/Tokyo",
      }),
    ).toBe(true);
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Paris",
        current: "Asia/Tokyo",
      }),
    ).toBe(false);

    receipt("deferred", "study_settings.offline_change", {
      timezoneChange: {
        by: "automatic-deferred",
        from: "America/Los_Angeles",
        timezone: "Europe/Paris",
      },
    });
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Paris",
        current: "Asia/Tokyo",
        dependsOn: ["deferred"],
      }),
    ).toBe(true);
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Paris",
        current: "Asia/Tokyo",
      }),
    ).toBe(false);

    receipt("manual", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "America/Los_Angeles",
        current: "Asia/Tokyo",
      }),
    ).toBe(false);
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Paris",
        current: "Asia/Tokyo",
        dependsOn: ["deferred"],
      }),
    ).toBe(false);
  });
});

describe("timezoneMovedWithoutUserSinceCheckpoint (server-move and automatic dependencies)", () => {
  test("stays true across non-timezone preference edits and ends on any later User timezone write", () => {
    const { receipt, ctx, revision } = setup();
    const moveArg = { device: "UTC", current: "America/Los_Angeles" };
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(), moveArg)).toBe(false);

    receipt("move", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "server-move", timezone: "America/Los_Angeles" },
    });
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(), moveArg)).toBe(true);
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(null), moveArg)).toBe(false);
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(revision()), moveArg)).toBe(false);
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), { ...moveArg, device: "Europe/Paris" }),
    ).toBe(false);
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), { ...moveArg, current: "Asia/Tokyo" }),
    ).toBe(false);

    receipt("rollover", "collection.update_preferences", { collection: true });
    receipt("preset", "study_settings.offline_change", { deckPresetIds: ["preset-1"] });
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(), moveArg)).toBe(true);

    receipt("user-choice", "study_settings.offline_change", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    expect(timezoneMovedWithoutUserSinceCheckpoint(ctx(), moveArg)).toBe(false);
  });

  test("fails closed when a preference receipt after the checkpoint is unreadable", () => {
    const { receipt, ctx } = setup();
    receipt("move", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "server-move", timezone: "America/Los_Angeles" },
    });
    receipt("corrupt", "collection.update_preferences", "not json");
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "UTC",
        current: "America/Los_Angeles",
      }),
    ).toBe(false);
  });

  test("deferred automatic dependency clears a prior external User change only for rating verification, never for settings merges", () => {
    const { receipt, ctx } = setup();
    receipt("user-fixed", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    receipt("auto-dep", "study_settings.offline_change", {
      timezoneChange: {
        by: "automatic-deferred",
        from: "America/Los_Angeles",
        timezone: "Asia/Tokyo",
      },
    });
    // Default (settings merge): must NOT mask the external User's fixed timezone.
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Asia/Tokyo",
        current: "Europe/Paris",
        dependsOn: ["auto-dep"],
      }),
    ).toBe(false);
    // Read-only rating verification (ADR-0014): allows the Review's recorded Study Day.
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Asia/Tokyo",
        current: "Europe/Paris",
        dependsOn: ["auto-dep"],
        allowDeferredAfterUserChange: true,
      }),
    ).toBe(true);

    receipt("later-user", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Asia/Tokyo",
        current: "Europe/Berlin",
        dependsOn: ["auto-dep"],
        allowDeferredAfterUserChange: true,
      }),
    ).toBe(false);
  });

  test("naming an online collection.update_preferences receipt in dependsOn never clears sawUserChange or matches an automatic dependency", () => {
    const { receipt, ctx } = setup();
    receipt("online-user", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    receipt("online-auto", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "automatic", from: "Europe/Paris", timezone: "Asia/Tokyo" },
    });
    receipt("online-deferred", "collection.update_preferences", {
      collection: true,
      timezoneChange: {
        by: "automatic-deferred",
        from: "Europe/Paris",
        timezone: "America/Los_Angeles",
      },
    });

    // Naming the online user receipt in dependsOn must NOT reset sawUserChange.
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Paris",
        current: "Asia/Tokyo",
        dependsOn: ["online-user"],
      }),
    ).toBe(false);

    // Naming the online automatic receipt in dependsOn must NOT match or clear sawUserChange.
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Asia/Tokyo",
        current: "Asia/Tokyo",
        dependsOn: ["online-auto"],
      }),
    ).toBe(false);

    // Naming the online automatic-deferred receipt in dependsOn must NOT match, even for ratings.
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "America/Los_Angeles",
        current: "Asia/Tokyo",
        dependsOn: ["online-deferred"],
        allowDeferredAfterUserChange: true,
      }),
    ).toBe(false);

    // By contrast, a verified device-authored study_settings.offline_change receipt IS accounted for.
    receipt("offline-user", "study_settings.offline_change", {
      collection: true,
      timezoneChange: { by: "user" },
    });
    receipt("auto-after-offline", "collection.update_preferences", {
      collection: true,
      timezoneChange: { by: "automatic", from: "Europe/Berlin", timezone: "Asia/Tokyo" },
    });
    expect(
      timezoneMovedWithoutUserSinceCheckpoint(ctx(), {
        device: "Europe/Berlin",
        current: "Asia/Tokyo",
        dependsOn: ["offline-user"],
      }),
    ).toBe(true);
  });
});
