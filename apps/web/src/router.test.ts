import { describe, expect, test } from "bun:test";
import { createAppQueryClient } from "./router";

describe("openstudy web app", () => {
  test("creates a QueryClient with default staleTime configured", () => {
    const client = createAppQueryClient();
    expect(client.getDefaultOptions().queries?.staleTime).toBe(30_000);
  });
});
