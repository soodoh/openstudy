import {
  removeSearchFilterChip,
  type SearchDiagnostic,
  type SearchFilterChip,
} from "@openstudy/domain";
import { type RefObject, useMemo } from "react";
import { cn } from "../lib/utils";
import { AlertTriangleIcon, BrowserIcon, XIcon } from "./icons";

export interface BrowserSearchBarProps {
  readonly query: string;
  readonly chips: readonly SearchFilterChip[];
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onSaveAsFilteredDeck?: (query: string) => void;
}

interface HighlightSegment {
  readonly text: string;
  readonly isError: boolean;
  readonly key: string;
}

function buildHighlightedSegments(
  query: string,
  diagnostics: readonly SearchDiagnostic[],
): HighlightSegment[] {
  if (!query || diagnostics.length === 0) {
    return [];
  }
  const sorted = [...diagnostics]
    .filter((d) => d.span.end > d.span.start)
    .sort((a, b) => a.span.start - b.span.start);

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const diag of sorted) {
    const start = Math.max(cursor, Math.min(diag.span.start, query.length));
    const end = Math.max(start, Math.min(diag.span.end, query.length));
    if (start > cursor) {
      segments.push({
        text: query.slice(cursor, start),
        isError: false,
        key: `ok-${cursor}-${start}`,
      });
    }
    if (end > start) {
      segments.push({
        text: query.slice(start, end),
        isError: true,
        key: `err-${start}-${end}`,
      });
    }
    cursor = Math.max(cursor, end);
  }

  if (cursor < query.length) {
    segments.push({
      text: query.slice(cursor),
      isError: false,
      key: `tail-${cursor}-${query.length}`,
    });
  }
  return segments;
}

export function BrowserSearchBar({
  query,
  chips,
  diagnostics,
  inputRef,
  onQueryChange,
  onSaveAsFilteredDeck,
}: BrowserSearchBarProps) {
  const hasErrors = diagnostics.length > 0;
  const highlightedSegments = useMemo(
    () => buildHighlightedSegments(query, diagnostics),
    [query, diagnostics],
  );

  return (
    <div className="space-y-2 border-b border-border bg-card/40 px-3 py-2.5 sm:px-4">
      {/* Raw query input + optional Save search as Filtered Deck */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex flex-1 items-center">
          <BrowserIcon className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground" />
          <input
            ref={inputRef}
            type="search"
            aria-label="Search Collection"
            aria-invalid={hasErrors ? "true" : "false"}
            aria-describedby={hasErrors ? "browser-search-diagnostics" : undefined}
            data-testid="browser-search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search Cards & Notes (e.g. deck:Biology tag:exam is:due -is:suspended mito)"
            className={cn(
              "min-h-11 w-full rounded-lg border bg-background py-2 pl-9 pr-10 font-mono text-sm text-foreground shadow-xs transition-colors placeholder:font-sans placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2",
              hasErrors
                ? "border-destructive focus-visible:ring-destructive/40"
                : "border-input focus-visible:ring-ring",
            )}
          />
          {query.length > 0 ? (
            <button
              type="button"
              aria-label="Clear search query"
              data-testid="browser-search-clear"
              onClick={() => onQueryChange("")}
              className="absolute right-0 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <XIcon className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        {onSaveAsFilteredDeck ? (
          <button
            type="button"
            disabled={hasErrors}
            data-testid="browser-save-filtered-deck"
            onClick={() => onSaveAsFilteredDeck(query)}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-input bg-background px-3 py-2 text-xs font-semibold text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            Save search as Filtered Deck
          </button>
        ) : null}
      </div>

      {/* Inline syntax diagnostics with highlighted spans */}
      {hasErrors ? (
        <div
          id="browser-search-diagnostics"
          role="alert"
          data-testid="browser-search-diagnostics"
          className="space-y-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          {highlightedSegments.length > 0 ? (
            <div
              data-testid="browser-search-error-preview"
              className="overflow-x-auto rounded bg-background/80 px-2 py-1 font-mono text-xs text-foreground"
            >
              {highlightedSegments.map((seg) =>
                seg.isError ? (
                  <mark
                    key={seg.key}
                    className="rounded bg-destructive/20 px-0.5 text-destructive-text underline decoration-destructive decoration-wavy"
                  >
                    {seg.text}
                  </mark>
                ) : (
                  <span key={seg.key}>{seg.text}</span>
                ),
              )}
            </div>
          ) : null}
          <ul className="space-y-1">
            {diagnostics.map((diag) => (
              <li
                key={`${diag.code}-${diag.span.start}-${diag.span.end}-${diag.raw}`}
                className="flex items-start gap-1.5"
              >
                <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="font-mono font-semibold">{diag.raw || "(syntax)"}</span>
                  {": "}
                  {diag.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Bidirectional removable Filter Chips */}
      {chips.length > 0 ? (
        <section
          data-testid="browser-filter-chips"
          className="flex flex-wrap items-center gap-1.5"
          aria-label="Active Filter Chips"
        >
          {chips.map((chip) => (
            <span
              key={chip.id}
              data-testid={`browser-filter-chip-${chip.token}`}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                chip.negated
                  ? "border-destructive/30 bg-destructive/10 text-destructive-text"
                  : "border-primary/25 bg-primary/10 text-primary",
              )}
            >
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove filter ${chip.label}`}
                data-testid={`browser-filter-chip-remove-${chip.token}`}
                onClick={() => onQueryChange(removeSearchFilterChip(query, chip.id))}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10"
              >
                <XIcon className="h-3 w-3" />
              </button>
            </span>
          ))}
          {chips.length > 1 ? (
            <button
              type="button"
              data-testid="browser-filter-chips-clear-all"
              onClick={() => onQueryChange("")}
              className="inline-flex min-h-11 items-center rounded-full px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground sm:min-h-8"
            >
              Clear all
            </button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
