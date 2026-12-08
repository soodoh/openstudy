import type { CollectionSnapshot, OfflineTrashChange } from "@openstudy/domain";
import { TrashManager, type TrashRestorePayload } from "@openstudy/ui";
import { useMemo, useState } from "react";
import { enqueuePendingChanges } from "./browser-pending-queue";
import { planTrashChanges } from "./pending-plans";
import type { OfflineReplicaView } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { buildOfflineTrash } from "./trash-view";

/** Decks restore first, so selected Notes and Cards can return to their selected Home Decks. */
export function offlineRestoreChanges({
  deckIds,
  noteIds,
  cardIds,
  targetDeckId,
}: TrashRestorePayload): OfflineTrashChange[] {
  const target = targetDeckId ?? null;
  return [
    ...deckIds.map((id) => ({ kind: "restore_deck", id }) as const),
    ...noteIds.map((id) => ({ kind: "restore_note", id, targetDeckId: target }) as const),
    ...cardIds.map((id) => ({ kind: "restore_card", id, targetDeckId: target }) as const),
  ];
}

export async function enqueueOfflineTrashAction(
  replica: OfflineReplicaView,
  changes: readonly OfflineTrashChange[],
): Promise<string | null> {
  const checkpoint = { generation: replica.generation, cursor: replica.snapshot.cursor };
  const notSaved = "The change was not saved on this device. Please try again.";
  try {
    const result = await enqueuePendingChanges(checkpoint, planTrashChanges(changes));
    if (result.status === "stale") {
      return "This item changed on this device. Review it, or resolve earlier changes in Sync Hub, and try again.";
    }
    if (result.status !== "saved") return notSaved;
  } catch {
    return notSaved;
  }
  if (navigator.onLine) void syncOfflineCollection(undefined, { afterCurrent: true });
  return null;
}

export function OfflineTrash({
  replica,
  snapshot,
}: {
  readonly replica: OfflineReplicaView;
  readonly snapshot: CollectionSnapshot;
}) {
  const trash = useMemo(() => buildOfflineTrash(snapshot, Date.now()), [snapshot]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const writable = replica.writesAllowed && !replica.sync.needsReseed;

  async function restore(payload: TrashRestorePayload) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const failure = await enqueueOfflineTrashAction(replica, offlineRestoreChanges(payload));
      if (failure) throw new Error(failure);
      const total = payload.deckIds.length + payload.noteIds.length + payload.cardIds.length;
      setStatus(`Restored ${total} ${total === 1 ? "item" : "items"} from Trash on this device.`);
    } catch (failure) {
      // The Home Deck picker shows its own error; keep the list error visible too.
      setError(failure instanceof Error ? failure.message : String(failure));
      throw failure;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="offline-page-title" tabIndex={-1} className="outline-none">
      <TrashManager
        items={trash.items}
        activeDecks={trash.activeDecks}
        retentionDays={trash.retentionDays}
        busy={busy || !writable}
        statusMessage={status}
        errorMessage={
          error ?? (writable ? null : "This offline copy is read-only. Restore is unavailable.")
        }
        onDismissStatus={() => setStatus(null)}
        onRestoreItems={restore}
      />
    </div>
  );
}
