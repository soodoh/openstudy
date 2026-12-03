import { describe, expect, test } from "bun:test";
import { DEFAULT_DATABASE_FILENAME, resolveDatabasePath } from "./index";

describe("@openstudy/db", () => {
  test("resolves the SQLite database path inside the configured data directory", () => {
    expect(DEFAULT_DATABASE_FILENAME).toBe("openstudy.db");
    expect(resolveDatabasePath("/data")).toBe("/data/openstudy.db");
    expect(resolveDatabasePath("/data/")).toBe("/data/openstudy.db");
  });
});
