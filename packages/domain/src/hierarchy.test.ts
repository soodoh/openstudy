import { describe, expect, test } from "bun:test";
import {
  activeDeckSet,
  buildDeckTree,
  canonicalizeTagKey,
  computeSortFieldNormalized,
  deckSubtreeIds,
  formatDeckPath,
  getDeckAncestorIds,
  HIERARCHY_DELIMITER,
  isTagMatchOrDescendant,
  normalizeDeckSegment,
  normalizeSortField,
  normalizeTag,
  normalizeTagList,
  parseDeckPath,
  resolveDeckPath,
  resolveSortField,
  splitHierarchyPath,
  wouldCreateDeckCycle,
} from "./index";

describe("@openstudy/domain hierarchy & deck tree helpers", () => {
  test("parses and formats :: deck paths while normalizing individual segments", () => {
    expect(HIERARCHY_DELIMITER).toBe("::");
    expect(splitHierarchyPath("Languages::Japanese::Vocab")).toEqual([
      "Languages",
      "Japanese",
      "Vocab",
    ]);
    expect(parseDeckPath("  Languages :: Japanese :: :: Vocab  ")).toEqual([
      "Languages",
      "Japanese",
      "Vocab",
    ]);
    expect(formatDeckPath(["Languages", "Japanese", "Vocab"])).toBe("Languages::Japanese::Vocab");
    expect(normalizeDeckSegment("  Biology 101  ")).toBe("Biology 101");
    expect(normalizeDeckSegment("   ")).toBeNull();
    expect(normalizeDeckSegment("Bad::Segment")).toBeNull();
  });

  test("resolves full :: deck paths, ancestor chains, and detects move cycles", () => {
    const decks = new Map([
      ["d-root", { id: "d-root", parentDeckId: null, name: "Languages" }],
      ["d-jp", { id: "d-jp", parentDeckId: "d-root", name: "Japanese" }],
      ["d-vocab", { id: "d-vocab", parentDeckId: "d-jp", name: "Vocab" }],
      ["d-math", { id: "d-math", parentDeckId: null, name: "Math" }],
    ]);

    expect(resolveDeckPath("d-vocab", decks)).toBe("Languages::Japanese::Vocab");
    expect(resolveDeckPath("d-root", decks)).toBe("Languages");
    expect(getDeckAncestorIds("d-vocab", decks)).toEqual(["d-root", "d-jp"]);
    expect(getDeckAncestorIds("d-root", decks)).toEqual([]);

    // Moving a deck under itself or any descendant is a cycle
    expect(wouldCreateDeckCycle("d-root", "d-root", decks)).toBe(true);
    expect(wouldCreateDeckCycle("d-root", "d-jp", decks)).toBe(true);
    expect(wouldCreateDeckCycle("d-root", "d-vocab", decks)).toBe(true);
    // Moving under an unrelated branch or to root is safe
    expect(wouldCreateDeckCycle("d-jp", "d-math", decks)).toBe(false);
    expect(wouldCreateDeckCycle("d-vocab", null, decks)).toBe(false);
  });

  test("builds a deterministically sorted hierarchical deck tree excluding trashed decks by default", () => {
    const tree = buildDeckTree([
      { id: "d-2", parentDeckId: null, name: "Spanish", trashedAt: null },
      { id: "d-1", parentDeckId: null, name: "Japanese", trashedAt: null },
      { id: "d-1b", parentDeckId: "d-1", name: "Kanji", trashedAt: null },
      { id: "d-1a", parentDeckId: "d-1", name: "Grammar", trashedAt: null },
      { id: "d-trash", parentDeckId: "d-1", name: "Deleted", trashedAt: 1700000000000 },
    ]);

    expect(tree.map((n) => n.deck.name)).toEqual(["Japanese", "Spanish"]);
    expect(tree[0]?.path).toBe("Japanese");
    expect(tree[0]?.children.map((n) => n.path)).toEqual(["Japanese::Grammar", "Japanese::Kanji"]);
  });
});

describe("@openstudy/domain tag normalization & sort-field normalization", () => {
  test("normalizes hierarchical tags, rejects embedded whitespace, and deduplicates case-insensitively", () => {
    expect(normalizeTag("  Languages::Japanese::JLPT-N5  ")).toBe("Languages::Japanese::JLPT-N5");
    expect(normalizeTag("languages::::vocab")).toBe("languages::vocab");
    expect(normalizeTag("   ")).toBeNull();
    expect(normalizeTag("has space")).toBeNull();
    expect(normalizeTag("Languages::has space")).toBeNull();

    expect(canonicalizeTagKey("Languages::Japanese")).toBe("languages::japanese");

    expect(
      normalizeTagList([
        "Languages::Japanese",
        "languages::japanese",
        "JLPT::N5",
        "jlpt::n5",
        "  ",
        "leech",
      ]),
    ).toEqual(["Languages::Japanese", "JLPT::N5", "leech"]);
  });

  test("matches hierarchical tag prefixes on segment boundaries case-insensitively", () => {
    expect(isTagMatchOrDescendant("Languages::Japanese::Vocab", "languages")).toBe(true);
    expect(isTagMatchOrDescendant("Languages::Japanese::Vocab", "LANGUAGES::JAPANESE")).toBe(true);
    expect(isTagMatchOrDescendant("Languages::Japanese::Vocab", "languages::japanese::vocab")).toBe(
      true,
    );
    expect(isTagMatchOrDescendant("Languages::Japanese", "languages::japan")).toBe(false);
    expect(isTagMatchOrDescendant("Languages", "languages::japanese")).toBe(false);
  });

  test("normalizes HTML sort fields for advisory duplicate detection", () => {
    expect(normalizeSortField("  <div>Hello   <b>World</b>&nbsp;!</div> ")).toBe("hello world !");
    expect(normalizeSortField("Café &amp; Tea")).toBe("café & tea");
  });
});

describe("Deck subtree, sort field, and active Deck set", () => {
  const deck = (
    id: string,
    parentDeckId: string | null,
    trashedAt: number | null = null,
    isDefault = false,
  ) => ({ id, parentDeckId, trashedAt, isDefault });

  test("walks a Deck subtree root first, breadth first", () => {
    const decks = [
      deck("grandchild", "child-a"),
      deck("child-a", "root"),
      deck("child-b", "root"),
      deck("other", null),
    ];
    expect(deckSubtreeIds(decks, "root")).toEqual(["root", "child-a", "child-b", "grandchild"]);
  });

  test("links only active Decks as children with activeOnly, without checking the root", () => {
    const decks = [
      deck("root", null, 5),
      deck("trashed", "root", 5),
      deck("below-trashed", "trashed"),
      deck("active", "root"),
    ];
    expect(deckSubtreeIds(decks, "root", { activeOnly: true })).toEqual(["root", "active"]);
    expect(deckSubtreeIds(decks, "root")).toEqual(["root", "trashed", "active", "below-trashed"]);
  });

  test("stops at a cycle in the data and keeps a missing root", () => {
    expect(deckSubtreeIds([deck("a", "b"), deck("b", "a")], "a")).toEqual(["a", "b"]);
    expect(deckSubtreeIds([deck("child", "gone")], "gone")).toEqual(["gone", "child"]);
    expect(deckSubtreeIds([], "gone")).toEqual(["gone"]);
  });

  test("resolves the sort field by flag, else by lowest ordinal, in any order", () => {
    const back = { name: "Back", ordinal: 1, isSortField: false };
    const front = { name: "Front", ordinal: 0 };
    const extra = { name: "Extra", ordinal: 2, isSortField: true };
    expect(resolveSortField([back, front])).toBe(front);
    expect(resolveSortField([back, front, extra])).toBe(extra);
    expect(resolveSortField([])).toBeUndefined();
    expect(computeSortFieldNormalized([back, front], { Front: "<b>Hello</b>", Back: "x" })).toBe(
      "hello",
    );
    expect(computeSortFieldNormalized([back, front], { Back: "x" })).toBe("");
    expect(computeSortFieldNormalized([], { Front: "x" })).toBe("");
  });

  test("falls back from a trashed Default Deck to the lowest active Deck id", () => {
    expect(
      activeDeckSet([deck("b", null), deck("default", null, null, true), deck("a", null)]),
    ).toEqual({ activeIds: new Set(["b", "default", "a"]), defaultDeckId: "default" });
    expect(
      activeDeckSet([deck("c", null), deck("default", null, 5, true), deck("b", null)]),
    ).toEqual({ activeIds: new Set(["c", "b"]), defaultDeckId: "b" });
    expect(activeDeckSet([deck("a", null, 5)])).toEqual({
      activeIds: new Set(),
      defaultDeckId: null,
    });
  });
});
