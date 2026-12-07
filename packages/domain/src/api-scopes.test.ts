import { describe, expect, test } from "bun:test";
import { grantsApiScope, missingApiScopes, parseApiScopes } from "./api-scopes";

describe("PAT scope implication", () => {
  test("an exact scope grants itself", () => {
    expect(grantsApiScope(["notes:read"], "notes:read")).toBe(true);
    expect(grantsApiScope(["notes:delete"], "notes:delete")).toBe(true);
  });

  test("write and delete each imply read on the same resource", () => {
    expect(grantsApiScope(["decks:write"], "decks:read")).toBe(true);
    expect(grantsApiScope(["decks:delete"], "decks:read")).toBe(true);
  });

  test("write does not imply delete, and delete does not imply write", () => {
    expect(grantsApiScope(["notes:write"], "notes:delete")).toBe(false);
    expect(grantsApiScope(["notes:delete"], "notes:write")).toBe(false);
  });

  test("read implies nothing else", () => {
    expect(grantsApiScope(["cards:read"], "cards:write")).toBe(false);
    expect(grantsApiScope(["cards:read"], "cards:delete")).toBe(false);
  });

  test("no scope grants anything on a different resource", () => {
    expect(grantsApiScope(["notes:write"], "decks:read")).toBe(false);
    expect(grantsApiScope(["notes:delete"], "cards:read")).toBe(false);
    expect(grantsApiScope(["media:write", "notes:delete"], "cards:delete")).toBe(false);
  });

  test("an empty grant set grants nothing", () => {
    expect(grantsApiScope([], "decks:read")).toBe(false);
  });

  test("missingApiScopes lists every required scope the grants do not cover", () => {
    // Trashing a Note with Cards needs both delete scopes.
    expect(missingApiScopes(["notes:delete"], ["notes:delete", "cards:delete"])).toEqual([
      "cards:delete",
    ]);
    expect(
      missingApiScopes(["notes:write", "cards:delete"], ["notes:write", "cards:delete"]),
    ).toEqual([]);
    expect(missingApiScopes(["decks:write"], ["decks:read", "decks:delete"])).toEqual([
      "decks:delete",
    ]);
  });
});

describe("PAT scope parsing", () => {
  test("accepts supported scopes and returns them de-duplicated in canonical order", () => {
    expect(parseApiScopes(["notes:write", "decks:read", "notes:write", "decks:delete"])).toEqual({
      ok: true,
      scopes: ["decks:read", "decks:delete", "notes:write"],
    });
  });

  test("accepts every action the endpoint table supports for each resource", () => {
    const result = parseApiScopes([
      "decks:read",
      "decks:write",
      "decks:delete",
      "notes:read",
      "notes:write",
      "notes:delete",
      "cards:read",
      "cards:write",
      "cards:delete",
      "note-types:read",
      "deck-presets:read",
      "media:read",
      "media:write",
      "media:delete",
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.scopes).toHaveLength(14);
  });

  test("rejects write or delete on read-only Note Types and Deck Presets", () => {
    for (const scope of [
      "note-types:write",
      "note-types:delete",
      "deck-presets:write",
      "deck-presets:delete",
    ]) {
      const result = parseApiScopes([scope]);
      expect(result).toEqual({ ok: false, error: `Unsupported scope: ${scope}.` });
    }
  });

  test("rejects wildcards, unknown resources, unknown actions, and malformed values", () => {
    for (const scope of ["*", "notes:*", "*:read", "reviews:read", "notes:admin", "notes", ""]) {
      expect(parseApiScopes([scope]).ok).toBe(false);
    }
    expect(parseApiScopes([42]).ok).toBe(false);
    expect(parseApiScopes("notes:read").ok).toBe(false);
  });

  test("requires at least one scope", () => {
    expect(parseApiScopes([])).toEqual({ ok: false, error: "Select at least one scope." });
  });
});
