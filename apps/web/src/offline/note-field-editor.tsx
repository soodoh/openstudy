import { useId, useState } from "react";
import { type OfflineReplicaView, saveOfflineNoteField } from "./replica";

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
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialValue);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState(false);

  async function save() {
    setSaving(true);
    setUnsaved(false);
    try {
      await saveOfflineNoteField(replica, { id: noteId, fieldName, value });
      setEditing(false);
    } catch {
      setUnsaved(true);
    } finally {
      setSaving(false);
    }
  }

  if (!editing)
    return (
      <button
        className="text-sm underline"
        type="button"
        disabled={disabled}
        onClick={() => {
          setValue(initialValue);
          setUnsaved(false);
          setEditing(true);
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
        maxLength={65_536}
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
          onClick={() => setEditing(false)}
        >
          Cancel
        </button>
      </div>
      {unsaved ? (
        <p role="alert">Unsaved edit. The Note and Pending Change were not saved. Try again.</p>
      ) : null}
    </form>
  );
}
