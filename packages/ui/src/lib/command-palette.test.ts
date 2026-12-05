import { describe, expect, test } from "bun:test";
import {
  type CommandPaletteItem,
  filterCommandPaletteItems,
  scoreFuzzyMatch,
} from "./command-palette";

const SAMPLE_ITEMS: readonly CommandPaletteItem[] = [
  {
    id: "study.reveal",
    group: "study",
    label: "Show Answer",
    subtitle: "Active Review",
    keywords: ["reveal", "flip", "space"],
    shortcutId: "review.show_or_good",
    onSelect: () => {},
  },
  {
    id: "nav.decks",
    group: "navigation",
    label: "Decks",
    subtitle: "Go to Decks home",
    keywords: ["home", "tree"],
    shortcutId: "global.nav_decks",
    onSelect: () => {},
  },
  {
    id: "nav.browser",
    group: "navigation",
    label: "Browser",
    subtitle: "Search Cards & Notes",
    keywords: ["cards", "notes", "search"],
    shortcutId: "global.nav_browser",
    onSelect: () => {},
  },
  {
    id: "deck.bio",
    group: "decks",
    label: "Science::Biology",
    subtitle: "5 due",
    keywords: ["cell", "anatomy"],
    onSelect: () => {},
  },
  {
    id: "deck.hist",
    group: "decks",
    label: "History::World War II",
    subtitle: "0 due",
    onSelect: () => {},
  },
  {
    id: "fdeck.cram",
    group: "filtered_decks",
    label: "Exam Cram",
    subtitle: "Filtered · Cram · 12 cards",
    onSelect: () => {},
  },
  {
    id: "action.add-note",
    group: "actions",
    label: "+ Add Note",
    subtitle: "Create a new Note",
    keywords: ["create", "new"],
    shortcutId: "list.add_note",
    onSelect: () => {},
  },
  {
    id: "theme.dark",
    group: "theme",
    label: "Theme: Dark",
    subtitle: "Switch color theme to Dark",
    keywords: ["appearance", "night"],
    onSelect: () => {},
  },
];

describe("Command Palette fuzzy search & ranking", () => {
  test("scores exact, prefix, word-boundary, and subsequence matches in descending relevance", () => {
    const exact = scoreFuzzyMatch("browser", "Browser");
    const prefix = scoreFuzzyMatch("brow", "Browser");
    const wordBoundary = scoreFuzzyMatch("bio", "Science::Biology");
    const subseq = scoreFuzzyMatch("brw", "Browser");
    const mismatch = scoreFuzzyMatch("xyz", "Browser");

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(subseq);
    expect(wordBoundary).toBeGreaterThan(0);
    expect(subseq).toBeGreaterThan(0);
    expect(mismatch).toBe(0);
  });

  test("preserves canonical group priority when query is empty", () => {
    const result = filterCommandPaletteItems(SAMPLE_ITEMS, "");
    expect(result.map((item) => item.id)).toEqual([
      "study.reveal",
      "nav.decks",
      "nav.browser",
      "deck.bio",
      "deck.hist",
      "fdeck.cram",
      "action.add-note",
      "theme.dark",
    ]);
  });

  test("filters and ranks Decks, Filtered Decks, Navigation, Actions, and Theme items by fuzzy query", () => {
    // Subsequence match on Browser
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, "brw")[0]?.id).toBe("nav.browser");

    // Word boundary match on Deck path
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, "bio")[0]?.id).toBe("deck.bio");

    // Multi-word query matches across label + subtitle
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, "filtered cram")[0]?.id).toBe("fdeck.cram");

    // Keyword match
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, "night")[0]?.id).toBe("theme.dark");

    // Non-matching query returns empty list
    expect(filterCommandPaletteItems(SAMPLE_ITEMS, "zzzzzz")).toEqual([]);
  });
});
