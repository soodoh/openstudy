import {
  type BrowserCardColumnKey,
  type BrowserInspectorPosition,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BulkCardStateAction,
  DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS,
  DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS,
} from "@openstudy/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { BrowserBulkActionBar } from "./browser-bulk-action-bar";
import { BrowserChangeNoteTypeDialog } from "./browser-change-note-type-dialog";
import { BrowserFilterSidebar } from "./browser-filter-sidebar";
import { BrowserFindReplaceDialog } from "./browser-find-replace-dialog";
import { BrowserInspector, type BrowserInspectorSelection } from "./browser-inspector";
import { BrowserResultsTable } from "./browser-results-table";
import { BrowserSearchBar } from "./browser-search-bar";
import { BrowserTrashConfirmDialog } from "./browser-trash-confirm-dialog";
import type {
  BrowserCardRowItem,
  BrowserNoteRowItem,
  CollectionBrowserProps,
} from "./browser-types";
import { ResetCardsDialog } from "./reset-cards-dialog";
import { SetDueDateDialog } from "./set-due-date-dialog";
import { type ShortcutBindingSpec, useShortcutBindings } from "./shortcut-provider";

type ActiveBulkDialog =
  | null
  | "set_due_date"
  | "reset_cards"
  | "change_note_type"
  | "find_replace"
  | "trash_confirm";

interface BrowserToast {
  readonly id: string;
  readonly message: string;
  readonly tone: "info" | "error";
}

export function CollectionBrowser({
  mode,
  query,
  studyDay,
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
  onAddNote,
  onModeChange,
  onQueryChange,
  onSortChange,
  onPreferencesChange,
  onSaveAsFilteredDeck,
  inspector,
  bulkActions,
  initialInspectorPosition,
}: CollectionBrowserProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [inspectorVisible, setInspectorVisible] = useState(true);
  const [inspectorPosition, setInspectorPosition] = useState<BrowserInspectorPosition>(
    initialInspectorPosition ?? preferences.inspectorPosition,
  );
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [activeSelection, setActiveSelection] = useState<BrowserInspectorSelection | null>(null);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDialog, setBulkDialog] = useState<ActiveBulkDialog>(null);
  const [bulkDialogError, setBulkDialogError] = useState<string | null>(null);
  const [toast, setToast] = useState<BrowserToast | null>(null);

  useEffect(() => {
    setInspectorPosition(preferences.inspectorPosition);
  }, [preferences.inspectorPosition]);

  // Prune selection when rows disappear (e.g. after Trash or search update)
  useEffect(() => {
    const validIds = new Set(
      mode === "cards" ? cards.map((c) => c.cardId) : notes.map((n) => n.noteId),
    );
    setSelectedRowIds((prev) => {
      if (prev.size === 0) {
        return prev;
      }
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [mode, cards, notes]);

  // Clear selection when toggling Cards | Notes to prevent cross-granularity mistakes
  const handleModeChange = useCallback(
    (nextMode: BrowserMode) => {
      if (nextMode === mode) {
        return;
      }
      setSelectedRowIds(new Set());
      setActiveItemId(null);
      setFocusedRowId(null);
      setBulkDialog(null);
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
    setFocusedRowId(card.cardId);
    setActiveSelection({ noteId: card.noteId, cardId: card.cardId });
    setInspectorVisible(true);
    setMobileInspectorOpen(true);
  }, []);

  const handleActivateNote = useCallback((note: BrowserNoteRowItem) => {
    setActiveItemId(note.noteId);
    setFocusedRowId(note.noteId);
    setActiveSelection({ noteId: note.noteId, cardId: note.primaryCardId });
    setInspectorVisible(true);
    setMobileInspectorOpen(true);
  }, []);

  const orderedRowIds = useMemo(
    () => (mode === "cards" ? cards.map((c) => c.cardId) : notes.map((n) => n.noteId)),
    [mode, cards, notes],
  );

  // Keep focusedRowId valid when rows change
  useEffect(() => {
    if (focusedRowId && !orderedRowIds.includes(focusedRowId)) {
      setFocusedRowId(orderedRowIds[0] ?? null);
    }
  }, [focusedRowId, orderedRowIds]);

  // Central Decks & Browser shortcuts: A, /, J/K/↑/↓, X, Enter, Escape
  const browserShortcutBindings = useMemo<readonly ShortcutBindingSpec[]>(
    () => [
      {
        id: "list.add_note",
        handler: () => {
          if (!onAddNote) return false;
          onAddNote();
          return true;
        },
      },
      {
        id: "list.focus_search",
        handler: () => {
          if (!searchInputRef.current) return false;
          searchInputRef.current.focus();
          searchInputRef.current.select();
          return true;
        },
      },
      {
        id: "list.move_down",
        handler: () => {
          if (orderedRowIds.length === 0) return false;
          setFocusedRowId((curr) => {
            if (!curr) return orderedRowIds[0] ?? null;
            const idx = orderedRowIds.indexOf(curr);
            return orderedRowIds[Math.min(orderedRowIds.length - 1, idx + 1)] ?? null;
          });
          return true;
        },
      },
      {
        id: "list.move_up",
        handler: () => {
          if (orderedRowIds.length === 0) return false;
          setFocusedRowId((curr) => {
            if (!curr) return orderedRowIds[orderedRowIds.length - 1] ?? null;
            const idx = orderedRowIds.indexOf(curr);
            return orderedRowIds[Math.max(0, idx - 1)] ?? null;
          });
          return true;
        },
      },
      {
        id: "list.toggle_select",
        handler: () => {
          const targetId = focusedRowId ?? orderedRowIds[0] ?? null;
          if (!targetId) return false;
          setFocusedRowId(targetId);
          handleToggleRowSelection(targetId);
          return true;
        },
      },
      {
        id: "list.open",
        handler: () => {
          if (!focusedRowId) return false;
          if (mode === "cards") {
            const targetCard = cards.find((c) => c.cardId === focusedRowId);
            if (!targetCard) return false;
            handleActivateCard(targetCard);
            return true;
          }
          const targetNote = notes.find((n) => n.noteId === focusedRowId);
          if (!targetNote) return false;
          handleActivateNote(targetNote);
          return true;
        },
      },
      {
        id: "global.escape",
        handler: () => {
          if (document.activeElement === searchInputRef.current) {
            searchInputRef.current?.blur();
            return true;
          }
          const isMobileViewport = typeof window !== "undefined" && window.innerWidth < 1024;
          if (isMobileViewport && mobileSidebarOpen) {
            setMobileSidebarOpen(false);
            return true;
          }
          if (isMobileViewport && mobileInspectorOpen) {
            setMobileInspectorOpen(false);
            setInspectorVisible(false);
            return true;
          }
          if (selectedRowIds.size > 0) {
            setSelectedRowIds(new Set());
            return true;
          }
          return false;
        },
        options: { priority: 40 },
      },
    ],
    [
      onAddNote,
      orderedRowIds,
      focusedRowId,
      handleToggleRowSelection,
      mode,
      cards,
      notes,
      handleActivateCard,
      handleActivateNote,
      mobileSidebarOpen,
      mobileInspectorOpen,
      selectedRowIds.size,
    ],
  );

  useShortcutBindings(browserShortcutBindings, true);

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
      if (!next.visible) {
        setMobileInspectorOpen(false);
      }
      if (next.position !== inspectorPosition) {
        setInspectorPosition(next.position);
        onPreferencesChange({ inspectorPosition: next.position });
      }
    },
    [inspectorPosition, onPreferencesChange],
  );

  // Derived selection metadata for bulk actions, partial-Sibling warnings, and Note Type checks
  const selectionSummary = useMemo(() => {
    const ids = [...selectedRowIds];
    if (mode === "cards") {
      const selectedCards = cards.filter((c) => selectedRowIds.has(c.cardId));
      const byNote = new Map<string, { selected: number; total: number }>();
      let hasSuspended = false;
      let hasUnsuspended = false;
      let hasBuried = false;
      let hasUnburied = false;

      for (const card of selectedCards) {
        if (card.suspended) hasSuspended = true;
        else hasUnsuspended = true;
        if (card.isCurrentlyBuried) hasBuried = true;
        else if (!card.suspended) hasUnburied = true;

        const entry = byNote.get(card.noteId);
        if (entry) {
          entry.selected += 1;
          entry.total = Math.max(entry.total, card.noteCardCount);
        } else {
          byNote.set(card.noteId, { selected: 1, total: Math.max(1, card.noteCardCount) });
        }
      }

      let totalAffectedCardCount = 0;
      let partialSiblingNoteCount = 0;
      let unselectedSiblingCardCount = 0;
      for (const info of byNote.values()) {
        totalAffectedCardCount += info.total;
        if (info.selected < info.total) {
          partialSiblingNoteCount += 1;
          unselectedSiblingCardCount += info.total - info.selected;
        }
      }

      return {
        ids,
        selectedCount: selectedCards.length,
        affectedNoteCount: byNote.size,
        totalAffectedCardCount,
        partialSiblingNoteCount,
        unselectedSiblingCardCount,
        hasSuspended,
        hasUnsuspended,
        hasBuried,
        hasUnburied,
        sourceNoteTypeIds: [...new Set(selectedCards.map((c) => c.noteTypeId))],
      };
    }

    const selectedNotes = notes.filter((n) => selectedRowIds.has(n.noteId));
    let totalAffectedCardCount = 0;
    for (const note of selectedNotes) {
      totalAffectedCardCount += note.cardCount;
    }

    return {
      ids,
      selectedCount: selectedNotes.length,
      affectedNoteCount: selectedNotes.length,
      totalAffectedCardCount,
      partialSiblingNoteCount: 0,
      unselectedSiblingCardCount: 0,
      hasSuspended: false,
      hasUnsuspended: false,
      hasBuried: false,
      hasUnburied: false,
      sourceNoteTypeIds: [...new Set(selectedNotes.map((n) => n.noteTypeId))],
    };
  }, [mode, cards, notes, selectedRowIds]);

  const showToast = useCallback((message: string, tone: "info" | "error" = "info") => {
    setToast({ id: `toast-${Date.now()}`, message, tone });
  }, []);

  // Close any open bulk dialog if a refresh (e.g. after 409) pruned all selected rows
  useEffect(() => {
    if (bulkDialog !== null && !bulkBusy && selectionSummary.selectedCount === 0) {
      setBulkDialog(null);
      setBulkDialogError(null);
      showToast(
        "Your Collection changed elsewhere and the selected items are no longer available.",
        "info",
      );
    }
  }, [bulkDialog, bulkBusy, selectionSummary.selectedCount, showToast]);

  const runImmediateBulk = useCallback(
    async (fn: () => Promise<{ readonly summary: string }>): Promise<boolean> => {
      setBulkBusy(true);
      try {
        const res = await fn();
        showToast(res.summary, "info");
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Bulk action failed.", "error");
        return false;
      } finally {
        setBulkBusy(false);
      }
    },
    [showToast],
  );

  const runDialogBulk = useCallback(
    async (
      fn: () => Promise<{ readonly summary: string }>,
      options?: { readonly clearSelection?: boolean },
    ) => {
      setBulkBusy(true);
      setBulkDialogError(null);
      try {
        const res = await fn();
        setBulkDialog(null);
        if (options?.clearSelection) {
          setSelectedRowIds(new Set());
        }
        showToast(res.summary, "info");
      } catch (err) {
        setBulkDialogError(err instanceof Error ? err.message : "Bulk action failed.");
      } finally {
        setBulkBusy(false);
      }
    },
    [showToast],
  );

  const resultsTableElement = (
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
      focusedRowId={focusedRowId}
      mobileSelectMode={mobileSelectMode}
      onToggleMobileSelectMode={
        bulkActions
          ? () => {
              setMobileSelectMode((prev) => {
                if (prev) {
                  setSelectedRowIds(new Set());
                }
                return !prev;
              });
            }
          : undefined
      }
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
          className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive-text"
        >
          {error}
        </div>
      ) : null}

      {/* Bulk action feedback toast */}
      {toast ? (
        <div
          role={toast.tone === "error" ? "alert" : "status"}
          aria-live={toast.tone === "error" ? "assertive" : "polite"}
          data-testid="browser-toast"
          data-toast-tone={toast.tone}
          className={cn(
            "flex items-center justify-between gap-3 border-b px-4 py-2 text-xs font-medium",
            toast.tone === "error"
              ? "border-destructive/40 bg-destructive/10 text-destructive-text"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
          )}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="rounded px-2 py-0.5 text-[11px] opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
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
              inputRef={searchInputRef}
              onQueryChange={onQueryChange}
              onSaveAsFilteredDeck={onSaveAsFilteredDeck}
            />

            {bulkActions ? (
              <BrowserBulkActionBar
                mode={mode}
                selectedCount={selectionSummary.selectedCount}
                affectedNoteCount={selectionSummary.affectedNoteCount}
                hasSuspendedSelected={selectionSummary.hasSuspended}
                hasUnsuspendedSelected={selectionSummary.hasUnsuspended}
                hasBuriedSelected={selectionSummary.hasBuried}
                hasUnburiedSelected={selectionSummary.hasUnburied}
                decks={inspector.decks}
                existingTags={inspector.existingTags}
                busy={bulkBusy}
                mobileSelectMode={mobileSelectMode}
                onClearSelection={() => setSelectedRowIds(new Set())}
                onExitMobileSelectMode={() => {
                  setMobileSelectMode(false);
                  setSelectedRowIds(new Set());
                }}
                onSelectAll={handleToggleSelectAll}
                onChangeHomeDeck={(targetDeckId) =>
                  runImmediateBulk(() =>
                    bulkActions.onChangeHomeDeck({
                      mode,
                      ids: selectionSummary.ids,
                      targetDeckId,
                    }),
                  )
                }
                onSetCardState={(stateAction: BulkCardStateAction) =>
                  runImmediateBulk(() =>
                    bulkActions.onSetCardState({
                      cardIds: selectionSummary.ids,
                      stateAction,
                    }),
                  )
                }
                onUpdateTags={({ addTags, removeTags }) =>
                  runImmediateBulk(() =>
                    bulkActions.onUpdateTags({
                      mode,
                      ids: selectionSummary.ids,
                      addTags,
                      removeTags,
                    }),
                  )
                }
                onOpenSetDueDate={() => {
                  setBulkDialogError(null);
                  setBulkDialog("set_due_date");
                }}
                onOpenResetCards={() => {
                  setBulkDialogError(null);
                  setBulkDialog("reset_cards");
                }}
                onOpenChangeNoteType={() => {
                  setBulkDialogError(null);
                  setBulkDialog("change_note_type");
                }}
                onOpenFindReplace={() => {
                  setBulkDialogError(null);
                  setBulkDialog("find_replace");
                }}
                onOpenTrashConfirm={() => {
                  setBulkDialogError(null);
                  setBulkDialog("trash_confirm");
                }}
              >
                {resultsTableElement}
              </BrowserBulkActionBar>
            ) : (
              resultsTableElement
            )}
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

      {/* Confirmation dialogs for schedule-altering & destructive bulk actions */}
      {bulkActions ? (
        <>
          <SetDueDateDialog
            open={bulkDialog === "set_due_date"}
            cardCount={selectionSummary.selectedCount}
            currentStudyDay={studyDay}
            busy={bulkBusy}
            error={bulkDialogError}
            onClose={() => setBulkDialog(null)}
            onConfirm={(payload) =>
              runDialogBulk(() =>
                bulkActions.onSetDueDate({
                  cardIds: selectionSummary.ids,
                  ...payload,
                }),
              )
            }
          />

          <ResetCardsDialog
            open={bulkDialog === "reset_cards"}
            cardCount={selectionSummary.selectedCount}
            busy={bulkBusy}
            error={bulkDialogError}
            onClose={() => setBulkDialog(null)}
            onConfirm={(payload) =>
              runDialogBulk(() =>
                bulkActions.onResetCards({
                  cardIds: selectionSummary.ids,
                  ...payload,
                }),
              )
            }
          />

          <BrowserChangeNoteTypeDialog
            open={bulkDialog === "change_note_type"}
            noteIds={selectionSummary.ids}
            sourceNoteTypeIds={selectionSummary.sourceNoteTypeIds}
            noteTypes={bulkActions.noteTypes}
            busy={bulkBusy}
            error={bulkDialogError}
            onPreview={bulkActions.onPreviewChangeNoteType}
            onClose={() => setBulkDialog(null)}
            onConfirm={(payload) =>
              runDialogBulk(() =>
                bulkActions.onChangeNoteType({
                  noteIds: selectionSummary.ids,
                  ...payload,
                }),
              )
            }
          />

          <BrowserFindReplaceDialog
            open={bulkDialog === "find_replace"}
            noteIds={selectionSummary.ids}
            busy={bulkBusy}
            error={bulkDialogError}
            onPreview={bulkActions.onPreviewFindReplace}
            onClose={() => setBulkDialog(null)}
            onConfirm={(payload) =>
              runDialogBulk(() =>
                bulkActions.onFindReplace({
                  noteIds: selectionSummary.ids,
                  ...payload,
                }),
              )
            }
          />

          <BrowserTrashConfirmDialog
            open={bulkDialog === "trash_confirm"}
            mode={mode}
            selectedRowCount={selectionSummary.selectedCount}
            affectedNoteCount={selectionSummary.affectedNoteCount}
            totalAffectedCardCount={selectionSummary.totalAffectedCardCount}
            partialSiblingNoteCount={selectionSummary.partialSiblingNoteCount}
            unselectedSiblingCardCount={selectionSummary.unselectedSiblingCardCount}
            busy={bulkBusy}
            error={bulkDialogError}
            onClose={() => setBulkDialog(null)}
            onConfirm={() =>
              runDialogBulk(
                () =>
                  bulkActions.onTrashNotes({
                    mode,
                    ids: selectionSummary.ids,
                  }),
                { clearSelection: true },
              )
            }
          />
        </>
      ) : null}
    </div>
  );
}
