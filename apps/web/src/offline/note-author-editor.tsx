import { formatMediaAssetUri } from "@openstudy/card-runtime";
import { type CollectionSnapshot, isOfflineAuthorableNoteType } from "@openstudy/domain";
import {
  BrowserChangeNoteTypeDialog,
  type BrowserChangeNoteTypeDialogProps,
  NoteEditor,
  type NoteEditorInitialNote,
  type NoteEditorUploadedMedia,
} from "@openstudy/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { NOTE_EDITOR_CUSTOM_FIELD_EDITORS } from "../lib/note-editor-client";
import { enqueuePendingChanges } from "./browser-pending-queue";
import {
  type LocalMediaAsset,
  mediaPreviewUrl,
  prepareLocalMediaAsset,
} from "./local-media-assets";
import type { OfflineAuthorInput, OfflineConversionInput } from "./note-authoring";
import { previewOfflineNoteConversion } from "./note-authoring";
import { type OfflineNoteEditorCheckpoint, planNoteAuthoring } from "./pending-plans";
import { readOfflinePendingMedia } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { useOfflineEditorLock } from "./use-offline-editor-lock";

export function OfflineNoteAuthorEditor({
  snapshot: currentSnapshot,
  deckPaths,
  deckId,
  openedAt,
  initialNote,
  onClose,
  onUnsaved,
}: {
  readonly snapshot: CollectionSnapshot;
  readonly deckPaths: ReadonlyMap<string, string>;
  readonly deckId?: string;
  readonly openedAt: OfflineNoteEditorCheckpoint;
  readonly initialNote?: NoteEditorInitialNote;
  readonly onClose: () => void;
  readonly onUnsaved: (message: string | null) => void;
}) {
  const lock = useOfflineEditorLock();
  // Keep the Editor/preview on the checkpoint the User opened, not a later pull.
  const [snapshot] = useState(currentSnapshot);
  const [converting, setConverting] = useState(false);
  const [conversionBusy, setConversionBusy] = useState(false);
  const [conversionError, setConversionError] = useState<string | null>(null);
  const supported = useMemo(
    () => snapshot.noteTypes.filter(({ kind }) => isOfflineAuthorableNoteType(kind)),
    [snapshot],
  );
  const noteId = initialNote?.id;
  const sourceId = initialNote?.noteTypeId;
  const noteIds = useMemo(() => (noteId ? [noteId] : []), [noteId]);
  const sourceIds = useMemo(() => (sourceId ? [sourceId] : []), [sourceId]);
  const preview = useCallback<BrowserChangeNoteTypeDialogProps["onPreview"]>(
    async (input) => {
      const result = previewOfflineNoteConversion(snapshot, { ...input, noteId: noteId ?? "" });
      if (!result.ok) return { compatible: false, reason: result.message, sourceNoteTypes: [] };
      return {
        compatible: true,
        sourceNoteType: result.source,
        targetNoteType: result.target,
        totalSelectedNotes: 1,
        preservedCardCount: result.plan.cardMigrations.length,
        newCardCount: result.plan.newCards.length,
        orphanedCardCount: result.plan.orphanedCards.length,
        orphanedCards: result.plan.orphanedCards.map(({ impact }) => impact),
      };
    },
    [snapshot, noteId],
  );

  function finish() {
    onClose();
    if (navigator.onLine) void syncOfflineCollection(undefined, { afterCurrent: true });
  }

  // Attached files stay in memory until the Note is saved; then the bytes, their uploads,
  // and the Note change are committed together.
  const localAssets = useRef(new Map<string, LocalMediaAsset>());
  const { mediaUploadLimitBytes } = snapshot;
  const uploadMedia = useCallback(
    async (file: File): Promise<NoteEditorUploadedMedia> => {
      const localAsset = await prepareLocalMediaAsset(file, mediaUploadLimitBytes);
      localAssets.current.set(localAsset.id, localAsset);
      return {
        mediaAssetId: localAsset.id,
        uri: formatMediaAssetUri(localAsset.id),
        url: await mediaPreviewUrl(localAsset.blob),
        expiresAt: null,
        mimeType: localAsset.mimeType,
        originalFilename: localAsset.originalFilename,
      };
    },
    [mediaUploadLimitBytes],
  );
  const resolveMediaUrls = useCallback(async (ids: readonly string[]) => {
    const saved = await readOfflinePendingMedia(ids);
    const urls: Record<string, string> = {};
    const mimeTypes: Record<string, string> = {};
    for (const [id, blob] of saved) {
      urls[id] = await mediaPreviewUrl(blob);
      mimeTypes[id] = blob.type;
    }
    return { urls, mimeTypes };
  }, []);

  async function save(input: OfflineAuthorInput | OfflineConversionInput) {
    const message =
      "The Note, Cards, new Media Assets, and Pending Change were not saved. Copy your work before closing the editor.";
    const saved = await enqueuePendingChanges(
      openedAt,
      planNoteAuthoring(input, localAssets.current, openedAt.notePendingKeys),
    ).catch(() => null);
    if (saved?.status === "invalid") {
      onUnsaved(saved.message);
      throw new Error(saved.message);
    }
    if (saved?.status !== "saved") {
      onUnsaved(message);
      throw new Error(message);
    }
    const { result } = saved;
    if (result.status === "saved") finish();
    return result;
  }

  return (
    <section
      id="unsaved-note-change"
      tabIndex={-1}
      className="space-y-2 rounded-md border border-border bg-card p-3"
    >
      {lock === "ready" ? (
        <>
          <div hidden={converting} className="space-y-2">
            <NoteEditor
              mode={initialNote ? "edit" : "create"}
              initialNote={initialNote}
              noteTypes={supported}
              decks={snapshot.decks.flatMap(({ id, name, trashedAt }) => {
                const path = deckPaths.get(id);
                return path && trashedAt === null ? [{ id, name, path }] : [];
              })}
              existingTags={snapshot.tags.map(({ name }) => name)}
              customFieldEditors={NOTE_EDITOR_CUSTOM_FIELD_EDITORS}
              onUploadMedia={uploadMedia}
              onResolveMediaUrls={resolveMediaUrls}
              initialDeckId={deckId ?? snapshot.decks.find(({ isDefault }) => isDefault)?.id}
              layout="stacked"
              closeLabel="Cancel"
              onClose={onClose}
              onSubmit={save}
            />
            {noteId && supported.length > 1 ? (
              <div>
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    setConversionError(null);
                    setConverting(true);
                  }}
                >
                  Change Note Type
                </button>
                <p className="text-sm text-muted-foreground">
                  Save any field edits first. Conversion maps the saved fields.
                </p>
              </div>
            ) : null}
          </div>
          {converting && noteId ? (
            <BrowserChangeNoteTypeDialog
              open
              noteIds={noteIds}
              sourceNoteTypeIds={sourceIds}
              noteTypes={supported}
              onPreview={preview}
              busy={conversionBusy}
              error={conversionError}
              onClose={() => setConverting(false)}
              onConfirm={async (input) => {
                setConversionBusy(true);
                setConversionError(null);
                try {
                  const result = await save({ ...input, noteId });
                  if (result.status === "orphan_confirmation_required")
                    setConversionError("Confirm moving the Orphaned Cards to Trash.");
                } catch (error) {
                  setConversionError(
                    error instanceof Error ? error.message : "Could not change Note Type.",
                  );
                } finally {
                  setConversionBusy(false);
                }
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <p role={lock === "failed" ? "alert" : "status"}>
            {lock === "failed" ? "Could not open the offline Note editor." : "Opening Note editor…"}
          </p>
          <button type="button" className="underline" onClick={onClose}>
            Cancel
          </button>
        </>
      )}
    </section>
  );
}
