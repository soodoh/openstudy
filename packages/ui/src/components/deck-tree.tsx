import {
  type DeckOverrides,
  type DeckPreset,
  type ExamDeadline,
  normalizeDeckSegment,
  type StudyDay,
  wouldCreateDeckCycle,
} from "@openstudy/domain";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";
import { type AppShellLinkProps, defaultAppShellRenderLink } from "./app-shell";
import { Button } from "./button";
import { DeckOverridesDialog } from "./deck-overrides-dialog";
import type { DeckOverviewExamDeadlineStatus } from "./deck-overview-screen";
import { ExamDeadlineDialog, type ExamDeadlineInheritedInfo } from "./exam-deadline-dialog";
import {
  BrowserIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  TrashIcon,
  XIcon,
} from "./icons";
import { type ShortcutBindingSpec, useShortcutBindings } from "./shortcut-provider";
import {
  formatCountdownLabel,
  type UpcomingExamDeadlineItem,
  UpcomingExamDeadlinesStrip,
} from "./upcoming-exam-deadlines-strip";

export interface DeckTreeItemCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalCards: number;
}

export interface DeckTreeItem {
  readonly id: string;
  readonly parentDeckId: string | null;
  readonly name: string;
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly isDefault?: boolean;
  readonly presetId?: string;
  readonly overrides?: DeckOverrides;
  readonly counts: DeckTreeItemCounts;
  readonly buriedCount?: number;
  readonly examDeadlineStatus?: DeckOverviewExamDeadlineStatus | null;
  readonly inheritedExamDeadline?: ExamDeadlineInheritedInfo | null;
}

export interface DeckTreeProps {
  readonly decks: readonly DeckTreeItem[];
  readonly presets?: readonly DeckPreset[];
  readonly currentStudyDay?: StudyDay;
  readonly upcomingExamDeadlines?: readonly UpcomingExamDeadlineItem[];
  readonly busy?: boolean;
  readonly errorMessage?: string | null;
  readonly statusMessage?: string | null;
  readonly onDismissStatus?: () => void;
  readonly onSelectDeck?: (deckId: string) => void;
  readonly onExportDeck?: (deckId: string) => void;
  readonly onOpenDeckOverview?: (deckId: string) => void;
  readonly onOpenCustomStudy?: (deckId: string) => void;
  readonly onAddNote?: (deckId?: string) => void;
  readonly onCreateDeck?: (input: {
    readonly name: string;
    readonly parentDeckId: string | null;
  }) => Promise<void> | void;
  readonly onRenameDeck?: (input: {
    readonly deckId: string;
    readonly name: string;
  }) => Promise<void> | void;
  readonly onMoveDeck?: (input: {
    readonly deckId: string;
    readonly parentDeckId: string | null;
  }) => Promise<void> | void;
  readonly onUpdateDeckOverrides?: (input: {
    readonly deckId: string;
    readonly presetId: string;
    readonly overrides: DeckOverrides;
  }) => Promise<void> | void;
  readonly onUpdateExamDeadline?: (input: {
    readonly deckId: string;
    readonly examDeadline: ExamDeadline | null;
  }) => Promise<void> | void;
  readonly onUnburyDeck?: (input: { readonly deckId: string }) => Promise<void> | void;
  readonly onApplyPresetToSubdecks?: (input: {
    readonly deckId: string;
    readonly presetId: string;
  }) => Promise<void> | void;
  readonly onTrashDeck?: (input: { readonly deckId: string }) => Promise<void> | void;
  readonly renderLink?: (props: AppShellLinkProps) => ReactNode;
  readonly renderDeckStatus?: (deck: DeckTreeItem) => ReactNode;
}

type DeckModalState =
  | { readonly kind: "closed" }
  | { readonly kind: "create"; readonly parentDeckId: string | null; readonly parentPath?: string }
  | { readonly kind: "rename"; readonly deck: DeckTreeItem }
  | { readonly kind: "move"; readonly deck: DeckTreeItem }
  | { readonly kind: "trash"; readonly deck: DeckTreeItem };

const TOP_LEVEL_VALUE = "__top_level__";

export function DeckTree({
  decks,
  presets,
  currentStudyDay = "1970-01-01",
  upcomingExamDeadlines = [],
  busy = false,
  errorMessage,
  statusMessage,
  onDismissStatus,
  onSelectDeck,
  onOpenDeckOverview,
  onExportDeck,
  onOpenCustomStudy,
  onAddNote,
  onCreateDeck,
  onRenameDeck,
  onMoveDeck,
  onUpdateDeckOverrides,
  onUpdateExamDeadline,
  onUnburyDeck,
  onApplyPresetToSubdecks,
  onTrashDeck,
  renderLink = defaultAppShellRenderLink,
  renderDeckStatus,
}: DeckTreeProps) {
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [focusedDeckId, setFocusedDeckId] = useState<string | null>(null);
  const [selectedDeckIds, setSelectedDeckIds] = useState<ReadonlySet<string>>(() => new Set());
  const [openMenuDeckId, setOpenMenuDeckId] = useState<string | null>(null);
  const [overridesDeckId, setOverridesDeckId] = useState<string | null>(null);
  const [examDeadlineDeckId, setExamDeadlineDeckId] = useState<string | null>(null);
  const [modal, setModal] = useState<DeckModalState>({ kind: "closed" });
  const [nameInput, setNameInput] = useState("");
  const [parentSelectValue, setParentSelectValue] = useState<string>(TOP_LEVEL_VALUE);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingModal, setSubmittingModal] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const modalDialogRef = useRef<HTMLDivElement | null>(null);

  const decksById = useMemo(() => new Map(decks.map((deck) => [deck.id, deck])), [decks]);

  // Close open row actions menu on outside click (Escape is handled via central shortcut registry)
  useEffect(() => {
    if (!openMenuDeckId) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenuDeckId(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [openMenuDeckId]);

  useModalFocusTrap({
    open: modal.kind !== "closed",
    containerRef: modalDialogRef,
    onClose: () => {
      if (!submittingModal) {
        setModal({ kind: "closed" });
        setModalError(null);
      }
    },
  });

  // A flat tree needs no expand/collapse column; on phones that width goes to Deck names.
  const hasNestedDecks = decks.some((deck) => deck.hasChildren);

  const visibleDecks = useMemo(() => {
    const trimmedFilter = searchQuery.trim().toLowerCase();
    const result: DeckTreeItem[] = [];
    for (const deck of decks) {
      if (trimmedFilter.length > 0) {
        if (
          deck.name.toLowerCase().includes(trimmedFilter) ||
          deck.path.toLowerCase().includes(trimmedFilter)
        ) {
          result.push(deck);
        }
        continue;
      }
      let ancestorId = deck.parentDeckId;
      let hidden = false;
      const visited = new Set<string>([deck.id]);
      while (ancestorId !== null) {
        if (visited.has(ancestorId)) {
          break;
        }
        visited.add(ancestorId);
        if (collapsedIds.has(ancestorId)) {
          hidden = true;
          break;
        }
        ancestorId = decksById.get(ancestorId)?.parentDeckId ?? null;
      }
      if (!hidden) {
        result.push(deck);
      }
    }
    return result;
  }, [decks, collapsedIds, decksById, searchQuery]);

  // Keep focusedDeckId valid when visibleDecks change
  useEffect(() => {
    if (focusedDeckId && !visibleDecks.some((d) => d.id === focusedDeckId)) {
      setFocusedDeckId(visibleDecks[0]?.id ?? null);
    }
  }, [focusedDeckId, visibleDecks]);

  // Central Decks & Browser shortcuts: A, /, J/K/↑/↓, X, Enter, Escape
  const deckShortcutBindings = useMemo<readonly ShortcutBindingSpec[]>(
    () => [
      {
        id: "list.add_note",
        handler: () => {
          if (!onAddNote || busy) return false;
          onAddNote(focusedDeckId ?? undefined);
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
          if (visibleDecks.length === 0) return false;
          setFocusedDeckId((curr) => {
            if (!curr) return visibleDecks[0]?.id ?? null;
            const idx = visibleDecks.findIndex((d) => d.id === curr);
            return visibleDecks[Math.min(visibleDecks.length - 1, idx + 1)]?.id ?? null;
          });
          return true;
        },
      },
      {
        id: "list.move_up",
        handler: () => {
          if (visibleDecks.length === 0) return false;
          setFocusedDeckId((curr) => {
            if (!curr) return visibleDecks[visibleDecks.length - 1]?.id ?? null;
            const idx = visibleDecks.findIndex((d) => d.id === curr);
            return visibleDecks[Math.max(0, idx - 1)]?.id ?? null;
          });
          return true;
        },
      },
      {
        id: "list.toggle_select",
        handler: () => {
          const targetId = focusedDeckId ?? visibleDecks[0]?.id ?? null;
          if (!targetId) return false;
          setFocusedDeckId(targetId);
          setSelectedDeckIds((prev) => {
            const next = new Set(prev);
            if (next.has(targetId)) {
              next.delete(targetId);
            } else {
              next.add(targetId);
            }
            return next;
          });
          return true;
        },
      },
      {
        id: "list.open",
        handler: () => {
          if (!focusedDeckId || !onSelectDeck) return false;
          onSelectDeck(focusedDeckId);
          return true;
        },
      },
      {
        id: "global.escape",
        handler: () => {
          if (openMenuDeckId) {
            setOpenMenuDeckId(null);
            return true;
          }
          if (document.activeElement === searchInputRef.current) {
            searchInputRef.current?.blur();
            return true;
          }
          if (selectedDeckIds.size > 0) {
            setSelectedDeckIds(new Set());
            return true;
          }
          if (searchQuery.length > 0) {
            setSearchQuery("");
            return true;
          }
          return false;
        },
        options: { priority: 40 },
      },
    ],
    [
      onAddNote,
      busy,
      focusedDeckId,
      visibleDecks,
      onSelectDeck,
      openMenuDeckId,
      selectedDeckIds.size,
      searchQuery.length,
    ],
  );

  useShortcutBindings(deckShortcutBindings, true);

  function toggleCollapsed(deckId: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(deckId)) {
        next.delete(deckId);
      } else {
        next.add(deckId);
      }
      return next;
    });
  }

  function openCreateDialog(parentDeck: DeckTreeItem | null) {
    setOpenMenuDeckId(null);
    setModalError(null);
    setNameInput("");
    setParentSelectValue(parentDeck ? parentDeck.id : TOP_LEVEL_VALUE);
    setModal({
      kind: "create",
      parentDeckId: parentDeck ? parentDeck.id : null,
      parentPath: parentDeck?.path,
    });
  }

  function openRenameDialog(deck: DeckTreeItem) {
    setOpenMenuDeckId(null);
    setModalError(null);
    setNameInput(deck.name);
    setModal({ kind: "rename", deck });
  }

  function openMoveDialog(deck: DeckTreeItem) {
    setOpenMenuDeckId(null);
    setModalError(null);
    setParentSelectValue(deck.parentDeckId ?? TOP_LEVEL_VALUE);
    setModal({ kind: "move", deck });
  }

  function openTrashDialog(deck: DeckTreeItem) {
    setOpenMenuDeckId(null);
    setModalError(null);
    setModal({ kind: "trash", deck });
  }

  function closeModal() {
    if (submittingModal) {
      return;
    }
    setModal({ kind: "closed" });
    setModalError(null);
  }

  async function handleModalSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setModalError(null);

    if (modal.kind === "create") {
      const normalized = normalizeDeckSegment(nameInput);
      if (!normalized) {
        setModalError('Deck name must be non-empty and cannot contain "::".');
        return;
      }
      const targetParentId = parentSelectValue === TOP_LEVEL_VALUE ? null : parentSelectValue;
      if (!onCreateDeck) {
        closeModal();
        return;
      }
      setSubmittingModal(true);
      try {
        await onCreateDeck({ name: normalized, parentDeckId: targetParentId });
        if (targetParentId) {
          setCollapsedIds((prev) => {
            const next = new Set(prev);
            next.delete(targetParentId);
            return next;
          });
        }
        setModal({ kind: "closed" });
      } catch (error) {
        setModalError(error instanceof Error ? error.message : "Could not create Deck.");
      } finally {
        setSubmittingModal(false);
      }
      return;
    }

    if (modal.kind === "rename") {
      const normalized = normalizeDeckSegment(nameInput);
      if (!normalized) {
        setModalError('Deck name must be non-empty and cannot contain "::".');
        return;
      }
      if (!onRenameDeck) {
        closeModal();
        return;
      }
      setSubmittingModal(true);
      try {
        await onRenameDeck({ deckId: modal.deck.id, name: normalized });
        setModal({ kind: "closed" });
      } catch (error) {
        setModalError(error instanceof Error ? error.message : "Could not rename Deck.");
      } finally {
        setSubmittingModal(false);
      }
      return;
    }

    if (modal.kind === "move") {
      const nextParentId = parentSelectValue === TOP_LEVEL_VALUE ? null : parentSelectValue;
      if (wouldCreateDeckCycle(modal.deck.id, nextParentId, decksById)) {
        setModalError("Cannot move a Deck under itself or one of its subdecks.");
        return;
      }
      if (!onMoveDeck) {
        closeModal();
        return;
      }
      setSubmittingModal(true);
      try {
        await onMoveDeck({ deckId: modal.deck.id, parentDeckId: nextParentId });
        if (nextParentId) {
          setCollapsedIds((prev) => {
            const next = new Set(prev);
            next.delete(nextParentId);
            return next;
          });
        }
        setModal({ kind: "closed" });
      } catch (error) {
        setModalError(error instanceof Error ? error.message : "Could not move Deck.");
      } finally {
        setSubmittingModal(false);
      }
      return;
    }

    if (modal.kind === "trash") {
      if (!onTrashDeck) {
        closeModal();
        return;
      }
      setSubmittingModal(true);
      try {
        await onTrashDeck({ deckId: modal.deck.id });
        setModal({ kind: "closed" });
      } catch (error) {
        setModalError(error instanceof Error ? error.message : "Could not move Deck to Trash.");
      } finally {
        setSubmittingModal(false);
      }
    }
  }

  const moveCandidateParents = useMemo(() => {
    if (modal.kind !== "move") {
      return [];
    }
    return decks.filter(
      (candidate) => !wouldCreateDeckCycle(modal.deck.id, candidate.id, decksById),
    );
  }, [modal, decks, decksById]);

  const activeOverridesDeck = useMemo(() => {
    if (!overridesDeckId) {
      return null;
    }
    return decksById.get(overridesDeckId) ?? null;
  }, [overridesDeckId, decksById]);

  const activeExamDeadlineDeck = useMemo(() => {
    if (!examDeadlineDeckId) {
      return null;
    }
    return decksById.get(examDeadlineDeckId) ?? null;
  }, [examDeadlineDeckId, decksById]);

  const activeOverridesDescendantCount = useMemo(() => {
    if (!activeOverridesDeck) {
      return 0;
    }
    let count = 0;
    for (const candidate of decks) {
      if (candidate.id === activeOverridesDeck.id) {
        continue;
      }
      if (wouldCreateDeckCycle(activeOverridesDeck.id, candidate.id, decksById)) {
        count += 1;
      }
    }
    return count;
  }, [activeOverridesDeck, decks, decksById]);

  return (
    <section aria-labelledby="decks-heading" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="decks-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Decks
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Click a Deck to study, or organize subdecks and add Notes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onCreateDeck ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={() => openCreateDialog(null)}
            >
              <PlusIcon className="h-4 w-4" />
              <span>New Deck</span>
            </Button>
          ) : null}
          {onAddNote ? (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => onAddNote()}>
              <PlusIcon className="h-4 w-4" />
              <span>Add Note</span>
            </Button>
          ) : null}
        </div>
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          <span>{statusMessage}</span>
          {onDismissStatus ? (
            <button
              type="button"
              onClick={onDismissStatus}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {upcomingExamDeadlines.length > 0 ? (
        <UpcomingExamDeadlinesStrip
          deadlines={upcomingExamDeadlines}
          onStudyDeck={(deckId) => onSelectDeck?.(deckId)}
          onManageDeadline={
            onUpdateExamDeadline ? (deckId) => setExamDeadlineDeckId(deckId) : undefined
          }
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative flex min-w-0 flex-1 items-center sm:max-w-sm">
          <BrowserIcon className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground" />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Filter Decks"
            data-testid="deck-search-input"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Filter Decks… (/)"
            className="min-h-11 w-full rounded-lg border border-input bg-background py-1.5 pl-9 pr-11 text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {searchQuery.length > 0 ? (
            <button
              type="button"
              aria-label="Clear Deck filter"
              onClick={() => setSearchQuery("")}
              className="absolute right-0 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {selectedDeckIds.size > 0 ? (
          <div
            data-testid="deck-selected-count"
            className="flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-medium text-primary"
          >
            <span>{selectedDeckIds.size} selected</span>
            <button
              type="button"
              onClick={() => setSelectedDeckIds(new Set())}
              className="rounded px-1 underline hover:opacity-80"
            >
              Clear
            </button>
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-border bg-card text-card-foreground shadow-xs">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-b border-border px-3 py-2.5 text-[11px] font-semibold uppercase text-muted-foreground sm:gap-3 sm:px-4 sm:text-xs sm:tracking-wide">
          <span>Deck</span>
          <div className="grid grid-cols-3 gap-1 text-right sm:gap-4" aria-hidden="true">
            <span className="w-9 sm:w-11">New</span>
            <span className="w-9 sm:w-11">Learn</span>
            <span className="w-9 sm:w-11">Due</span>
          </div>
          <span className="w-11 text-right">
            <span className="sr-only">Actions</span>
          </span>
        </div>

        <ul className="divide-y divide-border" aria-label="Deck hierarchy">
          {visibleDecks.map((deck) => {
            const isCollapsed = collapsedIds.has(deck.id);
            const isMenuOpen = openMenuDeckId === deck.id;
            const isFocused = focusedDeckId === deck.id;
            const isSelected = selectedDeckIds.has(deck.id);
            const indentPx = searchQuery.trim().length > 0 ? 0 : Math.min(deck.depth, 6) * 20;

            return (
              <li
                key={deck.id}
                data-testid={`deck-row-${deck.id}`}
                data-deck-path={deck.path}
                data-deck-depth={deck.depth}
                data-focused={isFocused ? "true" : "false"}
                data-selected={isSelected ? "true" : "false"}
                className={cn(
                  "relative grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-1.5 transition-colors sm:gap-3 sm:px-4 hover:bg-accent/40",
                  isSelected && "bg-primary/10",
                  isFocused && "ring-2 ring-inset ring-ring/70",
                )}
              >
                <div
                  className="flex min-w-0 items-center gap-1.5"
                  style={{ paddingLeft: `${indentPx}px` }}
                >
                  {deck.hasChildren ? (
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? `Expand ${deck.name}` : `Collapse ${deck.name}`}
                      onClick={() => toggleCollapsed(deck.id)}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {isCollapsed ? (
                        <ChevronRightIcon className="h-4 w-4" />
                      ) : (
                        <ChevronDownIcon className="h-4 w-4" />
                      )}
                    </button>
                  ) : hasNestedDecks ? (
                    <span className="inline-block h-11 w-11 shrink-0" aria-hidden="true" />
                  ) : null}

                  {/* The accessible name comes from the visible content (Deck name, Default badge,
                      Exam Deadline countdown) plus a screen-reader-only verb, so it always contains
                      the visible label (WCAG 2.5.3 Label in Name). */}
                  <button
                    type="button"
                    onClick={() => onSelectDeck?.(deck.id)}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="sr-only">Study </span>
                    <span className="truncate">{deck.name}</span>
                    {deck.isDefault ? (
                      <span className="hidden rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground sm:inline">
                        Default
                      </span>
                    ) : null}
                    {deck.examDeadlineStatus?.isActiveFuture ? (
                      <span
                        data-testid={`deck-exam-pill-${deck.id}`}
                        title={
                          deck.examDeadlineStatus.isInherited
                            ? `Inherited Exam Deadline from ${deck.examDeadlineStatus.sourceDeckPath}: ${deck.examDeadlineStatus.examDeadline.targetDate}`
                            : `Exam Deadline: ${deck.examDeadlineStatus.examDeadline.targetDate}`
                        }
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium",
                          deck.examDeadlineStatus.isInherited
                            ? "border border-dashed border-primary/40 bg-primary/5 text-primary"
                            : "bg-primary/10 text-primary",
                        )}
                      >
                        <CalendarIcon className="h-3 w-3" />
                        <span>
                          {formatCountdownLabel(deck.examDeadlineStatus.daysUntilTarget)}
                          {deck.examDeadlineStatus.isInherited ? " (inherited)" : ""}
                        </span>
                      </span>
                    ) : null}
                  </button>
                  {renderDeckStatus?.(deck)}
                </div>

                <div className="grid grid-cols-3 gap-1 text-right font-mono text-sm tabular-nums sm:gap-4">
                  <span className="sr-only">
                    {deck.name} counts: {deck.counts.newCount} new, {deck.counts.learnCount} learn,{" "}
                    {deck.counts.dueCount} due
                  </span>
                  <span
                    data-testid="deck-count-new"
                    title="New cards"
                    className={cn(
                      "w-9 font-semibold sm:w-11",
                      deck.counts.newCount > 0 ? "text-primary" : "text-muted-foreground/60",
                    )}
                  >
                    {deck.counts.newCount}
                  </span>
                  <span
                    data-testid="deck-count-learn"
                    title="Learning cards"
                    className={cn(
                      "w-9 font-semibold sm:w-11",
                      deck.counts.learnCount > 0
                        ? "text-destructive-text"
                        : "text-muted-foreground/60",
                    )}
                  >
                    {deck.counts.learnCount}
                  </span>
                  <span
                    data-testid="deck-count-due"
                    title="Due review cards"
                    className={cn(
                      "w-9 font-semibold sm:w-11",
                      deck.counts.dueCount > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-muted-foreground/60",
                    )}
                  >
                    {deck.counts.dueCount}
                  </span>
                </div>

                <div
                  className="relative flex w-11 justify-end"
                  ref={isMenuOpen ? menuContainerRef : undefined}
                >
                  <button
                    type="button"
                    aria-label={`Actions for ${deck.name}`}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    disabled={busy}
                    onClick={() => setOpenMenuDeckId((curr) => (curr === deck.id ? null : deck.id))}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <MoreHorizontalIcon className="h-4 w-4" />
                  </button>

                  {isMenuOpen ? (
                    <div
                      role="menu"
                      aria-label={`${deck.name} actions`}
                      className="absolute right-0 top-12 z-30 w-48 rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg"
                    >
                      {[
                        { label: "Deck Overview", action: onOpenDeckOverview },
                        { label: "Export Deck", action: onExportDeck },
                        {
                          label: "Custom Study",
                          action: onOpenCustomStudy,
                          testId: `deck-menu-custom-study-${deck.id}`,
                        },
                        { label: "Add Note", action: onAddNote },
                      ].map(
                        ({ label, action, testId }) =>
                          action && (
                            <button
                              key={label}
                              type="button"
                              role="menuitem"
                              data-testid={testId}
                              onClick={() => {
                                setOpenMenuDeckId(null);
                                action(deck.id);
                              }}
                              className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {label}
                            </button>
                          ),
                      )}
                      {onCreateDeck ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => openCreateDialog(deck)}
                          className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Create subdeck
                        </button>
                      ) : null}
                      {onRenameDeck ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => openRenameDialog(deck)}
                          className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Rename deck
                        </button>
                      ) : null}
                      {onMoveDeck ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => openMoveDialog(deck)}
                          className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Move deck
                        </button>
                      ) : null}
                      {onUpdateDeckOverrides && presets && presets.length > 0 ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuDeckId(null);
                            setOverridesDeckId(deck.id);
                          }}
                          className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Preset &amp; overrides
                        </button>
                      ) : null}
                      {onUpdateExamDeadline ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuDeckId(null);
                            setExamDeadlineDeckId(deck.id);
                          }}
                          className="flex min-h-11 w-full items-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Exam Deadline
                        </button>
                      ) : null}
                      {onUnburyDeck && (deck.buriedCount ?? 0) > 0 ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuDeckId(null);
                            void onUnburyDeck({ deckId: deck.id });
                          }}
                          className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span>Unbury</span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {deck.buriedCount}
                          </span>
                        </button>
                      ) : null}
                      {onTrashDeck && !deck.isDefault ? (
                        <>
                          <div className="my-1 border-t border-border" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => openTrashDialog(deck)}
                            className="flex min-h-10 w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm text-destructive-text hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                            <span>Delete to Trash</span>
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Mobile quick links for Browser, Stats, Trash (reachable from Decks per UX spec) */}
      <nav aria-label="Collection shortcuts" className="grid grid-cols-3 gap-2 md:hidden">
        {[
          { label: "Browser", to: "/app/browser" },
          { label: "Stats", to: "/app/stats" },
          { label: "Trash", to: "/app/trash" },
        ].map((item) => (
          <div key={item.to}>
            {renderLink({
              to: item.to,
              className:
                "flex min-h-11 items-center justify-center rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-card-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              children: item.label,
            })}
          </div>
        ))}
      </nav>

      {/* Deck management dialog (Create / Create Subdeck / Rename / Move) */}
      {modal.kind !== "closed" ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close dialog backdrop"
            onClick={closeModal}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={modalDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="deck-modal-title"
            className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="deck-modal-title" className="text-lg font-semibold">
                {modal.kind === "create"
                  ? modal.parentDeckId
                    ? "Create Subdeck"
                    : "Create Deck"
                  : modal.kind === "rename"
                    ? "Rename Deck"
                    : modal.kind === "move"
                      ? "Move Deck"
                      : "Delete Deck to Trash"}
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={closeModal}
                disabled={submittingModal}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleModalSubmit} className="mt-4 space-y-4">
              {modal.kind === "create" ? (
                <>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="deck-name-input"
                      className="block text-sm font-medium text-foreground"
                    >
                      Deck name
                    </label>
                    <input
                      id="deck-name-input"
                      type="text"
                      value={nameInput}
                      onChange={(event) => setNameInput(event.target.value)}
                      placeholder="e.g. Japanese"
                      required
                      className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="create-deck-parent"
                      className="block text-sm font-medium text-foreground"
                    >
                      Parent Deck
                    </label>
                    <select
                      id="create-deck-parent"
                      value={parentSelectValue}
                      onChange={(event) => setParentSelectValue(event.target.value)}
                      className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <option value={TOP_LEVEL_VALUE}>Top level (no parent)</option>
                      {decks.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.path}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              ) : null}

              {modal.kind === "rename" ? (
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">
                    Current path: <span className="font-mono">{modal.deck.path}</span>
                  </p>
                  <label
                    htmlFor="deck-rename-input"
                    className="block text-sm font-medium text-foreground"
                  >
                    Deck name
                  </label>
                  <input
                    id="deck-rename-input"
                    type="text"
                    value={nameInput}
                    onChange={(event) => setNameInput(event.target.value)}
                    required
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              ) : null}

              {modal.kind === "move" ? (
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">
                    Moving <span className="font-semibold text-foreground">{modal.deck.path}</span>.
                    Itself and its subdecks are excluded to prevent cycles.
                  </p>
                  <label
                    htmlFor="move-deck-parent"
                    className="block text-sm font-medium text-foreground"
                  >
                    Parent Deck
                  </label>
                  <select
                    id="move-deck-parent"
                    value={parentSelectValue}
                    onChange={(event) => setParentSelectValue(event.target.value)}
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value={TOP_LEVEL_VALUE}>Top level (no parent)</option>
                    {moveCandidateParents.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.path}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {modal.kind === "trash" ? (
                <div className="space-y-2 text-sm text-muted-foreground">
                  <p>
                    Move <span className="font-semibold text-foreground">{modal.deck.path}</span>
                    {modal.deck.hasChildren ? " and all of its subdecks" : ""} to Trash?
                  </p>
                  <p>
                    Contained Cards will move to Trash and can be restored before permanent purge.
                    Notes with surviving sibling Cards in other Decks remain active.
                  </p>
                </div>
              ) : null}

              {modalError ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
                >
                  {modalError}
                </div>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeModal}
                  disabled={submittingModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={modal.kind === "trash" ? "destructive" : "default"}
                  disabled={submittingModal}
                >
                  {modal.kind === "create"
                    ? "Create Deck"
                    : modal.kind === "rename"
                      ? "Save name"
                      : modal.kind === "move"
                        ? "Move Deck"
                        : "Delete to Trash"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {onUpdateDeckOverrides && presets && presets.length > 0 && activeOverridesDeck ? (
        <DeckOverridesDialog
          key={activeOverridesDeck.id}
          open
          deck={{
            id: activeOverridesDeck.id,
            name: activeOverridesDeck.name,
            path: activeOverridesDeck.path,
            presetId: activeOverridesDeck.presetId ?? presets[0]?.id ?? "",
            overrides: activeOverridesDeck.overrides,
            hasChildren: activeOverridesDeck.hasChildren,
          }}
          descendantCount={activeOverridesDescendantCount}
          presets={presets}
          currentStudyDay={currentStudyDay}
          onClose={() => setOverridesDeckId(null)}
          onSave={onUpdateDeckOverrides}
          onApplyPresetToSubdecks={onApplyPresetToSubdecks}
        />
      ) : null}

      {onUpdateExamDeadline && activeExamDeadlineDeck ? (
        <ExamDeadlineDialog
          key={activeExamDeadlineDeck.id}
          open
          deck={{
            id: activeExamDeadlineDeck.id,
            name: activeExamDeadlineDeck.name,
            path: activeExamDeadlineDeck.path,
            ownExamDeadline: activeExamDeadlineDeck.overrides?.examDeadline ?? null,
            inheritedExamDeadline: activeExamDeadlineDeck.inheritedExamDeadline ?? null,
          }}
          currentStudyDay={currentStudyDay}
          onClose={() => setExamDeadlineDeckId(null)}
          onSave={onUpdateExamDeadline}
        />
      ) : null}
    </section>
  );
}
