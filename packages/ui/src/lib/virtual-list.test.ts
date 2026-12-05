import { describe, expect, test } from "bun:test";
import { computeVirtualWindow } from "./virtual-list";

describe("@openstudy/ui virtual-list", () => {
  test("computes empty window for zero rows", () => {
    expect(
      computeVirtualWindow({
        totalCount: 0,
        itemHeight: 44,
        scrollTop: 0,
        viewportHeight: 440,
        overscan: 5,
      }),
    ).toEqual({
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
    });
  });

  test("windows large datasets with overscan and accurate top/bottom spacer heights", () => {
    const win = computeVirtualWindow({
      totalCount: 1000,
      itemHeight: 44,
      scrollTop: 4400, // row 100
      viewportHeight: 440, // 10 visible rows
      overscan: 4,
    });
    expect(win.startIndex).toBe(96);
    expect(win.endIndex).toBe(114);
    expect(win.topSpacerHeight).toBe(96 * 44);
    expect(win.bottomSpacerHeight).toBe((1000 - 114) * 44);
    expect(win.totalHeight).toBe(44_000);
    expect(
      win.topSpacerHeight + (win.endIndex - win.startIndex) * 44 + win.bottomSpacerHeight,
    ).toBe(win.totalHeight);
  });

  test("clamps startIndex and endIndex cleanly at top and bottom bounds", () => {
    const top = computeVirtualWindow({
      totalCount: 20,
      itemHeight: 44,
      scrollTop: 0,
      viewportHeight: 440,
      overscan: 5,
    });
    expect(top.startIndex).toBe(0);
    expect(top.endIndex).toBe(15);

    const bottom = computeVirtualWindow({
      totalCount: 20,
      itemHeight: 44,
      scrollTop: 800,
      viewportHeight: 440,
      overscan: 5,
    });
    expect(bottom.endIndex).toBe(20);
    expect(bottom.bottomSpacerHeight).toBe(0);
  });
});
