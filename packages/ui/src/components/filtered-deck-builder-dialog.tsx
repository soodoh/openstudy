import {
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  DEFAULT_FILTERED_DECK_LIMIT,
  DEFAULT_FILTERED_DECK_ORDER,
  FILTERED_DECK_SORT_ORDER_LABELS,
  FILTERED_DECK_SORT_ORDERS,
  type FilteredDeck,
  type FilteredDeckCramDelays,
  type FilteredDeckFilter,
  type FilteredDeckSortOrder,
  parseSearchQuery,
  type SearchDiagnostic,
} from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { AlertTriangleIcon, PlusIcon, XIcon } from "./icons";

export interface FilteredDeckBuilderPreviewFilter {
  readonly search: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly rawMatchedCount: number;
  readonly eligibleCount: number;
  readonly selectedCount: number;
}

export interface FilteredDeckBuilderPreview {
  readonly valid: boolean;
  readonly filters: readonly FilteredDeckBuilderPreviewFilter[];
  readonly totalSelectedCount: number;
}

export interface FilteredDeckBuilderSubmitPayload {
  readonly filteredDeckId?: string;
  readonly name: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays: FilteredDeckCramDelays;
  readonly rebuildNow: boolean;
}

export interface FilteredDeckBuilderDialogProps {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly initialFilteredDeck?: FilteredDeck | null;
  readonly initialSearch?: string;
  readonly initialName?: string;
  readonly onPreview?: (
    filters: readonly FilteredDeckFilter[],
    excludeFilteredDeckId?: string | null,
  ) => Promise<FilteredDeckBuilderPreview>;
  readonly onSubmit: (payload: FilteredDeckBuilderSubmitPayload) => Promise<void>;
  readonly onClose: () => void;
}

interface EditableFilterRow {
  search: string;
  limit: string;
  order: FilteredDeckSortOrder;
}

function makeDefaultFilter(search = ""): EditableFilterRow {
  return {
    search,
    limit: String(DEFAULT_FILTERED_DECK_LIMIT),
    order: DEFAULT_FILTERED_DECK_ORDER,
  };
}

export function FilteredDeckBuilderDialog({
  open,
  mode,
  initialFilteredDeck,
  initialSearch = "",
  initialName = "",
  onPreview,
  onSubmit,
  onClose,
}: FilteredDeckBuilderDialogProps) {
  const [name, setName] = useState("");
  const [filter1, setFilter1] = useState<EditableFilterRow>(() => makeDefaultFilter());
  const [hasFilter2, setHasFilter2] = useState(false);
  const [filter2, setFilter2] = useState<EditableFilterRow>(() => makeDefaultFilter());
  const [reschedule, setReschedule] = useState(true);
  const [againMinutes, setAgainMinutes] = useState(
    String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.againMinutes),
  );
  const [hardMinutes, setHardMinutes] = useState(
    String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.hardMinutes),
  );
  const [goodMinutes, setGoodMinutes] = useState(
    String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.goodMinutes),
  );

  const [preview, setPreview] = useState<FilteredDeckBuilderPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setSubmitError(null);
    setPreview(null);
    if (mode === "edit" && initialFilteredDeck) {
      setName(initialFilteredDeck.name);
      const f1 = initialFilteredDeck.filters[0];
      setFilter1(
        f1 ? { search: f1.search, limit: String(f1.limit), order: f1.order } : makeDefaultFilter(),
      );
      const f2 = initialFilteredDeck.filters[1];
      setHasFilter2(Boolean(f2));
      setFilter2(
        f2 ? { search: f2.search, limit: String(f2.limit), order: f2.order } : makeDefaultFilter(),
      );
      setReschedule(initialFilteredDeck.reschedule);
      setAgainMinutes(String(initialFilteredDeck.cramDelays.againMinutes));
      setHardMinutes(String(initialFilteredDeck.cramDelays.hardMinutes));
      setGoodMinutes(String(initialFilteredDeck.cramDelays.goodMinutes));
    } else {
      setName(initialName || (initialSearch.trim() ? "Filtered Study" : ""));
      setFilter1(makeDefaultFilter(initialSearch));
      setHasFilter2(false);
      setFilter2(makeDefaultFilter(""));
      setReschedule(true);
      setAgainMinutes(String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.againMinutes));
      setHardMinutes(String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.hardMinutes));
      setGoodMinutes(String(DEFAULT_FILTERED_DECK_CRAM_DELAYS.goodMinutes));
    }
  }, [open, mode, initialFilteredDeck, initialSearch, initialName]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, onClose]);

  const parsedFilter1 = useMemo(() => parseSearchQuery(filter1.search), [filter1.search]);
  const parsedFilter2 = useMemo(
    () =>
      hasFilter2 ? parseSearchQuery(filter2.search) : { diagnostics: [] as SearchDiagnostic[] },
    [hasFilter2, filter2.search],
  );

  const builtFilters = useMemo<FilteredDeckFilter[] | null>(() => {
    const parseLimit = (raw: string): number => {
      const n = Number(raw.trim());
      return Number.isInteger(n) && n >= 1 && n <= 9999 ? n : DEFAULT_FILTERED_DECK_LIMIT;
    };
    if (parsedFilter1.diagnostics.length > 0 || parsedFilter2.diagnostics.length > 0) {
      return null;
    }
    const list: FilteredDeckFilter[] = [
      { search: filter1.search, limit: parseLimit(filter1.limit), order: filter1.order },
    ];
    if (hasFilter2) {
      list.push({
        search: filter2.search,
        limit: parseLimit(filter2.limit),
        order: filter2.order,
      });
    }
    return list;
  }, [
    filter1,
    filter2,
    hasFilter2,
    parsedFilter1.diagnostics.length,
    parsedFilter2.diagnostics.length,
  ]);

  useEffect(() => {
    if (!open || !onPreview) {
      return;
    }
    if (!builtFilters) {
      setPreview(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    const timer = setTimeout(() => {
      void onPreview(builtFilters, mode === "edit" ? (initialFilteredDeck?.id ?? null) : null)
        .then((res) => {
          if (!cancelled) {
            setPreview(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPreview(null);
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
  }, [open, onPreview, builtFilters, mode, initialFilteredDeck?.id]);

  if (!open) {
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setSubmitError("Enter a name for this Filtered Deck.");
      return;
    }
    if (parsedFilter1.diagnostics.length > 0 || parsedFilter2.diagnostics.length > 0) {
      setSubmitError("Fix search syntax errors before building this Filtered Deck.");
      return;
    }

    const parseStrictLimit = (raw: string, label: string): number | null => {
      const n = Number(raw.trim());
      if (!Number.isInteger(n) || n < 1 || n > 9999) {
        setSubmitError(`${label} limit must be an integer between 1 and 9999.`);
        return null;
      }
      return n;
    };

    const limit1 = parseStrictLimit(filter1.limit, "Filter 1");
    if (limit1 === null) return;
    const filters: FilteredDeckFilter[] = [
      { search: filter1.search.trim(), limit: limit1, order: filter1.order },
    ];
    if (hasFilter2) {
      const limit2 = parseStrictLimit(filter2.limit, "Filter 2");
      if (limit2 === null) return;
      filters.push({ search: filter2.search.trim(), limit: limit2, order: filter2.order });
    }

    const parsedAgain = Number(againMinutes.trim());
    const parsedHard = Number(hardMinutes.trim());
    const parsedGood = Number(goodMinutes.trim());
    if (
      !Number.isFinite(parsedAgain) ||
      parsedAgain <= 0 ||
      parsedAgain > 1440 ||
      !Number.isFinite(parsedHard) ||
      parsedHard <= 0 ||
      parsedHard > 1440 ||
      !Number.isFinite(parsedGood) ||
      parsedGood <= 0 ||
      parsedGood > 1440
    ) {
      setSubmitError("Cram repeat delays must be positive numbers of minutes (<= 1440).");
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit({
        filteredDeckId: mode === "edit" ? initialFilteredDeck?.id : undefined,
        name: trimmedName,
        filters,
        reschedule,
        cramDelays: {
          againMinutes: parsedAgain,
          hardMinutes: parsedHard,
          goodMinutes: parsedGood,
        },
        rebuildNow: true,
      });
      onClose();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Could not save Filtered Deck.");
    } finally {
      setSubmitting(false);
    }
  }

  const renderFilterBlock = (
    idx: 0 | 1,
    row: EditableFilterRow,
    setRow: (updater: (prev: EditableFilterRow) => EditableFilterRow) => void,
    diagnostics: readonly SearchDiagnostic[],
    previewItem: FilteredDeckBuilderPreviewFilter | undefined,
  ) => {
    const hasErr = diagnostics.length > 0;
    return (
      <div className="space-y-3 rounded-xl border border-border bg-background/60 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Filter {idx + 1}
          </span>
          {previewItem?.valid ? (
            <span
              data-testid={`filtered-deck-filter-${idx}-count`}
              className="rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-primary"
            >
              {previewItem.selectedCount} selected ({previewItem.eligibleCount} eligible)
            </span>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`filtered-deck-filter-${idx}-search`}
            className="block text-xs font-medium text-foreground"
          >
            Structured search query
          </label>
          <input
            id={`filtered-deck-filter-${idx}-search`}
            type="text"
            disabled={submitting}
            value={row.search}
            onChange={(e) => setRow((prev) => ({ ...prev, search: e.target.value }))}
            placeholder='e.g. deck:"Biology" is:due -tag:easy (leave blank for all active Cards)'
            data-testid={`filtered-deck-filter-${idx}-search`}
            aria-invalid={hasErr ? "true" : "false"}
            className={cn(
              "min-h-11 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2",
              hasErr
                ? "border-destructive focus-visible:ring-destructive/40"
                : "border-input focus-visible:ring-ring",
            )}
          />
        </div>

        {hasErr ? (
          <div
            role="alert"
            data-testid={`filtered-deck-filter-${idx}-diagnostics`}
            className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {diagnostics.map((diag) => (
              <div
                key={`${diag.code}-${diag.span.start}-${diag.raw}`}
                className="flex items-start gap-1.5"
              >
                <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="font-mono font-semibold">{diag.raw || "(syntax)"}</span>:{" "}
                  {diag.message}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor={`filtered-deck-filter-${idx}-limit`}
              className="block text-xs font-medium text-foreground"
            >
              Card limit
            </label>
            <input
              id={`filtered-deck-filter-${idx}-limit`}
              type="number"
              min={1}
              max={9999}
              step={1}
              disabled={submitting}
              value={row.limit}
              onChange={(e) => setRow((prev) => ({ ...prev, limit: e.target.value }))}
              data-testid={`filtered-deck-filter-${idx}-limit`}
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor={`filtered-deck-filter-${idx}-order`}
              className="block text-xs font-medium text-foreground"
            >
              Sort order
            </label>
            <select
              id={`filtered-deck-filter-${idx}-order`}
              disabled={submitting}
              value={row.order}
              onChange={(e) =>
                setRow((prev) => ({ ...prev, order: e.target.value as FilteredDeckSortOrder }))
              }
              data-testid={`filtered-deck-filter-${idx}-order`}
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {FILTERED_DECK_SORT_ORDERS.map((orderKey) => (
                <option key={orderKey} value={orderKey}>
                  {FILTERED_DECK_SORT_ORDER_LABELS[orderKey]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="filtered-deck-builder-heading"
      data-testid="filtered-deck-builder-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="filtered-deck-builder-heading" className="text-lg font-semibold tracking-tight">
              {mode === "edit" ? "Edit Filtered Deck" : "New Filtered Deck"}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Pull Cards matching 1–2 structured search filters. Suspended, buried, trashed, and
              already-filtered Cards are excluded automatically.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Filtered Deck Builder"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="space-y-1">
            <label htmlFor="filtered-deck-name-input" className="block text-sm font-medium">
              Name
            </label>
            <input
              id="filtered-deck-name-input"
              type="text"
              required
              disabled={submitting}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Biology Exam Review"
              data-testid="filtered-deck-name-input"
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {renderFilterBlock(
            0,
            filter1,
            setFilter1,
            parsedFilter1.diagnostics,
            preview?.filters[0],
          )}

          {hasFilter2 ? (
            <div className="space-y-2">
              {renderFilterBlock(
                1,
                filter2,
                setFilter2,
                parsedFilter2.diagnostics,
                preview?.filters[1],
              )}
              <button
                type="button"
                disabled={submitting}
                data-testid="filtered-deck-toggle-filter-2"
                onClick={() => setHasFilter2(false)}
                className="text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                Remove second filter
              </button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              data-testid="filtered-deck-toggle-filter-2"
              onClick={() => setHasFilter2(true)}
              className="min-h-10"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Add second filter</span>
            </Button>
          )}

          {/* Live matched-card count preview */}
          {onPreview ? (
            <div
              data-testid="filtered-deck-preview-total"
              className="flex items-center justify-between rounded-xl border border-border bg-secondary/40 px-4 py-2.5 text-sm"
            >
              <span className="text-muted-foreground">Live matched Cards preview</span>
              <span className="font-mono font-semibold tabular-nums">
                {previewLoading
                  ? "Checking..."
                  : preview?.valid
                    ? `${preview.totalSelectedCount} ${preview.totalSelectedCount === 1 ? "Card" : "Cards"}`
                    : "Fix query syntax"}
              </span>
            </div>
          ) : null}

          {/* Mode selector: Reschedule vs Cram */}
          <fieldset className="space-y-2 border-0 p-0">
            <legend className="text-sm font-medium">Scheduling Mode</legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label
                data-testid="filtered-deck-mode-reschedule"
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition-colors",
                  reschedule ? "border-primary bg-primary/5" : "border-border bg-background/50",
                )}
              >
                <input
                  type="radio"
                  name="filtered-deck-mode"
                  checked={reschedule}
                  onChange={() => setReschedule(true)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-semibold">Reschedule</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Uses each Card&apos;s Home Deck preset, updates daily limits &amp; Sibling
                    burial, and returns completed Cards home.
                  </span>
                </span>
              </label>

              <label
                data-testid="filtered-deck-mode-cram"
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition-colors",
                  !reschedule
                    ? "border-amber-500 bg-amber-500/10"
                    : "border-border bg-background/50",
                )}
              >
                <input
                  type="radio"
                  name="filtered-deck-mode"
                  checked={!reschedule}
                  onChange={() => setReschedule(false)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-semibold">Cram / Preview</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Temporary drill with repeat delays; Easy exits to Home Deck. Never alters FSRS,
                    lapses, limits, or Siblings.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {!reschedule ? (
            <div
              data-testid="filtered-deck-cram-delays"
              className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5"
            >
              <p className="text-xs font-semibold text-foreground">
                Cram repeat delays (minutes) — Easy exits Card back to Home Deck
              </p>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label htmlFor="cram-delay-again" className="block text-xs text-muted-foreground">
                    Again (min)
                  </label>
                  <input
                    id="cram-delay-again"
                    type="number"
                    min={0.5}
                    max={1440}
                    step="any"
                    value={againMinutes}
                    onChange={(e) => setAgainMinutes(e.target.value)}
                    data-testid="filtered-deck-cram-again"
                    className="min-h-10 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cram-delay-hard" className="block text-xs text-muted-foreground">
                    Hard (min)
                  </label>
                  <input
                    id="cram-delay-hard"
                    type="number"
                    min={0.5}
                    max={1440}
                    step="any"
                    value={hardMinutes}
                    onChange={(e) => setHardMinutes(e.target.value)}
                    data-testid="filtered-deck-cram-hard"
                    className="min-h-10 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cram-delay-good" className="block text-xs text-muted-foreground">
                    Good (min)
                  </label>
                  <input
                    id="cram-delay-good"
                    type="number"
                    min={0.5}
                    max={1440}
                    step="any"
                    value={goodMinutes}
                    onChange={(e) => setGoodMinutes(e.target.value)}
                    data-testid="filtered-deck-cram-good"
                    className="min-h-10 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
                  />
                </div>
              </div>
            </div>
          ) : null}

          {submitError ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {submitError}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
              className="min-h-11"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                submitting ||
                parsedFilter1.diagnostics.length > 0 ||
                parsedFilter2.diagnostics.length > 0
              }
              data-testid="filtered-deck-submit"
              className="min-h-11"
            >
              {submitting ? "Building..." : mode === "edit" ? "Save & Rebuild" : "Create & Build"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
