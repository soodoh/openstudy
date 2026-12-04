import type { ReactNode } from "react";
import type { AppShellLinkProps } from "./app-shell";
import { Button } from "./button";
import { DecksIcon, PlusIcon } from "./icons";

export interface DecksEmptyStateProps {
  readonly onAddNote?: () => void;
  readonly renderLink?: (props: AppShellLinkProps) => ReactNode;
}

function defaultRenderLink({ to, children, ...rest }: AppShellLinkProps): ReactNode {
  return (
    <a href={to} {...rest}>
      {children}
    </a>
  );
}

export function DecksEmptyState({
  onAddNote,
  renderLink = defaultRenderLink,
}: DecksEmptyStateProps) {
  return (
    <section aria-labelledby="decks-heading" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 id="decks-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Decks
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your Collection is ready. Create your first Note or import an Anki deck to start
            studying.
          </p>
        </div>
      </div>

      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card px-6 py-14 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
          <DecksIcon className="h-6 w-6" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-card-foreground">No decks yet</h2>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">
          Organize your Notes into Decks, set optional Exam Deadlines, and study offline across your
          devices.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button type="button" className="min-h-11" onClick={onAddNote}>
            <PlusIcon className="h-4 w-4" />
            <span>Add Note</span>
          </Button>
          {renderLink({
            to: "/app/import-export",
            className:
              "inline-flex min-h-11 items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            children: "Import / Export",
          })}
        </div>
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
    </section>
  );
}
