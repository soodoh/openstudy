import {
  type CollectionSnapshot,
  canonicalizeTagKey,
  type DomainCommandReceipt,
  isOfflineEditableField,
  isSupportedPendingNoteChange,
  mergeOfflineNoteTags,
  type Note,
  type OfflineNoteChange,
  type PendingNoteChange,
  type PendingNoteEdit,
  type SupportedPendingNoteChange,
} from "@openstudy/domain";

export interface PendingChangeProblem {
  readonly kind: "conflict" | "held";
  readonly message: string;
  readonly revision?: number;
  readonly rejectedResolution?: boolean;
}

export interface OfflinePendingChange {
  /** Stable device-local dependency key, even if resolution issues a new operation ID. */
  readonly id: string;
  readonly edit: SupportedPendingNoteChange;
  /** Retained while a new operation attempts to resolve the conflict. */
  readonly original?: PendingNoteChange;
  readonly requires: readonly string[];
  readonly problem?: PendingChangeProblem;
  readonly releasesDependents: boolean;
}

export interface OfflineVerifiedChange {
  readonly id: string;
  readonly label: string;
  readonly receipt: DomainCommandReceipt;
  readonly releasesDependents: boolean;
}

export interface OfflineSyncLedger {
  readonly pending: readonly OfflinePendingChange[];
  readonly verified: readonly OfflineVerifiedChange[];
  readonly needsReseed?: boolean;
}

interface LegacyLedger {
  readonly pending?: { readonly edit: PendingNoteEdit; readonly held?: string };
  readonly verified?: DomainCommandReceipt;
  readonly needsReseed?: boolean;
}

export function readSyncLedger(
  saved: OfflineSyncLedger | LegacyLedger | undefined,
): OfflineSyncLedger {
  if (saved && Array.isArray(saved.pending) && Array.isArray(saved.verified)) {
    return saved as OfflineSyncLedger;
  }
  const old = saved as LegacyLedger | undefined;
  return {
    needsReseed: old?.needsReseed,
    pending: old?.pending
      ? [
          {
            id: old.pending.edit.operationId,
            edit: old.pending.edit,
            requires: [],
            releasesDependents: true,
            ...(old.pending.held ? { problem: { kind: "held", message: old.pending.held } } : {}),
          },
        ]
      : [],
    verified: old?.verified
      ? [
          {
            id: old.verified.operationId,
            label: "Edit Note field",
            receipt: old.verified,
            releasesDependents: true,
          },
        ]
      : [],
  };
}

export function noteChangeLabel(edit: SupportedPendingNoteChange): string {
  if (!isSupportedPendingNoteChange(edit)) return "Unsupported Pending Change";
  if (edit.version === 1) return `Edit ${edit.command.payload.fieldName}`;
  const { change } = edit.command.payload;
  switch (change.kind) {
    case "field":
      return `Edit ${change.fieldName}`;
    case "tags":
      return "Edit Tags";
    case "trash":
      return "Move Note to Trash";
  }
}

export function dependencyReceipts(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
): string[] | null {
  const operations: string[] = [];
  for (const id of pending.requires) {
    const confirmed = ledger.verified.find((entry) => entry.id === id && entry.releasesDependents);
    if (!confirmed) return null;
    operations.push(confirmed.receipt.operationId);
  }
  return operations;
}

export function recordVerified(
  ledger: OfflineSyncLedger,
  receipt: DomainCommandReceipt,
): OfflineSyncLedger {
  const entry = ledger.pending.find(({ edit }) => edit.operationId === receipt.operationId);
  if (!entry) return ledger;
  const pending = ledger.pending.filter(({ id }) => id !== entry.id);
  const stillRequired = new Set(pending.flatMap(({ requires }) => requires));
  const verified = [
    {
      id: entry.id,
      label: noteChangeLabel(entry.edit),
      receipt,
      releasesDependents: entry.releasesDependents,
    },
    ...ledger.verified,
  ].filter(({ id }, index) => index < 50 || stillRequired.has(id));
  return { ...ledger, pending, verified };
}

export function editableNoteField(
  snapshot: CollectionSnapshot,
  note: Note,
  fieldName: string,
): string | undefined {
  const field = snapshot.noteTypes
    .find(({ id }) => id === note.noteTypeId)
    ?.fields.find(({ name }) => name === fieldName);
  return field && isOfflineEditableField(field.kind) && Object.hasOwn(note.fields, fieldName)
    ? note.fields[fieldName]
    : undefined;
}

/** A discarded/replaced dependency cannot keep its old result in the local view. */
export function projectableChanges(ledger: OfflineSyncLedger): OfflinePendingChange[] {
  const satisfied = ledger.verified.filter(({ releasesDependents }) => releasesDependents);
  const available = new Set(satisfied.map(({ id }) => id));
  const clean = new Set(available);
  const projected: OfflinePendingChange[] = [];
  for (const entry of ledger.pending) {
    if (entry.problem?.kind === "held" || !entry.requires.every((id) => available.has(id)))
      continue;
    const { edit } = entry;
    if (!isSupportedPendingNoteChange(edit)) continue;
    const compatible = !entry.problem && entry.requires.every((id) => clean.has(id));
    if (edit.version === 2 && edit.command.payload.change.kind === "trash" && !compatible) continue;
    projected.push(entry);
    available.add(entry.id);
    if (compatible) clean.add(entry.id);
  }
  return projected;
}

export function projectPendingNote(note: Note, pending: readonly OfflinePendingChange[]): Note {
  let local = note;
  for (const entry of pending) {
    // Proposed resolutions live in Sync Hub until verified. New local work
    // must not depend on a rejected or still-unverified proposal.
    const edit = entry.original ?? entry.edit;
    if (
      local.trashedAt !== null ||
      !isSupportedPendingNoteChange(edit) ||
      edit.command.payload.id !== note.id
    )
      continue;
    if (edit.version === 1) {
      const { fieldName, value } = edit.command.payload;
      local = { ...local, fields: { ...local.fields, [fieldName]: value } };
      continue;
    }
    const { change } = edit.command.payload;
    switch (change.kind) {
      case "field":
        local = { ...local, fields: { ...local.fields, [change.fieldName]: change.value } };
        break;
      case "tags":
        local = { ...local, tags: mergeOfflineNoteTags(local.tags, change) };
        break;
      case "trash":
        local = { ...local, trashedAt: 0 };
        break;
      default: {
        const exhaustive: never = change;
        return exhaustive;
      }
    }
  }
  return local;
}

function tagKeys(change: Extract<OfflineNoteChange, { kind: "tags" }>): string[] {
  return [...change.add, ...change.remove].map(canonicalizeTagKey);
}

/** Only a change that read a previous device-local result depends on it. */
export function noteChangeDependencies(
  pending: readonly OfflinePendingChange[],
  noteId: string,
  change: OfflineNoteChange,
): string[] {
  const tagMembership = new Set(change.kind === "tags" ? tagKeys(change) : []);
  const dependencies = new Set<string>();
  for (const { id, edit } of pending) {
    if (!isSupportedPendingNoteChange(edit) || edit.command.payload.id !== noteId) continue;
    if (change.kind === "trash") dependencies.add(id);
    else if (edit.version === 1) {
      if (change.kind === "field" && edit.command.payload.fieldName === change.fieldName)
        dependencies.add(id);
    } else {
      const previous = edit.command.payload.change;
      if (
        change.kind === "field" &&
        previous.kind === "field" &&
        previous.fieldName === change.fieldName
      )
        dependencies.add(id);
      if (previous.kind === "tags" && tagKeys(previous).some((key) => tagMembership.has(key)))
        dependencies.add(id);
    }
  }
  return [...dependencies];
}
