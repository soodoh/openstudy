import { buildDeckTree, type DeckTreeInput, type DeckTreeNode } from "@openstudy/domain";
import { useState } from "react";
import { DeckTree, type DeckTreeItem, type DeckTreeItemCounts } from "./deck-tree";

interface RawStoryDeck extends DeckTreeInput {
  readonly isDefault?: boolean;
  readonly counts: DeckTreeItemCounts;
}

const INITIAL_DECKS: RawStoryDeck[] = [
  {
    id: "deck-default",
    parentDeckId: null,
    name: "Default",
    isDefault: true,
    counts: { newCount: 0, learnCount: 0, dueCount: 0, totalCards: 0 },
  },
  {
    id: "deck-lang",
    parentDeckId: null,
    name: "Languages",
    counts: { newCount: 10, learnCount: 2, dueCount: 3, totalCards: 25 },
  },
  {
    id: "deck-jp",
    parentDeckId: "deck-lang",
    name: "Japanese",
    counts: { newCount: 10, learnCount: 2, dueCount: 3, totalCards: 25 },
  },
  {
    id: "deck-vocab",
    parentDeckId: "deck-jp",
    name: "Vocab",
    counts: { newCount: 10, learnCount: 1, dueCount: 2, totalCards: 15 },
  },
];

function toTreeItems(rawDecks: readonly RawStoryDeck[]): DeckTreeItem[] {
  const tree = buildDeckTree(rawDecks);
  const out: DeckTreeItem[] = [];
  function walk(nodes: readonly DeckTreeNode<RawStoryDeck>[]) {
    for (const node of nodes) {
      out.push({
        id: node.deck.id,
        parentDeckId: node.deck.parentDeckId,
        name: node.deck.name,
        path: node.path,
        depth: node.depth,
        hasChildren: node.children.length > 0,
        isDefault: node.deck.isDefault,
        counts: node.deck.counts,
      });
      walk(node.children);
    }
  }
  walk(tree);
  return out;
}

export function InteractiveHierarchy() {
  const [rawDecks, setRawDecks] = useState<RawStoryDeck[]>(INITIAL_DECKS);
  const [selectedDeckId, setSelectedDeckId] = useState<string>("none");
  const [counter, setCounter] = useState(1);

  const items = toTreeItems(rawDecks);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Selected deck: <span data-testid="selected-deck-id">{selectedDeckId}</span>
      </div>
      <DeckTree
        decks={items}
        onSelectDeck={(deckId) => setSelectedDeckId(deckId)}
        onAddNote={(deckId) => setSelectedDeckId(`add-note:${deckId ?? "default"}`)}
        onCreateDeck={({ name, parentDeckId }) => {
          const nextId = `deck-new-${counter}`;
          setCounter((c) => c + 1);
          setRawDecks((prev) => [
            ...prev,
            {
              id: nextId,
              parentDeckId,
              name,
              counts: { newCount: 0, learnCount: 0, dueCount: 0, totalCards: 0 },
            },
          ]);
        }}
        onRenameDeck={({ deckId, name }) => {
          setRawDecks((prev) =>
            prev.map((deck) => (deck.id === deckId ? { ...deck, name } : deck)),
          );
        }}
        onMoveDeck={({ deckId, parentDeckId }) => {
          setRawDecks((prev) =>
            prev.map((deck) => (deck.id === deckId ? { ...deck, parentDeckId } : deck)),
          );
        }}
      />
    </div>
  );
}
