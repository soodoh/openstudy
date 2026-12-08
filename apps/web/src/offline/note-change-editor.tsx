import {
  canonicalizeTagKey,
  MAX_OFFLINE_NOTE_FIELD_LENGTH,
  normalizeTagList,
  type OfflineNoteChange,
} from "@openstudy/domain";
import { useEffect, useId, useRef, useState } from "react";
import { enqueuePendingChanges } from "./browser-pending-queue";
import { planNoteChange } from "./pending-plans";
import type { OfflineReplicaCheckpoint } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { useOfflineEditorLock } from "./use-offline-editor-lock";

type Selection =
  | { readonly kind: "field"; readonly fieldName: string; readonly initialValue: string }
  | { readonly kind: "tags"; readonly tags: readonly string[] }
  | { readonly kind: "trash" };

export type OfflineNoteSelection = Selection & {
  readonly openedAt: OfflineReplicaCheckpoint;
  readonly noteId: string;
  readonly noteTitle: string;
};

function requestedChange(selection: Selection, value: string): OfflineNoteChange | null {
  switch (selection.kind) {
    case "field":
      return {
        kind: "field",
        fieldName: selection.fieldName,
        before: selection.initialValue,
        value,
      };
    case "tags": {
      const raw = value.split(/\s+/).filter(Boolean);
      if (raw.some((tag) => !canonicalizeTagKey(tag)))
        throw new Error("Enter valid Tags separated by spaces.");
      const next = normalizeTagList(raw);
      const before = new Set(selection.tags.map(canonicalizeTagKey));
      const after = new Set(next.map(canonicalizeTagKey));
      const add = next.filter((tag) => !before.has(canonicalizeTagKey(tag)));
      const remove = selection.tags.filter((tag) => !after.has(canonicalizeTagKey(tag)));
      return add.length || remove.length ? { kind: "tags", add, remove } : null;
    }
    case "trash":
      return { kind: "trash" };
  }
}

export function OfflineNoteChangeEditor({
  selection,
  onClose,
  onUnsaved,
}: {
  readonly selection: OfflineNoteSelection;
  readonly onClose: () => void;
  readonly onUnsaved: (message: string | null) => void;
}) {
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(
    selection.kind === "field"
      ? selection.initialValue
      : selection.kind === "tags"
        ? selection.tags.join(" ")
        : "",
  );
  const [saving, setSaving] = useState(false);
  const lockState = useOfflineEditorLock();
  useEffect(() => {
    if (lockState === "ready") (input.current ?? cancel.current)?.focus();
  }, [lockState]);

  async function save() {
    if (saving || lockState !== "ready") return;
    let change: OfflineNoteChange | null;
    try {
      change = requestedChange(selection, value);
    } catch {
      onUnsaved("Enter valid Tags separated by spaces.");
      return;
    }
    if (!change) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const result = await enqueuePendingChanges(
        selection.openedAt,
        planNoteChange(selection.noteId, change),
      );
      if (result.status === "stale") {
        onUnsaved(
          "The offline Collection changed while you were editing. Copy your edit before closing this editor.",
        );
      } else if (result.status === "saved") {
        onClose();
        if (navigator.onLine) void syncOfflineCollection(undefined, { afterCurrent: true });
      } else {
        onUnsaved("The Note and Pending Change were not saved. Try again.");
      }
    } catch {
      onUnsaved("The Note and Pending Change were not saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      id="unsaved-note-change"
      tabIndex={-1}
      className="space-y-2 rounded-md border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="font-medium">Editing Note: {selection.noteTitle}</p>
      {lockState === "failed" ? (
        <p role="alert">Could not open the offline Note editor. Close it and try again.</p>
      ) : null}
      {selection.kind === "trash" ? (
        <p>Move this Note and its Cards to Trash on this device?</p>
      ) : (
        <>
          <label className="block" htmlFor={inputId}>
            {selection.kind === "field" ? selection.fieldName : "Tags"}
          </label>
          <textarea
            ref={input}
            id={inputId}
            maxLength={MAX_OFFLINE_NOTE_FIELD_LENGTH}
            disabled={lockState !== "ready"}
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            className="block w-full rounded-md border border-border px-3 py-2"
          />
          <p className="text-sm text-muted-foreground">
            {selection.kind === "tags"
              ? "Separate Tags with spaces."
              : "Use Edit Note offline to change which Cards are generated."}
          </p>
        </>
      )}
      <div className="flex gap-4 text-sm">
        <button className="underline" type="submit" disabled={saving || lockState !== "ready"}>
          Save on device
        </button>
        <button
          ref={cancel}
          className="underline"
          type="button"
          disabled={saving}
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
