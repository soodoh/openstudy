import { MAX_OFFLINE_NOTE_FIELD_LENGTH } from "@openstudy/domain";
import { useId, useState } from "react";
import {
  type OfflineReplicaCheckpoint,
  type OfflineReplicaView,
  saveOfflineNoteField,
} from "./replica";

export function OfflineNoteFieldEditor({
  replica,
  noteId,
  fieldName,
  initialValue,
  disabled,
}: {
  readonly replica: OfflineReplicaView;
  readonly noteId: string;
  readonly fieldName: string;
  readonly initialValue: string;
  readonly disabled: boolean;
}) {
  const inputId = useId();
  const [openedAt, setOpenedAt] = useState<OfflineReplicaCheckpoint | null>(null);
  const [value, setValue] = useState(initialValue);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState<string | null>(null);

  async function save() {
    if (!openedAt || saving || disabled) return;
    setSaving(true);
    setUnsaved(null);
    try {
      const result = await saveOfflineNoteField(openedAt, { id: noteId, fieldName, value });
      if (result === "stale") {
        setUnsaved(
          "The offline Collection changed while you were editing. Copy your edit before reopening the field.",
        );
      } else {
        setOpenedAt(null);
      }
    } catch {
      setUnsaved("The Note and Pending Change were not saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!openedAt)
    return (
      <button
        className="text-sm underline"
        type="button"
        disabled={disabled}
        onClick={() => {
          setValue(initialValue);
          setUnsaved(null);
          setOpenedAt({ generation: replica.generation, cursor: replica.snapshot.cursor });
        }}
      >
        Edit {fieldName} offline
      </button>
    );

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="block" htmlFor={inputId}>
        {fieldName}
      </label>
      <textarea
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
        <button
          className="underline"
          type="button"
          disabled={saving}
          onClick={() => setOpenedAt(null)}
        >
          Cancel
        </button>
      </div>
      {unsaved ? <p role="alert">Unsaved edit. {unsaved}</p> : null}
    </form>
  );
}
