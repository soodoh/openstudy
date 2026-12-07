import { expect, test } from "bun:test";
import type { CollectionSnapshot } from "@openstudy/domain";
import { type LocalMediaAsset, planMediaUploads } from "./local-media-assets";
import type { OfflineSyncLedger } from "./sync-ledger";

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
          '<img src="openstudy-media://kept"><img src="openstudy-media://canonical"><img src="openstudy-media://unknown">',
      },
    },
    new Map([
      ["kept", localAsset("kept")],
      ["removed", localAsset("removed")],
    ]),
  );
  if (!queued) throw new Error("Expected a plan");
  expect(queued.uploads.map(({ entry }) => entry.edit.command.payload.id)).toEqual(["kept"]);
  expect(queued.uploads[0]?.entry.edit).toMatchObject({
    version: 9,
    collectionId: "collection",
    baseRevision: 7,
    syncEpoch: "epoch",
    command: { type: "media_asset.create", payload: { originalFilename: "kept.png" } },
  });
  expect(queued.requires).toEqual(queued.uploads.map(({ entry }) => entry.id));

  // A later edit of the same Note waits for the upload that is already queued.
  const ledger: OfflineSyncLedger = {
    pending: queued.uploads.map(({ entry }) => entry),
    verified: [],
  };
  const again = planMediaUploads(
    snapshot,
    ledger,
    { noteTypeId: "basic", fields: { Front: '<img src="openstudy-media://kept">' } },
    new Map(),
  );
  expect(again).toEqual({ requires: queued.requires, uploads: [] });
});
