import { describe, expect, test } from "bun:test";
import { APP_TITLE, formatPageTitle } from "./page-title";

describe("formatPageTitle", () => {
  test("formats a page name with the app title", () => {
    expect(formatPageTitle("Decks")).toBe("Decks · OpenStudy");
  });

  test("trims surrounding whitespace from the page name", () => {
    expect(formatPageTitle("  Sync Hub  ")).toBe("Sync Hub · OpenStudy");
  });

  test("falls back to the app title when empty or missing", () => {
    expect(formatPageTitle("")).toBe(APP_TITLE);
    expect(formatPageTitle("   ")).toBe(APP_TITLE);
    expect(formatPageTitle(null)).toBe(APP_TITLE);
    expect(formatPageTitle(undefined)).toBe(APP_TITLE);
  });
});
