import {
  type CollectionSnapshot,
  type Deck,
  type PendingDeckChange,
  resolveDeckPath,
} from "@openstudy/domain";

type DeckChangePayload = PendingDeckChange["command"]["payload"];

export function deckPathLookup(decks: readonly Deck[]): ReadonlyMap<string, string> {
  const byId = new Map(decks.map((deck) => [deck.id, deck]));
  return new Map(decks.map(({ id }) => [id, resolveDeckPath(id, byId)]));
}

function place(parentDeckId: string | null, deckPaths?: ReadonlyMap<string, string>): string {
  if (parentDeckId === null) return "the top level";
  return deckPaths?.get(parentDeckId) ?? "another Deck";
}

export function DeckChangeAttempt({
  payload: { id, change },
  deckPaths,
}: {
  readonly payload: DeckChangePayload;
  readonly deckPaths?: ReadonlyMap<string, string>;
}) {
  switch (change.kind) {
    case "create":
      return (
        <p>
          Create “{change.name}” under {place(change.parentDeckId, deckPaths)}.
        </p>
      );
    case "rename":
      return (
        <p>
          Rename “{change.before}” to “{change.name}”.
        </p>
      );
    case "move":
      return (
        <p>
          Move {deckPaths?.get(id) ?? "this Deck"} from {place(change.before, deckPaths)} to{" "}
          {place(change.parentDeckId, deckPaths)}, with its subdecks.
        </p>
      );
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

export function DeckInstanceValue({
  payload: { id, change },
  canonical,
}: {
  readonly payload: DeckChangePayload;
  readonly canonical: Pick<CollectionSnapshot, "decks">;
}) {
  const deckPaths = deckPathLookup(canonical.decks);
  const active = (deckId: string | null) =>
    deckId === null ||
    canonical.decks.some((deck) => deck.id === deckId && deck.trashedAt === null);
  if (change.kind === "create") {
    return active(change.parentDeckId) ? (
      <p>Parent Deck: {place(change.parentDeckId, deckPaths)}.</p>
    ) : (
      <p>The parent Deck was deleted or moved to Trash.</p>
    );
  }
  const deck = canonical.decks.find((row) => row.id === id && row.trashedAt === null);
  if (!deck) return <p>This Deck was deleted or moved to Trash.</p>;
  return change.kind === "rename" ? (
    <p>Named “{deck.name}”.</p>
  ) : (
    <p>Currently at “{deckPaths.get(id)}”.</p>
  );
}
