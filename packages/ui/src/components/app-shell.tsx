import { cn } from "@openstudy/ui/lib/utils";
import { type ComponentType, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "./button";
import {
  BrowserIcon,
  ChevronUpDownIcon,
  DecksIcon,
  ImportExportIcon,
  NoteTypesIcon,
  PlusIcon,
  PresetsIcon,
  SidebarToggleIcon,
  StatsIcon,
  StudyIcon,
  SyncIcon,
  TrashIcon,
  UserIcon,
} from "./icons";

export interface AppShellUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "user" | "admin";
}

export interface AppShellLinkProps {
  readonly to: string;
  readonly className?: string;
  readonly role?: string;
  readonly "aria-current"?: "page";
  readonly "aria-label"?: string;
  readonly title?: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
}

export interface AppShellProps {
  readonly user: AppShellUser;
  readonly activePath: string;
  readonly children: ReactNode;
  /**
   * Hides desktop sidebar, mobile header, and mobile bottom tab bar while actively studying.
   */
  readonly distractionFree?: boolean;
  readonly onAddNote?: () => void;
  readonly onSignOut?: () => void;
  readonly signingOut?: boolean;
  readonly renderLink?: (props: AppShellLinkProps) => ReactNode;
}

interface NavItem {
  readonly label: string;
  readonly to: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly matchExact?: boolean;
  readonly matchPrefixes?: readonly string[];
}

const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { label: "Decks", to: "/app", icon: DecksIcon, matchExact: true, matchPrefixes: ["/app/decks"] },
  { label: "Browser", to: "/app/browser", icon: BrowserIcon },
  { label: "Stats", to: "/app/stats", icon: StatsIcon },
  { label: "Sync Hub", to: "/app/sync", icon: SyncIcon },
];

const UTILITY_NAV_ITEMS: readonly NavItem[] = [
  { label: "Trash", to: "/app/trash", icon: TrashIcon },
  { label: "Note Types", to: "/app/note-types", icon: NoteTypesIcon },
  { label: "Deck Presets", to: "/app/deck-presets", icon: PresetsIcon },
  { label: "Import / Export", to: "/app/import-export", icon: ImportExportIcon },
];

const MOBILE_TABS: readonly NavItem[] = [
  {
    label: "Decks",
    to: "/app",
    icon: DecksIcon,
    matchExact: true,
    matchPrefixes: ["/app/decks", "/app/browser", "/app/stats", "/app/trash"],
  },
  { label: "Study", to: "/app/study", icon: StudyIcon },
  { label: "Sync Hub", to: "/app/sync", icon: SyncIcon },
  {
    label: "User",
    to: "/app/user",
    icon: UserIcon,
    matchPrefixes: [
      "/app/settings",
      "/app/tokens",
      "/app/admin",
      "/app/note-types",
      "/app/deck-presets",
      "/app/import-export",
    ],
  },
];

function normalizePath(path: string): string {
  if (path.length > 1 && path.endsWith("/")) {
    return path.slice(0, -1);
  }
  return path;
}

function isItemActive(activePath: string, item: NavItem): boolean {
  const current = normalizePath(activePath);
  const target = normalizePath(item.to);
  if (item.matchExact) {
    if (current === target) {
      return true;
    }
  } else if (current === target || current.startsWith(`${target}/`)) {
    return true;
  }

  if (item.matchPrefixes) {
    return item.matchPrefixes.some((prefix) => {
      const normalized = normalizePath(prefix);
      return current === normalized || current.startsWith(`${normalized}/`);
    });
  }

  return false;
}

function getInitials(name: string, email: string): string {
  const source = name.trim() || email.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase() || "OS";
}

export function defaultAppShellRenderLink({ to, children, ...rest }: AppShellLinkProps): ReactNode {
  return (
    <a href={to} {...rest}>
      {children}
    </a>
  );
}

export function AppShell({
  user,
  activePath,
  children,
  distractionFree = false,
  onAddNote,
  onSignOut,
  signingOut = false,
  renderLink = defaultAppShellRenderLink,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuId = useId();
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userMenuTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!userMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!userMenuRef.current?.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setUserMenuOpen(false);
        userMenuTriggerRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [userMenuOpen]);

  const normalizedActivePath = normalizePath(activePath);
  const showMobileAddNote =
    normalizedActivePath === "/app" || normalizedActivePath === "/app/browser";

  return (
    <div
      data-distraction-free={distractionFree ? "true" : "false"}
      className={cn(
        "flex min-h-screen flex-col bg-background text-foreground",
        !distractionFree && "md:flex-row",
      )}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to main content
      </a>

      {/* Desktop collapsible sidebar */}
      {!distractionFree ? (
        <aside
          aria-label="Navigation sidebar"
          data-collapsed={collapsed ? "true" : "false"}
          className={cn(
            "hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-150 md:flex md:h-screen md:sticky md:top-0",
            collapsed ? "w-16" : "w-64",
          )}
        >
          <div
            className={cn(
              "flex h-14 items-center border-b border-sidebar-border px-3",
              collapsed ? "justify-center" : "justify-between",
            )}
          >
            {!collapsed ? (
              <span className="text-sm font-semibold tracking-tight text-sidebar-foreground">
                OpenStudy
              </span>
            ) : null}
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed((prev) => !prev)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <SidebarToggleIcon collapsed={collapsed} />
            </button>
          </div>

          <div className="p-3">
            <Button
              type="button"
              className={cn("w-full", collapsed ? "px-0" : "justify-start")}
              aria-label={collapsed ? "+ Add Note" : undefined}
              title="+ Add Note"
              onClick={onAddNote}
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              {!collapsed ? <span>+ Add Note</span> : <span className="sr-only">+ Add Note</span>}
            </Button>
          </div>

          <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-2 pb-4">
            <nav aria-label="Primary navigation" className="flex flex-col gap-1">
              {PRIMARY_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isItemActive(activePath, item);
                return (
                  <div key={item.to}>
                    {renderLink({
                      to: item.to,
                      "aria-current": active ? "page" : undefined,
                      "aria-label": collapsed ? item.label : undefined,
                      title: collapsed ? item.label : undefined,
                      className: cn(
                        "flex min-h-10 items-center gap-3 rounded-md px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        collapsed && "justify-center px-0",
                        active
                          ? "bg-sidebar-accent text-sidebar-accent-foreground"
                          : "text-sidebar-foreground/85 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                      ),
                      children: (
                        <>
                          <Icon className="h-4 w-4 shrink-0" />
                          {!collapsed ? (
                            <span className="flex-1 truncate">{item.label}</span>
                          ) : null}
                        </>
                      ),
                    })}
                  </div>
                );
              })}
            </nav>

            <div className="flex flex-col gap-1">
              {!collapsed ? (
                <span className="px-2.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Collection
                </span>
              ) : (
                <hr className="mx-2 border-sidebar-border" />
              )}
              <nav aria-label="Collection utilities" className="flex flex-col gap-1">
                {UTILITY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = isItemActive(activePath, item);
                  return (
                    <div key={item.to}>
                      {renderLink({
                        to: item.to,
                        "aria-current": active ? "page" : undefined,
                        "aria-label": collapsed ? item.label : undefined,
                        title: collapsed ? item.label : undefined,
                        className: cn(
                          "flex min-h-9 items-center gap-3 rounded-md px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          collapsed && "justify-center px-0",
                          active
                            ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                            : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                        ),
                        children: (
                          <>
                            <Icon className="h-4 w-4 shrink-0" />
                            {!collapsed ? <span className="truncate">{item.label}</span> : null}
                          </>
                        ),
                      })}
                    </div>
                  );
                })}
              </nav>
            </div>
          </div>

          {/* Footer User menu */}
          <div ref={userMenuRef} className="relative border-t border-sidebar-border p-2">
            {userMenuOpen ? (
              <div
                id={userMenuId}
                role="menu"
                aria-label="User options"
                className={cn(
                  "absolute bottom-full z-40 mb-2 w-56 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg",
                  collapsed ? "left-2" : "right-2 left-2 w-auto",
                )}
              >
                <div className="border-b border-border px-2.5 py-2">
                  <p className="truncate text-sm font-medium">{user.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                </div>
                <div className="mt-1 flex flex-col gap-0.5">
                  {renderLink({
                    to: "/app/settings",
                    role: "menuitem",
                    onClick: () => setUserMenuOpen(false),
                    className:
                      "flex min-h-9 items-center rounded-md px-2.5 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    children: "Settings",
                  })}
                  {renderLink({
                    to: "/app/tokens",
                    role: "menuitem",
                    onClick: () => setUserMenuOpen(false),
                    className:
                      "flex min-h-9 items-center rounded-md px-2.5 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    children: "API Tokens",
                  })}
                  {user.role === "admin"
                    ? renderLink({
                        to: "/app/admin",
                        role: "menuitem",
                        onClick: () => setUserMenuOpen(false),
                        className:
                          "flex min-h-9 items-center rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        children: "Admin",
                      })
                    : null}
                </div>
                <div className="mt-1 border-t border-border pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={signingOut}
                    onClick={() => {
                      setUserMenuOpen(false);
                      onSignOut?.();
                    }}
                    className="flex min-h-9 w-full items-center rounded-md px-2.5 py-1.5 text-left text-sm text-destructive-text hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {signingOut ? "Signing out…" : "Sign out"}
                  </button>
                </div>
              </div>
            ) : null}

            <button
              ref={userMenuTriggerRef}
              type="button"
              aria-label={`User menu for ${user.name}`}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-controls={userMenuOpen ? userMenuId : undefined}
              onClick={() => setUserMenuOpen((open) => !open)}
              className={cn(
                "flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                collapsed && "justify-center px-0",
              )}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">
                {getInitials(user.name, user.email)}
              </span>
              {!collapsed ? (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium leading-tight">
                      {user.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {user.email}
                    </span>
                  </span>
                  <ChevronUpDownIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                </>
              ) : null}
            </button>
          </div>
        </aside>
      ) : null}

      {/* Mobile top bar */}
      {!distractionFree ? (
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-background/95 px-4 backdrop-blur-xs md:hidden">
          <span className="text-base font-semibold tracking-tight">OpenStudy</span>
          {showMobileAddNote ? (
            <Button type="button" size="sm" className="min-h-11 px-3" onClick={onAddNote}>
              <PlusIcon className="h-4 w-4" />
              <span>+ Add Note</span>
            </Button>
          ) : null}
        </header>
      ) : null}

      {/* Main content area */}
      <main
        id="main-content"
        tabIndex={-1}
        className={cn("flex-1 focus:outline-none", !distractionFree && "pb-20 md:pb-0")}
      >
        <div
          className={cn(
            "w-full",
            !distractionFree && "mx-auto max-w-5xl px-4 py-6 sm:px-6 md:py-8",
          )}
        >
          {children}
        </div>
      </main>

      {/* Mobile 4-tab bottom navigation bar */}
      {!distractionFree ? (
        <nav
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xs md:hidden"
        >
          {MOBILE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = isItemActive(activePath, tab);
            return (
              <div key={tab.to} className="flex flex-1">
                {renderLink({
                  to: tab.to,
                  "aria-current": active ? "page" : undefined,
                  className: cn(
                    "flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-1 px-2 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                  ),
                  children: (
                    <>
                      <span className="relative flex items-center justify-center">
                        <Icon className="h-5 w-5" />
                      </span>
                      <span>{tab.label}</span>
                    </>
                  ),
                })}
              </div>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
