import type { OrphanedCardImpactEntry } from "@openstudy/domain";
import { useEffect, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";
import { AlertTriangleIcon } from "./icons";

export interface BrowserFindReplacePreviewSampleItem {
  readonly noteId: string;
  readonly sortField: string;
  readonly fieldName: string;
  readonly before: string;
  readonly after: string;
  readonly matchCount: number;
}

export type BrowserFindReplacePreviewResult =
  | {
      readonly ok: true;
      readonly totalSelectedNotes: number;
      readonly affectedNoteCount: number;
      readonly totalMatchCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
      readonly availableFields: readonly string[];
      readonly samples: readonly BrowserFindReplacePreviewSampleItem[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly availableFields: readonly string[];
    };

export interface BrowserFindReplaceSubmitPayload {
  readonly find: string;
  readonly replace: string;
  readonly fieldName: string | null;
  readonly useRegex: boolean;
  readonly caseSensitive: boolean;
  readonly confirmOrphanCards: boolean;
}

export interface BrowserFindReplaceDialogProps {
  readonly open: boolean;
  readonly noteIds: readonly string[];
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onPreview: (input: {
    readonly noteIds: readonly string[];
    readonly find: string;
    readonly replace: string;
    readonly fieldName: string | null;
    readonly useRegex: boolean;
    readonly caseSensitive: boolean;
  }) => Promise<BrowserFindReplacePreviewResult>;
  readonly onClose: () => void;
  readonly onConfirm: (payload: BrowserFindReplaceSubmitPayload) => Promise<void> | void;
}

export function BrowserFindReplaceDialog({
  open,
  noteIds,
  busy = false,
  error = null,
  onPreview,
  onClose,
  onConfirm,
}: BrowserFindReplaceDialogProps) {
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [fieldName, setFieldName] = useState<string>("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [availableFields, setAvailableFields] = useState<readonly string[]>([]);
  const [preview, setPreview] = useState<BrowserFindReplacePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmOrphansChecked, setConfirmOrphansChecked] = useState(false);
  const prevOrphanSignatureRef = useRef<string>("");

  useEffect(() => {
    if (open) {
      setFind("");
      setReplace("");
      setFieldName("");
      setUseRegex(false);
      setCaseSensitive(false);
      setPreview(null);
      setPreviewError(null);
      setConfirmOrphansChecked(false);
      prevOrphanSignatureRef.current = "";
    }
  }, [open]);

  // Fetch available field names on open & live preview whenever inputs change
  useEffect(() => {
    if (!open || noteIds.length === 0) {
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);

    const timer = setTimeout(() => {
      void onPreview({
        noteIds,
        find,
        replace,
        fieldName: fieldName === "" ? null : fieldName,
        useRegex,
        caseSensitive,
      })
        .then((res) => {
          if (!cancelled) {
            setAvailableFields(res.availableFields);
            const nextPreview = find.length > 0 ? res : null;
            const nextOrphanSignature =
              nextPreview?.ok === true
                ? [...nextPreview.orphanedCards]
                    .map((card) => card.cardId)
                    .sort()
                    .join(",")
                : "";
            if (nextOrphanSignature !== prevOrphanSignatureRef.current) {
              prevOrphanSignatureRef.current = nextOrphanSignature;
              setConfirmOrphansChecked(false);
            }
            setPreview(nextPreview);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setPreviewError(err instanceof Error ? err.message : "Could not load match preview.");
          }
        })
        .finally(() => {
          if (!cancelled) {
            setPreviewLoading(false);
          }
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, noteIds, find, replace, fieldName, useRegex, caseSensitive, onPreview]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose: () => {
      if (!busy) {
        onClose();
      }
    },
  });

  if (!open) {
    return null;
  }

  const hasOrphans = preview?.ok === true && preview.orphanedCardCount > 0;
  const canSubmit =
    !busy &&
    !previewLoading &&
    find.length > 0 &&
    preview?.ok === true &&
    preview.totalMatchCount > 0 &&
    (!hasOrphans || confirmOrphansChecked);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        disabled={busy}
        onClick={onClose}
        className="fixed inset-0 bg-black/50 backdrop-blur-xs"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="find-replace-dialog-title"
        data-testid="find-replace-dialog"
        className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-xl"
      >
        <div className="border-b border-border px-6 py-4">
          <h2 id="find-replace-dialog-title" className="text-lg font-semibold tracking-tight">
            Find &amp; Replace
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Search and replace text across {noteIds.length} selected{" "}
            {noteIds.length === 1 ? "Note" : "Notes"}. Preview matches below before applying.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="find-replace-find-input" className="block text-xs font-medium">
                Find
              </label>
              <input
                id="find-replace-find-input"
                type="text"
                value={find}
                disabled={busy}
                placeholder={useRegex ? "e.g. \\b(ATP|GTP)\\b" : "Text to find"}
                data-testid="find-replace-find-input"
                onChange={(event) => {
                  setConfirmOrphansChecked(false);
                  prevOrphanSignatureRef.current = "";
                  setFind(event.target.value);
                }}
                className="min-h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="find-replace-replace-input" className="block text-xs font-medium">
                Replace with
              </label>
              <input
                id="find-replace-replace-input"
                type="text"
                value={replace}
                disabled={busy}
                placeholder={useRegex ? "e.g. <b>$1</b>" : "Replacement text"}
                data-testid="find-replace-replace-input"
                onChange={(event) => {
                  setConfirmOrphansChecked(false);
                  prevOrphanSignatureRef.current = "";
                  setReplace(event.target.value);
                }}
                className="min-h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <label htmlFor="find-replace-field-select" className="text-xs font-medium">
                Field scope
              </label>
              <select
                id="find-replace-field-select"
                value={fieldName}
                disabled={busy}
                data-testid="find-replace-field-select"
                onChange={(event) => {
                  setConfirmOrphansChecked(false);
                  prevOrphanSignatureRef.current = "";
                  setFieldName(event.target.value);
                }}
                className="min-h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="">All Fields</option>
                {availableFields.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={useRegex}
                disabled={busy}
                data-testid="find-replace-regex-toggle"
                onChange={(event) => {
                  setConfirmOrphansChecked(false);
                  prevOrphanSignatureRef.current = "";
                  setUseRegex(event.target.checked);
                }}
                className="h-4 w-4 rounded border-input"
              />
              <span>Regular expression</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={caseSensitive}
                disabled={busy}
                data-testid="find-replace-case-toggle"
                onChange={(event) => {
                  setConfirmOrphansChecked(false);
                  prevOrphanSignatureRef.current = "";
                  setCaseSensitive(event.target.checked);
                }}
                className="h-4 w-4 rounded border-input"
              />
              <span>Case sensitive</span>
            </label>
          </div>

          {/* Live Match Preview */}
          <div
            data-testid="find-replace-preview"
            className="space-y-3 rounded-xl border border-border bg-background p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Live Match Preview
              </h3>
              {previewLoading ? (
                <span className="text-xs text-muted-foreground">Scanning…</span>
              ) : preview?.ok ? (
                <span
                  data-testid="find-replace-match-summary"
                  className="text-xs font-semibold text-foreground"
                >
                  {preview.totalMatchCount} {preview.totalMatchCount === 1 ? "match" : "matches"}{" "}
                  across {preview.affectedNoteCount} of {preview.totalSelectedNotes}{" "}
                  {preview.totalSelectedNotes === 1 ? "Note" : "Notes"}
                </span>
              ) : null}
            </div>

            {find.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Enter a search term above to preview matches across the selected Notes.
              </p>
            ) : previewError ? (
              <p role="alert" className="text-xs font-medium text-destructive-text">
                {previewError}
              </p>
            ) : preview && !preview.ok ? (
              <p
                role="alert"
                data-testid="find-replace-regex-error"
                className="text-xs font-medium text-destructive-text"
              >
                {preview.error}
              </p>
            ) : preview?.ok && preview.samples.length === 0 ? (
              <p className="text-xs text-muted-foreground">No matches found in selected Notes.</p>
            ) : preview?.ok ? (
              <div className="max-h-52 space-y-2 overflow-y-auto">
                {preview.samples.map((sample) => (
                  <div
                    key={`${sample.noteId}-${sample.fieldName}`}
                    data-testid="find-replace-preview-row"
                    className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="truncate font-medium text-foreground">
                        {sample.sortField} · <span className="font-mono">{sample.fieldName}</span>
                      </span>
                      <span>
                        {sample.matchCount} {sample.matchCount === 1 ? "match" : "matches"}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1 font-mono text-[11px]">
                      <div className="truncate rounded bg-destructive/10 px-2 py-0.5 text-destructive-text">
                        - {sample.before}
                      </div>
                      <div className="truncate rounded bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                        + {sample.after}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {hasOrphans && preview?.ok ? (
              <div
                role="alert"
                data-testid="find-replace-orphan-warning"
                className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    This replacement will move{" "}
                    <strong>
                      {preview.orphanedCardCount} Orphaned{" "}
                      {preview.orphanedCardCount === 1 ? "Card" : "Cards"}
                    </strong>{" "}
                    to Trash.
                  </p>
                </div>
                <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={confirmOrphansChecked}
                    disabled={busy}
                    data-testid="find-replace-confirm-orphans"
                    onChange={(event) => setConfirmOrphansChecked(event.target.checked)}
                    className="h-4 w-4 rounded border-input"
                  />
                  <span>I confirm moving Orphaned Cards to Trash</span>
                </label>
              </div>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-6 py-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!canSubmit}
            data-testid="find-replace-submit"
            onClick={() =>
              void onConfirm({
                find,
                replace,
                fieldName: fieldName === "" ? null : fieldName,
                useRegex,
                caseSensitive,
                confirmOrphanCards: hasOrphans ? confirmOrphansChecked : false,
              })
            }
          >
            {busy ? "Replacing…" : "Apply Replace"}
          </Button>
        </div>
      </div>
    </div>
  );
}
