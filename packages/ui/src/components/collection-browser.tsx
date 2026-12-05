import {
  type BrowserCardColumnKey,
  type BrowserInspectorPosition,
  type BrowserMode,
  type BrowserNoteColumnKey,
  DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS,
  DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS,
} from "@openstudy/domain";
import { useCallback, useEffect, useState } from "react";
import { cn } from "../lib/utils";
import { BrowserFilterSidebar } from "./browser-filter-sidebar";
import { BrowserInspector, type BrowserInspectorSelection } from "./browser-inspector";
import { BrowserResultsTable } from "./browser-results-table";
import { BrowserSearchBar } from "./browser-search-bar";
import type {
  BrowserCardRowItem,
  BrowserNoteRowItem,
  CollectionBrowserProps,
} from "./browser-types";

export function CollectionBrowser({
  mode,
  query,
  valid,
  diagnostics,
  chips,
  sortBy,
  sortDirection,
  preferences,
  totalActiveCards,
  totalActiveNotes,
  totalMatched,
  cards,
  notes,
  facets,
  loading = false,
  error = null,
  trashHref = "/app/trash",
  onNavigateTrash,
  onModeChange,
  onQueryChange,
  onSortChange,
  onPreferencesChange,
  onSaveAsFilteredDeck,
  inspector,
  initialInspectorPosition,
}: CollectionBrowserProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [inspectorVisible, setInspectorVisible] = useState(true);
  const [inspectorPosition, setInspectorPosition] = useState<BrowserInspectorPosition>(
    initialInspectorPosition ?? preferences.inspectorPosition,
  );
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [activeSelection, setActiveSelection] = useState<BrowserInspectorSelection | null>(null);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  useEffect(() => {
    setInspectorPosition(preferences.inspectorPosition);
  }, [preferences.inspectorPosition]);

  // Clear selection when toggling Cards | Notes to prevent cross-granularity mistakes
  const handleModeChange = useCallback(
    (nextMode: BrowserMode) => {
      if (nextMode === mode) {
        return;
      }
      setSelectedRowIds(new Set());
      setActiveItemId(null);
      onModeChange(nextMode);
    },
    [mode, onModeChange],
  );

  const handleToggleRowSelection = useCallback((rowId: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    const allIds = mode === "cards" ? cards.map((c) => c.cardId) : notes.map((n) => n.noteId);
    setSelectedRowIds((prev) => {
      if (allIds.length > 0 && prev.size === allIds.length) {
        return new Set();
      }
      return new Set(allIds);
    });
  }, [mode, cards, notes]);

  const handleActivateCard = useCallback((card: BrowserCardRowItem) => {
    setActiveItemId(card.cardId);
    setActiveSelection({ noteId: card.noteId, cardId: card.cardId });
    setInspectorVisible(true);
    setMobileInspectorOpen(true);
  }, []);

  const handleActivateNote = useCallback((note: BrowserNoteRowItem) => {
    setActiveItemId(note.noteId);
    setActiveSelection({ noteId: note.noteId, cardId: note.primaryCardId });
    setInspectorVisible(true);
    setMobileInspectorOpen(true);
  }, []);

  const handleToggleCardColumn = useCallback(
    (column: BrowserCardColumnKey) => {
      const current = preferences.cardsVisibleColumns;
      const exists = current.includes(column);
      let next: readonly BrowserCardColumnKey[];
      if (exists) {
        if (current.length <= 1) {
          return;
        }
        next = current.filter((c) => c !== column);
      } else {
        next = [...current, column];
      }
      onPreferencesChange({ cardsVisibleColumns: next });
    },
    [preferences.cardsVisibleColumns, onPreferencesChange],
  );

  const handleToggleNoteColumn = useCallback(
    (column: BrowserNoteColumnKey) => {
      const current = preferences.notesVisibleColumns;
      const exists = current.includes(column);
      let next: readonly BrowserNoteColumnKey[];
      if (exists) {
        if (current.length <= 1) {
          return;
        }
        next = current.filter((c) => c !== column);
      } else {
        next = [...current, column];
      }
      onPreferencesChange({ notesVisibleColumns: next });
    },
    [preferences.notesVisibleColumns, onPreferencesChange],
  );

  const handleResetColumns = useCallback(() => {
    if (mode === "cards") {
      onPreferencesChange({ cardsVisibleColumns: DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS });
    } else {
      onPreferencesChange({ notesVisibleColumns: DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS });
    }
  }, [mode, onPreferencesChange]);

  const handleInspectorLayoutChange = useCallback(
    (next: { readonly visible: boolean; readonly position: BrowserInspectorPosition }) => {
      setInspectorVisible(next.visible);
      if (next.position !== inspectorPosition) {
        setInspectorPosition(next.position);
        onPreferencesChange({ inspectorPosition: next.position });
      }
    },
    [inspectorPosition, onPreferencesChange],
  );

  return (
    <div
      data-testid="collection-browser"
      className="flex h-[calc(100vh-7.5rem)] min-h-[540px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xs lg:h-[calc(100vh-4rem)]"
    >
      {/* Top error banner if fetch failed */}
      {error ? (
        <div
          role="alert"
          data-testid="browser-error-banner"
          className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left collapsible Filter Sidebar */}
        <BrowserFilterSidebar
          mode={mode}
          query={query}
          chips={chips}
          facets={facets}
          collapsed={sidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          trashHref={trashHref}
          onNavigateTrash={onNavigateTrash}
          onQueryChange={onQueryChange}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />

        {/* Center + Right/Bottom Inspector */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 overflow-hidden",
            inspectorPosition === "bottom" ? "flex-col" : "flex-row",
          )}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <BrowserSearchBar
              query={query}
              chips={chips}
              diagnostics={diagnostics}
              onQueryChange={onQueryChange}
              onSaveAsFilteredDeck={onSaveAsFilteredDeck}
            />
            <BrowserResultsTable
              mode={mode}
              cards={cards}
              notes={notes}
              valid={valid}
              loading={loading}
              totalMatched={totalMatched}
              totalActiveCards={totalActiveCards}
              totalActiveNotes={totalActiveNotes}
              visibleCardColumns={preferences.cardsVisibleColumns}
              visibleNoteColumns={preferences.notesVisibleColumns}
              sortBy={sortBy}
              sortDirection={sortDirection}
              selectedRowIds={selectedRowIds}
              activeItemId={activeItemId}
              sidebarCollapsed={sidebarCollapsed}
              inspectorVisible={inspectorVisible}
              inspectorPosition={inspectorPosition}
              trashHref={trashHref}
              onNavigateTrash={onNavigateTrash}
              onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
              onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
              onModeChange={handleModeChange}
              onSortChange={onSortChange}
              onToggleCardColumn={handleToggleCardColumn}
              onToggleNoteColumn={handleToggleNoteColumn}
              onResetColumns={handleResetColumns}
              onToggleRowSelection={handleToggleRowSelection}
              onToggleSelectAll={handleToggleSelectAll}
              onActivateCard={handleActivateCard}
              onActivateNote={handleActivateNote}
              onInspectorLayoutChange={handleInspectorLayoutChange}
            />
          </div>

          <BrowserInspector
            selection={activeSelection}
            visibleOnDesktop={inspectorVisible}
            position={inspectorPosition}
            mobileOpen={mobileInspectorOpen}
            callbacks={inspector}
            onClose={() => {
              setMobileInspectorOpen(false);
              setInspectorVisible(false);
            }}
            onSelectCardId={(cardId) =>
              setActiveSelection((prev) => (prev ? { ...prev, cardId } : prev))
            }
          />
        </div>
      </div>
    </div>
  );
}
