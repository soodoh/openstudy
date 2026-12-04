import { createFileRoute, Link } from "@tanstack/react-router";
import { useCollectionWorkspace } from "../../components/collection-workspace-context";

export const Route = createFileRoute("/app/study")({
  validateSearch: (search: Record<string, unknown>): { readonly deckId?: string } => ({
    deckId:
      typeof search.deckId === "string" && search.deckId.length > 0 ? search.deckId : undefined,
  }),
  component: StudyPlaceholderPage,
});

function StudyPlaceholderPage() {
  const { deckId } = Route.useSearch();
  const { overview } = useCollectionWorkspace();
  const selectedDeck = deckId ? overview?.decks.find((deck) => deck.id === deckId) : undefined;
  const dueTotal = selectedDeck
    ? selectedDeck.counts.newCount + selectedDeck.counts.learnCount + selectedDeck.counts.dueCount
    : 0;

  return (
    <section aria-labelledby="study-heading" className="space-y-4">
      <div>
        <h1 id="study-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {selectedDeck ? selectedDeck.path : "All caught up"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {selectedDeck
            ? dueTotal > 0
              ? `${selectedDeck.counts.newCount} New · ${selectedDeck.counts.learnCount} Learn · ${selectedDeck.counts.dueCount} Due ready for Active Review.`
              : "No due Cards in this Deck right now."
            : "No due Cards in your Collection right now."}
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
