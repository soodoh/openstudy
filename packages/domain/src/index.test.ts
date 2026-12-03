import { describe, expect, test } from "bun:test";
import { HIERARCHY_DELIMITER, splitHierarchyPath } from "./index";

describe("@openstudy/domain", () => {
  test("splits hierarchical Deck and Tag names on the canonical :: delimiter", () => {
    expect(HIERARCHY_DELIMITER).toBe("::");
    expect(splitHierarchyPath("Languages::Japanese::Vocab")).toEqual([
      "Languages",
      "Japanese",
      "Vocab",
    ]);
  });

  test("trims surrounding whitespace and drops empty hierarchy segments", () => {
    expect(splitHierarchyPath("  Medicine :: :: Anatomy  ")).toEqual(["Medicine", "Anatomy"]);
  });
});
