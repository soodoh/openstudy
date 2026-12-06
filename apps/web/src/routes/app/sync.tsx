import { Button } from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  clearOfflineCollection,
  hasOfflineCollection,
  seedOfflineCollection,
  subscribeToReplicaChanges,
} from "../../offline/replica";
import { OfflineSetupError } from "../../offline/setup-error";
import { isOfflineShellReady } from "../../offline/shell-client";

export const Route = createFileRoute("/app/sync")({ component: SyncHub });

function SyncHub() {
  const { session } = Route.useRouteContext();
  const userId = session.user.id;
  const [replica, setReplica] = useState(false);
  const [shell, setShell] = useState(false);
  const ready = replica && shell;
  const [busy, setBusy] = useState<"download" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let generation = 0;
    function check() {
      const request = ++generation;
      void Promise.all([
        hasOfflineCollection(userId).catch(() => false),
        isOfflineShellReady().catch(() => false),
      ]).then(([saved, installed]) => {
        if (request !== generation) return;
        setReplica(saved);
        setShell(installed);
      });
    }
    const unsubscribe = subscribeToReplicaChanges(check);
    check();
    return () => {
      generation++;
      unsubscribe();
    };
  }, [userId]);

  async function download() {
    setBusy("download");
    setError(null);
    try {
      await seedOfflineCollection(userId);
      setReplica(true);
      setShell(true);
    } catch (failure) {
      setReplica(false);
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
      await clearOfflineCollection();
      setReplica(false);
    } catch {
      setError("Could not remove the local Collection. Please try again.");
    } finally {
      setBusy(null);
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
          {busy === "download"
            ? "Preparing offline access…"
            : ready
              ? "Ready offline"
              : "Not available offline"}
        </p>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {import.meta.env.PROD ? (
          <div className="flex flex-wrap gap-2">
            {!ready ? (
              <Button type="button" disabled={busy !== null} onClick={() => void download()}>
                Download Collection
              </Button>
            ) : null}
            {replica ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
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
