import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  COMMAND_PALETTE_GROUPS,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  filterCommandPaletteItems,
} from "../lib/command-palette";
import { useModalFocusTrap } from "../lib/focus-trap";
import { getShortcutDefinition } from "../lib/shortcuts";
import type { ThemePreference } from "../lib/theme";
import { cn } from "../lib/utils";
import { BrowserIcon, XIcon } from "./icons";
import { ShortcutKeycaps } from "./shortcut-cheat-sheet-dialog";
import { useMacPlatform } from "./shortcut-provider";

export interface CommandPaletteDeckTarget {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly totalDue?: number;
}

export interface CommandPaletteFilteredDeckTarget {
  readonly id: string;
  readonly name: string;
  readonly reschedule: boolean;
  readonly remainingCount?: number;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly userRole?: "user" | "admin";
  readonly decks?: readonly CommandPaletteDeckTarget[];
  readonly filteredDecks?: readonly CommandPaletteFilteredDeckTarget[];
  readonly contextualActions?: readonly CommandPaletteItem[];
  readonly themePreference?: ThemePreference;
  readonly isMac?: boolean;
  readonly onNavigate?: (to: string) => void;
  readonly onSelectDeck?: (deckId: string) => void;
  readonly onSelectFilteredDeck?: (filteredDeckId: string) => void;
  readonly onAddNote?: () => void;
  readonly onSelectTheme?: (preference: ThemePreference) => void;
  readonly onOpenCheatSheet?: () => void;
}

const THEME_OPTIONS: readonly { readonly value: ThemePreference; readonly label: string }[] = [
  { value: "system", label: "Theme: System" },
  { value: "light", label: "Theme: Light" },
  { value: "dark", label: "Theme: Dark" },
];

export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) {
    return null;
  }
  return <CommandPaletteDialog {...props} />;
}

function CommandPaletteDialog({
  open,
  onClose,
  userRole = "user",
  decks = [],
  filteredDecks = [],
  contextualActions = [],
  themePreference,
  isMac: explicitIsMac,
  onNavigate,
  onSelectDeck,
  onSelectFilteredDeck,
  onAddNote,
  onSelectTheme,
  onOpenCheatSheet,
}: CommandPaletteProps) {
  const detectedIsMac = useMacPlatform();
  const isMac = explicitIsMac ?? detectedIsMac;

  const listboxId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: inputRef,
    onClose,
  });

  const allItems = useMemo<readonly CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [];

    // 1. Contextual Active Review / screen actions
    for (const action of contextualActions) {
      items.push(action);
    }

    // 2. Quick Actions
    if (onAddNote) {
      items.push({
        id: "action.add-note",
        group: "actions",
        label: "+ Add Note",
        subtitle: "Open Note composer",
        keywords: ["create", "new", "card"],
        shortcutId: "list.add_note",
        onSelect: onAddNote,
      });
    }
    if (onOpenCheatSheet) {
      items.push({
        id: "action.cheat-sheet",
        group: "actions",
        label: "Keyboard Shortcuts",
        subtitle: "View all keyboard bindings",
        keywords: ["help", "keys", "cheat sheet", "?"],
        shortcutId: "global.cheat_sheet",
        onSelect: onOpenCheatSheet,
      });
    }

    // 3. Navigation routes
    if (onNavigate) {
      items.push(
        {
          id: "nav.decks",
          group: "navigation",
          label: "Decks",
          subtitle: "Go to Decks home",
          keywords: ["home", "study", "tree"],
          shortcutId: "global.nav_decks",
          onSelect: () => onNavigate("/app"),
        },
        {
          id: "nav.browser",
          group: "navigation",
          label: "Browser",
          subtitle: "Search Cards & Notes",
          keywords: ["search", "cards", "notes", "table"],
          shortcutId: "global.nav_browser",
          onSelect: () => onNavigate("/app/browser"),
        },
        {
          id: "nav.stats",
          group: "navigation",
          label: "Stats",
          subtitle: "View study analytics",
          keywords: ["analytics", "retention", "heatmap"],
          shortcutId: "global.nav_stats",
          onSelect: () => onNavigate("/app/stats"),
        },
        {
          id: "nav.sync",
          group: "navigation",
          label: "Sync Hub",
          subtitle: "Offline & synchronization status",
          keywords: ["offline", "sync"],
          shortcutId: "global.nav_sync",
          onSelect: () => onNavigate("/app/sync"),
        },
        {
          id: "nav.trash",
          group: "navigation",
          label: "Trash",
          subtitle: "Restore or purge deleted items",
          keywords: ["deleted", "orphaned", "restore"],
          shortcutId: "global.nav_trash",
          onSelect: () => onNavigate("/app/trash"),
        },
        {
          id: "nav.note-types",
          group: "navigation",
          label: "Note Types",
          subtitle: "Manage fields & Card Templates",
          keywords: ["templates", "cloze", "fields"],
          onSelect: () => onNavigate("/app/note-types"),
        },
        {
          id: "nav.deck-presets",
          group: "navigation",
          label: "Deck Presets",
          subtitle: "Configure FSRS, daily limits & Easy Days",
          keywords: ["fsrs", "limits", "easy days", "scheduling"],
          onSelect: () => onNavigate("/app/deck-presets"),
        },
        {
          id: "nav.import-export",
          group: "navigation",
          label: "Import / Export",
          subtitle: "Anki .apkg and collection backups",
          keywords: ["apkg", "backup", "anki"],
          onSelect: () => onNavigate("/app/import-export"),
        },
        {
          id: "nav.settings",
          group: "navigation",
          label: "Settings",
          subtitle: "Study Day rollover, theme & preferences",
          keywords: ["preferences", "timezone", "rollover"],
          onSelect: () => onNavigate("/app/settings"),
        },
        {
          id: "nav.tokens",
          group: "navigation",
          label: "API Tokens",
          subtitle: "Manage personal access tokens",
          keywords: ["api", "token", "auth"],
          onSelect: () => onNavigate("/app/tokens"),
        },
      );
      if (userRole === "admin") {
        items.push({
          id: "nav.admin",
          group: "navigation",
          label: "Admin",
          subtitle: "Instance administration & invitations",
          keywords: ["users", "invitations", "instance"],
          onSelect: () => onNavigate("/app/admin"),
        });
      }
    }

    // 4. Quick Deck jump
    if (onSelectDeck) {
      for (const deck of decks) {
        const dueText =
          deck.totalDue !== undefined
            ? deck.totalDue > 0
              ? `${deck.totalDue} due`
              : "All caught up"
            : "Open Deck";
        items.push({
          id: `deck.${deck.id}`,
          group: "decks",
          label: deck.path || deck.name,
          subtitle: dueText,
          badge:
            deck.totalDue !== undefined && deck.totalDue > 0 ? `${deck.totalDue} due` : undefined,
          keywords: ["deck", "study", deck.name],
          onSelect: () => onSelectDeck(deck.id),
        });
      }
    }

    // 5. Quick Filtered Deck jump (#56 integration seam)
    if (onSelectFilteredDeck) {
      for (const fdeck of filteredDecks) {
        const modeLabel = fdeck.reschedule ? "Reschedule" : "Cram";
        const countLabel =
          fdeck.remainingCount !== undefined ? ` · ${fdeck.remainingCount} due` : "";
        items.push({
          id: `filtered-deck.${fdeck.id}`,
          group: "filtered_decks",
          label: fdeck.name,
          subtitle: `Filtered · ${modeLabel}${countLabel}`,
          badge: modeLabel,
          keywords: ["filtered", "custom study", modeLabel.toLowerCase()],
          onSelect: () => onSelectFilteredDeck(fdeck.id),
        });
      }
    }

    // 6. Theme switcher
    if (onSelectTheme) {
      for (const opt of THEME_OPTIONS) {
        items.push({
          id: `theme.${opt.value}`,
          group: "theme",
          label: opt.label,
          subtitle:
            themePreference === opt.value
              ? "Active color theme"
              : `Switch appearance to ${opt.value}`,
          badge: themePreference === opt.value ? "Active" : undefined,
          keywords: ["theme", "appearance", "color", opt.value],
          onSelect: () => onSelectTheme(opt.value),
        });
      }
    }

    return items;
  }, [
    contextualActions,
    onAddNote,
    onOpenCheatSheet,
    onNavigate,
    userRole,
    onSelectDeck,
    decks,
    onSelectFilteredDeck,
    filteredDecks,
    onSelectTheme,
    themePreference,
  ]);

  const filteredItems = useMemo(
    () => filterCommandPaletteItems(allItems, query),
    [allItems, query],
  );

  // Clamp activeIndex whenever filtered list shrinks
  useEffect(() => {
    setActiveIndex((prev) => {
      if (filteredItems.length === 0) {
        return 0;
      }
      return Math.min(prev, filteredItems.length - 1);
    });
  }, [filteredItems.length]);

  const groupedSections = useMemo(() => {
    if (query.trim().length > 0) {
      // When searching, show flat relevance-ranked results so top match is always index 0
      return filteredItems.length > 0
        ? [{ group: "results" as const, label: "Results", items: filteredItems }]
        : [];
    }
    const byGroup = new Map<CommandPaletteGroup, CommandPaletteItem[]>();
    for (const item of filteredItems) {
      const bucket = byGroup.get(item.group);
      if (bucket) {
        bucket.push(item);
      } else {
        byGroup.set(item.group, [item]);
      }
    }
    const sections: Array<{
      readonly group: CommandPaletteGroup;
      readonly label: string;
      readonly items: readonly CommandPaletteItem[];
    }> = [];
    for (const meta of COMMAND_PALETTE_GROUPS) {
      const bucket = byGroup.get(meta.group);
      if (bucket && bucket.length > 0) {
        sections.push({ group: meta.group, label: meta.label, items: bucket });
      }
    }
    return sections;
  }, [filteredItems, query]);

  // Flatten displayed order so activeIndex always aligns 1:1 with rendered DOM rows
  const orderedItems = useMemo(
    () => groupedSections.flatMap((section) => section.items),
    [groupedSections],
  );

  const activeItem = orderedItems[activeIndex] ?? null;

  // Keep active option scrolled into view
  useEffect(() => {
    if (!open || !activeItem || !listRef.current) {
      return;
    }
    const el = listRef.current.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex, activeItem]);

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    item.onSelect();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
      event.preventDefault();
      if (orderedItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % orderedItems.length);
      }
      return;
    }
    if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
      event.preventDefault();
      if (orderedItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + orderedItems.length) % orderedItems.length);
      }
      return;
    }
    if (event.key === "Enter" && activeItem) {
      event.preventDefault();
      executeItem(activeItem);
    }
  };

  if (!open) {
    return null;
  }

  let runningIndex = 0;

  return (
    <div
      data-testid="command-palette-backdrop"
      className="fixed inset-0 z-50 flex items-start justify-center p-3 pt-[10vh] sm:p-6 sm:pt-[12vh]"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close Command Palette backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        data-testid="command-palette-dialog"
        className="relative z-10 flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
          <BrowserIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeItem ? `${listboxId}-opt-${activeItem.id}` : undefined}
            aria-label="Type a command or search Decks"
            data-testid="command-palette-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Jump to a Deck, route, theme, or action…"
            className="min-h-10 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {query.length > 0 ? (
            <button
              type="button"
              aria-label="Clear Command Palette search"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <XIcon className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Close Command Palette"
            onClick={onClose}
            className="inline-flex min-h-8 items-center rounded border border-border bg-muted px-2 font-mono text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Esc
          </button>
        </div>

        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Command Palette results"
          data-testid="command-palette-listbox"
          className="flex-1 overflow-y-auto p-2"
        >
          {orderedItems.length === 0 ? (
            <p
              data-testid="command-palette-empty"
              className="py-10 text-center text-sm text-muted-foreground"
            >
              No matching commands or Decks.
            </p>
          ) : (
            groupedSections.map((section) => (
              <div key={section.group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {section.label}
                </div>
                {section.items.map((item) => {
                  const itemIndex = runningIndex++;
                  const isActive = itemIndex === activeIndex;
                  const shortcutDef = item.shortcutId
                    ? getShortcutDefinition(item.shortcutId)
                    : null;

                  return (
                    <button
                      key={item.id}
                      id={`${listboxId}-opt-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-palette-index={itemIndex}
                      data-testid={`command-palette-item-${item.id}`}
                      onMouseEnter={() => setActiveIndex(itemIndex)}
                      onClick={() => executeItem(item)}
                      className={cn(
                        "flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-accent text-accent-foreground"
                          : "text-foreground hover:bg-accent/60",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.label}</span>
                        {item.subtitle ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {item.badge ? (
                          <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground">
                            {item.badge}
                          </span>
                        ) : null}
                        {shortcutDef ? (
                          <ShortcutKeycaps
                            bindings={shortcutDef.bindings.slice(0, 1)}
                            isMac={isMac}
                          />
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
