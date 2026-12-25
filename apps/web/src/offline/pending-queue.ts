import {
  isSupportedPendingChange,
  MAX_PENDING_CHANGE_DEPENDENCIES,
  MAX_PENDING_CHANGES,
} from "@openstudy/domain";
import { pendingMediaUploadAssetId, queuePlacesUsed } from "./local-media-assets";
import {
  type Dependencies,
  type DependencyRead,
  dependenciesFor,
  type StaleResult,
} from "./pending-dependencies";
import { type OfflineResolution, resolvePendingChange } from "./pending-resolution";
import {
  matchesCheckpoint,
  type OfflineReplicaView,
  type ReplicaAccess,
  sameCursor,
  type WriteCheckpoint,
} from "./replica-access";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  type PlannedChange,
  pendingEntry,
} from "./sync-ledger";

/** What a planner sees: the ready replica inside the write transaction. */
export interface PlanningView extends OfflineReplicaView {
  /** The `authoredAt` of every change this write saves, and the time planners stamp rows with. */
  readonly now: number;
  /** The ledger this write would save with these changes appended (Undo's check, Trash chains). */
  withChanges(changes: readonly PlannedChange[]): OfflineSyncLedger;
  /**
   * The earlier entries a new change read (`pending-dependencies.ts`), over the ledger with this
   * plan's `after` changes appended, so a change can read an earlier change of the same plan.
   */
  dependencies(
    reads: readonly DependencyRead[],
    options?: {
      readonly after?: readonly PlannedChange[];
      readonly skipped?: ReadonlySet<string>;
    },
  ): Dependencies;
}

/** Why a save was refused, when reconnecting to sync the queue lets the User save it. */
export type UnavailableReason =
  /** The save would leave more than `MAX_PENDING_CHANGES`. */
  | "queue-full"
  /** The change read more than `MAX_PENDING_CHANGE_DEPENDENCIES` earlier Pending Changes. */
  | "too-many-dependencies";

const UNAVAILABLE_REASON_MESSAGES = {
  "queue-full": `Not saved. This device can hold up to ${MAX_PENDING_CHANGES} Pending Changes. Reconnect to sync them and clear the queue, or resolve held ones in Sync Hub, then try again.`,
  "too-many-dependencies": `Not saved. This change depends on more than ${MAX_PENDING_CHANGE_DEPENDENCIES} Pending Changes. Reconnect to sync them, then try again.`,
} satisfies Record<UnavailableReason, string>;

/** What to tell the User when a refused save names a reason; otherwise the caller's own message. */
export function unavailableMessage(result: EnqueueResult<unknown> | null): string | undefined {
  return result?.status === "unavailable" && result.reason
    ? UNAVAILABLE_REASON_MESSAGES[result.reason]
    : undefined;
}

export type PendingPlan<R> =
  | {
      readonly status: "planned";
      /** Saved in order; none is a successful no-op. */
      readonly changes: readonly PlannedChange[];
      /** Media Asset bytes by asset ID; each must belong to a planned V9 upload. */
      readonly bytes?: ReadonlyMap<string, Blob>;
      readonly result: R;
    }
  /** The view no longer matches what the User chose. */
  | StaleResult
  /** The User's input cannot be saved; `message` says why. */
  | { readonly status: "invalid"; readonly message: string }
  /** This replica cannot save it now. */
  | { readonly status: "unavailable" };

/** One User intent's rules: what to read, what is stale, and which changes to save. */
export interface PendingPlanner<R> {
  /**
   * Pure and synchronous: it runs inside the transaction, must never await, and may run twice
   * (a quota retry), so it creates new operation IDs each time.
   */
  plan(view: PlanningView): PendingPlan<R>;
  /** Also writable while a pull waits on a rating's receipt (`awaitingReviewReceipt`). Undo only. */
  readonly duringReceiptRecovery?: boolean;
}

export type EnqueueResult<R> =
  /** The plan's changes are committed (possibly none). */
  | { readonly status: "saved"; readonly result: R }
  | StaleResult
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "unavailable"; readonly reason?: UnavailableReason };

export type StagedChanges<R> =
  | Exclude<EnqueueResult<R>, { status: "saved" }>
  | {
      readonly status: "saved";
      readonly result: R;
      /** The ledger to publish; null when there is nothing to write. */
      readonly ledger: OfflineSyncLedger | null;
      readonly bytes: ReadonlyMap<string, Blob>;
      /** Some saved change can upload now (it has no problem). */
      readonly uploads: boolean;
    };

const unavailable = { status: "unavailable" } as const;
const queueFull = { status: "unavailable", reason: "queue-full" } as const;
const tooManyDependencies = { status: "unavailable", reason: "too-many-dependencies" } as const;

/**
 * The pure part of a save: the checkpoint, the replica gates, the plan, and the records. Order:
 * checkpoint (`stale`); writes allowed, no reseed pending, a sync epoch and room in the queue
 * (`unavailable`); the plan; room for every planned change, and dependencies and an envelope the
 * Instance accepts for each.
 */
export function stagePendingChanges<R>(
  view: OfflineReplicaView,
  expected: WriteCheckpoint,
  planner: PendingPlanner<R>,
  now: number,
): StagedChanges<R> {
  if (!matchesCheckpoint(view, expected)) return { status: "stale" };
  const { snapshot, sync, writesAllowed } = view;
  const recovering = planner.duringReceiptRecovery === true && sync.awaitingReviewReceipt === true;
  if (!writesAllowed || (sync.needsReseed && !recovering) || !snapshot.cursor.syncEpoch)
    return unavailable;
  const room = MAX_PENDING_CHANGES - queuePlacesUsed(sync);
  if (room <= 0) return queueFull;
  const withChanges = (changes: readonly PlannedChange[]): OfflineSyncLedger => ({
    ...sync,
    pending: [...sync.pending, ...changes.map((change) => pendingEntry(change, now))],
  });
  const plan = planner.plan({
    ...view,
    now,
    withChanges,
    dependencies: (reads, { after = [], skipped } = {}) =>
      dependenciesFor(withChanges(after), reads, { skipped }),
  });
  if (plan.status !== "planned") return plan;
  if (plan.changes.length > room) return queueFull;
  if (plan.changes.some(({ requires }) => requires.length > MAX_PENDING_CHANGE_DEPENDENCIES))
    return tooManyDependencies;
  if (!plan.changes.every(({ edit }) => isSupportedPendingChange(edit))) return unavailable;
  const entries = plan.changes.map((change) => pendingEntry(change, now));
  const bytes = plan.bytes ?? new Map<string, Blob>();
  const uploads = new Set(entries.flatMap((entry) => pendingMediaUploadAssetId(entry) ?? []));
  for (const assetId of bytes.keys()) {
    if (!uploads.has(assetId))
      throw new Error(`Saved bytes of Media Asset ${assetId} have no planned upload.`);
  }
  return {
    status: "saved",
    result: plan.result,
    ledger: entries.length ? { ...sync, pending: [...sync.pending, ...entries] } : null,
    bytes,
    uploads: entries.some(({ problem }) => !problem),
  };
}

export interface PendingQueueHost {
  readonly access: ReplicaAccess;
  now(): number;
  /** Starts an upload pass behind any pass in flight (in the browser, only while online). */
  requestSync(userId: string): void;
}

/** Every save of a Pending Change on this device, and Sync Hub's resolution of one. */
export interface PendingQueue {
  /**
   * Saves a planner's changes, their Media Asset bytes and the ledger in one transaction, then
   * tells other tabs and starts a sync. Every refusal is a result; it rejects only on a storage
   * failure (after one quota reclaim and retry) or a planner exception, and then keeps nothing.
   */
  enqueue<R>(expected: WriteCheckpoint, planner: PendingPlanner<R>): Promise<EnqueueResult<R>>;
  /**
   * Sync Hub: "keep" drops the entry; a write replaces it against the exact Collection revision
   * Sync Hub displayed and starts a sync. False when the replica or the entry changed.
   */
  resolve(
    expected: OfflineReplicaView,
    target: OfflinePendingChange,
    choice: OfflineResolution,
  ): Promise<boolean>;
}

export function createPendingQueue(host: PendingQueueHost): PendingQueue {
  const { access } = host;
  return {
    async enqueue<R>(expected: WriteCheckpoint, planner: PendingPlanner<R>) {
      let userId = "";
      const staged = await access.ready("readwrite", (store, view): StagedChanges<R> => {
        const next = stagePendingChanges(view, expected, planner, host.now());
        if (next.status !== "saved" || !next.ledger) return next;
        // The durable commands are also the local overlay, and an upload's bytes are saved with
        // the change that references them: one commit, or nothing.
        for (const [assetId, blob] of next.bytes) store.pendingMedia.put(assetId, blob);
        store.putLedger(view.sync, next.ledger);
        userId = view.snapshot.collection.userId;
        return next;
      });
      if (!staged) return unavailable;
      if (staged.status !== "saved") return staged;
      if (staged.ledger) {
        access.notifyChanged();
        if (staged.uploads) host.requestSync(userId);
      }
      return { status: "saved", result: staged.result };
    },

    async resolve(expected, target, choice) {
      let userId = "";
      const saved = await access.ready("readwrite", (store, view) => {
        const { sync, snapshot, writesAllowed } = view;
        const entry = sync.pending.find(({ id }) => id === target.id);
        if (
          !matchesCheckpoint(view, { generation: expected.generation }) ||
          !entry ||
          entry.edit.operationId !== target.edit.operationId ||
          // A write uses the exact Collection revision Sync Hub displayed.
          (choice.kind !== "keep" && !sameCursor(snapshot.cursor, expected.snapshot.cursor))
        )
          return false;
        const next = resolvePendingChange({ snapshot, ledger: sync, writesAllowed }, entry, choice);
        if (!next) return false;
        store.putLedger(sync, next);
        userId = snapshot.collection.userId;
        return true;
      });
      if (!saved) return false;
      access.notifyChanged();
      if (choice.kind !== "keep") host.requestSync(userId);
      return true;
    },
  };
}
