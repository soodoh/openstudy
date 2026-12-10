import {
  type CollectionSnapshot,
  isSupportedPendingChange,
  isSupportedPendingNoteChange,
  OFFLINE_NOTE_CHANGE_VERSION,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { type ChangeView, pendingKind } from "./pending-kinds";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  pendingChangeLabel,
} from "./sync-ledger";

/** A Sync Hub choice for a held, blocked, or conflicting Pending Change. */
export type OfflineResolution =
  | { readonly kind: "keep" }
  | { readonly kind: "apply" }
  | { readonly kind: "merge"; readonly value: string };

/** The replica a resolution is offered and written against. */
export interface ResolutionView {
  readonly snapshot: CollectionSnapshot;
  readonly ledger: OfflineSyncLedger;
  readonly writesAllowed: boolean;
}

/** What Sync Hub offers for one entry. */
export interface ResolutionOptions {
  /** The label of the choice that drops the change; null while it may be in flight. */
  readonly dismiss: string | null;
  /** "Apply mine": rewrite the change against the current Instance value. */
  readonly apply: boolean;
  /** A merged field edit can be written. */
  readonly merge: boolean;
  /** The attempted field value a merged edit starts from; null when the change edits no field. */
  readonly mergeDraft: string | null;
}

function canDismiss(ledger: OfflineSyncLedger, entry: OfflinePendingChange): boolean {
  // This version never uploads a change it cannot read, so it can be discarded online or offline,
  // before an upload pass holds it. A newer shell may have sent it, which is the cost of letting
  // the User clear it while offline.
  if (!isSupportedPendingChange(entry.edit)) return true;
  // Only rejected or unsent blocked work can be discarded here. An in-flight or
  // committed command may have a receipt that this tab hasn't downloaded yet.
  return Boolean(entry.problem) || dependencyReceipts(ledger, entry) === null;
}

/** A conflict the displayed replica is current for, so a new operation may be written. */
function canWrite(
  { snapshot, ledger, writesAllowed }: ResolutionView,
  entry: OfflinePendingChange,
) {
  return (
    writesAllowed &&
    !ledger.needsReseed &&
    entry.problem?.kind === "conflict" &&
    (entry.problem.revision ?? Infinity) <= snapshot.cursor.revision
  );
}

/** The field a merged edit would change: a V2 field change only. */
function mergeField(edit: SupportedPendingChange) {
  return isSupportedPendingNoteChange(edit) &&
    edit.version === OFFLINE_NOTE_CHANGE_VERSION &&
    edit.command.payload.change.kind === "field"
    ? edit.command.payload.change
    : null;
}

/**
 * The choices Sync Hub offers for this entry; writes only while online. A write is offered
 * exactly when `resolvePendingChange` would save it, so Sync Hub never shows a button that
 * cannot write.
 */
export function resolutionOptions(
  view: ResolutionView & { readonly online: boolean },
  entry: OfflinePendingChange,
): ResolutionOptions {
  const { edit } = entry;
  const field = mergeField(edit);
  const writes = (choice: OfflineResolution) =>
    view.online && resolvePendingChange(view, entry, choice) !== null;
  return {
    dismiss: canDismiss(view.ledger, entry)
      ? (isSupportedPendingChange(edit) && pendingKind(edit).dismissLabel) ||
        (entry.problem?.kind === "conflict" ? "Keep Instance" : "Discard this change")
      : null,
    apply: writes({ kind: "apply" }),
    merge: field !== null && writes({ kind: "merge", value: field.value }),
    mergeDraft: field?.value ?? null,
  };
}

/**
 * The ledger after this choice, or null when it cannot be saved: "keep" drops the entry; a write
 * replaces it with a new operation against the current Instance value, keeping its dependency
 * key. `operationId` names that new operation (by default a fresh one).
 */
export function resolvePendingChange(
  view: ResolutionView,
  entry: OfflinePendingChange,
  choice: OfflineResolution,
  operationId?: string,
): OfflineSyncLedger | null {
  const { ledger } = view;
  if (choice.kind === "keep") {
    if (!canDismiss(ledger, entry)) return null;
    return { ...ledger, pending: ledger.pending.filter(({ id }) => id !== entry.id) };
  }
  const { edit } = entry;
  if (
    !canWrite(view, entry) ||
    dependencyReceipts(ledger, entry) === null ||
    !isSupportedPendingChange(edit)
  )
    return null;
  const next = pendingKind(edit).rewrite?.(view.snapshot, { ...entry, edit }, choice, operationId);
  if (!next) return null;
  return {
    ...ledger,
    pending: ledger.pending.map((item) => (item.id === entry.id ? next : item)),
  };
}

/** Sync Hub's view of one Pending Change. */
export interface PendingChangeDescription {
  /** The label, with the change's target when it names one. */
  readonly title: string;
  /** What this device attempted; null for a change this version cannot read. */
  readonly attempt: ChangeView | null;
  /** A proposed merged edit that differs from the attempt. */
  readonly proposed?: ChangeView;
  /** The Instance's current value; null until the replica is current for this conflict. */
  readonly instance: ChangeView | null;
  /** Advice shown with a conflict. */
  readonly hint?: string;
}

/** What this device attempted, with any proposed merged edit, as sign-out and Sync Hub show it. */
export function describeAttempt(
  entry: OfflinePendingChange,
): Pick<PendingChangeDescription, "attempt" | "proposed" | "hint"> {
  const { edit } = entry;
  if (!isSupportedPendingChange(edit)) return { attempt: null };
  return pendingKind(edit).describe({ ...entry, edit });
}

/** Sync Hub's description of a Pending Change against the displayed replica. */
export function describePendingChange(
  { snapshot, ledger }: ResolutionView,
  entry: OfflinePendingChange,
): PendingChangeDescription {
  const { edit } = entry;
  const current =
    (entry.problem?.revision ?? Infinity) <= snapshot.cursor.revision && !ledger.needsReseed;
  if (!isSupportedPendingChange(edit))
    return { title: pendingChangeLabel(edit), attempt: null, instance: null };
  const kind = pendingKind(edit);
  const subject = kind.subject?.(snapshot, edit);
  return {
    title: subject ? `${pendingChangeLabel(edit)} · ${subject}` : pendingChangeLabel(edit),
    ...kind.describe({ ...entry, edit }),
    instance: current ? kind.describeInstance(snapshot, { ...entry, edit }) : null,
  };
}

/** Why a change without a problem has not uploaded yet. */
export function pendingQueueStatus(
  ledger: OfflineSyncLedger,
  entry: OfflinePendingChange,
): "queued" | "waiting" | "prerequisite-discarded" | "unsupported" {
  // This version never uploads it, whatever it requires, so the dependency state is moot.
  if (!isSupportedPendingChange(entry.edit)) return "unsupported";
  if (dependencyReceipts(ledger, entry) !== null) return "queued";
  return entry.requires.some(
    (id) =>
      !ledger.pending.some((change) => change.id === id) &&
      !ledger.verified.some((change) => change.id === id && change.releasesDependents),
  )
    ? "prerequisite-discarded"
    : "waiting";
}
