import {
  type BrowserMode,
  type SearchFilterChip,
  type SearchIsState,
  setExclusiveSearchFilterChip,
  toggleSearchFilterChip,
} from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";
import {
  BROWSER_QUICK_STATES,
  type BrowserDeckFacetItem,
  type BrowserSidebarFacets,
  type BrowserTagFacetItem,
} from "./browser-types";
import { ChevronDownIcon, ChevronRightIcon, TrashIcon, XIcon } from "./icons";

export interface BrowserFilterSidebarProps {
  readonly mode: BrowserMode;
  readonly query: string;
  readonly chips: readonly SearchFilterChip[];
  readonly facets: BrowserSidebarFacets;
  readonly collapsed: boolean;
  readonly mobileOpen: boolean;
  readonly trashHref?: string;
  readonly onNavigateTrash?: () => void;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onCloseMobile: () => void;
}

function isDeckFacetVisible(
  deck: BrowserDeckFacetItem,
  collapsedDeckPaths: ReadonlySet<string>,
): boolean {
  for (const collapsedPath of collapsedDeckPaths) {
    if (deck.path.startsWith(`${collapsedPath}::`)) {
      return false;
    }
  }
  return true;
}

export function BrowserFilterSidebar({
  mode,
  query,
  chips,
  facets,
  collapsed,
  mobileOpen,
  trashHref = "/app/trash",
  onNavigateTrash,
  onQueryChange,
  onCloseMobile,
}: BrowserFilterSidebarProps) {
  const [collapsedDeckPaths, setCollapsedDeckPaths] = useState<Set<string>>(() => new Set());
  const [collapsedTagPaths, setCollapsedTagPaths] = useState<Set<string>>(() => new Set());
  const [isDesktopViewport, setIsDesktopViewport] = useState(false);
  const mobileDialogRef = useRef<HTMLElement | null>(null);
  const onCloseMobileRef = useRef(onCloseMobile);
  onCloseMobileRef.current = onCloseMobile;

  useEffect(() => {
    if (!mobileOpen || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mediaQuery = window.matchMedia("(min-width: 1024px)");
    const syncViewport = (matches: boolean) => {
      setIsDesktopViewport(matches);
      if (matches) {
        onCloseMobileRef.current();
      }
    };
    syncViewport(mediaQuery.matches);
    const handleChange = (event: MediaQueryListEvent) => {
      syncViewport(event.matches);
    };
    mediaQuery.addEventListener("change", handleChange);
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [mobileOpen]);

  useModalFocusTrap({
    open: mobileOpen && !isDesktopViewport,
    containerRef: mobileDialogRef,
    onClose: onCloseMobile,
  });

  const activeFilters = useMemo(() => {
    const decks = new Set<string>();
    const tags = new Set<string>();
    let untagged = false;
    const noteTypes = new Set<string>();
    const states = new Set<SearchIsState>();

    for (const chip of chips) {
      if (chip.kind !== "predicate" || chip.negated) {
        continue;
      }
      switch (chip.predicate.type) {
        case "deck":
          decks.add(chip.predicate.path.toLowerCase());
          break;
        case "tag":
          tags.add(chip.predicate.tag.toLowerCase());
          break;
        case "tag_none":
          untagged = true;
          break;
        case "note_type":
          noteTypes.add(chip.predicate.name.toLowerCase());
          break;
        case "is":
          states.add(chip.predicate.state);
          break;
        default:
          break;
      }
    }

    return { decks, tags, untagged, noteTypes, states };
  }, [chips]);

  const toggleDeckCollapse = (path: string) => {
    setCollapsedDeckPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const toggleTagCollapse = (fullTag: string) => {
    setCollapsedTagPaths((prev) => {
      const next = new Set(prev);
      if (next.has(fullTag)) {
        next.delete(fullTag);
      } else {
        next.add(fullTag);
      }
      return next;
    });
  };

  const renderTagNodes = (nodes: readonly BrowserTagFacetItem[]) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = collapsedTagPaths.has(node.fullTag);
      const isActive = activeFilters.tags.has(node.fullTag.toLowerCase());
      const count = mode === "cards" ? node.cardCount : node.noteCount;

      return (
        <div key={node.fullTag}>
          <div
            className="flex items-center gap-0.5"
            style={{ paddingLeft: `${node.depth * 14}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={`${isCollapsed ? "Expand" : "Collapse"} tag ${node.fullTag}`}
                onClick={() => toggleTagCollapse(node.fullTag)}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                {isCollapsed ? (
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDownIcon className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-block h-7 w-7 shrink-0" />
            )}
            <button
              type="button"
              data-testid={`browser-sidebar-tag-${node.fullTag}`}
              aria-pressed={isActive}
              onClick={() =>
                onQueryChange(
                  toggleSearchFilterChip(query, {
                    predicate: { type: "tag", tag: node.fullTag },
                  }),
                )
              }
              className={cn(
                "flex min-h-9 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                isActive
                  ? "bg-primary/15 font-semibold text-primary"
                  : "text-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <span className="truncate font-mono">{node.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{count}</span>
            </button>
          </div>
          {hasChildren && !isCollapsed ? renderTagNodes(node.children) : null}
        </div>
      );
    });

  const sidebarBody = (
    <div className="flex h-full flex-col overflow-y-auto px-3 py-3 text-sm">
      <div className="space-y-5">
        {/* Quick States */}
        <section aria-labelledby="browser-sidebar-states-heading" className="space-y-1.5">
          <h2
            id="browser-sidebar-states-heading"
            className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
          >
            States
          </h2>
          <div className="space-y-0.5">
            {BROWSER_QUICK_STATES.map(({ state, label }) => {
              const isActive = activeFilters.states.has(state);
              const count = facets.states[state] ?? 0;
              return (
                <button
                  key={state}
                  type="button"
                  data-testid={`browser-sidebar-state-${state}`}
                  aria-pressed={isActive}
                  onClick={() =>
                    onQueryChange(
                      toggleSearchFilterChip(query, {
                        predicate: { type: "is", state },
                      }),
                    )
                  }
                  className={cn(
                    "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-xs transition-colors",
                    isActive
                      ? "bg-primary/15 font-semibold text-primary"
                      : "text-foreground hover:bg-accent hover:text-accent-foreground",
                  )}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{count}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Decks Tree */}
        <section aria-labelledby="browser-sidebar-decks-heading" className="space-y-1.5">
          <h2
            id="browser-sidebar-decks-heading"
            className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
          >
            Decks
          </h2>
          <div className="space-y-0.5">
            {facets.decks
              .filter((deck) => isDeckFacetVisible(deck, collapsedDeckPaths))
              .map((deck) => {
                const isCollapsed = collapsedDeckPaths.has(deck.path);
                const isActive = activeFilters.decks.has(deck.path.toLowerCase());
                const count = mode === "cards" ? deck.cardCount : deck.noteCount;

                return (
                  <div
                    key={deck.id}
                    className="flex items-center gap-0.5"
                    style={{ paddingLeft: `${deck.depth * 14}px` }}
                  >
                    {deck.hasChildren ? (
                      <button
                        type="button"
                        aria-label={`${isCollapsed ? "Expand" : "Collapse"} deck ${deck.path}`}
                        onClick={() => toggleDeckCollapse(deck.path)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                      >
                        {isCollapsed ? (
                          <ChevronRightIcon className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDownIcon className="h-3.5 w-3.5" />
                        )}
                      </button>
                    ) : (
                      <span className="inline-block h-7 w-7 shrink-0" />
                    )}
                    <button
                      type="button"
                      data-testid={`browser-sidebar-deck-${deck.id}`}
                      aria-pressed={isActive}
                      onClick={() =>
                        onQueryChange(
                          setExclusiveSearchFilterChip(query, {
                            type: "deck",
                            path: deck.path,
                            exact: false,
                          }),
                        )
                      }
                      className={cn(
                        "flex min-h-9 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                        isActive
                          ? "bg-primary/15 font-semibold text-primary"
                          : "text-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      <span className="truncate">{deck.name}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                        {count}
                      </span>
                    </button>
                  </div>
                );
              })}
          </div>
        </section>

        {/* Note Types */}
        <section aria-labelledby="browser-sidebar-notetypes-heading" className="space-y-1.5">
          <h2
            id="browser-sidebar-notetypes-heading"
            className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
          >
            Note Types
          </h2>
          <div className="space-y-0.5">
            {facets.noteTypes.map((nt) => {
              const isActive = activeFilters.noteTypes.has(nt.name.toLowerCase());
              const count = mode === "cards" ? nt.cardCount : nt.noteCount;
              return (
                <button
                  key={nt.id}
                  type="button"
                  data-testid={`browser-sidebar-notetype-${nt.id}`}
                  aria-pressed={isActive}
                  onClick={() =>
                    onQueryChange(
                      setExclusiveSearchFilterChip(query, {
                        type: "note_type",
                        name: nt.name,
                      }),
                    )
                  }
                  className={cn(
                    "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-xs transition-colors",
                    isActive
                      ? "bg-primary/15 font-semibold text-primary"
                      : "text-foreground hover:bg-accent hover:text-accent-foreground",
                  )}
                >
                  <span className="truncate">{nt.name}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Tags Tree */}
        <section aria-labelledby="browser-sidebar-tags-heading" className="space-y-1.5">
          <h2
            id="browser-sidebar-tags-heading"
            className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
          >
            Tags
          </h2>
          <div className="space-y-0.5">
            <button
              type="button"
              data-testid="browser-sidebar-tag-none"
              aria-pressed={activeFilters.untagged}
              onClick={() =>
                onQueryChange(
                  toggleSearchFilterChip(query, {
                    predicate: { type: "tag_none" },
                  }),
                )
              }
              className={cn(
                "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-xs transition-colors",
                activeFilters.untagged
                  ? "bg-primary/15 font-semibold text-primary"
                  : "text-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <span className="italic">Untagged</span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {mode === "cards" ? facets.untaggedCardCount : facets.untaggedNoteCount}
              </span>
            </button>
            {facets.tags.length > 0 ? (
              renderTagNodes(facets.tags)
            ) : (
              <p className="px-2.5 py-1 text-xs text-muted-foreground">No Tags yet.</p>
            )}
          </div>
        </section>
      </div>

      {/* Trash Navigation Link */}
      <div className="mt-6 border-t border-border pt-3">
        {onNavigateTrash ? (
          <button
            type="button"
            data-testid="browser-sidebar-trash-link"
            onClick={() => {
              onCloseMobile();
              onNavigateTrash();
            }}
            className="flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <TrashIcon className="h-4 w-4" />
            <span>Open Trash</span>
          </button>
        ) : (
          <a
            href={trashHref}
            data-testid="browser-sidebar-trash-link"
            className="flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <TrashIcon className="h-4 w-4" />
            <span>Open Trash</span>
          </a>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop collapsible sidebar */}
      {!collapsed ? (
        <aside
          aria-label="Filter Sidebar"
          data-testid="browser-filter-sidebar"
          className="hidden w-64 shrink-0 border-r border-border bg-card/60 lg:block"
        >
          {sidebarBody}
        </aside>
      ) : null}

      {/* Mobile slide-over Filter Sidebar */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close Filter Sidebar backdrop"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/50"
          />
          <aside
            ref={mobileDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Filter Sidebar"
            tabIndex={-1}
            data-testid="browser-filter-sidebar-mobile"
            className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-border bg-card shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <span className="text-sm font-semibold">Filters</span>
              <button
                type="button"
                aria-label="Close Filters"
                onClick={onCloseMobile}
                className="inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{sidebarBody}</div>
          </aside>
        </div>
      ) : null}
    </>
  );
}
