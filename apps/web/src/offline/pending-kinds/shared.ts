import type { CollectionCursor, PendingChangeCheckpoint } from "@openstudy/domain";
import { createOperationId } from "../../lib/operation-id";
import type { PendingChangeProblem } from "../sync-ledger";
import type { ChangeView, PendingFootprint, UploadOutcome } from "./types";

export function text(value: string): ChangeView {
  return { shape: "text", text: value };
}

/**
 * The envelope of a new Pending Change saved against the displayed checkpoint. Null when the
 * replica predates sync epochs or the browser can't create an operation ID.
 */
export function pendingCheckpoint(
  { collectionId, revision: baseRevision, syncEpoch }: CollectionCursor,
  operationId: string | undefined = createOperationId(),
): PendingChangeCheckpoint | null {
  return operationId && syncEpoch ? { operationId, collectionId, baseRevision, syncEpoch } : null;
}

export const always = () => true;
export const never = () => false;
export const unchanged = <E>(edit: E) => edit;

/** The payload with verified prerequisite receipts as `dependsOn`. */
export function sendDependencies<
  E extends { readonly command: { readonly payload: { readonly dependsOn: readonly string[] } } },
>(edit: E, dependsOn: readonly string[]): E {
  return { ...edit, command: { ...edit.command, payload: { ...edit.command.payload, dependsOn } } };
}

export const unverifiedChange =
  "The Instance cannot verify whether this change ran or can be safely replayed. It remains on this device.";
export const unverifiedReview =
  "The Instance cannot verify whether this Review change ran or can be safely replayed. It remains on this device.";

/** A held change's problem, shaped as uploads have always saved it. */
export function heldProblem(message: string): PendingChangeProblem {
  return { kind: "held", message, revision: undefined, rejectedResolution: false };
}

/** Hold in Sync Hub and continue the pass. */
export function held(message: string): UploadOutcome {
  return { kind: "hold", problem: heldProblem(message) };
}

/** Hold for resolution at the Instance's revision, then pull. */
export function conflict(
  message: string,
  revision: number,
  rejectedResolution = false,
): UploadOutcome {
  return {
    kind: "conflict",
    problem: { kind: "conflict", message, revision, rejectedResolution },
  };
}

/** A footprint with the given parts; the rest wrote nothing. */
export function footprint(parts: Partial<PendingFootprint> = {}): PendingFootprint {
  return { notes: [], cards: [], decks: [], settings: { reads: [], writes: [] }, ...parts };
}
