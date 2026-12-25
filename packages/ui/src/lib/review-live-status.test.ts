import { describe, expect, test } from "bun:test";
import {
  createReviewLiveStatusState,
  pushInternalReviewLiveStatus,
  syncReviewLiveStatus,
} from "./review-live-status";

describe("review-live-status", () => {
  test("initializes empty state and returns the same reference when synced with unchanged inputs", () => {
    const initial = createReviewLiveStatusState({
      hostAnnouncement: null,
      cardIdentity: "card-1:0",
      status: "active",
    });

    expect(initial).toEqual({
      seq: 0,
      text: "",
      source: "none",
      lastHostId: null,
      lastHostMessage: null,
      cardIdentity: "card-1:0",
      status: "active",
    });

    const synced = syncReviewLiveStatus(initial, {
      hostAnnouncement: null,
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(synced).toBe(initial);
  });

  test("initializes non-empty host announcement with seq 1 and stays idempotent on identical re-renders", () => {
    const initial = createReviewLiveStatusState({
      hostAnnouncement: { id: 1, message: "Answer revealed." },
      cardIdentity: "card-1:0",
      status: "active",
    });

    expect(initial).toEqual({
      seq: 1,
      text: "Answer revealed.",
      source: "host",
      lastHostId: 1,
      lastHostMessage: "Answer revealed.",
      cardIdentity: "card-1:0",
      status: "active",
    });

    const synced = syncReviewLiveStatus(initial, {
      hostAnnouncement: { id: 1, message: "Answer revealed." },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(synced).toBe(initial);
  });

  test("allows internal announcements to take over after a host announcement without being shadowed on unchanged re-renders", () => {
    const afterHost = syncReviewLiveStatus(
      createReviewLiveStatusState({
        hostAnnouncement: null,
        cardIdentity: "card-1:0",
        status: "active",
      }),
      {
        hostAnnouncement: { id: 1, message: "Rated Good. Next interval: 10m." },
        cardIdentity: "card-2:0",
        status: "active",
      },
    );
    expect(afterHost.seq).toBe(1);
    expect(afterHost.text).toBe("Rated Good. Next interval: 10m.");
    expect(afterHost.source).toBe("host");

    // Internal hint push on Card 2 takes over while preserving lastHostId/lastHostMessage
    const afterHint = pushInternalReviewLiveStatus(afterHost, "Revealed Hint 1.");
    expect(afterHint).toEqual({
      seq: 2,
      text: "Revealed Hint 1.",
      source: "internal",
      lastHostId: 1,
      lastHostMessage: "Rated Good. Next interval: 10m.",
      cardIdentity: "card-2:0",
      status: "active",
    });

    // Re-rendering with the already-consumed host prop must NOT overwrite or shadow the internal message
    const rerendered = syncReviewLiveStatus(afterHint, {
      hostAnnouncement: { id: 1, message: "Rated Good. Next interval: 10m." },
      cardIdentity: "card-2:0",
      status: "active",
    });
    expect(rerendered).toBe(afterHint);

    // Only a genuinely new host id or message takes over
    const afterNextHost = syncReviewLiveStatus(rerendered, {
      hostAnnouncement: { id: 2, message: "Answer revealed." },
      cardIdentity: "card-2:0",
      status: "active",
    });
    expect(afterNextHost.seq).toBe(3);
    expect(afterNextHost.text).toBe("Answer revealed.");
    expect(afterNextHost.source).toBe("host");
    expect(afterNextHost.lastHostId).toBe(2);
  });

  test("increments seq monotonically for consecutive identical host and internal messages", () => {
    let state = createReviewLiveStatusState({
      hostAnnouncement: null,
      cardIdentity: "card-1:0",
      status: "active",
    });

    state = syncReviewLiveStatus(state, {
      hostAnnouncement: { id: 1, message: "Good rating undone." },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(state.seq).toBe(1);

    state = syncReviewLiveStatus(state, {
      hostAnnouncement: { id: 2, message: "Good rating undone." },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(state.seq).toBe(2);
    expect(state.text).toBe("Good rating undone.");

    // Consecutive identical internal messages each bump seq
    state = pushInternalReviewLiveStatus(state, "Swipe cancelled.");
    expect(state.seq).toBe(3);
    expect(state.text).toBe("Swipe cancelled.");

    state = pushInternalReviewLiveStatus(state, "Swipe cancelled.");
    expect(state.seq).toBe(4);
    expect(state.text).toBe("Swipe cancelled.");

    // Same host id with a changed message also counts as a new host update
    state = syncReviewLiveStatus(state, {
      hostAnnouncement: { id: 2, message: "Answer revealed." },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(state.seq).toBe(5);
    expect(state.text).toBe("Answer revealed.");
    expect(state.source).toBe("host");
  });

  test("clears stale internal messages on unannounced Card change, while allowing simultaneous Card advance + host announcement", () => {
    const withHint = pushInternalReviewLiveStatus(
      createReviewLiveStatusState({
        hostAnnouncement: null,
        cardIdentity: "card-1:0",
        status: "active",
      }),
      "Revealed Hint 1.",
    );
    expect(withHint.text).toBe("Revealed Hint 1.");

    // Unannounced Card advance clears stale internal text
    const afterSilentAdvance = syncReviewLiveStatus(withHint, {
      hostAnnouncement: null,
      cardIdentity: "card-2:0",
      status: "active",
    });
    expect(afterSilentAdvance.text).toBe("");
    expect(afterSilentAdvance.source).toBe("none");
    expect(afterSilentAdvance.cardIdentity).toBe("card-2:0");

    // Simultaneous Card advance + host rating announcement displays the host message
    const afterRatedAdvance = syncReviewLiveStatus(withHint, {
      hostAnnouncement: { id: 10, message: "Rated Good. Next interval: 10m." },
      cardIdentity: "card-2:0",
      status: "active",
    });
    expect(afterRatedAdvance.seq).toBe(withHint.seq + 1);
    expect(afterRatedAdvance.text).toBe("Rated Good. Next interval: 10m.");
    expect(afterRatedAdvance.source).toBe("host");
    expect(afterRatedAdvance.cardIdentity).toBe("card-2:0");
  });

  test("suppresses internal messages during caught_up while preserving host announcements", () => {
    const withHint = pushInternalReviewLiveStatus(
      createReviewLiveStatusState({
        hostAnnouncement: null,
        cardIdentity: "card-1:0",
        status: "active",
      }),
      "Revealed Hint 1.",
    );

    // Unannounced caught_up clears internal text
    const caughtUpCleared = syncReviewLiveStatus(withHint, {
      hostAnnouncement: null,
      cardIdentity: null,
      status: "caught_up",
    });
    expect(caughtUpCleared.text).toBe("");
    expect(caughtUpCleared.source).toBe("none");

    // Internal pushes during caught_up are ignored (referentially identical)
    expect(pushInternalReviewLiveStatus(caughtUpCleared, "Swipe cancelled.")).toBe(caughtUpCleared);

    // Simultaneous caught_up + host rating announcement displays and preserves the host message
    const caughtUpWithHost = syncReviewLiveStatus(withHint, {
      hostAnnouncement: { id: 4, message: "Rated Easy. Next interval: 4d." },
      cardIdentity: null,
      status: "caught_up",
    });
    expect(caughtUpWithHost.text).toBe("Rated Easy. Next interval: 4d.");
    expect(caughtUpWithHost.source).toBe("host");
    expect(pushInternalReviewLiveStatus(caughtUpWithHost, "Revealed Hint 1.")).toBe(
      caughtUpWithHost,
    );

    // Host message stays visible when transitioning into caught_up without a new host announcement
    const activeWithHost = createReviewLiveStatusState({
      hostAnnouncement: { id: 5, message: "Buried Card until tomorrow." },
      cardIdentity: "card-1:0",
      status: "active",
    });
    const hostPreserved = syncReviewLiveStatus(activeWithHost, {
      hostAnnouncement: { id: 5, message: "Buried Card until tomorrow." },
      cardIdentity: null,
      status: "caught_up",
    });
    expect(hostPreserved.text).toBe("Buried Card until tomorrow.");
    expect(hostPreserved.source).toBe("host");
  });

  test("ignores empty or whitespace-only internal messages and clears cleanly on explicit host clear", () => {
    const withHost = createReviewLiveStatusState({
      hostAnnouncement: { id: 1, message: "Answer revealed." },
      cardIdentity: "card-1:0",
      status: "active",
    });

    expect(pushInternalReviewLiveStatus(withHost, "")).toBe(withHost);
    expect(pushInternalReviewLiveStatus(withHost, "   \n\t ")).toBe(withHost);

    const withInternal = pushInternalReviewLiveStatus(withHost, "Revealed Hint 1.");

    // Explicit host clear to null clears internal text too without resurfacing old text
    const clearedToNull = syncReviewLiveStatus(withInternal, {
      hostAnnouncement: null,
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(clearedToNull.text).toBe("");
    expect(clearedToNull.source).toBe("none");
    expect(clearedToNull.lastHostId).toBeNull();
    expect(clearedToNull.lastHostMessage).toBeNull();

    // Explicit host clear via whitespace-only message clears without bumping seq
    const clearedToWhitespace = syncReviewLiveStatus(withInternal, {
      hostAnnouncement: { id: 2, message: "   " },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(clearedToWhitespace.seq).toBe(withInternal.seq);
    expect(clearedToWhitespace.text).toBe("");
    expect(clearedToWhitespace.source).toBe("none");
    expect(clearedToWhitespace.lastHostId).toBe(2);
    expect(clearedToWhitespace.lastHostMessage).toBe("   ");

    // Re-syncing the same whitespace host announcement is idempotent
    expect(
      syncReviewLiveStatus(clearedToWhitespace, {
        hostAnnouncement: { id: 2, message: "   " },
        cardIdentity: "card-1:0",
        status: "active",
      }),
    ).toBe(clearedToWhitespace);

    // Initial whitespace-only host announcement produces empty initial state
    const initialWhitespace = createReviewLiveStatusState({
      hostAnnouncement: { id: 0, message: "  " },
      cardIdentity: "card-1:0",
      status: "active",
    });
    expect(initialWhitespace).toEqual({
      seq: 0,
      text: "",
      source: "none",
      lastHostId: 0,
      lastHostMessage: "  ",
      cardIdentity: "card-1:0",
      status: "active",
    });
  });
});
