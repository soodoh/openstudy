import { describe, expect, test } from "bun:test";
import { isMatureInterval, MATURE_INTERVAL_DAYS } from "./index";

describe("@openstudy/scheduler", () => {
  test("classifies Young vs Mature Card intervals at the 21-day glossary threshold", () => {
    expect(MATURE_INTERVAL_DAYS).toBe(21);
    expect(isMatureInterval(0)).toBe(false);
    expect(isMatureInterval(20)).toBe(false);
    expect(isMatureInterval(21)).toBe(true);
    expect(isMatureInterval(90)).toBe(true);
  });
});
