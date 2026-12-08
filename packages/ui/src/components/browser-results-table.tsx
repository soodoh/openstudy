import {
  type BrowserCardColumnKey,
  type BrowserInspectorPosition,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserSortDirection,
  type CardQueueState,
  DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS,
  DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS,
} from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { useVirtualList } from "../lib/virtual-list";
import {
  BROWSER_CARD_COLUMNS,
  BROWSER_NOTE_COLUMNS,
  type BrowserCardRowItem,
  type BrowserColumnMetadata,
  type BrowserNoteRowItem,
} from "./browser-types";
import { ChevronDownIcon, ChevronUpDownIcon, SidebarToggleIcon, TrashIcon } from "./icons";
import { useShortcutBindings } from "./shortcut-provider";

export interface BrowserResultsTableProps {
  readonly mode: BrowserMode;
  readonly cards: readonly BrowserCardRowItem[];
  readonly notes: readonly BrowserNoteRowItem[];
  readonly valid: boolean;
  readonly loading?: boolean;
  readonly totalMatched: number;
  readonly totalActiveCards: number;
  readonly totalActiveNotes: number;
  readonly visibleCardColumns: readonly BrowserCardColumnKey[];
  readonly visibleNoteColumns: readonly BrowserNoteColumnKey[];
  readonly sortBy: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection: BrowserSortDirection;
  readonly selectedRowIds: ReadonlySet<string>;
  readonly activeItemId: string | null;
  readonly focusedRowId?: string | null;
  readonly mobileSelectMode?: boolean;
  readonly onToggleMobileSelectMode?: () => void;
  readonly sidebarCollapsed: boolean;
  readonly inspectorVisible: boolean;
  readonly inspectorPosition: BrowserInspectorPosition;
  readonly trashHref?: string;
  readonly onNavigateTrash?: () => void;
  readonly onToggleSidebar: () => void;
  readonly onOpenMobileSidebar: () => void;
  readonly onModeChange: (mode: BrowserMode) => void;
  readonly onSortChange: (
    column: BrowserCardColumnKey | BrowserNoteColumnKey,
    direction: BrowserSortDirection,
  ) => void;
  readonly onToggleCardColumn: (column: BrowserCardColumnKey) => void;
  readonly onToggleNoteColumn: (column: BrowserNoteColumnKey) => void;
  readonly onResetColumns: () => void;
  readonly onToggleRowSelection: (rowId: string) => void;
  readonly onToggleSelectAll: () => void;
  readonly onActivateCard: (card: BrowserCardRowItem) => void;
  readonly onActivateNote: (note: BrowserNoteRowItem) => void;
  readonly onInspectorLayoutChange: (next: {
    readonly visible: boolean;
    readonly position: BrowserInspectorPosition;
  }) => void;
}

const ROW_HEIGHT_PX = 44;

const CARD_STATE_LABELS: Readonly<Record<CardQueueState, string>> = {
  new: "New",
  learning: "Learning",
  review: "Review",
  relearning: "Relearning",
};

function formatDateShort(ms: number): string {
  if (!Number.isFinite(ms)) {
    return "—";
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function formatDueCell(card: BrowserCardRowItem): string {
  if (card.suspended) {
    return "Suspended";
  }
  if (card.isCurrentlyBuried) {
    return `Buried (${card.buriedUntilDay})`;
  }
  if (card.state === "new") {
    return `New #${card.newPosition}`;
  }
  if (card.dueDay) {
    return card.dueDay;
  }
  if (card.dueAt !== null && Number.isFinite(card.dueAt)) {
    return `${new Date(card.dueAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
  return "—";
}

function formatIntervalStabilityCell(card: BrowserCardRowItem): string {
  const ivl =
    card.scheduledDays !== null
      ? card.scheduledDays < 1
        ? "<1d"
        : `${Math.round(card.scheduledDays)}d`
      : "—";
  const stab = card.stability !== null ? `${card.stability.toFixed(1)}d` : "—";
  if (ivl === "—" && stab === "—") {
    return "—";
  }
  return `${ivl} / ${stab}`;
}

function renderCardCell(card: BrowserCardRowItem, key: BrowserCardColumnKey) {
  switch (key) {
    case "sortField":
      return (
        <span className="block max-w-[260px] truncate font-medium text-foreground">
          {card.sortField}
        </span>
      );
    case "templateName":
      return <span className="truncate text-muted-foreground">{card.templateName}</span>;
    case "homeDeck":
      return <span className="block max-w-[200px] truncate">{card.homeDeckPath}</span>;
    case "due":
      return (
        <span
          className={cn(
            "font-mono text-xs",
            card.isDue && "font-semibold text-primary",
            card.suspended && "text-destructive-text",
          )}
        >
          {formatDueCell(card)}
        </span>
      );
    case "state":
      return (
        <span className="inline-flex items-center gap-1">
          <span
            className={cn(
              "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
              card.suspended
                ? "bg-destructive/15 text-destructive-text"
                : card.isCurrentlyBuried
                  ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                  : card.state === "new"
                    ? "bg-blue-500/15 text-blue-800 dark:text-blue-300"
                    : card.state === "review"
                      ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
                      : "bg-orange-500/15 text-orange-800 dark:text-orange-300",
            )}
          >
            {card.suspended
              ? "Suspended"
              : card.isCurrentlyBuried
                ? "Buried"
                : CARD_STATE_LABELS[card.state]}
          </span>
          {card.isFiltered ? (
            <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
              Filtered
            </span>
          ) : null}
        </span>
      );
    case "intervalStability":
      return <span className="font-mono text-xs">{formatIntervalStabilityCell(card)}</span>;
    case "lapses":
      return <span className="font-mono text-xs">{card.lapses}</span>;
    case "tags":
      return card.tags.length > 0 ? (
        <div className="flex max-w-[200px] items-center gap-1 overflow-hidden">
          {card.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground"
            >
              {tag}
            </span>
          ))}
          {card.tags.length > 2 ? (
            <span className="text-[11px] text-muted-foreground">+{card.tags.length - 2}</span>
          ) : null}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">—</span>
      );
    case "difficulty":
      return (
        <span className="font-mono text-xs">
          {card.difficulty !== null ? card.difficulty.toFixed(2) : "—"}
        </span>
      );
    case "retrievability":
      return (
        <span className="font-mono text-xs">
          {card.retrievability !== null ? `${Math.round(card.retrievability * 100)}%` : "—"}
        </span>
      );
    case "reps":
      return <span className="font-mono text-xs">{card.reps}</span>;
    case "noteType":
      return <span className="truncate text-xs text-muted-foreground">{card.noteTypeName}</span>;
    case "createdAt":
      return (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDateShort(card.createdAt)}
        </span>
      );
    case "updatedAt":
      return (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDateShort(card.updatedAt)}
        </span>
      );
    default: {
      const exhaustive: never = key;
      return exhaustive;
    }
  }
}

function renderNoteCell(note: BrowserNoteRowItem, key: BrowserNoteColumnKey) {
  switch (key) {
    case "sortField":
      return (
        <span className="block max-w-[280px] truncate font-medium text-foreground">
          {note.sortField}
        </span>
      );
    case "noteType":
      return <span className="truncate text-muted-foreground">{note.noteTypeName}</span>;
    case "cardCount":
      return <span className="font-mono text-xs">{note.cardCount}</span>;
    case "tags":
      return note.tags.length > 0 ? (
        <div className="flex max-w-[220px] items-center gap-1 overflow-hidden">
          {note.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground"
            >
              {tag}
            </span>
          ))}
          {note.tags.length > 2 ? (
            <span className="text-[11px] text-muted-foreground">+{note.tags.length - 2}</span>
          ) : null}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">—</span>
      );
    case "updatedAt":
      return (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDateShort(note.updatedAt)}
        </span>
      );
    case "homeDecks":
      return (
        <span className="block max-w-[220px] truncate text-xs">
          {note.homeDecks.length > 0 ? note.homeDecks.join(", ") : "—"}
        </span>
      );
    case "createdAt":
      return (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDateShort(note.createdAt)}
        </span>
      );
    default: {
      const exhaustive: never = key;
      return exhaustive;
    }
  }
}

export function BrowserResultsTable({
  mode,
  cards,
  notes,
  valid,
  loading = false,
  totalMatched,
  totalActiveCards,
  totalActiveNotes,
  visibleCardColumns,
  visibleNoteColumns,
  sortBy,
  sortDirection,
  selectedRowIds,
  activeItemId,
  focusedRowId = null,
  mobileSelectMode = false,
  onToggleMobileSelectMode,
  sidebarCollapsed,
  inspectorVisible,
  inspectorPosition,
  trashHref = "/app/trash",
  onNavigateTrash,
  onToggleSidebar,
  onOpenMobileSidebar,
  onModeChange,
  onSortChange,
  onToggleCardColumn,
  onToggleNoteColumn,
  onResetColumns,
  onToggleRowSelection,
  onToggleSelectAll,
  onActivateCard,
  onActivateNote,
  onInspectorLayoutChange,
}: BrowserResultsTableProps) {
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  const columnsMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!columnsMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (columnsMenuRef.current && !columnsMenuRef.current.contains(event.target as Node)) {
        setColumnsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [columnsMenuOpen]);

  useShortcutBindings(
    useMemo(
      () => [
        {
          id: "global.escape" as const,
          handler: () => {
            if (!columnsMenuOpen) return false;
            setColumnsMenuOpen(false);
            return true;
          },
          options: { priority: 60, enabled: columnsMenuOpen },
        },
      ],
      [columnsMenuOpen],
    ),
    columnsMenuOpen,
  );

  const activeColumns = useMemo<
    readonly BrowserColumnMetadata<BrowserCardColumnKey | BrowserNoteColumnKey>[]
  >(() => {
    if (mode === "cards") {
      const visibleSet = new Set<string>(visibleCardColumns);
      const list = BROWSER_CARD_COLUMNS.filter((col) => visibleSet.has(col.key));
      return list.length > 0 ? list : BROWSER_CARD_COLUMNS.slice(0, 1);
    }
    const visibleSet = new Set<string>(visibleNoteColumns);
    const list = BROWSER_NOTE_COLUMNS.filter((col) => visibleSet.has(col.key));
    return list.length > 0 ? list : BROWSER_NOTE_COLUMNS.slice(0, 1);
  }, [mode, visibleCardColumns, visibleNoteColumns]);

  const rowCount = mode === "cards" ? cards.length : notes.length;

  const {
    containerRef,
    window: virtualWindow,
    onScroll,
  } = useVirtualList<HTMLDivElement>({
    totalCount: rowCount,
    itemHeight: ROW_HEIGHT_PX,
    overscan: 8,
    defaultViewportHeight: 480,
  });

  // Scroll the virtualized container when keyboard navigation moves `focusedRowId` outside viewport
  useEffect(() => {
    if (!focusedRowId || !containerRef.current) {
      return;
    }
    const idx =
      mode === "cards"
        ? cards.findIndex((c) => c.cardId === focusedRowId)
        : notes.findIndex((n) => n.noteId === focusedRowId);
    if (idx === -1) {
      return;
    }
    const el = containerRef.current;
    const rowTop = idx * ROW_HEIGHT_PX;
    const rowBottom = rowTop + ROW_HEIGHT_PX;
    if (rowTop < el.scrollTop) {
      el.scrollTop = rowTop;
    } else if (rowBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, rowBottom - el.clientHeight);
    }
  }, [focusedRowId, mode, cards, notes, containerRef]);

  const allSelected = rowCount > 0 && selectedRowIds.size === rowCount;
  const colSpan = activeColumns.length + 1;

  const handleHeaderClick = (colKey: BrowserCardColumnKey | BrowserNoteColumnKey) => {
    if (sortBy === colKey) {
      onSortChange(colKey, sortDirection === "asc" ? "desc" : "asc");
    } else {
      onSortChange(colKey, "asc");
    }
  };

  const allColumnsForMode = mode === "cards" ? BROWSER_CARD_COLUMNS : BROWSER_NOTE_COLUMNS;
  const visibleColumnSet = useMemo(
    () => new Set<string>(mode === "cards" ? visibleCardColumns : visibleNoteColumns),
    [mode, visibleCardColumns, visibleNoteColumns],
  );
  const isUsingDefaultColumns = useMemo(() => {
    const defaults: readonly string[] =
      mode === "cards"
        ? DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS
        : DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS;
    const current: readonly string[] = mode === "cards" ? visibleCardColumns : visibleNoteColumns;
    return defaults.length === current.length && defaults.every((col) => visibleColumnSet.has(col));
  }, [mode, visibleCardColumns, visibleNoteColumns, visibleColumnSet]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/30 px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop sidebar collapse toggle */}
          <button
            type="button"
            aria-label={sidebarCollapsed ? "Show Filter Sidebar" : "Hide Filter Sidebar"}
            data-testid="browser-toggle-sidebar-desktop"
            onClick={onToggleSidebar}
            className="hidden h-9 w-9 items-center justify-center rounded-md border border-input bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground lg:inline-flex"
          >
            <SidebarToggleIcon collapsed={sidebarCollapsed} className="h-4 w-4" />
          </button>

          {/* Mobile Filters button */}
          <button
            type="button"
            data-testid="browser-open-sidebar-mobile"
            onClick={onOpenMobileSidebar}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground lg:hidden"
          >
            Filters
          </button>

          {/* Mobile explicit multi-select mode toggle */}
          {onToggleMobileSelectMode ? (
            <button
              type="button"
              data-testid="browser-mobile-multiselect-toggle"
              aria-pressed={mobileSelectMode}
              onClick={onToggleMobileSelectMode}
              className={cn(
                "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors lg:hidden",
                mobileSelectMode
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-input bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              {mobileSelectMode ? "Done" : "Select"}
            </button>
          ) : null}

          {/* Cards | Notes segmented toggle */}
          <fieldset
            aria-label="Browser granularity"
            className="inline-flex rounded-lg border border-input bg-muted/50 p-0.5"
          >
            <button
              type="button"
              data-testid="browser-mode-cards"
              aria-pressed={mode === "cards"}
              onClick={() => onModeChange("cards")}
              className={cn(
                "min-h-11 min-w-11 rounded-md px-3 text-xs font-medium transition-colors sm:min-h-8",
                mode === "cards"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Cards
            </button>
            <button
              type="button"
              data-testid="browser-mode-notes"
              aria-pressed={mode === "notes"}
              onClick={() => onModeChange("notes")}
              className={cn(
                "min-h-11 min-w-11 rounded-md px-3 text-xs font-medium transition-colors sm:min-h-8",
                mode === "notes"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Notes
            </button>
          </fieldset>

          {/* Columns selector */}
          <div ref={columnsMenuRef} className="relative">
            <button
              type="button"
              aria-expanded={columnsMenuOpen}
              aria-haspopup="menu"
              data-testid="browser-columns-button"
              onClick={() => setColumnsMenuOpen((prev) => !prev)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground sm:min-h-9"
            >
              <span>Columns</span>
              <ChevronDownIcon className="h-3.5 w-3.5 text-muted-foreground" />
            </button>

            {columnsMenuOpen ? (
              <div
                role="menu"
                aria-label="Customize visible columns"
                data-testid="browser-columns-menu"
                className="absolute left-0 z-40 mt-1.5 w-60 rounded-xl border border-border bg-card p-2 text-card-foreground shadow-xl"
              >
                <div className="mb-1.5 flex items-center justify-between px-2 py-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {mode === "cards" ? "Cards Columns" : "Notes Columns"}
                  </span>
                  {!isUsingDefaultColumns ? (
                    <button
                      type="button"
                      data-testid="browser-columns-reset"
                      onClick={onResetColumns}
                      className="text-[11px] font-medium text-primary hover:underline"
                    >
                      Reset
                    </button>
                  ) : null}
                </div>
                <div className="max-h-72 space-y-0.5 overflow-y-auto">
                  {allColumnsForMode.map((col) => {
                    const checked = visibleColumnSet.has(col.key);
                    const isLastVisible = checked && visibleColumnSet.size <= 1;
                    return (
                      <label
                        key={col.key}
                        className={cn(
                          "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent",
                          isLastVisible && "opacity-60",
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isLastVisible}
                            data-testid={`browser-column-toggle-${col.key}`}
                            onChange={() => {
                              if (mode === "cards") {
                                onToggleCardColumn(col.key as BrowserCardColumnKey);
                              } else {
                                onToggleNoteColumn(col.key as BrowserNoteColumnKey);
                              }
                            }}
                            className="h-4 w-4 rounded border-input"
                          />
                          <span>{col.label}</span>
                        </span>
                        {!col.isDefault ? (
                          <span className="text-[10px] text-muted-foreground">Optional</span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Count summary */}
          <span
            data-testid="browser-result-count"
            className="text-xs font-medium text-muted-foreground"
          >
            {loading
              ? "Searching…"
              : `${totalMatched} ${mode === "cards" ? (totalMatched === 1 ? "Card" : "Cards") : totalMatched === 1 ? "Note" : "Notes"}`}
            {!loading && totalMatched !== (mode === "cards" ? totalActiveCards : totalActiveNotes)
              ? ` of ${mode === "cards" ? totalActiveCards : totalActiveNotes}`
              : ""}
          </span>

          {selectedRowIds.size > 0 ? (
            <span
              data-testid="browser-selected-count"
              className="rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-semibold text-primary"
            >
              {selectedRowIds.size} selected
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop Inspector position toggle */}
          <fieldset
            aria-label="Inspector layout"
            className="hidden rounded-lg border border-input bg-muted/50 p-0.5 lg:inline-flex"
          >
            <button
              type="button"
              data-testid="browser-inspector-layout-right"
              aria-pressed={inspectorVisible && inspectorPosition === "right"}
              onClick={() => onInspectorLayoutChange({ visible: true, position: "right" })}
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                inspectorVisible && inspectorPosition === "right"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Right
            </button>
            <button
              type="button"
              data-testid="browser-inspector-layout-bottom"
              aria-pressed={inspectorVisible && inspectorPosition === "bottom"}
              onClick={() => onInspectorLayoutChange({ visible: true, position: "bottom" })}
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                inspectorVisible && inspectorPosition === "bottom"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Bottom
            </button>
            <button
              type="button"
              data-testid="browser-inspector-layout-hide"
              aria-pressed={!inspectorVisible}
              onClick={() =>
                onInspectorLayoutChange({ visible: false, position: inspectorPosition })
              }
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                !inspectorVisible
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Hide
            </button>
          </fieldset>

          {/* Trash shortcut in toolbar */}
          {onNavigateTrash ? (
            <button
              type="button"
              data-testid="browser-toolbar-trash-link"
              onClick={onNavigateTrash}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground sm:min-h-9"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              <span>Trash</span>
            </button>
          ) : (
            <a
              href={trashHref}
              data-testid="browser-toolbar-trash-link"
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground sm:min-h-9"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              <span>Trash</span>
            </a>
          )}
        </div>
      </div>

      {/* Virtualized Results Table */}
      <div
        ref={containerRef}
        onScroll={onScroll}
        data-testid="browser-results-scroll-container"
        className="min-h-0 flex-1 overflow-auto bg-background"
      >
        {!valid ? (
          <div className="px-6 py-12 text-center text-sm text-muted-foreground">
            Fix the highlighted search syntax issue above to view matching{" "}
            {mode === "cards" ? "Cards" : "Notes"}.
          </div>
        ) : rowCount === 0 ? (
          <div
            data-testid="browser-empty-results"
            className="px-6 py-12 text-center text-sm text-muted-foreground"
          >
            {loading
              ? "Loading results…"
              : `No matching ${mode === "cards" ? "Cards" : "Notes"} found.`}
          </div>
        ) : (
          <table className="w-full min-w-max border-collapse text-left text-sm">
            <thead className="sticky top-0 z-10 border-b border-border bg-muted/95 text-xs text-muted-foreground backdrop-blur">
              <tr>
                <th
                  className={cn(
                    "w-11 px-3 py-2.5",
                    mobileSelectMode ? "table-cell" : "hidden lg:table-cell",
                  )}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select all ${mode === "cards" ? "Cards" : "Notes"}`}
                    data-testid="browser-select-all"
                    checked={allSelected}
                    onChange={onToggleSelectAll}
                    className="h-4 w-4 rounded border-input"
                  />
                </th>
                {activeColumns.map((col) => {
                  const isSorted = sortBy === col.key;
                  return (
                    <th
                      key={col.key}
                      aria-sort={
                        isSorted ? (sortDirection === "asc" ? "ascending" : "descending") : "none"
                      }
                      style={{ minWidth: `${col.minWidthPx}px` }}
                      className={cn(
                        "px-3 py-2 font-semibold",
                        col.align === "right" && "text-right",
                      )}
                    >
                      <button
                        type="button"
                        data-testid={`browser-sort-${col.key}`}
                        onClick={() => handleHeaderClick(col.key)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-accent hover:text-accent-foreground",
                          col.align === "right" && "flex-row-reverse",
                          isSorted && "text-foreground",
                        )}
                      >
                        <span>{col.label}</span>
                        <span className="font-mono text-[11px]">
                          {isSorted ? (
                            sortDirection === "asc" ? (
                              "↑"
                            ) : (
                              "↓"
                            )
                          ) : (
                            <ChevronUpDownIcon className="h-3.5 w-3.5 opacity-45" />
                          )}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody data-testid="browser-results-tbody" className="divide-y divide-border">
              {virtualWindow.topSpacerHeight > 0 ? (
                <tr data-virtual-spacer="top">
                  <td
                    colSpan={colSpan}
                    style={{ height: `${virtualWindow.topSpacerHeight}px`, padding: 0 }}
                  />
                </tr>
              ) : null}

              {mode === "cards"
                ? cards.slice(virtualWindow.startIndex, virtualWindow.endIndex).map((card) => {
                    const isChecked = selectedRowIds.has(card.cardId);
                    const isActive = activeItemId === card.cardId;
                    const isFocused = focusedRowId === card.cardId;
                    return (
                      <tr
                        key={card.cardId}
                        data-testid={`browser-card-row-${card.cardId}`}
                        data-active={isActive ? "true" : "false"}
                        data-focused={isFocused ? "true" : "false"}
                        onClick={() => {
                          if (mobileSelectMode) {
                            onToggleRowSelection(card.cardId);
                          } else {
                            onActivateCard(card);
                          }
                        }}
                        style={{ height: `${ROW_HEIGHT_PX}px` }}
                        className={cn(
                          "cursor-pointer transition-colors hover:bg-accent/50",
                          isActive && "bg-primary/10 hover:bg-primary/15",
                          isChecked && !isActive && "bg-muted/40",
                          isFocused && "outline-2 -outline-offset-2 outline-ring",
                        )}
                      >
                        <td
                          className={cn(
                            "w-11 px-3 py-2",
                            mobileSelectMode ? "table-cell" : "hidden lg:table-cell",
                          )}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select Card ${card.sortField}`}
                            data-testid={`browser-select-row-${card.cardId}`}
                            checked={isChecked}
                            onClick={(event) => event.stopPropagation()}
                            onChange={() => onToggleRowSelection(card.cardId)}
                            className="h-4 w-4 rounded border-input"
                          />
                        </td>
                        {activeColumns.map((col) => (
                          <td
                            key={col.key}
                            className={cn(
                              "px-3 py-2 align-middle",
                              col.align === "right" && "text-right",
                            )}
                          >
                            {renderCardCell(card, col.key as BrowserCardColumnKey)}
                          </td>
                        ))}
                      </tr>
                    );
                  })
                : notes.slice(virtualWindow.startIndex, virtualWindow.endIndex).map((note) => {
                    const isChecked = selectedRowIds.has(note.noteId);
                    const isActive = activeItemId === note.noteId;
                    const isFocused = focusedRowId === note.noteId;
                    return (
                      <tr
                        key={note.noteId}
                        data-testid={`browser-note-row-${note.noteId}`}
                        data-active={isActive ? "true" : "false"}
                        data-focused={isFocused ? "true" : "false"}
                        onClick={() => {
                          if (mobileSelectMode) {
                            onToggleRowSelection(note.noteId);
                          } else {
                            onActivateNote(note);
                          }
                        }}
                        style={{ height: `${ROW_HEIGHT_PX}px` }}
                        className={cn(
                          "cursor-pointer transition-colors hover:bg-accent/50",
                          isActive && "bg-primary/10 hover:bg-primary/15",
                          isChecked && !isActive && "bg-muted/40",
                          isFocused && "outline-2 -outline-offset-2 outline-ring",
                        )}
                      >
                        <td
                          className={cn(
                            "w-11 px-3 py-2",
                            mobileSelectMode ? "table-cell" : "hidden lg:table-cell",
                          )}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select Note ${note.sortField}`}
                            data-testid={`browser-select-row-${note.noteId}`}
                            checked={isChecked}
                            onClick={(event) => event.stopPropagation()}
                            onChange={() => onToggleRowSelection(note.noteId)}
                            className="h-4 w-4 rounded border-input"
                          />
                        </td>
                        {activeColumns.map((col) => (
                          <td
                            key={col.key}
                            className={cn(
                              "px-3 py-2 align-middle",
                              col.align === "right" && "text-right",
                            )}
                          >
                            {renderNoteCell(note, col.key as BrowserNoteColumnKey)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}

              {virtualWindow.bottomSpacerHeight > 0 ? (
                <tr data-virtual-spacer="bottom">
                  <td
                    colSpan={colSpan}
                    style={{ height: `${virtualWindow.bottomSpacerHeight}px`, padding: 0 }}
                  />
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
