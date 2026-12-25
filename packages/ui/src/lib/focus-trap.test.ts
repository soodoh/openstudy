import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { Modal, type ModalProps } from "../components/modal";
import { NoteEditorOrphanDialog } from "../components/note-editor-orphan-dialog";
import { createModalFocusStack, type ModalFocusTarget } from "./focus-trap";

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

  test("restores inner modal trigger on microtask when outer modal stays open without notifying empty listeners", () => {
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
      fallbackFocus: () => {
        events.push("fallback:outer");
      },
    });
    stack.push({
      token: inner,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: innerTrigger,
    });

    // Inner closes while outer remains open -> microtask restores innerTrigger without emptyListeners
    stack.remove(inner);
    expect(scheduler.pendingFrameCount).toBe(0);
    expect(events).toEqual([]);

    scheduler.flushMicrotasks();
    expect(events).toEqual(["focus:inner-trigger"]);

    // Later outer closes with restoreFocus: false -> innerTrigger must NOT be focused again
    stack.remove(outer);
    scheduler.flushFrames();
    expect(events).toEqual(["focus:inner-trigger", "notify:empty"]);
  });

  test("invokes outer modal fallbackFocus when closing topmost inner modal has a disconnected or missing trigger", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];
    const innerTrigger = createFakeTarget("inner-trigger", events, { isConnected: false });

    stack.subscribeEmpty(() => {
      events.push("notify:empty");
    });

    const outer = Symbol("outer");
    const inner = Symbol("inner");
    stack.push({
      token: outer,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: null,
      fallbackFocus: () => {
        events.push("fallback:outer");
      },
    });
    stack.push({
      token: inner,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: innerTrigger,
    });

    stack.remove(inner);
    scheduler.flushMicrotasks();
    expect(events).toEqual(["fallback:outer"]);

    // Also falls back when inner modal captured no previouslyFocused target (e.g. opened from document.body)
    const innerWithoutTarget = Symbol("inner-without-target");
    stack.push({
      token: innerWithoutTarget,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: null,
    });
    stack.remove(innerWithoutTarget);
    scheduler.flushMicrotasks();
    expect(events).toEqual(["fallback:outer", "fallback:outer"]);
  });

  test("discards non-topmost modal restore target without stealing focus from a remaining topmost modal", () => {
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
      fallbackFocus: () => {
        events.push("fallback:inner");
      },
    });

    // Non-topmost outer closes while inner remains topmost -> discard outerTrigger without stealing focus
    stack.remove(outer);
    scheduler.flushMicrotasks();
    expect(events).toEqual([]);

    // Later inner closes -> restores innerTrigger only, never stale outerTrigger
    stack.remove(inner);
    scheduler.flushFrames();
    expect(events).toEqual(["focus:inner-trigger", "notify:empty"]);
  });

  test("cancels pending nested restore on chained inner modal handoff ([outer, inner1] -> [outer, inner2])", () => {
    const scheduler = createTestScheduler();
    const stack = createModalFocusStack(scheduler.options);
    const events: string[] = [];
    const inner1Trigger = createFakeTarget("inner1-trigger", events);
    const inner2Trigger = createFakeTarget("inner2-trigger", events);

    const outer = Symbol("outer");
    const inner1 = Symbol("inner1");
    const inner2 = Symbol("inner2");

    stack.push({
      token: outer,
      tryDismissOnEscape: () => true,
      fallbackFocus: () => {
        events.push("fallback:outer");
      },
    });
    stack.push({
      token: inner1,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: inner1Trigger,
    });

    // inner1 closes, then inner2 opens before microtask runs -> pending restore is cancelled
    stack.remove(inner1);
    stack.push({
      token: inner2,
      tryDismissOnEscape: () => true,
      restoreFocus: true,
      previouslyFocused: inner2Trigger,
    });

    scheduler.flushMicrotasks();
    expect(events).toEqual([]);

    // Closing inner2 restores inner2Trigger (never inner1Trigger)
    stack.remove(inner2);
    scheduler.flushMicrotasks();
    expect(events).toEqual(["focus:inner2-trigger"]);
  });

  test("restores B's connected target inside A across triple-stack unwind ([A, B, C] -> [A]) in both parent-first and child-first order", () => {
    for (const order of ["parent-first", "child-first"] as const) {
      const scheduler = createTestScheduler();
      const stack = createModalFocusStack(scheduler.options);
      const events: string[] = [];
      const triggerA = createFakeTarget("trigger-a", events);
      const triggerB = createFakeTarget("trigger-b", events);
      const triggerC = createFakeTarget("trigger-c", events);

      stack.subscribeEmpty(() => {
        events.push("notify:empty");
      });

      const modalA = Symbol("A");
      const modalB = Symbol("B");
      const modalC = Symbol("C");

      stack.push({
        token: modalA,
        tryDismissOnEscape: () => true,
        restoreFocus: true,
        previouslyFocused: triggerA,
        fallbackFocus: () => {
          events.push("fallback:A");
        },
      });
      stack.push({
        token: modalB,
        tryDismissOnEscape: () => true,
        restoreFocus: true,
        previouslyFocused: triggerB,
        fallbackFocus: () => {
          events.push("fallback:B");
        },
      });
      stack.push({
        token: modalC,
        tryDismissOnEscape: () => true,
        restoreFocus: true,
        previouslyFocused: triggerC,
      });

      // B unmounts with C, disconnecting triggerC (which lived inside B) while triggerB stays inside A
      triggerC.isConnected = false;

      if (order === "parent-first") {
        stack.remove(modalB);
        stack.remove(modalC);
      } else {
        stack.remove(modalC);
        stack.remove(modalB);
      }

      expect(scheduler.pendingFrameCount).toBe(0);
      scheduler.flushMicrotasks();
      expect(events).toEqual(["focus:trigger-b"]);

      // Closing A afterwards restores triggerA and notifies emptyListeners
      stack.remove(modalA);
      scheduler.flushFrames();
      expect(events).toEqual(["focus:trigger-b", "focus:trigger-a", "notify:empty"]);
    }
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
  test("renders Modal and NoteEditorOrphanDialog without useLayoutEffect warnings and emits WCAG dialog/backdrop markup", () => {
    const errors: unknown[][] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };

    const renderModal = (props: ModalProps) => renderToString(createElement(Modal, props));

    try {
      const closedHtml = renderModal({
        open: false,
        ariaLabel: "Closed modal",
        children: "Hidden",
      });
      const dialogHtml = renderModal({
        open: true,
        ariaLabel: "SSR test",
        onClose: () => {},
        "data-testid": "ssr-modal",
        "data-platform": "non-mac",
        children: "Hello",
      });
      const alertHtml = renderModal({
        open: true,
        role: "alertdialog",
        ariaLabelledBy: "ssr-alert-title",
        dismissible: false,
        onClose: () => {},
        "data-testid": "ssr-alert",
        children: createElement("h2", { id: "ssr-alert-title" }, "Confirm"),
      });
      const staticBackdropHtml = renderModal({
        open: true,
        ariaLabel: "Static backdrop",
        closeOnBackdrop: false,
        onClose: () => {},
        children: "Content",
      });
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

      expect(closedHtml).toBe("");

      expect(dialogHtml).toContain('role="dialog"');
      expect(dialogHtml).toContain('aria-modal="true"');
      expect(dialogHtml).toContain('aria-label="SSR test"');
      expect(dialogHtml).toContain('tabindex="-1"');
      expect(dialogHtml).toContain("focus:outline-none");
      expect(dialogHtml).toContain('data-testid="ssr-modal"');
      expect(dialogHtml).toContain('data-platform="non-mac"');
      expect(dialogHtml).toContain('aria-label="Close dialog backdrop"');
      expect(dialogHtml).toContain("z-50");

      expect(alertHtml).toContain('role="alertdialog"');
      expect(alertHtml).toContain('aria-labelledby="ssr-alert-title"');
      expect(alertHtml).toContain("z-[60]");
      expect(alertHtml).not.toContain("z-50");
      expect(alertHtml).toContain("disabled");

      expect(staticBackdropHtml).toContain('aria-hidden="true"');
      expect(staticBackdropHtml).not.toContain("<button");

      expect(orphanHtml).toContain('role="alertdialog"');
      expect(orphanHtml).toContain('aria-modal="true"');
      expect(errors).toEqual([]);
    } finally {
      console.error = originalConsoleError;
    }
  });

  test("enforces compile-time ariaLabel XOR ariaLabelledBy on ModalProps", () => {
    const withLabel: ModalProps = { open: true, ariaLabel: "Label", children: null };
    const withLabelledBy: ModalProps = { open: true, ariaLabelledBy: "title-id", children: null };
    // @ts-expect-error ModalProps requires either ariaLabel or ariaLabelledBy
    const missingName: ModalProps = { open: true, children: null };
    // @ts-expect-error ModalProps forbids passing both ariaLabel and ariaLabelledBy
    const bothNames: ModalProps = {
      open: true,
      ariaLabel: "Label",
      ariaLabelledBy: "title-id",
      children: null,
    };
    expect([withLabel, withLabelledBy, missingName, bothNames]).toHaveLength(4);
  });
});
