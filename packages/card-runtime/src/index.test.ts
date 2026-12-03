import { describe, expect, test } from "bun:test";
import { CARD_SANDBOX_POLICY, type CardRenderOutput } from "./index";

describe("@openstudy/card-runtime", () => {
  test("exposes the opaque iframe sandbox policy constant", () => {
    expect(CARD_SANDBOX_POLICY).toBe("allow-scripts");
    const sample: CardRenderOutput = { html: "<p>Front</p>", css: "" };
    expect(sample.html).toContain("Front");
  });
});
