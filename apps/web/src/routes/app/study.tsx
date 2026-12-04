import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/app/study")({
  component: StudyPlaceholderPage,
});

function StudyPlaceholderPage() {
  return (
    <section aria-labelledby="study-heading" className="space-y-4">
      <div>
        <h1 id="study-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          All caught up
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          No due Cards in your Collection right now.
        </p>
      </div>
      <div className="rounded-xl border border-dashed border-border bg-card p-6">
        <Link
          to="/app"
          className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Back to Decks
        </Link>
      </div>
    </section>
  );
}
