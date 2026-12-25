import { describe, expect, test } from "bun:test";
import { createElement, useRef } from "react";
import { renderToString } from "react-dom/server";
import { NoteEditorOrphanDialog } from "../components/note-editor-orphan-dialog";
import { createModalFocusStack, type ModalFocusTarget, useModalFocusTrap } from "./focus-trap";

function SampleModal() {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap({ open: true, containerRef: ref });
  return createElement("div", { ref, role: "dialog" }, "Hello");
}

function createTestScheduler() {
  let nextFrameId = 1;
  const frames = new Map<number, () => void>();
  const cancelledFrames: number[] = [];
  const microtasks: Array<() => void> = [];

  return {
    options: {
      scheduleFrame(callback: () => void) {
        const id = nextFrameId;
        nextFrameId += 1;
        frames.set(id, callback);
        return id;
      },
      cancelFrame(id: number) {
        cancelledFrames.push(id);
        frames.delete(id);
      },
      scheduleMicrotask(callback: () => void) {
        microtasks.push(callback);
      },
    },
    get pendingFrameCount() {
      return frames.size;
    },
    get cancelledFrames() {
      return cancelledFrames;
    },
    flushMicrotasks() {
      while (microtasks.length > 0) {
        const task = microtasks.shift();
        task?.();
      }
    },
    flushFrames() {
      const pending = Array.from(frames.entries());
      frames.clear();
      for (const [, callback] of pending) {
        callback();
      }
    },
  };
}

function createFakeTarget(
  name: string,
  events: string[],
  options?: { isConnected?: boolean; onFocus?: () => void },
): ModalFocusTarget & { isConnected: boolean } {
  return {
    isConnected: options?.isConnected ?? true,
    focus() {
      events.push(`focus:${name}`);
      options?.onFocus?.();
    },
  };
}

describe("createModalFocusStack", () => {
  test("tracks hasOpenModal and dismisses only the topmost modal on Escape", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];

    expect(stack.hasOpenModal()).toBe(false);
    expect(stack.dismissTopmostOnEscape()).toBe(false);

    const outer = Symbol("outer");
    const inner = Symbol("inner");

    stack.push({
      token: outer,
      tryDismissOnEscape: () => {
        events.push("escape:outer");
        return true;
      },
    });
    expect(stack.hasOpenModal()).toBe(true);
    expect(stack.isTopmost(outer)).toBe(true);

    stack.push({
      token: inner,
      tryDismissOnEscape: () => {
        events.push("escape:inner");
        return false;
      },
    });
    expect(stack.isTopmost(outer)).toBe(false);
    expect(stack.isTopmost(inner)).toBe(true);
    expect(stack.dismissTopmostOnEscape()).toBe(false);
    expect(events).toEqual(["escape:inner"]);

    expect(stack.remove(Symbol("unknown"))).toBe(false);
    expect(stack.remove(inner)).toBe(true);
    expect(stack.hasOpenModal()).toBe(true);
    expect(stack.isTopmost(outer)).toBe(true);
    expect(stack.dismissTopmostOnEscape()).toBe(true);
    expect(events).toEqual(["escape:inner", "escape:outer"]);

    expect(stack.remove(outer)).toBe(true);
    expect(stack.hasOpenModal()).toBe(false);
    expect(stack.dismissTopmostOnEscape()).toBe(false);
  });

  test("restores previouslyFocused before notifying empty listeners in a single animation frame", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];
    const trigger = createFakeTarget("trigger", events);

    stack.subscribeEmpty(() => {
      events.push("notify:empty");
    });

    const modal = Symbol("modal");
    stack.push({
      token: modal,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: trigger,
    });

    stack.remove(modal);
    expect(events).toEqual([]);
    expect(scheduler.pendingFrameCount).toBe(1);

    scheduler.flushFrames();
    expect(events).toEqual(["focus:trigger", "notify:empty"]);
    expect(scheduler.pendingFrameCount).toBe(0);
  });

  test("aborts pending restore and empty notification on chained modal handoff before frame fires", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];
    const paletteTrigger = createFakeTarget("iframe", events);
    const sheetTrigger = createFakeTarget("body", events);

    stack.subscribeEmpty(() => {
      events.push("notify:empty");
    });

    const palette = Symbol("command-palette");
    const cheatSheet = Symbol("cheat-sheet");

    stack.push({
      token: palette,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: paletteTrigger,
    });
    stack.remove(palette);
    expect(scheduler.pendingFrameCount).toBe(1);

    // Next modal opens before the empty rAF runs -> cancels pending frame with no restore/notify
    stack.push({
      token: cheatSheet,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: sheetTrigger,
    });
    expect(scheduler.cancelledFrames.length).toBe(1);
    expect(scheduler.pendingFrameCount).toBe(0);

    scheduler.flushFrames();
    expect(events).toEqual([]);

    // Closing the second modal restores only the second modal's target and notifies once
    stack.remove(cheatSheet);
    scheduler.flushFrames();
    expect(events).toEqual(["focus:body", "notify:empty"]);
  });

  test("retains outer modal fallback across simultaneous parent+child unmount in one commit (parent-first and child-first)", () => {
    for (const order of ["parent-first", "child-first"] as const) {
      const scheduler = createTestScheduler();
      const stack = createModalFocusStack(scheduler.options);
      const events: string[] = [];
      const outerTrigger = createFakeTarget("outer-trigger", events);
      const innerTrigger = createFakeTarget("inner-trigger", events);

      stack.subscribeEmpty(() => {
        events.push("notify:empty");
      });

      const outer = Symbol("outer");
      const inner = Symbol("inner");
      stack.push({
        token: outer,
        tryDismissOnEscape: () => true,
        restoreFocus: true,
        previouslyFocused: outerTrigger,
      });
      stack.push({
        token: inner,
        tryDismissOnEscape: () => true,
        restoreFocus: true,
        previouslyFocused: innerTrigger,
      });

      // Outer modal unmounts, disconnecting innerTrigger before the rAF runs
      innerTrigger.isConnected = false;

      if (order === "parent-first") {
        stack.remove(outer);
        stack.remove(inner);
      } else {
        stack.remove(inner);
        stack.remove(outer);
      }

      // Microtasks run before the animation frame and must NOT flush targets when stack is empty
      scheduler.flushMicrotasks();
      expect(events).toEqual([]);
      expect(scheduler.pendingFrameCount).toBe(1);

      scheduler.flushFrames();
      expect(events).toEqual(["focus:outer-trigger", "notify:empty"]);
    }
  });

  test("flushes stale inner-modal restore targets on a microtask when outer modal stays open", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];
    const innerTrigger = createFakeTarget("inner-trigger", events);

    stack.subscribeEmpty(() => {
      events.push("notify:empty");
    });

    const outer = Symbol("outer");
    const inner = Symbol("inner");
    stack.push({
      token: outer,
      tryDismissOnEscape: () => true,
      restoreFocus: false,
      previouslyFocused: null,
    });
    stack.push({
      token: inner,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: innerTrigger,
    });

    // Inner closes while outer remains open -> no empty frame, microtask flushes innerTrigger
    stack.remove(inner);
    expect(scheduler.pendingFrameCount).toBe(0);
    scheduler.flushMicrotasks();
    expect(events).toEqual([]);

    // Later outer closes with restoreFocus: false -> stale innerTrigger must NOT be focused
    stack.remove(outer);
    scheduler.flushFrames();
    expect(events).toEqual(["notify:empty"]);
  });

  test("handles unsubscribe and subscribe mutations safely during empty notification", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];

    let unsubA = () => {};
    let unsubB = () => {};
    let addedC = false;

    unsubA = stack.subscribeEmpty(() => {
      events.push("A");
      unsubA();
      unsubB();
      if (!addedC) {
        addedC = true;
        stack.subscribeEmpty(() => {
          events.push("C");
        });
      }
    });
    unsubB = stack.subscribeEmpty(() => {
      events.push("B");
    });
    stack.subscribeEmpty(() => {
      events.push("D");
    });

    const m1 = Symbol("m1");
    stack.push({ token: m1, tryDismissOnEscape: () => true });
    stack.remove(m1);
    scheduler.flushFrames();

    // B was unsubscribed by A before its turn; C was added after the snapshot; D ran
    expect(events).toEqual(["A", "D"]);

    // Second empty transition runs D then C (Set registration order)
    const m2 = Symbol("m2");
    stack.push({ token: m2, tryDismissOnEscape: () => true });
    stack.remove(m2);
    scheduler.flushFrames();
    expect(events).toEqual(["A", "D", "D", "C"]);
  });

  test("skips empty notification if focus restoration synchronously opens another modal", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];

    const secondModal = Symbol("second");
    const trigger = createFakeTarget("reentrant-trigger", events, {
      onFocus() {
        stack.push({ token: secondModal, tryDismissOnEscape: () => true });
      },
    });

    stack.subscribeEmpty(() => {
      events.push("notify:empty");
    });

    const firstModal = Symbol("first");
    stack.push({
      token: firstModal,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: trigger,
    });
    stack.remove(firstModal);
    scheduler.flushFrames();

    expect(stack.hasOpenModal()).toBe(true);
    expect(events).toEqual(["focus:reentrant-trigger"]);
  });
});

describe("SSR safety", () => {
  test("renders useModalFocusTrap and NoteEditorOrphanDialog without useLayoutEffect warnings", () => {
    const errors: unknown[][] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };

    try {
      const modalHtml = renderToString(createElement(SampleModal));
      const orphanHtml = renderToString(
        createElement(NoteEditorOrphanDialog, {
          idPrefix: "ssr-test",
          impact: {
            kind: "orphan_cards_confirmation_required",
            affectedCount: 1,
            affectedCards: [
              {
                cardId: "card-1",
                noteId: "note-1",
                generationKey: "c1",
                templateName: "Cloze 1",
                deckId: "deck-1",
              },
            ],
          },
          submitting: false,
          onCancel: () => {},
          onConfirm: () => {},
        }),
      );

      expect(modalHtml).toContain('role="dialog"');
      expect(orphanHtml).toContain('role="alertdialog"');
      expect(errors).toEqual([]);
    } finally {
      console.error = originalConsoleError;
    }
  });
});
