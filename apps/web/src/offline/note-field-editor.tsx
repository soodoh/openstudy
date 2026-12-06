import { MAX_OFFLINE_NOTE_FIELD_LENGTH } from "@openstudy/domain";
import { useEffect, useId, useRef, useState } from "react";
import { type OfflineReplicaCheckpoint, saveOfflineNoteField } from "./replica";

export interface OfflineNoteFieldSelection {
  readonly openedAt: OfflineReplicaCheckpoint;
  readonly noteId: string;
  readonly noteTitle: string;
  readonly fieldName: string;
  readonly initialValue: string;
}

export function OfflineNoteFieldEditor({
  selection,
  disabled,
  onClose,
}: {
  readonly selection: OfflineNoteFieldSelection;
  readonly disabled: boolean;
  readonly onClose: () => void;
}) {
  const { fieldName, noteId, noteTitle, openedAt } = selection;
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(selection.initialValue);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState<string | null>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  async function save() {
    if (saving || disabled) return;
    setSaving(true);
    setUnsaved(null);
    try {
      const result = await saveOfflineNoteField(openedAt, { id: noteId, fieldName, value });
      if (result === "stale") {
        setUnsaved(
          "The offline Collection changed while you were editing. Copy your edit before closing this editor.",
        );
      } else {
        onClose();
      }
    } catch {
      setUnsaved("The Note and Pending Change were not saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-2 rounded-md border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="font-medium">Editing Note: {noteTitle}</p>
      <label className="block" htmlFor={inputId}>
        {fieldName}
      </label>
      <textarea
        ref={input}
        id={inputId}
        maxLength={MAX_OFFLINE_NOTE_FIELD_LENGTH}
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        className="block w-full rounded-md border border-border px-3 py-2"
      />
      <p className="text-sm text-muted-foreground">
        Edits that change which Cards are generated must be made online.
      </p>
      <div className="flex gap-4 text-sm">
        <button className="underline" type="submit" disabled={saving || disabled}>
          Save on device
        </button>
        <button className="underline" type="button" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
      {unsaved ? <p role="alert">Unsaved edit. {unsaved}</p> : null}
    </form>
  );
}
