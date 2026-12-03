import { describe, expect, test } from "bun:test";
import { cn } from "./utils";

describe("cn", () => {
  test("merges conditional classes and resolves conflicting Tailwind utilities", () => {
    expect(cn("px-4 py-2", false && "hidden", "px-6")).toBe("py-2 px-6");
  });
});
