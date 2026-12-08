import { expect, test } from "bun:test";
import {
  type CollectionSnapshot,
  type DomainCommandReceipt,
  type Note,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type PendingNoteChange,
} from "@openstudy/domain";
import { projectPendingReplica } from "./pending-overlay";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  projectableChanges,
  recordVerified,
  revalidateReseed,
} from "./sync-ledger";

const replica = {
  collection: { id: "collection" },
  cursor: { collectionId: "collection", revision: 10, syncEpoch: "instance" },
  notes: [],
  noteTypes: [],
  cards: [],
  decks: [],
  deckPresets: [],
  mediaAssets: [],
} as unknown as CollectionSnapshot;

const note: Note = {
  id: "note",
  collectionId: "collection",
  noteTypeId: "basic",
  fields: { Front: "Question", Back: "Instance answer" },
  tags: [],
  sortFieldNormalized: "question",
  trashedAt: null,
  createdAt: 1,
  updatedAt: 1,
};

const quickEdit: PendingNoteChange = {
  version: 2,
  operationId: "quick-edit",
  collectionId: note.collectionId,
  baseRevision: 10,
  syncEpoch: "instance",
  command: {
    type: "note.offline_change",
    payload: {
      id: note.id,
      dependsOn: [],
      resolution: false,
      change: {
        kind: "field",
        fieldName: "Back",
        before: "Earlier answer",
        value: "Device answer",
      },
    },
  },
};

const dependent: OfflinePendingChange = {
  id: "edit-note",
  requires: ["quick-edit"],
  releasesDependents: true,
  edit: {
    version: 3,
    operationId: "edit-note",
    collectionId: note.collectionId,
    baseRevision: 10,
    syncEpoch: "instance",
    command: {
      type: "note.offline_author",
      payload: {
        id: note.id,
        noteTypeId: note.noteTypeId,
        noteTypeName: "Basic",
        noteTypeUpdatedAt: 1,
        fields: { Front: "New question", Back: "Device answer" },
        tags: [],
        cards: [],
        transitions: [],
        dependsOn: [],
        intent: { kind: "update", deckId: "deck" },
      },
    },
  },
};

function resolution(value: string, releasesDependents: boolean): OfflinePendingChange {
  return {
    id: "quick-edit",
    original: quickEdit,
    requires: [],
    releasesDependents,
    edit: {
      ...quickEdit,
      operationId: "resolution",
      baseRevision: 11,
      command: {
        ...quickEdit.command,
        payload: {
          id: note.id,
          dependsOn: [],
          resolution: true,
          change: { kind: "field", fieldName: "Back", before: "Instance answer", value },
        },
      },
    },
  };
}

const queued: OfflinePendingChange = {
  id: "quick-edit",
  edit: quickEdit,
  requires: [],
  releasesDependents: true,
};

test.each([
  { name: "queued", previous: queued, clean: ["quick-edit", "edit-note"] },
  {
    name: "conflicted",
    previous: { ...queued, problem: { kind: "conflict", message: "Both devices edited Back" } },
    clean: [],
  },
  {
    name: "awaiting acknowledgement (same value)",
    previous: resolution("Device answer", true),
    clean: [],
  },
  {
    name: "awaiting acknowledgement (different value)",
    previous: resolution("Merged answer", false),
    clean: [],
  },
] as const)(
  "a full edit distinguishes visible work from a clean base when the quick edit is $name",
  ({ previous, clean }) => {
    const ledger: OfflineSyncLedger = { pending: [previous, dependent], verified: [] };
    const { notes } = projectPendingReplica({ ...replica, notes: [note] }, ledger).snapshot;
    expect(notes.find(({ id }) => id === note.id)?.fields.Back).toBe("Device answer");
    expect(projectableChanges(ledger, true).map(({ id }) => id)).toEqual([...clean]);
    expect(dependencyReceipts(ledger, dependent)).toBeNull();
  },
);

test.each([
  {
    name: "keeps the device value",
    previous: resolution("Device answer", true),
    ready: ["edit-note"],
    receiptIds: ["resolution"],
  },
  {
    name: "replaces the device value",
    previous: resolution("Merged answer", false),
    ready: [],
    receiptIds: null,
  },
] as const)(
  "acknowledgement only releases dependent work if the resolution $name",
  ({ previous, ready, receiptIds }) => {
    const receipt: DomainCommandReceipt = {
      operationId: "resolution",
      collectionId: note.collectionId,
      commandType: "note.offline_change",
      baseRevision: 11,
      resultingRevision: 12,
      appliedAt: 2,
      entityIds: [note.id],
      replayed: false,
    };
    const ledger = recordVerified({ pending: [previous, dependent], verified: [] }, receipt);
    expect(ledger.pending.map(({ id }) => id)).toEqual(["edit-note"]);
    expect(projectableChanges(ledger, true).map(({ id }) => id)).toEqual([...ready]);
    expect(dependencyReceipts(ledger, dependent)).toEqual(receiptIds ? [...receiptIds] : null);
  },
);

const upload: OfflinePendingChange = {
  id: "attach",
  requires: [],
  releasesDependents: true,
  edit: {
    version: OFFLINE_MEDIA_UPLOAD_VERSION,
    operationId: "attach",
    collectionId: note.collectionId,
    baseRevision: 10,
    syncEpoch: "instance",
    command: {
      type: "media_asset.create",
      payload: {
        id: "diagram",
        originalFilename: "diagram.png",
        mimeType: "image/png",
        byteSize: 4,
        sha256: "a".repeat(64),
        isStaticTemplateAsset: false,
      },
    },
  },
};

const referencesUpload: OfflinePendingChange = {
  ...dependent,
  requires: ["attach"],
  edit: {
    ...dependent.edit,
    operationId: "edit-note",
  } as OfflinePendingChange["edit"],
};

test("a failed upload holds only the Note changes that reference its Media Asset", () => {
  const held: OfflinePendingChange = {
    ...upload,
    problem: { kind: "held", message: "The file is too large for this Instance." },
  };
  const ledger: OfflineSyncLedger = {
    pending: [held, referencesUpload, queued],
    verified: [],
  };
  expect(projectableChanges(ledger).map(({ id }) => id)).toEqual(["quick-edit"]);
  expect(dependencyReceipts(ledger, referencesUpload)).toBeNull();
  expect(dependencyReceipts(ledger, queued)).toEqual([]);

  const uploaded = recordVerified(
    { pending: [upload, referencesUpload], verified: [] },
    {
      operationId: "attach",
      collectionId: note.collectionId,
      commandType: "media_asset.create",
      baseRevision: null,
      resultingRevision: 11,
      appliedAt: 2,
      entityIds: ["diagram"],
      replayed: true,
    },
  );
  expect(dependencyReceipts(uploaded, referencesUpload)).toEqual(["attach"]);
});

test("recovery verifies a lost upload acknowledgement and holds an upload it cannot replay", () => {
  const snapshot = {
    collection: { id: note.collectionId },
    cursor: { collectionId: note.collectionId, revision: 12, syncEpoch: "instance" },
    notes: [note],
    noteTypes: [],
  } as unknown as CollectionSnapshot;
  const other: OfflinePendingChange = {
    ...upload,
    id: "attach-other",
    edit: { ...upload.edit, operationId: "attach-other" },
  };
  const recovered = revalidateReseed(
    { pending: [upload, other, referencesUpload], verified: [], needsReseed: true },
    {
      snapshot,
      sameInstanceHistory: true,
      verified: [
        {
          operationId: "attach",
          collectionId: note.collectionId,
          commandType: "media_asset.create",
          baseRevision: null,
          resultingRevision: 11,
          appliedAt: 2,
          entityIds: ["diagram"],
          replayed: true,
        },
      ],
      replayable: [],
    },
    new Set(["attach", "attach-other"]),
  );
  expect(recovered.verified.map(({ id }) => id)).toEqual(["attach"]);
  expect(recovered.pending.find(({ id }) => id === "attach-other")?.problem).toEqual({
    kind: "held",
    message:
      "The Instance cannot verify whether this file was uploaded or can be safely uploaded again. It remains on this device.",
  });
  expect(dependencyReceipts(recovered, referencesUpload)).toEqual(["attach"]);
});

test("after a cold restore, recovery moves replayable work into the restored history and explains held work", () => {
  const snapshot = {
    collection: { id: note.collectionId },
    cursor: { collectionId: note.collectionId, revision: 12, syncEpoch: "restored" },
    notes: [note],
    noteTypes: [{ id: note.noteTypeId, fields: [{ name: "Back", kind: "rich_text" }] }],
  } as unknown as CollectionSnapshot;
  const recovered = revalidateReseed(
    { pending: [upload, queued], verified: [], needsReseed: true },
    { snapshot, sameInstanceHistory: false, verified: [], replayable: ["attach"] },
    new Set(["attach", "quick-edit"]),
  );
  expect(recovered.pending).toEqual([
    { ...upload, edit: { ...upload.edit, syncEpoch: "restored" } },
    {
      ...queued,
      problem: {
        kind: "held",
        message:
          "The Instance was restored from a backup, so it cannot confirm whether this change already ran or can be safely replayed. It remains on this device; make the change again if you still need it.",
      },
    },
  ]);
});
