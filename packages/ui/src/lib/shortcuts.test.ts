import { describe, expect, test } from "bun:test";
import {
  createShortcutManager,
  detectMacPlatform,
  formatShortcutBinding,
  formatShortcutLabel,
  getShortcutDefinition,
  getShortcutDefinitionsByScope,
  matchShortcutById,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_SCOPES,
  type ShortcutId,
} from "./shortcuts";

describe("declarative keyboard shortcut registry & chord dispatcher", () => {
  test("declares the complete v1 shortcut map across all 4 canonical scopes", () => {
    expect(SHORTCUT_SCOPES.map((s) => s.scope)).toEqual([
      "global",
      "decks_and_browser",
      "active_review",
      "note_editor",
    ]);

    const expectedIds: readonly ShortcutId[] = [
      // Global
      "global.command_palette",
      "global.cheat_sheet",
      "global.nav_decks",
      "global.nav_browser",
      "global.nav_stats",
      "global.nav_sync",
      "global.nav_trash",
      "global.escape",
      // Decks & Browser
      "list.add_note",
      "list.focus_search",
      "list.move_down",
      "list.move_up",
      "list.toggle_select",
      "list.open",
      // Active Review
      "review.show_or_good",
      "review.rate_again",
      "review.rate_hard",
      "review.rate_good",
      "review.rate_easy",
      "review.replay_audio",
      "review.play_pause_audio",
      "review.reveal_hint",
      "review.toggle_io_masks",
      "review.edit_note",
      "review.card_info",
      "review.undo",
      "review.bury_card",
      "review.bury_note",
      "review.suspend_card",
      "review.suspend_note",
      "review.set_due_date",
      "review.reset_card",
      "review.trash_note",
      // Note Editor
      "editor.save",
      "editor.next_cloze",
      "editor.same_cloze",
      "editor.toggle_raw_html",
    ];

    const declaredIds = SHORTCUT_DEFINITIONS.map((def) => def.id);
    for (const id of expectedIds) {
      expect(declaredIds).toContain(id);
    }

    const grouped = getShortcutDefinitionsByScope();
    expect(grouped.global.length).toBeGreaterThanOrEqual(8);
    expect(grouped.decks_and_browser.length).toBeGreaterThanOrEqual(6);
    expect(grouped.active_review.length).toBeGreaterThanOrEqual(19);
    expect(grouped.note_editor.length).toBeGreaterThanOrEqual(4);
  });

  test("formats platform-aware keycap tokens for macOS vs non-macOS", () => {
    expect(detectMacPlatform({ platform: "MacIntel", userAgent: "" })).toBe(true);
    expect(detectMacPlatform({ platform: "Linux x86_64", userAgent: "Firefox" })).toBe(false);
    expect(detectMacPlatform({ platform: "Win32", userAgent: "Windows NT" })).toBe(false);

    const [paletteBinding] = getShortcutDefinition("global.command_palette").bindings;
    expect(paletteBinding).toBeDefined();
    if (paletteBinding) {
      expect(formatShortcutBinding(paletteBinding, true)).toEqual([["⌘", "K"]]);
      expect(formatShortcutBinding(paletteBinding, false)).toEqual([["Ctrl", "K"]]);
      expect(formatShortcutLabel(paletteBinding, true)).toBe("⌘K");
      expect(formatShortcutLabel(paletteBinding, false)).toBe("Ctrl+K");
    }

    const [resetBinding] = getShortcutDefinition("review.reset_card").bindings;
    expect(resetBinding).toBeDefined();
    if (resetBinding) {
      expect(formatShortcutBinding(resetBinding, true)).toEqual([["⌘", "⌥", "N"]]);
      expect(formatShortcutBinding(resetBinding, false)).toEqual([["Ctrl", "Alt", "N"]]);
    }

    const [sameClozeBinding] = getShortcutDefinition("editor.same_cloze").bindings;
    expect(sameClozeBinding).toBeDefined();
    if (sameClozeBinding) {
      expect(formatShortcutBinding(sameClozeBinding, true)).toEqual([["⌘", "⇧", "⌥", "C"]]);
      expect(formatShortcutBinding(sameClozeBinding, false)).toEqual([
        ["Ctrl", "Shift", "Alt", "C"],
      ]);
    }

    const [trashBinding] = getShortcutDefinition("review.trash_note").bindings;
    expect(trashBinding).toBeDefined();
    if (trashBinding) {
      expect(formatShortcutBinding(trashBinding, true)).toEqual([["⌘", "⌫"]]);
      expect(formatShortcutBinding(trashBinding, false)).toEqual([["Ctrl", "Backspace"]]);
    }

    const [chordBinding] = getShortcutDefinition("global.nav_browser").bindings;
    expect(chordBinding).toBeDefined();
    if (chordBinding) {
      expect(formatShortcutBinding(chordBinding, true)).toEqual([["G"], ["B"]]);
      expect(formatShortcutLabel(chordBinding, false)).toBe("G then B");
    }
  });

  test("dispatches two-key Global navigation chords (g d, g b, g s, g y, g t) and times out cleanly", () => {
    let nowMs = 1_000;
    const manager = createShortcutManager({ chordTimeoutMs: 800, now: () => nowMs });
    const log: string[] = [];

    manager.register("global.nav_decks", () => {
      log.push("decks");
    });
    manager.register("global.nav_browser", () => {
      log.push("browser");
    });
    manager.register("global.nav_stats", () => {
      log.push("stats");
    });
    manager.register("global.nav_sync", () => {
      log.push("sync");
    });
    manager.register("global.nav_trash", () => {
      log.push("trash");
    });

    // g then b -> browser
    const first = manager.dispatch({ key: "g", code: "KeyG" });
    expect(first.pendingChord).toBe(true);
    expect(first.handled).toBe(true);
    expect(manager.getPendingChordKey()).toBe("g");

    nowMs += 200;
    const second = manager.dispatch({ key: "b", code: "KeyB" });
    expect(second.handled).toBe(true);
    expect(second.matchedId).toBe("global.nav_browser");
    expect(manager.getPendingChordKey()).toBeNull();
    expect(log).toEqual(["browser"]);

    // Chord times out after chordTimeoutMs
    manager.dispatch({ key: "g", code: "KeyG" });
    nowMs += 900;
    const expired = manager.dispatch({ key: "d", code: "KeyD" });
    expect(expired.handled).toBe(false);
    expect(log).toEqual(["browser"]);

    // Remaining chords: g d, g s, g y, g t
    for (const [secondKey, expected] of [
      ["d", "decks"],
      ["s", "stats"],
      ["y", "sync"],
      ["t", "trash"],
    ] as const) {
      manager.dispatch({ key: "g", code: "KeyG" });
      nowMs += 50;
      const res = manager.dispatch({ key: secondKey, code: `Key${secondKey.toUpperCase()}` });
      expect(res.handled).toBe(true);
      expect(log[log.length - 1]).toBe(expected);
    }
  });

  test("resolves G (Toggle IO Masks) vs g-chord precedence cleanly based on whether IO masks are active", () => {
    let ioActive = true;
    const manager = createShortcutManager();
    const log: string[] = [];

    manager.register("global.nav_decks", () => {
      log.push("nav_decks");
    });
    manager.register("review.toggle_io_masks", () => {
      if (!ioActive) {
        return false;
      }
      log.push("toggle_io");
      return true;
    });

    // When IO card is revealed, G immediately toggles IO masks
    const ioRes = manager.dispatch({ key: "g", code: "KeyG" });
    expect(ioRes.matchedId).toBe("review.toggle_io_masks");
    expect(ioRes.pendingChord).toBe(false);
    expect(log).toEqual(["toggle_io"]);

    // When non-IO card is active, G declines and starts the global g-chord
    ioActive = false;
    const chordStart = manager.dispatch({ key: "g", code: "KeyG" });
    expect(chordStart.pendingChord).toBe(true);
    const chordEnd = manager.dispatch({ key: "d", code: "KeyD" });
    expect(chordEnd.matchedId).toBe("global.nav_decks");
    expect(log).toEqual(["toggle_io", "nav_decks"]);
  });

  test("suppresses single-key shortcuts inside editable controls and open modals while allowing Cmd/Ctrl+K, Escape, and Note Editor shortcuts", () => {
    const manager = createShortcutManager();
    const log: string[] = [];

    manager.register("global.command_palette", () => {
      log.push("palette");
    });
    manager.register("global.cheat_sheet", () => {
      log.push("cheat");
    });
    manager.register("global.escape", () => {
      log.push("escape");
    });
    manager.register("review.rate_good", () => {
      log.push("good");
    });
    manager.register("review.reveal_hint", () => {
      log.push("hint");
    });
    manager.register("list.add_note", () => {
      log.push("add");
    });

    // Inside editable input: single keys suppressed
    expect(manager.dispatch({ key: "3" }, { isEditable: true }).handled).toBe(false);
    expect(manager.dispatch({ key: "h" }, { isEditable: true }).handled).toBe(false);
    expect(manager.dispatch({ key: "?", shiftKey: true }, { isEditable: true }).handled).toBe(
      false,
    );
    expect(manager.dispatch({ key: "a" }, { isEditable: true }).handled).toBe(false);
    expect(manager.dispatch({ key: "g" }, { isEditable: true }).handled).toBe(false);
    expect(log).toEqual([]);

    // Inside editable input: Cmd/Ctrl+K and Escape still work
    expect(
      manager.dispatch({ key: "k", code: "KeyK", metaKey: true }, { isEditable: true }).matchedId,
    ).toBe("global.command_palette");
    expect(manager.dispatch({ key: "Escape" }, { isEditable: true }).matchedId).toBe(
      "global.escape",
    );

    // When a dialog is open: single keys suppressed, Escape & Cmd/Ctrl+K still dispatch
    expect(manager.dispatch({ key: "3" }, { isDialogOpen: true }).handled).toBe(false);
    expect(manager.dispatch({ key: "a" }, { isDialogOpen: true }).handled).toBe(false);
    expect(
      manager.dispatch({ key: "k", code: "KeyK", ctrlKey: true }, { isDialogOpen: true }).matchedId,
    ).toBe("global.command_palette");
    expect(manager.dispatch({ key: "Escape" }, { isDialogOpen: true }).matchedId).toBe(
      "global.escape",
    );
  });

  test("matches shifted symbol shortcuts (?, @, !) and macOS Option/Alt dead-key combos via event.code", () => {
    const manager = createShortcutManager();
    const matched: ShortcutId[] = [];

    for (const id of [
      "global.cheat_sheet",
      "review.suspend_card",
      "review.suspend_note",
      "review.set_due_date",
      "review.reset_card",
      "review.trash_note",
    ] as const) {
      manager.register(id, () => {
        matched.push(id);
      });
    }

    expect(manager.dispatch({ key: "?", code: "Slash", shiftKey: true }).matchedId).toBe(
      "global.cheat_sheet",
    );
    expect(manager.dispatch({ key: "@", code: "Digit2", shiftKey: true }).matchedId).toBe(
      "review.suspend_card",
    );
    expect(manager.dispatch({ key: "!", code: "Digit1", shiftKey: true }).matchedId).toBe(
      "review.suspend_note",
    );
    expect(
      manager.dispatch({ key: "D", code: "KeyD", metaKey: true, shiftKey: true }).matchedId,
    ).toBe("review.set_due_date");
    // macOS Cmd+Alt+N often produces key: "˜" with code: "KeyN"
    expect(
      manager.dispatch({ key: "˜", code: "KeyN", metaKey: true, altKey: true }).matchedId,
    ).toBe("review.reset_card");
    expect(manager.dispatch({ key: "Backspace", code: "Backspace", ctrlKey: true }).matchedId).toBe(
      "review.trash_note",
    );

    // Note Editor combo matcher (works on macOS Alt dead key too)
    expect(matchShortcutById({ key: "Enter", code: "Enter", ctrlKey: true }, "editor.save")).toBe(
      true,
    );
    expect(
      matchShortcutById(
        { key: "C", code: "KeyC", metaKey: true, shiftKey: true },
        "editor.next_cloze",
      ),
    ).toBe(true);
    expect(
      matchShortcutById(
        { key: "Ç", code: "KeyC", metaKey: true, shiftKey: true, altKey: true },
        "editor.same_cloze",
      ),
    ).toBe(true);
    expect(
      matchShortcutById(
        { key: "H", code: "KeyH", ctrlKey: true, shiftKey: true },
        "editor.toggle_raw_html",
      ),
    ).toBe(true);
  });

  test("does not hijack Space or Enter when focus is on an interactive button or link", () => {
    const manager = createShortcutManager();
    let called = false;
    manager.register("review.show_or_good", () => {
      called = true;
    });

    const onButton = manager.dispatch({ key: " ", code: "Space" }, { isInteractiveControl: true });
    expect(onButton.handled).toBe(false);
    expect(called).toBe(false);

    const onStage = manager.dispatch({ key: " ", code: "Space" }, { isInteractiveControl: false });
    expect(onStage.handled).toBe(true);
    expect(called).toBe(true);
  });
});
