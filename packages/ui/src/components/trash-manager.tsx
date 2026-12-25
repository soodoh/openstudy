import type { CardTrashReason } from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { AlertTriangleIcon, TrashIcon, UndoIcon, XIcon } from "./icons";

export type TrashFilterTab = "all" | "notes" | "decks" | "orphaned_cards";

export interface TrashManagerActiveDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface TrashManagerDeckItem {
  readonly kind: "deck";
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly parentDeckId: string | null;
  readonly parentIsTrashed: boolean;
  readonly containedCardCount: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashManagerNoteItem {
  readonly kind: "note";
  readonly id: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly previewText: string;
  readonly cardCount: number;
  readonly tags: readonly string[];
  readonly originalDeckIds: readonly string[];
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashManagerCardItem {
  readonly kind: "card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly trashReason: Exclude<CardTrashReason, "orphan"> | null;
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashManagerOrphanedCardItem {
  readonly kind: "orphaned_card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly noteIsTrashed: boolean;
  readonly reps: number;
  readonly lapses: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export type TrashManagerItem =
  | TrashManagerDeckItem
  | TrashManagerNoteItem
  | TrashManagerCardItem
  | TrashManagerOrphanedCardItem;

export interface TrashRestorePayload {
  readonly deckIds: readonly string[];
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
  readonly targetDeckId?: string;
}

export interface TrashPurgePayload {
  readonly emptyAll?: boolean;
  readonly deckIds?: readonly string[];
  readonly noteIds?: readonly string[];
  readonly cardIds?: readonly string[];
}

export interface TrashManagerProps {
  readonly items: readonly TrashManagerItem[];
  readonly activeDecks: readonly TrashManagerActiveDeckOption[];
  readonly retentionDays: number;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly onDismissStatus?: () => void;
  readonly onRestoreItems: (payload: TrashRestorePayload) => Promise<void> | void;
  /** Omit where permanent purge is unavailable (it is an online Instance operation). */
  readonly onPurgeItems?: (payload: TrashPurgePayload) => Promise<void> | void;
  readonly onEditOrphanedNote?: (item: TrashManagerOrphanedCardItem) => Promise<void> | void;
}

type TrashDialogState =
  | { readonly kind: "closed" }
  | {
      readonly kind: "restore_picker";
      readonly items: readonly TrashManagerItem[];
      readonly targetDeckId: string;
    }
  | {
      readonly kind: "confirm_purge";
      readonly emptyAll: boolean;
      readonly items: readonly TrashManagerItem[];
    };

function itemSelectionKey(item: TrashManagerItem): string {
  return `${item.kind}:${item.id}`;
}

function itemMatchesTab(item: TrashManagerItem, tab: TrashFilterTab): boolean {
  if (tab === "all") return true;
  if (tab === "notes") return item.kind === "note" || item.kind === "card";
  if (tab === "decks") return item.kind === "deck";
  return item.kind === "orphaned_card";
}

function describeItemTitle(item: TrashManagerItem): string {
  switch (item.kind) {
    case "deck":
      return item.path;
    case "note":
      return item.previewText;
    case "card":
      return `${item.templateName} — ${item.notePreviewText}`;
    case "orphaned_card":
      return `${item.templateName} — ${item.notePreviewText}`;
  }
}

function kindBadgeLabel(kind: TrashManagerItem["kind"]): string {
  switch (kind) {
    case "deck":
      return "Deck";
    case "note":
      return "Note";
    case "card":
      return "Card";
    case "orphaned_card":
      return "Orphaned Card";
  }
}

function itemsNeedTargetDeck(items: readonly TrashManagerItem[]): boolean {
  const restoringDeckIds = new Set(items.filter((i) => i.kind === "deck").map((i) => i.id));
  for (const item of items) {
    if (item.kind === "note" && item.needsTargetDeck) {
      const allOriginalCovered =
        item.originalDeckIds.length > 0 &&
        item.originalDeckIds.every((deckId) => restoringDeckIds.has(deckId));
      if (!allOriginalCovered) {
        return true;
      }
    }
    if (item.kind === "card" && item.needsTargetDeck && !restoringDeckIds.has(item.deckId)) {
      return true;
    }
  }
  return false;
}

function buildRestorePayload(
  items: readonly TrashManagerItem[],
  targetDeckId?: string,
): TrashRestorePayload {
  const deckIds: string[] = [];
  const noteIds: string[] = [];
  const cardIds: string[] = [];
  for (const item of items) {
    if (item.kind === "deck") deckIds.push(item.id);
    else if (item.kind === "note") noteIds.push(item.id);
    else if (item.kind === "card") cardIds.push(item.id);
  }
  return {
    deckIds,
    noteIds,
    cardIds,
    ...(targetDeckId ? { targetDeckId } : {}),
  };
}

function buildPurgePayload(items: readonly TrashManagerItem[]): TrashPurgePayload {
  const deckIds: string[] = [];
  const noteIds: string[] = [];
  const cardIds: string[] = [];
  for (const item of items) {
    if (item.kind === "deck") deckIds.push(item.id);
    else if (item.kind === "note") noteIds.push(item.id);
    else cardIds.push(item.id);
  }
  return { deckIds, noteIds, cardIds };
}

export function TrashManager({
  items,
  activeDecks,
  retentionDays,
  busy = false,
  statusMessage = null,
  errorMessage = null,
  onDismissStatus,
  onRestoreItems,
  onPurgeItems,
  onEditOrphanedNote,
}: TrashManagerProps) {
  const [activeTab, setActiveTab] = useState<TrashFilterTab>("all");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [dialog, setDialog] = useState<TrashDialogState>({ kind: "closed" });
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [submittingDialog, setSubmittingDialog] = useState(false);

  const defaultDeckId = useMemo(
    () => activeDecks.find((d) => d.isDefault)?.id ?? activeDecks[0]?.id ?? "",
    [activeDecks],
  );

  // Drop stale selection keys whenever items update
  useEffect(() => {
    const validKeys = new Set(items.map(itemSelectionKey));
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (validKeys.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [items]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap({
    open: dialog.kind !== "closed",
    containerRef: dialogRef,
    onClose: () => {
      if (!submittingDialog) {
        setDialog({ kind: "closed" });
        setDialogError(null);
      }
    },
  });

  const tabCounts = useMemo(() => {
    let notesCount = 0;
    let decksCount = 0;
    let orphanedCount = 0;
    for (const item of items) {
      if (item.kind === "note" || item.kind === "card") notesCount += 1;
      else if (item.kind === "deck") decksCount += 1;
      else if (item.kind === "orphaned_card") orphanedCount += 1;
    }
    return {
      all: items.length,
      notes: notesCount,
      decks: decksCount,
      orphaned_cards: orphanedCount,
    };
  }, [items]);

  const visibleItems = useMemo(
    () => items.filter((item) => itemMatchesTab(item, activeTab)),
    [items, activeTab],
  );

  const selectedItems = useMemo(
    () => visibleItems.filter((item) => selectedKeys.has(itemSelectionKey(item))),
    [visibleItems, selectedKeys],
  );

  const restorableSelectedItems = useMemo(
    () => selectedItems.filter((item) => item.kind !== "orphaned_card"),
    [selectedItems],
  );

  const allVisibleSelected =
    visibleItems.length > 0 && selectedItems.length === visibleItems.length;

  function toggleItemSelected(item: TrashManagerItem) {
    const key = itemSelectionKey(item);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    if (allVisibleSelected) {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const item of visibleItems) {
          next.delete(itemSelectionKey(item));
        }
        return next;
      });
    } else {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const item of visibleItems) {
          next.add(itemSelectionKey(item));
        }
        return next;
      });
    }
  }

  async function initiateRestore(targetItems: readonly TrashManagerItem[]) {
    const restorable = targetItems.filter((item) => item.kind !== "orphaned_card");
    if (restorable.length === 0) return;
    setDialogError(null);
    if (itemsNeedTargetDeck(restorable)) {
      setDialog({
        kind: "restore_picker",
        items: restorable,
        targetDeckId: defaultDeckId,
      });
      return;
    }
    try {
      await onRestoreItems(buildRestorePayload(restorable));
      setSelectedKeys(new Set());
    } catch {
      // Caller surfaces error feedback via statusMessage/errorMessage; preserve selection for retry.
    }
  }

  function initiatePurge(targetItems: readonly TrashManagerItem[], emptyAll = false) {
    setDialogError(null);
    setDialog({
      kind: "confirm_purge",
      emptyAll,
      items: targetItems,
    });
  }

  function closeDialog() {
    if (submittingDialog) return;
    setDialog({ kind: "closed" });
    setDialogError(null);
  }

  async function handleDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDialogError(null);

    if (dialog.kind === "restore_picker") {
      if (!dialog.targetDeckId) {
        setDialogError("Choose an active Home Deck to restore into.");
        return;
      }
      setSubmittingDialog(true);
      try {
        await onRestoreItems(buildRestorePayload(dialog.items, dialog.targetDeckId));
        setSelectedKeys(new Set());
        setDialog({ kind: "closed" });
      } catch (error) {
        setDialogError(error instanceof Error ? error.message : "Could not restore items.");
      } finally {
        setSubmittingDialog(false);
      }
      return;
    }

    if (dialog.kind === "confirm_purge") {
      setSubmittingDialog(true);
      try {
        if (dialog.emptyAll) {
          await onPurgeItems?.({ emptyAll: true });
        } else {
          await onPurgeItems?.(buildPurgePayload(dialog.items));
        }
        setSelectedKeys(new Set());
        setDialog({ kind: "closed" });
      } catch (error) {
        setDialogError(
          error instanceof Error ? error.message : "Could not permanently delete items.",
        );
      } finally {
        setSubmittingDialog(false);
      }
    }
  }

  const tabs: readonly {
    readonly id: TrashFilterTab;
    readonly label: string;
    readonly count: number;
  }[] = [
    { id: "all", label: "All", count: tabCounts.all },
    { id: "notes", label: "Notes", count: tabCounts.notes },
    { id: "decks", label: "Decks", count: tabCounts.decks },
    { id: "orphaned_cards", label: "Orphaned Cards", count: tabCounts.orphaned_cards },
  ];

  return (
    <section aria-labelledby="trash-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 id="trash-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Trash
          </h1>
          <p className="text-sm text-muted-foreground">
            Items in Trash are permanently purged after{" "}
            <span className="font-medium text-foreground">{retentionDays} days</span>. Historical
            Reviews and Attempts are always preserved.
          </p>
          {onPurgeItems ? null : (
            <p className="text-sm text-muted-foreground">
              Permanently deleting items requires a connection to your Instance.
            </p>
          )}
        </div>

        {onPurgeItems ? (
          <Button
            type="button"
            variant="destructive"
            disabled={busy || items.length === 0}
            onClick={() => initiatePurge(items, true)}
            className="min-h-11"
          >
            <TrashIcon className="h-4 w-4" />
            <span>Empty Trash</span>
          </Button>
        ) : null}
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="trash-status"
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
          data-testid="trash-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Filter tabs: All | Notes | Decks | Orphaned Cards */}
      <div
        role="tablist"
        aria-label="Filter Trash items"
        className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`trash-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex min-h-10 items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary/60 text-secondary-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <span>{tab.label}</span>
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 font-mono text-xs tabular-nums",
                  isActive ? "bg-primary-foreground/20" : "bg-background/70 text-muted-foreground",
                )}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Bulk selection bar */}
      {selectedItems.length > 0 ? (
        <div
          data-testid="trash-bulk-bar"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3"
        >
          <span className="text-sm font-medium text-foreground">
            {selectedItems.length} {selectedItems.length === 1 ? "item" : "items"} selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {restorableSelectedItems.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void initiateRestore(restorableSelectedItems)}
                className="min-h-10"
              >
                <UndoIcon className="h-4 w-4" />
                <span>Restore selected ({restorableSelectedItems.length})</span>
              </Button>
            ) : null}
            {onPurgeItems ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => initiatePurge(selectedItems, false)}
                className="min-h-10"
              >
                <TrashIcon className="h-4 w-4" />
                <span>Delete permanently ({selectedItems.length})</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Trash items list or empty state */}
      {visibleItems.length === 0 ? (
        <div
          data-testid="trash-empty-state"
          className="rounded-xl border border-dashed border-border bg-card/60 px-6 py-12 text-center"
        >
          <p className="text-base font-medium text-card-foreground">
            {items.length === 0 ? "Trash is empty" : "No matching items in Trash"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {items.length === 0
              ? "Deleted Notes, Decks, Cards, and Orphaned Cards will appear here until permanently purged."
              : "Switch tabs to inspect other deleted items."}
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-card text-card-foreground shadow-xs">
          <div className="flex items-center gap-3 border-b border-border px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <label className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label="Select all visible Trash items"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                className="h-4 w-4 rounded border-input accent-primary"
              />
            </label>
            <span className="flex-1">Item</span>
            <span className="hidden sm:inline">Retention</span>
            <span className="w-40 text-right">Actions</span>
          </div>

          <ul className="divide-y divide-border" aria-label="Trash items">
            {visibleItems.map((item) => {
              const key = itemSelectionKey(item);
              const isSelected = selectedKeys.has(key);
              const title = describeItemTitle(item);

              return (
                <li
                  key={key}
                  data-testid={`trash-item-${item.kind}-${item.id}`}
                  className="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/30"
                >
                  <label className="inline-flex min-h-10 min-w-9 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      aria-label={`Select ${kindBadgeLabel(item.kind)} ${title}`}
                      checked={isSelected}
                      onChange={() => toggleItemSelected(item)}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                  </label>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold",
                          item.kind === "orphaned_card"
                            ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                            : item.kind === "deck"
                              ? "bg-primary/15 text-primary"
                              : "bg-secondary text-secondary-foreground",
                        )}
                      >
                        {kindBadgeLabel(item.kind)}
                      </span>
                      <span className="truncate font-medium text-foreground">{title}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {item.kind === "deck" ? (
                        <span>
                          {item.containedCardCount}{" "}
                          {item.containedCardCount === 1 ? "Card" : "Cards"} in Deck
                        </span>
                      ) : null}

                      {item.kind === "note" ? (
                        <>
                          <span>{item.noteTypeName}</span>
                          <span>
                            {item.cardCount} {item.cardCount === 1 ? "Card" : "Cards"}
                          </span>
                          {item.needsTargetDeck ? (
                            <span className="font-medium text-amber-700 dark:text-amber-300">
                              Original Home Deck is in Trash
                            </span>
                          ) : null}
                        </>
                      ) : null}

                      {item.kind === "card" ? (
                        <>
                          <span>{item.noteTypeName}</span>
                          <span>Deck: {item.deckPath}</span>
                          {item.needsTargetDeck ? (
                            <span className="font-medium text-amber-700 dark:text-amber-300">
                              Original Home Deck is in Trash
                            </span>
                          ) : null}
                        </>
                      ) : null}

                      {item.kind === "orphaned_card" ? (
                        <>
                          <span>{item.noteTypeName}</span>
                          <span>Deck: {item.deckPath}</span>
                          <span>
                            {item.reps} {item.reps === 1 ? "review" : "reviews"} preserved
                          </span>
                        </>
                      ) : null}

                      <span
                        data-testid={`trash-countdown-${item.id}`}
                        className="font-mono text-xs text-muted-foreground sm:hidden"
                      >
                        Purges in {item.daysUntilPurge}d
                      </span>
                    </div>
                  </div>

                  <span
                    data-testid={`trash-countdown-desktop-${item.id}`}
                    className="hidden shrink-0 rounded-md bg-muted px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground sm:inline-flex"
                  >
                    Purges in {item.daysUntilPurge}d
                  </span>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {item.kind === "orphaned_card" ? (
                      onEditOrphanedNote ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => void onEditOrphanedNote(item)}
                          className="min-h-10"
                        >
                          Edit Note to restore
                        </Button>
                      ) : null
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void initiateRestore([item])}
                        className="min-h-10"
                      >
                        Restore
                      </Button>
                    )}

                    {onPurgeItems ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => initiatePurge([item], false)}
                        className="min-h-10 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                      >
                        Delete permanently
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Restore Home Deck Picker & Permanent Purge Confirmation Modals */}
      {dialog.kind !== "closed" ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close dialog backdrop"
            onClick={closeDialog}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="trash-dialog-title"
            className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="trash-dialog-title" className="text-lg font-semibold">
                {dialog.kind === "restore_picker"
                  ? "Choose Target Home Deck"
                  : dialog.emptyAll
                    ? "Empty Trash Permanently"
                    : "Delete Permanently"}
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={closeDialog}
                disabled={submittingDialog}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleDialogSubmit} className="mt-4 space-y-4">
              {dialog.kind === "restore_picker" ? (
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    The original Home Deck for one or more selected items is still in Trash. Choose
                    an active Home Deck to restore them into:
                  </p>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="trash-target-deck-select"
                      className="block text-sm font-medium text-foreground"
                    >
                      Target Home Deck
                    </label>
                    <select
                      id="trash-target-deck-select"
                      value={dialog.targetDeckId}
                      onChange={(event) =>
                        setDialog({ ...dialog, targetDeckId: event.target.value })
                      }
                      className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {activeDecks.map((deck) => (
                        <option key={deck.id} value={deck.id}>
                          {deck.path}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-sm text-muted-foreground">
                  <div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive-text">
                    <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    <p>
                      {dialog.emptyAll
                        ? `Permanently delete all ${dialog.items.length} items in Trash? This action cannot be undone.`
                        : `Permanently delete ${dialog.items.length} ${dialog.items.length === 1 ? "item" : "items"}? This action cannot be undone.`}
                    </p>
                  </div>
                  <p>
                    Historical Reviews and Attempts remain permanently preserved for your lifetime
                    study statistics.
                  </p>
                </div>
              )}

              {dialogError ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
                >
                  {dialogError}
                </div>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeDialog}
                  disabled={submittingDialog}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={dialog.kind === "confirm_purge" ? "destructive" : "default"}
                  disabled={submittingDialog}
                >
                  {dialog.kind === "restore_picker"
                    ? "Restore to Deck"
                    : dialog.emptyAll
                      ? "Empty Trash"
                      : "Delete permanently"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}
