import { expect, test } from "bun:test";
import type { DomainCommandReceipt, Note, PendingNoteChange } from "@openstudy/domain";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  projectableChanges,
  projectPendingNote,
  recordVerified,
} from "./sync-ledger";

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
    const visible = projectableChanges(ledger);
    expect(projectPendingNote(note, visible).fields.Back).toBe("Device answer");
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
