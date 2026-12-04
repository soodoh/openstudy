import { type AppShellLinkProps, DecksEmptyState } from "@openstudy/ui";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/app/")({
  component: DecksIndexPage,
});

function renderRouterLink({ to, children, ...rest }: AppShellLinkProps) {
  return (
    <Link to={to as never} {...rest}>
      {children}
    </Link>
  );
}

function DecksIndexPage() {
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            Dismiss
          </button>
        </div>
      ) : null}
      <DecksEmptyState
        renderLink={renderRouterLink}
        onAddNote={() =>
          setNotice("Note creation opens here once Note Types and the Note Editor are enabled.")
        }
      />
    </div>
  );
}
