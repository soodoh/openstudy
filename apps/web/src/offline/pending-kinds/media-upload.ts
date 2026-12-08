import {
  type CollectionCursor,
  isSupportedPendingChange,
  type MediaAsset,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type PendingMediaUpload,
} from "@openstudy/domain";
import { footprint, held, never, pendingCheckpoint, text, unchanged } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** A new upload of a Media Asset's saved bytes, against `cursor`; null when it cannot be saved. */
export function buildMediaUpload(
  cursor: CollectionCursor,
  payload: PendingMediaUpload["command"]["payload"],
  operationId?: string,
): PendingMediaUpload | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit: PendingMediaUpload = {
    version: OFFLINE_MEDIA_UPLOAD_VERSION,
    ...checkpoint,
    command: { type: "media_asset.create", payload },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

const uploadProblems: Partial<Record<number, string>> = {
  400: "The Instance rejected this file. It remains on this device.",
  409: "A different file already uses this Media Asset ID. It remains on this device.",
  413: "This file is larger than the Instance accepts. It remains on this device.",
  415: "The Instance does not accept this file type. It remains on this device.",
  422: "The uploaded bytes did not match the file saved on this device. Try syncing again.",
};

/** V9: a Media Asset attached on this device, uploaded with its saved bytes. */
export const mediaUpload: PendingKind<PendingEdit<typeof OFFLINE_MEDIA_UPLOAD_VERSION>> = {
  label: (edit) => `Attach ${edit.command.payload.originalFilename}`,
  // It changes no projected rows; the bytes stay on the device until verification.
  projectsOnlyWhenClean: never,
  withDependencies: unchanged,
  // The bytes stay on this device until the Instance verifies the upload. Canonical Media
  // Asset rows (and Deck media preparation) start with that receipt and pull.
  project: () => "applied",
  unverifiedMessage:
    "The Instance cannot verify whether this file was uploaded or can be safely uploaded again. It remains on this device.",
  footprint: ({ edit }) => footprint({ mediaAssetId: edit.command.payload.id }),
  verifiedRecord: ({ edit }) => ({ mediaUpload: edit.command.payload }),
  route: "media",
  describe({ edit }) {
    const { originalFilename, mimeType, byteSize } = edit.command.payload;
    return {
      attempt: text(
        `${originalFilename} · ${mimeType} · ${byteSize.toLocaleString()} bytes, saved on this device until the Instance verifies the upload.`,
      ),
    };
  },
  describeInstance: () => text("This file is not on the Instance."),
  rejection(_edit, { status }) {
    const problem = uploadProblems[status];
    return problem ? held(problem) : undefined;
  },
  // The receipt must describe exactly the file saved on this device.
  acceptsReceipt(edit, _receipt, answer) {
    const asset = edit.command.payload;
    const { mediaAsset } = answer as { readonly mediaAsset?: MediaAsset };
    return (
      mediaAsset?.id === asset.id &&
      mediaAsset.sha256 === asset.sha256 &&
      mediaAsset.byteSize === asset.byteSize &&
      mediaAsset.mimeType === asset.mimeType
    );
  },
};
