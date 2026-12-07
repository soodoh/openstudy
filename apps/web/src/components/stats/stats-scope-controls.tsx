import { Button } from "@openstudy/ui";
import type { StatsScope } from "../../server/runtime-registry";

interface StatsScopeControlsProps {
  readonly scope: StatsScope;
  readonly decks: readonly { readonly id: string; readonly path: string }[];
  readonly onScopeChange: (scope: StatsScope) => void;
  /** Search scope needs Review history from the Instance; offline it is unavailable. */
  readonly searchAvailable?: boolean;
}

const inputClass =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function StatsScopeControls({
  scope,
  decks,
  onScopeChange,
  searchAvailable = true,
}: StatsScopeControlsProps) {
  const scopeValue = scope.kind === "deck" ? `deck:${scope.deckId}` : scope.kind;
  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)] sm:items-end">
      <div className="min-w-0">
        <label htmlFor="stats-scope" className="mb-1 block text-sm font-medium">
          Stats scope
        </label>
        <select
          id="stats-scope"
          className={inputClass}
          value={scopeValue}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "search") onScopeChange({ kind: "search", query: "" });
            else if (value === "collection") onScopeChange({ kind: "collection" });
            else onScopeChange({ kind: "deck", deckId: value.slice("deck:".length) });
          }}
        >
          <option value="collection">Collection</option>
          {searchAvailable ? <option value="search">Search</option> : null}
          <optgroup label="Decks (including subdecks)">
            {decks.map((deck) => (
              <option key={deck.id} value={`deck:${deck.id}`}>
                {deck.path}
              </option>
            ))}
            {scope.kind === "deck" && !decks.some((deck) => deck.id === scope.deckId) ? (
              <option value={scopeValue}>Unavailable Deck</option>
            ) : null}
          </optgroup>
        </select>
      </div>
      {scope.kind === "search" ? (
        <form
          key={scope.query}
          className="flex min-w-0 items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("query");
            if (typeof value === "string") onScopeChange({ kind: "search", query: value });
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor="stats-query" className="mb-1 block text-sm font-medium">
              Search query
            </label>
            <input
              id="stats-query"
              name="query"
              className={inputClass}
              defaultValue={scope.query}
              placeholder="e.g. tag:biology"
            />
          </div>
          <Button type="submit" className="h-10 shrink-0">
            Apply Search
          </Button>
        </form>
      ) : null}
    </div>
  );
}
