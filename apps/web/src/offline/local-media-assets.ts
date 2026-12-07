import { extractMediaAssetIdsFromNote } from "@openstudy/card-runtime";
import {
  type CollectionSnapshot,
  isSupportedPendingChange,
  normalizeMediaFilename,
  normalizeMediaMimeType,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type OfflineNoteAuthoring,
  type PendingMediaUpload,
} from "@openstudy/domain";
import { createOperationId } from "../lib/operation-id";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

/** A file attached in the offline Note Editor, kept in memory until its Note is saved. */
export interface LocalMediaAsset {
  readonly id: string;
  readonly blob: Blob;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
}

export class LocalMediaAssetError extends Error {}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Applies the Instance's Media Asset filename, MIME, and size rules before anything is saved.
 * Older downloads don't know the size limit; the Instance still enforces it on upload.
 */
export async function prepareLocalMediaAsset(
  file: File,
  maxUploadBytes?: number,
): Promise<LocalMediaAsset> {
  const mimeType = normalizeMediaMimeType(file.type);
  if (!mimeType) throw new LocalMediaAssetError("This file type can't be attached.");
  if (file.size <= 0) throw new LocalMediaAssetError("This file is empty.");
  if (maxUploadBytes !== undefined && file.size > maxUploadBytes) {
    throw new LocalMediaAssetError(
      `This file is larger than the Instance accepts (${maxUploadBytes} bytes).`,
    );
  }
  const id = createOperationId();
  if (!id) throw new LocalMediaAssetError("This browser can't attach files offline.");
  const bytes = await file.arrayBuffer();
  return {
    id,
    blob: new Blob([bytes], { type: mimeType }),
    originalFilename: normalizeMediaFilename(file.name) ?? "media",
    mimeType,
    byteSize: bytes.byteLength,
    sha256: hex(await crypto.subtle.digest("SHA-256", bytes)),
  };
}

export function pendingMediaUploadAssetId(entry: OfflinePendingChange): string | undefined {
  const { edit } = entry;
  return isSupportedPendingChange(edit) && edit.version === OFFLINE_MEDIA_UPLOAD_VERSION
    ? edit.command.payload.id
    : undefined;
}

export type QueuedMediaUpload = OfflinePendingChange & { readonly edit: PendingMediaUpload };

export interface PlannedMediaUploads {
  /** Ledger entries the Note change must wait for. */
  readonly requires: readonly string[];
  readonly uploads: readonly { readonly entry: QueuedMediaUpload; readonly blob: Blob }[];
}

/**
 * Every Media Asset the saved fields reference must already be canonical, already queued for
 * upload, attached in this editor, or referenced by the Note before this edit. New local assets
 * become uploads saved with the Note change. Any other reference would be broken, so the save is
 * refused (`null`).
 */
export function planMediaUploads(
  snapshot: CollectionSnapshot,
  sync: OfflineSyncLedger,
  payload: Pick<OfflineNoteAuthoring, "noteTypeId" | "fields">,
  localAssets: ReadonlyMap<string, LocalMediaAsset>,
  previouslyReferenced: ReadonlySet<string> = new Set(),
): PlannedMediaUploads | null {
  const type = snapshot.noteTypes.find(({ id }) => id === payload.noteTypeId);
  if (!type) return { requires: [], uploads: [] };
  const canonical = new Set(snapshot.mediaAssets.map(({ id }) => id));
  const queued = new Map(
    sync.pending.flatMap((entry) => {
      const assetId = pendingMediaUploadAssetId(entry);
      return assetId ? [[assetId, entry.id] as const] : [];
    }),
  );
  const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
  const requires: string[] = [];
  const uploads: { entry: QueuedMediaUpload; blob: Blob }[] = [];
  for (const assetId of extractMediaAssetIdsFromNote(type, payload.fields)) {
    if (canonical.has(assetId)) continue;
    const pending = queued.get(assetId);
    if (pending) {
      requires.push(pending);
      continue;
    }
    const localAsset = localAssets.get(assetId);
    if (!localAsset) {
      if (previouslyReferenced.has(assetId)) continue;
      return null;
    }
    const operationId = createOperationId();
    if (!operationId || !syncEpoch) return null;
    const edit: PendingMediaUpload = {
      version: OFFLINE_MEDIA_UPLOAD_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      command: {
        type: "media_asset.create",
        payload: {
          id: localAsset.id,
          originalFilename: localAsset.originalFilename,
          mimeType: localAsset.mimeType,
          byteSize: localAsset.byteSize,
          sha256: localAsset.sha256,
          isStaticTemplateAsset: false,
        },
      },
    };
    if (!isSupportedPendingChange(edit)) return null;
    uploads.push({
      entry: { id: operationId, edit, requires: [], releasesDependents: true },
      blob: localAsset.blob,
    });
    requires.push(operationId);
  }
  return { requires, uploads };
}

/** Media Assets a Note referenced before an edit; an existing reference never blocks a save. */
export function noteMediaAssetIds(
  snapshot: CollectionSnapshot,
  noteId: string | undefined,
): Set<string> {
  const note = noteId ? snapshot.notes.find(({ id }) => id === noteId) : undefined;
  const type = note && snapshot.noteTypes.find(({ id }) => id === note.noteTypeId);
  return new Set(note && type ? extractMediaAssetIdsFromNote(type, note.fields) : []);
}

/**
 * Assets whose saved bytes must stay on this device: queued uploads, and verified uploads whose
 * dependent changes are still pending (the Instance could collect the file before they arrive).
 */
export function heldMediaAssetIds(ledger: OfflineSyncLedger): Set<string> {
  const required = new Set(ledger.pending.flatMap(({ requires }) => requires));
  const held = new Set(ledger.pending.flatMap((entry) => pendingMediaUploadAssetId(entry) ?? []));
  for (const { id, mediaUpload } of ledger.verified) {
    if (mediaUpload && required.has(id)) held.add(mediaUpload.id);
  }
  return held;
}

/**
 * Unused-media cleanup can delete a verified upload while the changes that reference it are
 * still pending. Queue the saved bytes again under a new operation and make those changes wait
 * for it, so no Note reference is released against a missing file.
 */
export function requeueCollectedUploads(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
  newOperationId: () => string | undefined,
): OfflineSyncLedger {
  const canonical = new Set(snapshot.mediaAssets.map(({ id }) => id));
  const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
  let pending = ledger.pending;
  for (const { id, mediaUpload } of ledger.verified) {
    if (!mediaUpload || canonical.has(mediaUpload.id) || !syncEpoch) continue;
    const first = pending.findIndex(({ requires }) => requires.includes(id));
    if (first < 0) continue;
    const operationId = newOperationId();
    if (!operationId) continue;
    const edit: PendingMediaUpload = {
      version: OFFLINE_MEDIA_UPLOAD_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      command: { type: "media_asset.create", payload: mediaUpload },
    };
    if (!isSupportedPendingChange(edit)) continue;
    const upload: QueuedMediaUpload = {
      id: operationId,
      edit,
      requires: [],
      releasesDependents: true,
    };
    const rewired = pending.map((entry) =>
      entry.requires.includes(id)
        ? {
            ...entry,
            requires: entry.requires.map((required) => (required === id ? operationId : required)),
          }
        : entry,
    );
    pending = [...rewired.slice(0, first), upload, ...rewired.slice(first)];
  }
  return pending === ledger.pending ? ledger : { ...ledger, pending };
}

/** Reads a saved Blob as a `data:` URL, which the opaque Card preview can also display. */
export function mediaPreviewUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
