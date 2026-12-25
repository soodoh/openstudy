import { describe, expect, test } from "bun:test";
import { formatUndoneMessage } from "./study-undo-message";

describe("formatUndoneMessage", () => {
  test("formats rating undo labels without repeating Undo", () => {
    expect(formatUndoneMessage("Undo rating (Again)")).toBe("Again rating undone.");
    expect(formatUndoneMessage("Undo rating (Hard)")).toBe("Hard rating undone.");
    expect(formatUndoneMessage("Undo rating (Good)")).toBe("Good rating undone.");
    expect(formatUndoneMessage("Undo rating (Easy)")).toBe("Easy rating undone.");
  });

  test("formats study Card action undo labels clearly", () => {
    expect(formatUndoneMessage("Undo Set Due Date")).toBe("Set Due Date undone.");
    expect(formatUndoneMessage("Undo Reset Card")).toBe("Reset Card undone.");
    expect(formatUndoneMessage("Undo Bury Card")).toBe("Bury Card undone.");
    expect(formatUndoneMessage("Undo Bury Note")).toBe("Bury Note undone.");
    expect(formatUndoneMessage("Undo Suspend Card")).toBe("Suspend Card undone.");
    expect(formatUndoneMessage("Undo Suspend Note")).toBe("Suspend Note undone.");
    expect(formatUndoneMessage("Undo Delete to Trash")).toBe("Delete to Trash undone.");
  });

  test("handles arbitrary or empty labels cleanly", () => {
    expect(formatUndoneMessage("Undo custom action.")).toBe("custom action undone.");
    expect(formatUndoneMessage("rating (Hard)")).toBe("Hard rating undone.");
    expect(formatUndoneMessage("Undo")).toBe("Action undone.");
    expect(formatUndoneMessage("   ")).toBe("Action undone.");
  });
});
