import {
  NoteEditor,
  type NoteEditorSubmitPayload,
  type NoteEditorSubmitResult,
  TrashManager,
  type TrashManagerOrphanedCardItem,
  type TrashPurgePayload,
  type TrashRestorePayload,
} from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { getHttpErrorStatus } from "../../lib/http-error";
import {
  checkCollectionNoteDuplicateApi,
  extractOrphanedCardsForEditor,
  NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
  patchCollectionNoteApi,
  resolveCollectionMediaUrls,
  uploadCollectionMediaFile,
} from "../../lib/note-editor-client";
import { createOperationId } from "../../lib/operation-id";
import { getCollectionTrashFn } from "../../server/collection-fns";
import type {
  CollectionOverviewData,
  NoteDetailData,
  TrashOverviewData,
} from "../../server/runtime-registry";

export const Route = createFileRoute("/app/trash")({
  loader: async () => {
    try {
      const result = await getCollectionTrashFn();
      if (result.status !== "ok") {
        throw redirect({ to: "/sign-in" });
      }
      return { trash: result.trash };
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        throw redirect({ to: "/sign-in" });
      }
      throw error;
    }
  },
  component: TrashPage,
});

interface EditOrphanNoteModalState {
  readonly noteDetail: NoteDetailData;
  readonly targetOrphan: TrashManagerOrphanedCardItem;
}

function TrashPage() {
  const loaderData = Route.useLoaderData();
  const { overview, setOverview } = useCollection();

  const [trash, setTrash] = useState<TrashOverviewData>(loaderData.trash);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [editModal, setEditModal] = useState<EditOrphanNoteModalState | null>(null);

  useEffect(() => {
    setTrash(loaderData.trash);
  }, [loaderData.trash]);

  const currentTrashRevision = Math.max(trash.revision, overview?.collection.revision ?? 0);

  // Escape closes Edit Note dialog unless an Orphaned Card confirmation alertdialog is open
  useEffect(() => {
    if (!editModal) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (document.querySelector('[role="alertdialog"]')) {
          return;
        }
        setEditModal(null);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [editModal]);

  const handleRestoreItems = useCallback(
    async (payload: TrashRestorePayload) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch("/api/collection/trash/restore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...payload,
            baseRevision: currentTrashRevision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          trash?: TrashOverviewData;
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not restore selected items.");
        }
        if (body?.trash) {
          setTrash(body.trash);
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        const total = payload.deckIds.length + payload.noteIds.length + payload.cardIds.length;
        setStatusMessage(`Restored ${total} ${total === 1 ? "item" : "items"} from Trash.`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Could not restore selected items.";
        setErrorMessage(msg);
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [setOverview, currentTrashRevision],
  );

  const handlePurgeItems = useCallback(
    async (payload: TrashPurgePayload) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch("/api/collection/trash/purge", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...payload,
            baseRevision: currentTrashRevision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          trash?: TrashOverviewData;
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not permanently purge Trash items.");
        }
        if (body?.trash) {
          setTrash(body.trash);
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage(
          payload.emptyAll
            ? "Emptied Trash permanently. Historical Reviews and Attempts were preserved."
            : "Permanently deleted selected items. Historical Reviews and Attempts were preserved.",
        );
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Could not permanently purge Trash items.";
        setErrorMessage(msg);
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [setOverview, currentTrashRevision],
  );

  const handleOpenEditOrphanNote = useCallback(async (item: TrashManagerOrphanedCardItem) => {
    setErrorMessage(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/collection/notes/${encodeURIComponent(item.noteId)}`, {
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as {
        noteDetail?: NoteDetailData;
        error?: string;
      } | null;
      if (!response.ok || !body?.noteDetail) {
        throw new Error(body?.error ?? "Could not load Note for editing.");
      }

      setEditModal({
        noteDetail: body.noteDetail,
        targetOrphan: item,
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not load Note for editing.");
    } finally {
      setBusy(false);
    }
  }, []);

  const handleUploadMediaInTrashEdit = useCallback((file: File) => {
    return uploadCollectionMediaFile(file, {
      onRevisionChange: (revision) => {
        setTrash((prev) => ({ ...prev, revision }));
        setEditModal((prev) =>
          prev ? { ...prev, noteDetail: { ...prev.noteDetail, revision } } : prev,
        );
      },
    });
  }, []);

  const handleEditOrphanSubmit = useCallback(
    async (payload: NoteEditorSubmitPayload): Promise<NoteEditorSubmitResult> => {
      if (!editModal) {
        throw new Error("No Note is currently open for editing.");
      }

      const result = await patchCollectionNoteApi({
        noteId: editModal.noteDetail.note.id,
        fields: payload.fields,
        tags: payload.tags,
        defaultDeckId: payload.deckId,
        confirmOrphanCards: payload.confirmOrphanCards,
        baseRevision: editModal.noteDetail.revision,
      });

      if (result.status === "orphan_confirmation_required") {
        return result;
      }

      if (result.trash) {
        setTrash(result.trash);
      }
      if (result.overview) {
        setOverview(result.overview);
      }
      setEditModal(null);
      setStatusMessage(
        "Updated Note. Any matching Orphaned Cards were reactivated with Scheduling State intact.",
      );
      return {
        status: "saved",
        noteId: result.noteId,
        cardCount: result.noteDetail?.cards.filter((c) => c.trashedAt === null).length ?? 0,
      };
    },
    [editModal, setOverview],
  );

  const deckOptions = useMemo(() => {
    if (overview?.decks && overview.decks.length > 0) {
      return overview.decks.map((d) => ({ id: d.id, name: d.name, path: d.path }));
    }
    return trash.activeDecks.map((d) => ({ id: d.id, name: d.path, path: d.path }));
  }, [overview?.decks, trash.activeDecks]);

  return (
    <>
      <TrashManager
        items={trash.items}
        activeDecks={trash.activeDecks}
        retentionDays={trash.retentionDays}
        busy={busy}
        statusMessage={statusMessage}
        errorMessage={errorMessage}
        onDismissStatus={() => setStatusMessage(null)}
        onRestoreItems={handleRestoreItems}
        onPurgeItems={handlePurgeItems}
        onEditOrphanedNote={handleOpenEditOrphanNote}
      />

      {editModal ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-3 sm:p-6">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close Edit Note backdrop"
            onClick={() => setEditModal(null)}
            className="fixed inset-0 bg-black/50"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit Note to Restore Orphaned Card"
            className="relative z-10 my-4 w-full max-w-5xl rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl sm:p-6"
          >
            <NoteEditor
              mode="edit"
              heading="Edit Note to Restore Orphaned Card"
              subtitle={`Orphaned Card: ${editModal.targetOrphan.templateName}. Restore the missing template trigger, cloze ordinal, or Occlusion Group to reactivate this Card with its FSRS Scheduling State intact.`}
              submitLabel="Save Note"
              closeLabel="Cancel"
              noteTypes={[editModal.noteDetail.noteType]}
              decks={deckOptions}
              existingTags={overview?.tags ?? []}
              customFieldEditors={NOTE_EDITOR_CUSTOM_FIELD_EDITORS}
              initialNote={{
                id: editModal.noteDetail.note.id,
                noteTypeId: editModal.noteDetail.note.noteTypeId,
                deckId:
                  editModal.noteDetail.cards[0]?.deckId ??
                  overview?.defaultDeckId ??
                  deckOptions[0]?.id,
                fields: editModal.noteDetail.note.fields,
                tags: editModal.noteDetail.note.tags,
                orphanedCards: extractOrphanedCardsForEditor(editModal.noteDetail, {
                  [editModal.targetOrphan.id]: editModal.targetOrphan.templateName,
                }),
              }}
              onCheckDuplicate={checkCollectionNoteDuplicateApi}
              onUploadMedia={handleUploadMediaInTrashEdit}
              onResolveMediaUrls={resolveCollectionMediaUrls}
              onSubmit={handleEditOrphanSubmit}
              onClose={() => setEditModal(null)}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
