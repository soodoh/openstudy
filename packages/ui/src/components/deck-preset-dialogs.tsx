import type { DeckPreset } from "@openstudy/domain";
import { type FormEvent, useRef } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";
import { XIcon } from "./icons";

export interface CreateDeckPresetDialogProps {
  readonly open: boolean;
  readonly name: string;
  readonly submitting: boolean;
  readonly errorMessage?: string | null;
  readonly onNameChange: (value: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function CreateDeckPresetDialog({
  open,
  name,
  submitting,
  errorMessage = null,
  onNameChange,
  onClose,
  onSubmit,
}: CreateDeckPresetDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose: () => {
      if (!submitting) {
        onClose();
      }
    },
  });

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close create preset dialog backdrop"
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="create-preset-title"
        className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="create-preset-title" className="text-lg font-semibold">
            Create Deck Preset
          </h2>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={onSubmit} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="new-preset-name" className="block text-sm font-medium text-foreground">
              Preset name
            </label>
            <input
              id="new-preset-name"
              type="text"
              required
              placeholder="e.g. Exam Intensive"
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          {errorMessage ? (
            <div
              role="alert"
              data-testid="create-preset-error"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
            >
              {errorMessage}
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              Create Preset
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface DeleteDeckPresetDialogProps {
  readonly open: boolean;
  readonly preset: DeckPreset | null;
  readonly defaultPresetName: string;
  readonly assignedDeckCount: number;
  readonly submitting: boolean;
  readonly errorMessage?: string | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

export function DeleteDeckPresetDialog({
  open,
  preset,
  defaultPresetName,
  assignedDeckCount,
  submitting,
  errorMessage = null,
  onClose,
  onConfirm,
}: DeleteDeckPresetDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({
    open: open && preset !== null && !preset.isDefault,
    containerRef: dialogRef,
    onClose: () => {
      if (!submitting) {
        onClose();
      }
    },
  });

  if (!open || !preset || preset.isDefault) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close delete preset dialog backdrop"
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="delete-preset-title"
        className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 id="delete-preset-title" className="text-lg font-semibold">
          Delete Deck Preset
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Delete <span className="font-semibold text-foreground">{preset.name}</span>?
        </p>
        <p
          data-testid="delete-preset-reassignment-notice"
          className="mt-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm text-foreground"
        >
          {assignedDeckCount === 0
            ? "No active Decks are currently assigned to this preset."
            : `${assignedDeckCount} ${assignedDeckCount === 1 ? "Deck" : "Decks"} will be reassigned to the ${defaultPresetName} Deck Preset.`}
        </p>
        {errorMessage ? (
          <div
            role="alert"
            data-testid="delete-preset-error"
            className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
          >
            {errorMessage}
          </div>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={submitting} onClick={onConfirm}>
            Delete Preset
          </Button>
        </div>
      </div>
    </div>
  );
}
