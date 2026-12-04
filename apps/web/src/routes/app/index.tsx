import { DecksEmptyState } from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ADD_NOTE_PLACEHOLDER_NOTICE, renderAppRouterLink } from "../../components/app-navigation";

export const Route = createFileRoute("/app/")({
  component: DecksIndexPage,
});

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
        renderLink={renderAppRouterLink}
        onAddNote={() => setNotice(ADD_NOTE_PLACEHOLDER_NOTICE)}
      />
    </div>
  );
}
