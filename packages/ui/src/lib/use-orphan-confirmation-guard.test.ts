import { describe, expect, test } from "bun:test";
import type { OrphanedCardImpactEntry } from "@openstudy/domain";
import { buildOrphanSignature } from "./use-orphan-confirmation-guard";

function orphan(cardId: string): OrphanedCardImpactEntry {
  return {
    cardId,
    noteId: "note-1",
    templateName: "Card 1",
    generationKey: "tpl:1",
    deckId: "deck-1",
  };
}

describe("buildOrphanSignature", () => {
  test("returns empty string for null, undefined, or empty orphan lists", () => {
    expect(buildOrphanSignature(null)).toBe("");
    expect(buildOrphanSignature(undefined)).toBe("");
    expect(buildOrphanSignature([])).toBe("");
  });

  test("returns order-independent canonical signature for orphan card IDs", () => {
    expect(buildOrphanSignature([orphan("c2"), orphan("c1")])).toBe("c1,c2");
    expect(buildOrphanSignature([orphan("c1"), orphan("c2")])).toBe("c1,c2");
    expect(buildOrphanSignature([orphan("c1"), orphan("c2"), orphan("c3")])).toBe("c1,c2,c3");
  });
});
