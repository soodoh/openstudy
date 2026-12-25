import type { NoteFieldDefinition, NoteTypeKind, OrphanedCardImpactEntry } from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";
import { AlertTriangleIcon } from "./icons";

export interface BrowserNoteTypeOption {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly {
    readonly id: string;
    readonly name: string;
    readonly ordinal: number;
  }[];
}

export type BrowserChangeNoteTypePreviewResult =
  | {
      readonly compatible: true;
      readonly sourceNoteType: BrowserNoteTypeOption;
      readonly targetNoteType: BrowserNoteTypeOption;
      readonly totalSelectedNotes: number;
      readonly preservedCardCount: number;
      readonly newCardCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
    }
  | {
      readonly compatible: false;
      readonly reason: string;
      readonly sourceNoteTypes: readonly { readonly id: string; readonly name: string }[];
    };

export interface BrowserChangeNoteTypeSubmitPayload {
  readonly targetNoteTypeId: string;
  readonly fieldMapping: Readonly<Record<string, string | null>>;
  readonly templateMapping: Readonly<Record<string, string | null>>;
  readonly confirmOrphanCards: boolean;
}

export interface BrowserChangeNoteTypeDialogProps {
  readonly open: boolean;
  readonly noteIds: readonly string[];
  readonly sourceNoteTypeIds: readonly string[];
  readonly noteTypes: readonly BrowserNoteTypeOption[];
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onPreview: (input: {
    readonly noteIds: readonly string[];
    readonly targetNoteTypeId: string;
    readonly fieldMapping: Readonly<Record<string, string | null>>;
    readonly templateMapping: Readonly<Record<string, string | null>>;
  }) => Promise<BrowserChangeNoteTypePreviewResult>;
  readonly onClose: () => void;
  readonly onConfirm: (payload: BrowserChangeNoteTypeSubmitPayload) => Promise<void> | void;
}

function buildInitialFieldMapping(
  source: BrowserNoteTypeOption,
  target: BrowserNoteTypeOption,
): Record<string, string | null> {
  const sourceByLower = new Map(source.fields.map((f) => [f.name.toLowerCase(), f.name]));
  const sortedSource = [...source.fields].sort((a, b) => a.ordinal - b.ordinal);
  const sortedTarget = [...target.fields].sort((a, b) => a.ordinal - b.ordinal);

  const mapping: Record<string, string | null> = {};
  for (let i = 0; i < sortedTarget.length; i += 1) {
    const tf = sortedTarget[i];
    if (!tf) continue;
    const exactMatch = sourceByLower.get(tf.name.toLowerCase());
    if (exactMatch !== undefined) {
      mapping[tf.name] = exactMatch;
    } else if (sortedSource[i] && sortedSource[i]?.kind === tf.kind) {
      mapping[tf.name] = sortedSource[i]?.name ?? null;
    } else {
      mapping[tf.name] = null;
    }
  }
  return mapping;
}

function buildInitialTemplateMapping(
  source: BrowserNoteTypeOption,
  target: BrowserNoteTypeOption,
): Record<string, string | null> {
  const sortedSource = [...source.cardTemplates].sort((a, b) => a.ordinal - b.ordinal);
  const sortedTarget = [...target.cardTemplates].sort((a, b) => a.ordinal - b.ordinal);
  const usedTargets = new Set<string>();
  const mapping: Record<string, string | null> = {};

  for (let i = 0; i < sortedSource.length; i += 1) {
    const st = sortedSource[i];
    if (!st) continue;
    const nameMatch = sortedTarget.find(
      (tt) => tt.name.toLowerCase() === st.name.toLowerCase() && !usedTargets.has(tt.id),
    );
    const candidate = sortedTarget[i];
    const ordinalMatch = candidate && !usedTargets.has(candidate.id) ? candidate : undefined;
    const chosen = nameMatch ?? ordinalMatch ?? null;
    mapping[st.id] = chosen ? chosen.id : null;
    if (chosen) {
      usedTargets.add(chosen.id);
    }
  }

  return mapping;
}

export function BrowserChangeNoteTypeDialog({
  open,
  noteIds,
  sourceNoteTypeIds,
  noteTypes,
  busy = false,
  error = null,
  onPreview,
  onClose,
  onConfirm,
}: BrowserChangeNoteTypeDialogProps) {
  const uniqueSourceIds = useMemo(() => [...new Set(sourceNoteTypeIds)], [sourceNoteTypeIds]);
  const hasMixedSources = uniqueSourceIds.length > 1;
  const sourceNoteType = useMemo(
    () =>
      !hasMixedSources && uniqueSourceIds[0]
        ? (noteTypes.find((nt) => nt.id === uniqueSourceIds[0]) ?? null)
        : null,
    [hasMixedSources, uniqueSourceIds, noteTypes],
  );

  const targetChoices = useMemo(
    () => (sourceNoteType ? noteTypes.filter((nt) => nt.id !== sourceNoteType.id) : noteTypes),
    [noteTypes, sourceNoteType],
  );

  const [targetNoteTypeId, setTargetNoteTypeId] = useState<string>("");
  const [fieldMapping, setFieldMapping] = useState<Record<string, string | null>>({});
  const [templateMapping, setTemplateMapping] = useState<Record<string, string | null>>({});
  const [preview, setPreview] = useState<BrowserChangeNoteTypePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmOrphansChecked, setConfirmOrphansChecked] = useState(false);
  const prevOrphanSignatureRef = useRef<string>("");

  const targetNoteType = useMemo(
    () => noteTypes.find((nt) => nt.id === targetNoteTypeId) ?? null,
    [noteTypes, targetNoteTypeId],
  );

  const sourceNoteTypeId = sourceNoteType?.id ?? null;
  const latestSourceRef = useRef<BrowserNoteTypeOption | null>(sourceNoteType);
  latestSourceRef.current = sourceNoteType;
  const latestTargetChoicesRef = useRef<readonly BrowserNoteTypeOption[]>(targetChoices);
  latestTargetChoicesRef.current = targetChoices;

  // Reset mappings only when the modal opens or the source Note Type ID changes,
  // preserving target Note Type and field/template mappings across parent overview refreshes.
  useEffect(() => {
    const currentSource = latestSourceRef.current;
    if (!open || !sourceNoteTypeId || !currentSource) {
      return;
    }
    const defaultTarget = latestTargetChoicesRef.current[0] ?? null;
    if (defaultTarget) {
      setTargetNoteTypeId(defaultTarget.id);
      setFieldMapping(buildInitialFieldMapping(currentSource, defaultTarget));
      setTemplateMapping(buildInitialTemplateMapping(currentSource, defaultTarget));
    } else {
      setTargetNoteTypeId("");
      setFieldMapping({});
      setTemplateMapping({});
    }
    setConfirmOrphansChecked(false);
    prevOrphanSignatureRef.current = "";
    setPreview(null);
    setPreviewError(null);
  }, [open, sourceNoteTypeId]);

  // Trigger live ADR-0005 preview whenever mapping changes
  useEffect(() => {
    if (!open || hasMixedSources || !sourceNoteType || !targetNoteType || noteIds.length === 0) {
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);

    void onPreview({
      noteIds,
      targetNoteTypeId: targetNoteType.id,
      fieldMapping,
      templateMapping,
    })
      .then((res) => {
        if (!cancelled) {
          const nextOrphanSignature = res.compatible
            ? [...res.orphanedCards]
                .map((card) => card.cardId)
                .sort()
                .join(",")
            : "";
          if (nextOrphanSignature !== prevOrphanSignatureRef.current) {
            prevOrphanSignatureRef.current = nextOrphanSignature;
            setConfirmOrphansChecked(false);
          }
          setPreview(res);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : "Could not load preview.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    hasMixedSources,
    sourceNoteType,
    targetNoteType,
    noteIds,
    fieldMapping,
    templateMapping,
    onPreview,
  ]);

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

  const handleSelectTarget = (nextId: string) => {
    setTargetNoteTypeId(nextId);
    setConfirmOrphansChecked(false);
    prevOrphanSignatureRef.current = "";
    const nextTarget = noteTypes.find((nt) => nt.id === nextId);
    if (sourceNoteType && nextTarget) {
      setFieldMapping(buildInitialFieldMapping(sourceNoteType, nextTarget));
      setTemplateMapping(buildInitialTemplateMapping(sourceNoteType, nextTarget));
    }
  };

  const handleTemplateMappingChange = (sourceTplId: string, nextTargetTplId: string | null) => {
    setConfirmOrphansChecked(false);
    prevOrphanSignatureRef.current = "";
    setTemplateMapping((prev) => {
      const next: Record<string, string | null> = { ...prev };
      // Enforce 1-to-1 target template mapping
      if (nextTargetTplId !== null) {
        for (const [key, val] of Object.entries(next)) {
          if (key !== sourceTplId && val === nextTargetTplId) {
            next[key] = null;
          }
        }
      }
      next[sourceTplId] = nextTargetTplId;
      return next;
    });
  };

  const hasOrphans = preview?.compatible === true && preview.orphanedCardCount > 0;
  const canSubmit =
    !busy &&
    !previewLoading &&
    !hasMixedSources &&
    targetNoteType !== null &&
    preview?.compatible === true &&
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
        aria-labelledby="change-note-type-dialog-title"
        data-testid="change-note-type-dialog"
        className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-xl"
      >
        <div className="border-b border-border px-6 py-4">
          <h2 id="change-note-type-dialog-title" className="text-lg font-semibold tracking-tight">
            Change Note Type
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Convert {noteIds.length} selected {noteIds.length === 1 ? "Note" : "Notes"} to another
            Note Type by mapping fields and Card Templates.
          </p>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-4">
          {hasMixedSources ? (
            <div
              role="alert"
              data-testid="change-note-type-mixed-error"
              className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive-text"
            >
              All selected Notes must share the same source Note Type before changing Note Type.
              Select Notes from a single Note Type and try again.
            </div>
          ) : !sourceNoteType || targetChoices.length === 0 ? (
            <div className="rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
              No other Note Types are available to convert to.
            </div>
          ) : (
            <>
              {/* Source -> Target selector */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Current Note Type
                  </span>
                  <span className="mt-0.5 block text-sm font-medium">{sourceNoteType.name}</span>
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="change-note-type-target-select"
                    className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    Target Note Type
                  </label>
                  <select
                    id="change-note-type-target-select"
                    value={targetNoteTypeId}
                    disabled={busy}
                    data-testid="change-note-type-target-select"
                    onChange={(event) => handleSelectTarget(event.target.value)}
                    className="flex min-h-10 w-full rounded-lg border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {targetChoices.map((nt) => (
                      <option key={nt.id} value={nt.id}>
                        {nt.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {targetNoteType ? (
                <>
                  {/* Field mapping */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Field Mapping
                    </h3>
                    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                      {[...targetNoteType.fields]
                        .sort((a, b) => a.ordinal - b.ordinal)
                        .map((targetField) => (
                          <div
                            key={targetField.id}
                            className="grid items-center gap-2 sm:grid-cols-[1fr_auto_1fr]"
                          >
                            <span className="truncate text-sm font-medium">{targetField.name}</span>
                            <span className="hidden text-xs text-muted-foreground sm:inline">
                              ←
                            </span>
                            <select
                              aria-label={`Source field for ${targetField.name}`}
                              data-testid={`change-note-type-field-map-${targetField.name}`}
                              value={fieldMapping[targetField.name] ?? ""}
                              disabled={busy}
                              onChange={(event) => {
                                const val = event.target.value;
                                setConfirmOrphansChecked(false);
                                prevOrphanSignatureRef.current = "";
                                setFieldMapping((prev) => ({
                                  ...prev,
                                  [targetField.name]: val === "" ? null : val,
                                }));
                              }}
                              className="min-h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                            >
                              <option value="">(Leave empty)</option>
                              {[...sourceNoteType.fields]
                                .sort((a, b) => a.ordinal - b.ordinal)
                                .map((sf) => (
                                  <option key={sf.id} value={sf.name}>
                                    {sf.name}
                                  </option>
                                ))}
                            </select>
                          </div>
                        ))}
                    </div>
                  </div>

                  {/* Card Template mapping */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Card Template Mapping (preserves Scheduling State)
                    </h3>
                    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                      {[...sourceNoteType.cardTemplates]
                        .sort((a, b) => a.ordinal - b.ordinal)
                        .map((sourceTpl) => (
                          <div
                            key={sourceTpl.id}
                            className="grid items-center gap-2 sm:grid-cols-[1fr_auto_1fr]"
                          >
                            <span className="truncate text-sm font-medium">{sourceTpl.name}</span>
                            <span className="hidden text-xs text-muted-foreground sm:inline">
                              →
                            </span>
                            <select
                              aria-label={`Target Card Template for ${sourceTpl.name}`}
                              data-testid={`change-note-type-template-map-${sourceTpl.id}`}
                              value={templateMapping[sourceTpl.id] ?? ""}
                              disabled={busy}
                              onChange={(event) => {
                                const val = event.target.value;
                                handleTemplateMappingChange(sourceTpl.id, val === "" ? null : val);
                              }}
                              className="min-h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                            >
                              <option value="">(None — move Cards to Trash)</option>
                              {[...targetNoteType.cardTemplates]
                                .sort((a, b) => a.ordinal - b.ordinal)
                                .map((tt) => (
                                  <option key={tt.id} value={tt.id}>
                                    {tt.name}
                                  </option>
                                ))}
                            </select>
                          </div>
                        ))}
                    </div>
                  </div>

                  {/* Live ADR-0005 Impact Preview */}
                  <div
                    data-testid="change-note-type-preview"
                    className="space-y-3 rounded-xl border border-border bg-background p-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Impact Preview
                      </h3>
                      {previewLoading ? (
                        <span className="text-xs text-muted-foreground">Calculating…</span>
                      ) : null}
                    </div>

                    {previewError ? (
                      <p role="alert" className="text-xs text-destructive-text">
                        {previewError}
                      </p>
                    ) : preview && !preview.compatible ? (
                      <p role="alert" className="text-xs text-destructive-text">
                        {preview.reason}
                      </p>
                    ) : preview?.compatible ? (
                      <>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-lg border border-border bg-muted/30 p-2">
                            <div className="font-mono text-base font-semibold text-foreground">
                              {preview.preservedCardCount}
                            </div>
                            <div className="text-[11px] text-muted-foreground">Preserved Cards</div>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/30 p-2">
                            <div className="font-mono text-base font-semibold text-primary">
                              {preview.newCardCount}
                            </div>
                            <div className="text-[11px] text-muted-foreground">New Cards</div>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/30 p-2">
                            <div
                              data-testid="change-note-type-orphan-count"
                              className="font-mono text-base font-semibold text-destructive-text"
                            >
                              {preview.orphanedCardCount}
                            </div>
                            <div className="text-[11px] text-muted-foreground">Orphaned Cards</div>
                          </div>
                        </div>

                        {preview.orphanedCardCount > 0 ? (
                          <div
                            role="alert"
                            data-testid="change-note-type-orphan-warning"
                            className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
                          >
                            <div className="flex items-start gap-2">
                              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                              <div>
                                <p className="font-semibold">
                                  {preview.orphanedCardCount} Orphaned{" "}
                                  {preview.orphanedCardCount === 1 ? "Card" : "Cards"} will move to
                                  Trash
                                </p>
                                <p className="mt-0.5">
                                  Unmapped or ungenerated Cards will be moved to Trash with their
                                  Scheduling State preserved until retention purge.
                                </p>
                              </div>
                            </div>
                            <ul className="max-h-24 list-disc space-y-0.5 overflow-y-auto pl-5">
                              {preview.orphanedCards.slice(0, 10).map((item) => (
                                <li key={item.cardId}>
                                  {item.templateName} (Card{" "}
                                  <code className="font-mono">{item.cardId.slice(0, 8)}</code>)
                                </li>
                              ))}
                              {preview.orphanedCards.length > 10 ? (
                                <li>and {preview.orphanedCards.length - 10} more…</li>
                              ) : null}
                            </ul>
                            <label className="flex cursor-pointer items-center gap-2 pt-1 font-medium text-foreground">
                              <input
                                type="checkbox"
                                checked={confirmOrphansChecked}
                                disabled={busy}
                                data-testid="change-note-type-confirm-orphans"
                                onChange={(event) => setConfirmOrphansChecked(event.target.checked)}
                                className="h-4 w-4 rounded border-input"
                              />
                              <span>
                                I confirm moving {preview.orphanedCardCount} Orphaned{" "}
                                {preview.orphanedCardCount === 1 ? "Card" : "Cards"} to Trash
                              </span>
                            </label>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </>
              ) : null}
            </>
          )}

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
            variant={hasOrphans ? "destructive" : "default"}
            disabled={!canSubmit}
            data-testid="change-note-type-submit"
            onClick={() => {
              if (!targetNoteType) return;
              void onConfirm({
                targetNoteTypeId: targetNoteType.id,
                fieldMapping,
                templateMapping,
                confirmOrphanCards: hasOrphans ? confirmOrphansChecked : false,
              });
            }}
          >
            {busy ? "Converting…" : "Change Note Type"}
          </Button>
        </div>
      </div>
    </div>
  );
}
