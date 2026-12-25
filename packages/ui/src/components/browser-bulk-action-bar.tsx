import type { BrowserMode, BulkCardStateAction } from "@openstudy/domain";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import type { NoteEditorDeckOption } from "./note-editor";
import { useShortcutBindings } from "./shortcut-provider";

export interface BrowserBulkActionBarProps {
  readonly mode: BrowserMode;
  readonly selectedCount: number;
  readonly affectedNoteCount: number;
  readonly hasSuspendedSelected: boolean;
  readonly hasUnsuspendedSelected: boolean;
  readonly hasBuriedSelected: boolean;
  readonly hasUnburiedSelected: boolean;
  readonly decks: readonly NoteEditorDeckOption[];
  readonly existingTags: readonly string[];
  readonly busy?: boolean;
  readonly mobileSelectMode: boolean;
  readonly onClearSelection: () => void;
  readonly onExitMobileSelectMode: () => void;
  readonly onSelectAll: () => void;
  readonly onChangeHomeDeck: (
    targetDeckId: string,
  ) => Promise<boolean> | Promise<void> | boolean | void;
  readonly onSetCardState: (
    action: BulkCardStateAction,
  ) => Promise<boolean> | Promise<void> | boolean | void;
  readonly onUpdateTags: (input: {
    readonly addTags: readonly string[];
    readonly removeTags: readonly string[];
  }) => Promise<boolean> | Promise<void> | boolean | void;
  readonly onOpenSetDueDate: () => void;
  readonly onOpenResetCards: () => void;
  readonly onOpenChangeNoteType: () => void;
  readonly onOpenFindReplace: () => void;
  readonly onOpenTrashConfirm: () => void;
  readonly children: ReactNode;
}

function parseTagInput(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export function BrowserBulkActionBar({
  mode,
  selectedCount,
  affectedNoteCount,
  hasSuspendedSelected,
  hasUnsuspendedSelected,
  hasBuriedSelected,
  hasUnburiedSelected,
  decks,
  existingTags,
  busy = false,
  mobileSelectMode,
  onClearSelection,
  onExitMobileSelectMode,
  onSelectAll,
  onChangeHomeDeck,
  onSetCardState,
  onUpdateTags,
  onOpenSetDueDate,
  onOpenResetCards,
  onOpenChangeNoteType,
  onOpenFindReplace,
  onOpenTrashConfirm,
  children,
}: BrowserBulkActionBarProps) {
  const [activePopover, setActivePopover] = useState<"deck" | "tags" | null>(null);
  const [selectedDeckId, setSelectedDeckId] = useState<string>(decks[0]?.id ?? "");
  const [addTagsInput, setAddTagsInput] = useState("");
  const [removeTagsInput, setRemoveTagsInput] = useState("");
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectedDeckId && decks[0]) {
      setSelectedDeckId(decks[0].id);
    }
  }, [decks, selectedDeckId]);

  useEffect(() => {
    if (selectedCount === 0) {
      setActivePopover(null);
    }
  }, [selectedCount]);

  useShortcutBindings(
    useMemo(
      () => [
        {
          id: "global.escape" as const,
          handler: () => {
            if (!activePopover) return false;
            setActivePopover(null);
            return true;
          },
          options: { priority: 60, enabled: Boolean(activePopover) },
        },
      ],
      [activePopover],
    ),
    Boolean(activePopover),
  );

  const handleApplyDeck = async () => {
    if (!selectedDeckId || busy) return;
    const ok = await onChangeHomeDeck(selectedDeckId);
    if (ok !== false) {
      setActivePopover(null);
    }
  };

  const handleApplyTags = async (event: React.FormEvent) => {
    event.preventDefault();
    const addTags = parseTagInput(addTagsInput);
    const removeTags = parseTagInput(removeTagsInput);
    if ((addTags.length === 0 && removeTags.length === 0) || busy) {
      return;
    }
    const ok = await onUpdateTags({ addTags, removeTags });
    if (ok !== false) {
      setActivePopover(null);
      setAddTagsInput("");
      setRemoveTagsInput("");
    }
  };

  const renderInlinePopover = () => {
    if (!activePopover || selectedCount === 0) {
      return null;
    }

    if (activePopover === "deck") {
      return (
        <div
          ref={popoverRef}
          data-testid="bulk-change-deck-panel"
          className="border-b border-border bg-muted/40 px-3 py-2.5 sm:px-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">
              Change Home Deck ({selectedCount}{" "}
              {mode === "cards"
                ? selectedCount === 1
                  ? "Card"
                  : "Cards"
                : selectedCount === 1
                  ? "Note"
                  : "Notes"}
              ):
            </span>
            <select
              aria-label="Target Home Deck"
              data-testid="bulk-change-deck-select"
              value={selectedDeckId}
              disabled={busy}
              onChange={(event) => setSelectedDeckId(event.target.value)}
              className="min-h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              {decks.map((deck) => (
                <option key={deck.id} value={deck.id}>
                  {deck.path}
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              disabled={busy || !selectedDeckId}
              data-testid="bulk-change-deck-apply"
              onClick={() => void handleApplyDeck()}
            >
              Move
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setActivePopover(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      );
    }

    return (
      <form
        onSubmit={(event) => void handleApplyTags(event)}
        data-testid="bulk-tags-panel"
        className="space-y-2 border-b border-border bg-muted/40 px-3 py-3 sm:px-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">Add / Remove Tags</span>
            <span
              data-testid="bulk-tags-affects-notes"
              className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary"
            >
              Affects {affectedNoteCount} {affectedNoteCount === 1 ? "Note" : "Notes"}
              {mode === "cards" ? " (Tags belong to Notes)" : ""}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setActivePopover(null)}
          >
            Close
          </Button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[180px] flex-1 space-y-1">
            <label htmlFor="bulk-add-tags-input" className="block text-[11px] font-medium">
              Add Tags (space or comma separated)
            </label>
            <input
              id="bulk-add-tags-input"
              type="text"
              value={addTagsInput}
              disabled={busy}
              placeholder="e.g. biology::cells exam"
              data-testid="bulk-add-tags-input"
              list="browser-bulk-existing-tags"
              onChange={(event) => setAddTagsInput(event.target.value)}
              className="min-h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            />
          </div>

          <div className="min-w-[180px] flex-1 space-y-1">
            <label htmlFor="bulk-remove-tags-input" className="block text-[11px] font-medium">
              Remove Tags (space or comma separated)
            </label>
            <input
              id="bulk-remove-tags-input"
              type="text"
              value={removeTagsInput}
              disabled={busy}
              placeholder="e.g. draft"
              data-testid="bulk-remove-tags-input"
              list="browser-bulk-existing-tags"
              onChange={(event) => setRemoveTagsInput(event.target.value)}
              className="min-h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            />
          </div>

          <datalist id="browser-bulk-existing-tags">
            {existingTags.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>

          <Button
            type="submit"
            size="sm"
            disabled={
              busy ||
              (parseTagInput(addTagsInput).length === 0 &&
                parseTagInput(removeTagsInput).length === 0)
            }
            data-testid="bulk-tags-apply"
          >
            Apply Tags
          </Button>
        </div>
      </form>
    );
  };

  const renderActionButtons = (variant: "desktop" | "mobile") => {
    const btnClass =
      variant === "mobile" ? "min-h-11 shrink-0 px-3 text-xs" : "min-h-8 px-2.5 text-xs";
    const disabled = busy || selectedCount === 0;

    if (mode === "cards") {
      return (
        <>
          <Button
            type="button"
            size="sm"
            variant={activePopover === "deck" ? "default" : "outline"}
            disabled={disabled}
            data-testid={`bulk-${variant}-change-deck`}
            onClick={() => setActivePopover((prev) => (prev === "deck" ? null : "deck"))}
            className={btnClass}
          >
            Change Home Deck
          </Button>

          {hasUnsuspendedSelected || !hasSuspendedSelected ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              data-testid={`bulk-${variant}-suspend`}
              onClick={() => void onSetCardState("suspend")}
              className={btnClass}
            >
              Suspend
            </Button>
          ) : null}

          {hasSuspendedSelected ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              data-testid={`bulk-${variant}-unsuspend`}
              onClick={() => void onSetCardState("unsuspend")}
              className={btnClass}
            >
              Unsuspend
            </Button>
          ) : null}

          {hasUnburiedSelected || !hasBuriedSelected ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              data-testid={`bulk-${variant}-bury`}
              onClick={() => void onSetCardState("bury")}
              className={btnClass}
            >
              Bury
            </Button>
          ) : null}

          {hasBuriedSelected ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              data-testid={`bulk-${variant}-unbury`}
              onClick={() => void onSetCardState("unbury")}
              className={btnClass}
            >
              Unbury
            </Button>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            data-testid={`bulk-${variant}-set-due-date`}
            onClick={onOpenSetDueDate}
            className={btnClass}
          >
            Set Due Date…
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            data-testid={`bulk-${variant}-reset`}
            onClick={onOpenResetCards}
            className={btnClass}
          >
            Reset / Forget…
          </Button>

          <Button
            type="button"
            size="sm"
            variant={activePopover === "tags" ? "default" : "outline"}
            disabled={disabled}
            data-testid={`bulk-${variant}-tags`}
            onClick={() => setActivePopover((prev) => (prev === "tags" ? null : "tags"))}
            className={btnClass}
          >
            Tags ({affectedNoteCount} {affectedNoteCount === 1 ? "Note" : "Notes"})
          </Button>

          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={disabled}
            data-testid={`bulk-${variant}-trash`}
            onClick={onOpenTrashConfirm}
            className={btnClass}
          >
            Move Notes to Trash…
          </Button>
        </>
      );
    }

    // Notes mode
    return (
      <>
        <Button
          type="button"
          size="sm"
          variant={activePopover === "tags" ? "default" : "outline"}
          disabled={disabled}
          data-testid={`bulk-${variant}-tags`}
          onClick={() => setActivePopover((prev) => (prev === "tags" ? null : "tags"))}
          className={btnClass}
        >
          Add / Remove Tags
        </Button>

        <Button
          type="button"
          size="sm"
          variant={activePopover === "deck" ? "default" : "outline"}
          disabled={disabled}
          data-testid={`bulk-${variant}-change-deck`}
          onClick={() => setActivePopover((prev) => (prev === "deck" ? null : "deck"))}
          className={btnClass}
        >
          Change Home Deck
        </Button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid={`bulk-${variant}-change-note-type`}
          onClick={onOpenChangeNoteType}
          className={btnClass}
        >
          Change Note Type…
        </Button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid={`bulk-${variant}-find-replace`}
          onClick={onOpenFindReplace}
          className={btnClass}
        >
          Find &amp; Replace…
        </Button>

        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={disabled}
          data-testid={`bulk-${variant}-trash`}
          onClick={onOpenTrashConfirm}
          className={btnClass}
        >
          Move to Trash…
        </Button>
      </>
    );
  };

  return (
    <>
      {/* Desktop contextual bulk bar (shown when >= 1 row selected) */}
      {selectedCount > 0 ? (
        <div className="hidden flex-col lg:flex">
          <div
            data-testid="browser-desktop-bulk-bar"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-primary/5 px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-semibold text-primary">
                {selectedCount}{" "}
                {mode === "cards"
                  ? selectedCount === 1
                    ? "Card"
                    : "Cards"
                  : selectedCount === 1
                    ? "Note"
                    : "Notes"}
              </span>
              {renderActionButtons("desktop")}
            </div>

            <button
              type="button"
              disabled={busy}
              data-testid="bulk-clear-selection"
              onClick={onClearSelection}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              Clear
            </button>
          </div>
          {renderInlinePopover()}
        </div>
      ) : null}

      {/* Main Results Table */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>

      {/* Mobile inline popover (when triggered from sticky bottom bar) */}
      {mobileSelectMode && activePopover && selectedCount > 0 ? (
        <div className="border-t border-border lg:hidden">{renderInlinePopover()}</div>
      ) : null}

      {/* Mobile sticky bottom bulk-action bar */}
      {mobileSelectMode ? (
        <div
          data-testid="browser-mobile-bulk-bar"
          className={cn(
            "sticky bottom-0 z-30 border-t border-border bg-card/95 px-3 py-2.5 shadow-lg backdrop-blur-xs lg:hidden",
            "pb-[max(0.625rem,env(safe-area-inset-bottom))]",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span
              data-testid="browser-mobile-selected-summary"
              className="text-xs font-semibold text-foreground"
            >
              {selectedCount}{" "}
              {mode === "cards"
                ? selectedCount === 1
                  ? "Card"
                  : "Cards"
                : selectedCount === 1
                  ? "Note"
                  : "Notes"}{" "}
              selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="browser-mobile-select-all"
                onClick={onSelectAll}
                className="min-h-11 rounded-md px-2.5 text-xs font-medium text-primary hover:bg-accent"
              >
                Toggle All
              </button>
              <button
                type="button"
                data-testid="browser-mobile-select-done"
                onClick={onExitMobileSelectMode}
                className="min-h-11 rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
              >
                Done
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {renderActionButtons("mobile")}
          </div>
        </div>
      ) : null}
    </>
  );
}
