import type {
  ActiveReviewLiveAnnouncement,
  ActiveReviewStatus,
} from "../components/active-review-types";

export interface ReviewLiveStatusInput {
  readonly hostAnnouncement: ActiveReviewLiveAnnouncement | null;
  readonly cardIdentity: string | null;
  readonly status: ActiveReviewStatus;
}

export interface ReviewLiveStatusState {
  readonly seq: number;
  readonly text: string;
  readonly source: "none" | "host" | "internal";
  readonly lastHostId: string | number | null;
  readonly lastHostMessage: string | null;
  readonly cardIdentity: string | null;
  readonly status: ActiveReviewStatus;
}

function hasNonEmptyText(message: string | null): message is string {
  return message !== null && message.trim().length > 0;
}

export function createReviewLiveStatusState(input: ReviewLiveStatusInput): ReviewLiveStatusState {
  const hostId = input.hostAnnouncement?.id ?? null;
  const hostMessage = input.hostAnnouncement?.message ?? null;
  const hasHostText = hasNonEmptyText(hostMessage);

  return {
    seq: hasHostText ? 1 : 0,
    text: hasHostText ? hostMessage : "",
    source: hasHostText ? "host" : "none",
    lastHostId: hostId,
    lastHostMessage: hostMessage,
    cardIdentity: input.cardIdentity,
    status: input.status,
  };
}

export function syncReviewLiveStatus(
  state: ReviewLiveStatusState,
  input: ReviewLiveStatusInput,
): ReviewLiveStatusState {
  const hostId = input.hostAnnouncement?.id ?? null;
  const hostMessage = input.hostAnnouncement?.message ?? null;
  const cardChanged = state.cardIdentity !== input.cardIdentity;
  const statusChanged = state.status !== input.status;
  const hostChanged = state.lastHostId !== hostId || state.lastHostMessage !== hostMessage;

  if (!cardChanged && !statusChanged && !hostChanged) {
    return state;
  }

  let seq = state.seq;
  let text = state.text;
  let source = state.source;

  // Apply Card-change and caught_up invalidation of internal announcements before applying
  // any changed host announcement so simultaneous Card advance + rating shows the rating.
  if (source === "internal" && (cardChanged || input.status === "caught_up")) {
    text = "";
    source = "none";
  }

  if (hostChanged) {
    if (hasNonEmptyText(hostMessage)) {
      seq += 1;
      text = hostMessage;
      source = "host";
    } else {
      text = "";
      source = "none";
    }
  }

  return {
    seq,
    text,
    source,
    lastHostId: hostId,
    lastHostMessage: hostMessage,
    cardIdentity: input.cardIdentity,
    status: input.status,
  };
}

export function pushInternalReviewLiveStatus(
  state: ReviewLiveStatusState,
  message: string,
): ReviewLiveStatusState {
  if (state.status === "caught_up" || !hasNonEmptyText(message)) {
    return state;
  }
  return {
    ...state,
    seq: state.seq + 1,
    text: message,
    source: "internal",
  };
}
