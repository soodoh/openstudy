import type { OrphanConfirmationImpact } from "@openstudy/domain";
import {
  Button,
  TrashManager,
  type TrashManagerOrphanedCardItem,
  type TrashPurgePayload,
  type TrashRestorePayload,
} from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { getHttpErrorStatus } from "../../lib/http-error";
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
  readonly fields: Record<string, string>;
  readonly tagsInput: string;
  readonly saving: boolean;
  readonly error: string | null;
  readonly pendingOrphanImpact: OrphanConfirmationImpact | null;
}

function TrashPage() {
  const loaderData = Route.useLoaderData();
  const { setOverview } = useCollection();

  const [trash, setTrash] = useState<TrashOverviewData>(loaderData.trash);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [editModal, setEditModal] = useState<EditOrphanNoteModalState | null>(null);

  useEffect(() => {
    setTrash(loaderData.trash);
  }, [loaderData.trash]);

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
    [setOverview],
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
    [setOverview],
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

      const initialFields: Record<string, string> = {};
      for (const fieldDef of body.noteDetail.noteType.fields) {
        initialFields[fieldDef.name] = body.noteDetail.note.fields[fieldDef.name] ?? "";
      }

      setEditModal({
        noteDetail: body.noteDetail,
        targetOrphan: item,
        fields: initialFields,
        tagsInput: body.noteDetail.note.tags.join(" "),
        saving: false,
        error: null,
        pendingOrphanImpact: null,
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not load Note for editing.");
    } finally {
      setBusy(false);
    }
  }, []);

  const submitEditNote = useCallback(
    async (confirmOrphanCards: boolean) => {
      if (!editModal) return;
      setEditModal((prev) =>
        prev ? { ...prev, saving: true, error: null, pendingOrphanImpact: null } : null,
      );
      try {
        const tags = editModal.tagsInput
          .split(/\s+/)
          .map((t) => t.trim())
          .filter(Boolean);

        const response = await fetch(
          `/api/collection/notes/${encodeURIComponent(editModal.noteDetail.note.id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              fields: editModal.fields,
              tags,
              confirmOrphanCards,
              operationId: createOperationId(),
            }),
          },
        );

        const body = (await response.json().catch(() => null)) as {
          code?: string;
          error?: string;
          impact?: OrphanConfirmationImpact;
          trash?: TrashOverviewData;
          overview?: CollectionOverviewData;
        } | null;

        if (
          response.status === 409 &&
          body?.code === "ORPHAN_CONFIRMATION_REQUIRED" &&
          body.impact
        ) {
          setEditModal((prev) =>
            prev
              ? {
                  ...prev,
                  saving: false,
                  pendingOrphanImpact: body.impact ?? null,
                }
              : null,
          );
          return;
        }

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save Note changes.");
        }

        if (body?.trash) {
          setTrash(body.trash);
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setEditModal(null);
        setStatusMessage(
          "Updated Note. Any matching Orphaned Cards were reactivated with Scheduling State intact.",
        );
      } catch (error) {
        setEditModal((prev) =>
          prev
            ? {
                ...prev,
                saving: false,
                error: error instanceof Error ? error.message : "Could not save Note changes.",
              }
            : null,
        );
      }
    },
    [editModal, setOverview],
  );

  const handleEditFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitEditNote(false);
  };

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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close Edit Note backdrop"
            onClick={() => {
              if (!editModal.saving) setEditModal(null);
            }}
            className="fixed inset-0 bg-black/50"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-orphan-note-title"
            className="relative z-10 max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
          >
            <div className="space-y-1">
              <h2 id="edit-orphan-note-title" className="text-lg font-semibold">
                Edit Note to Restore Orphaned Card
              </h2>
              <p className="text-sm text-muted-foreground">
                Note Type:{" "}
                <span className="font-medium text-foreground">
                  {editModal.noteDetail.noteType.name}
                </span>{" "}
                &middot; Orphaned Card:{" "}
                <span className="font-medium text-foreground">
                  {editModal.targetOrphan.templateName}
                </span>
                . Restore the missing template trigger or cloze ordinal to reactivate this Card with
                its FSRS Scheduling State intact.
              </p>
            </div>

            <form onSubmit={handleEditFormSubmit} className="mt-4 space-y-4">
              {editModal.noteDetail.noteType.fields.map((fieldDef) => (
                <div key={fieldDef.id} className="space-y-1.5">
                  <label
                    htmlFor={`edit-note-field-${fieldDef.id}`}
                    className="block text-sm font-medium text-foreground"
                  >
                    {fieldDef.name}
                  </label>
                  <textarea
                    id={`edit-note-field-${fieldDef.id}`}
                    rows={fieldDef.kind === "plain_text" ? 2 : 3}
                    disabled={editModal.saving}
                    value={editModal.fields[fieldDef.name] ?? ""}
                    onChange={(event) =>
                      setEditModal((prev) =>
                        prev
                          ? {
                              ...prev,
                              fields: {
                                ...prev.fields,
                                [fieldDef.name]: event.target.value,
                              },
                            }
                          : null,
                      )
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              ))}

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-note-tags"
                  className="block text-sm font-medium text-foreground"
                >
                  Tags (space-separated)
                </label>
                <input
                  id="edit-note-tags"
                  type="text"
                  disabled={editModal.saving}
                  value={editModal.tagsInput}
                  onChange={(event) =>
                    setEditModal((prev) =>
                      prev ? { ...prev, tagsInput: event.target.value } : null,
                    )
                  }
                  className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              {editModal.pendingOrphanImpact ? (
                <div
                  role="alert"
                  className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-sm text-amber-950 dark:text-amber-200"
                >
                  <p className="font-medium">
                    Saving will move {editModal.pendingOrphanImpact.affectedCount} active{" "}
                    {editModal.pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"} to Trash
                    as Orphaned{" "}
                    {editModal.pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"}:
                  </p>
                  <ul className="list-disc pl-5 text-xs">
                    {editModal.pendingOrphanImpact.affectedCards.map((c) => (
                      <li key={c.cardId}>{c.templateName}</li>
                    ))}
                  </ul>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={editModal.saving}
                      onClick={() =>
                        setEditModal((prev) =>
                          prev ? { ...prev, pendingOrphanImpact: null } : null,
                        )
                      }
                    >
                      Keep editing
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={editModal.saving}
                      onClick={() => void submitEditNote(true)}
                    >
                      Confirm &amp; move to Trash
                    </Button>
                  </div>
                </div>
              ) : null}

              {editModal.error ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {editModal.error}
                </div>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={editModal.saving}
                  onClick={() => setEditModal(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={editModal.saving}>
                  Save Note
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
