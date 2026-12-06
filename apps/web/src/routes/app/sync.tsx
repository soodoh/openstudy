import { Button } from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  type OfflineReplicaView,
  readOfflineReplica,
  removeOfflineCollection,
  seedOfflineCollection,
  subscribeToReplicaChanges,
} from "../../offline/replica";
import { syncOfflineCollection } from "../../offline/replica-sync";
import { OfflineSetupError } from "../../offline/setup-error";
import { isOfflineShellReady } from "../../offline/shell-client";
import { OfflineSyncStatus } from "../../offline/sync-status";

export const Route = createFileRoute("/app/sync")({ component: SyncHub });

function SyncHub() {
  const { session } = Route.useRouteContext();
  const userId = session.user.id;
  const [replica, setReplica] = useState<OfflineReplicaView | null>(null);
  const [shell, setShell] = useState(false);
  const ready = replica && shell;
  const [busy, setBusy] = useState<"download" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let generation = 0;
    function check() {
      const request = ++generation;
      void Promise.all([
        readOfflineReplica(userId).catch(() => null),
        isOfflineShellReady().catch(() => false),
      ]).then(([saved, installed]) => {
        if (request !== generation) return;
        setReplica(saved);
        setShell(installed);
      });
    }
    const unsubscribe = subscribeToReplicaChanges(check);
    const reconnect = () => void syncOfflineCollection(userId);
    window.addEventListener("online", reconnect);
    check();
    reconnect();
    return () => {
      generation++;
      unsubscribe();
      window.removeEventListener("online", reconnect);
    };
  }, [userId]);

  async function download() {
    setBusy("download");
    setError(null);
    try {
      await seedOfflineCollection(userId);
      setReplica(await readOfflineReplica(userId));
      setShell(true);
    } catch (failure) {
      setReplica(await readOfflineReplica(userId).catch(() => null));
      const detail =
        failure instanceof OfflineSetupError
          ? failure.message
          : "Reconnect and try downloading the Collection again.";
      setError(`Offline setup did not finish. ${detail}`);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("remove");
    setError(null);
    try {
      await removeOfflineCollection();
      setReplica(null);
    } catch {
      setError("Could not remove the local Collection. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function syncNow() {
    setSyncing(true);
    try {
      await syncOfflineCollection(userId);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Sync Hub</h1>
      <section className="max-w-xl space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="font-semibold">Offline Collection</h2>
        <p className="text-sm text-muted-foreground">
          Only download your Collection on a browser you trust. Anyone with access to this browser
          profile can access its local storage. You can browse downloaded Notes and Decks without a
          connection; media and Review history are not downloaded.
        </p>
        <p role="status" className="text-sm">
          {syncing
            ? "Syncing…"
            : busy === "download"
              ? "Preparing offline access…"
              : ready
                ? "Ready offline"
                : "Not available offline"}
        </p>
        {replica ? <OfflineSyncStatus replica={replica} /> : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {import.meta.env.PROD ? (
          <div className="flex flex-wrap gap-2">
            {replica?.writesAllowed ? (
              <Button
                type="button"
                disabled={syncing || Boolean(replica.sync.needsReseed)}
                onClick={() => void syncNow()}
              >
                Sync now
              </Button>
            ) : null}
            {!ready && !replica?.sync.pending ? (
              <Button type="button" disabled={busy !== null} onClick={() => void download()}>
                Download Collection
              </Button>
            ) : null}
            {replica ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null || Boolean(replica.sync.pending)}
                onClick={() => void remove()}
              >
                Remove offline Collection
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Offline setup requires a production build.
          </p>
        )}
      </section>
    </section>
  );
}
