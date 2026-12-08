import { expect, test } from "bun:test";
import type { CollectionSnapshot } from "@openstudy/domain";
import {
  heldMediaAssetIds,
  type LocalMediaAsset,
  LocalMediaAssetError,
  planMediaUploads,
  prepareLocalMediaAsset,
  requeueCollectedUploads,
} from "./local-media-assets";
import { NO_REQUIRES } from "./pending-dependencies";
import { type OfflineSyncLedger, pendingEntry } from "./sync-ledger";

const snapshot = {
  cursor: { collectionId: "collection", revision: 7, syncEpoch: "epoch" },
  noteTypes: [{ id: "basic", fields: [{ name: "Front", kind: "rich_text" }] }],
  mediaAssets: [{ id: "canonical" }],
} as unknown as CollectionSnapshot;

function localAsset(id: string): LocalMediaAsset {
  return {
    id,
    blob: new Blob(["png"], { type: "image/png" }),
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    byteSize: 3,
    sha256: "b".repeat(64),
  };
}

test("only localAssets the saved Note still references are queued, ahead of the Note change", () => {
  const queued = planMediaUploads(
    snapshot,
    { pending: [], verified: [] },
    {
      noteTypeId: "basic",
      fields: {
        Front:
          '<img src="openstudy-media://kept"><img src="openstudy-media://canonical"><img src="openstudy-media://existing">',
      },
    },
    new Map([
      ["kept", localAsset("kept")],
      ["removed", localAsset("removed")],
    ]),
    // The Note already referenced it before this edit; saving must not break on it.
    new Set(["existing"]),
  );
  if (!queued) throw new Error("Expected a plan");
  expect(queued.changes.map(({ edit }) => edit.command.payload.id)).toEqual(["kept"]);
  expect(queued.changes[0]?.edit).toMatchObject({
    version: 9,
    collectionId: "collection",
    baseRevision: 7,
    syncEpoch: "epoch",
    command: { type: "media_asset.create", payload: { originalFilename: "kept.png" } },
  });
  expect(queued.changes[0]?.requires).toEqual(NO_REQUIRES);
  expect(queued.assetIds).toEqual(["kept"]);
  expect([...queued.bytes.keys()]).toEqual(["kept"]);

  // A later edit of the same Note waits for the upload that is already queued.
  const ledger: OfflineSyncLedger = {
    pending: queued.changes.map((change) => pendingEntry(change)),
    verified: [],
  };
  const again = planMediaUploads(
    snapshot,
    ledger,
    { noteTypeId: "basic", fields: { Front: '<img src="openstudy-media://kept">' } },
    new Map(),
  );
  expect(again).toEqual({ assetIds: ["kept"], changes: [], bytes: new Map() });
});

test("a new reference to a Media Asset that is not canonical, queued, or attached is refused", () => {
  const plan = planMediaUploads(
    snapshot,
    { pending: [], verified: [] },
    {
      noteTypeId: "basic",
      fields: { Front: '<img src="openstudy-media://kept"><img src="openstudy-media://lost">' },
    },
    new Map([["kept", localAsset("kept")]]),
    new Set(),
  );
  expect(plan).toBeNull();
});

const keptUpload = {
  id: "kept",
  originalFilename: "kept.png",
  mimeType: "image/png",
  byteSize: 3,
  sha256: "b".repeat(64),
  isStaticTemplateAsset: false,
} as const;

function verifiedUpload(): OfflineSyncLedger["verified"][number] {
  return {
    id: "upload",
    label: "Attach kept.png",
    receipt: {
      operationId: "upload-operation",
      collectionId: "collection",
      commandType: "media_asset.create",
      baseRevision: 5,
      resultingRevision: 6,
      appliedAt: 1,
      entityIds: ["kept"],
      replayed: false,
    },
    releasesDependents: true,
    mediaUpload: keptUpload,
  };
}

const heldNote = {
  id: "note-change",
  edit: { version: 3, operationId: "note-change" },
  requires: ["upload"],
  releasesDependents: true,
} as unknown as OfflineSyncLedger["pending"][number];

test("a verified upload keeps its bytes on the device until its dependent Note change leaves the queue", () => {
  const ledger: OfflineSyncLedger = { pending: [heldNote], verified: [verifiedUpload()] };
  expect([...heldMediaAssetIds(ledger)]).toEqual(["kept"]);
  expect([...heldMediaAssetIds({ ...ledger, pending: [] })]).toEqual([]);
});

test("an upload the Instance collected before its dependent Note change arrived is sent again", () => {
  const ledger: OfflineSyncLedger = { pending: [heldNote], verified: [verifiedUpload()] };
  // Still canonical: nothing to do.
  expect(
    requeueCollectedUploads(
      { ...snapshot, mediaAssets: [{ id: "kept" }] } as unknown as CollectionSnapshot,
      ledger,
      () => "again",
    ),
  ).toBe(ledger);

  const requeued = requeueCollectedUploads(snapshot, ledger, () => "again");
  expect(requeued.pending.map(({ id, requires }) => [id, requires])).toEqual([
    ["again", []],
    ["note-change", ["again"]],
  ]);
  expect(requeued.pending[0]?.edit).toEqual({
    version: 9,
    operationId: "again",
    collectionId: "collection",
    baseRevision: 7,
    syncEpoch: "epoch",
    command: { type: "media_asset.create", payload: keptUpload },
  });
  expect([...heldMediaAssetIds(requeued)]).toEqual(["kept"]);
});

test("an attached file larger than the Instance accepts is refused before it is saved", async () => {
  const file = new File([new Uint8Array(5)], "large.png", { type: "image/png" });
  await expect(prepareLocalMediaAsset(file, 4)).rejects.toBeInstanceOf(LocalMediaAssetError);
  await expect(prepareLocalMediaAsset(file, 5)).resolves.toMatchObject({
    byteSize: 5,
    mimeType: "image/png",
    originalFilename: "large.png",
  });
});
