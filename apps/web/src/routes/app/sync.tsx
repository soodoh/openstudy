import { Button } from "@openstudy/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import { formatPageTitle } from "../../lib/page-title";
import { DeckMediaPanel } from "../../offline/deck-media-panel";
import { OfflineCollectionBusyError } from "../../offline/editor-lock";
import { removeOfflineCollection, seedOfflineCollection } from "../../offline/replica";
import { syncOfflineCollection } from "../../offline/replica-sync";
import { permitsOfflineSync } from "../../offline/session";
import { OfflineSetupError } from "../../offline/setup-error";
import { isOfflineShellReady } from "../../offline/shell-client";
import { OfflineSyncLedger, SessionExpiryNotice } from "../../offline/sync-status";
import { useDeckMedia } from "../../offline/use-deck-media";
import { useDeckMediaActions } from "../../offline/use-deck-media-actions";
import { OfflineReplicaContext } from "../../offline/use-offline-replica";
import { OfflineSessionContext, useConnection } from "../../offline/use-offline-session";

export const Route = createFileRoute("/app/sync")({
  head: () => ({ meta: [{ title: formatPageTitle("Sync Hub") }] }),
  component: SyncHub,
});

function SyncHub() {
  const { session } = Route.useRouteContext();
  const userId = session.user.id;
  const replica = useContext(OfflineReplicaContext);
  const media = useDeckMedia(replica);
  const mediaActions = useDeckMediaActions(replica);
  const sessionStatus = useContext(OfflineSessionContext);
  const canSync = permitsOfflineSync(useConnection(), sessionStatus);
  const [shell, setShell] = useState(false);
  const ready = replica && shell;
  const [busy, setBusy] = useState<"download" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const replicaGeneration = replica?.generation;
  useEffect(() => {
    if (!replicaGeneration) return;
    let active = true;
    void isOfflineShellReady()
      .catch(() => false)
      .then((installed) => {
        if (active) setShell(installed);
      });
    void syncOfflineCollection(userId);
    return () => {
      active = false;
    };
  }, [userId, replicaGeneration]);

  async function download() {
    setBusy("download");
    setError(null);
    try {
      await seedOfflineCollection(userId);
      setShell(true);
    } catch (failure) {
      const detail =
        failure instanceof OfflineSetupError || failure instanceof OfflineCollectionBusyError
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
    } catch (failure) {
      setError(
        failure instanceof OfflineCollectionBusyError
          ? failure.message
          : "Could not remove the local Collection. Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function syncNow() {
    setSyncing(true);
    try {
      setError(null);
      if (!(await syncOfflineCollection(userId, { afterCurrent: true }))) {
        setError("Sync did not finish. Unverified Pending Changes remain on this device.");
      }
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Sync Hub</h1>
      {sessionStatus === "expired" && replica ? <SessionExpiryNotice /> : null}
      <section className="max-w-xl space-y-3 rounded-xl border border-border bg-card p-5">
        <h2 className="font-semibold">Offline Collection</h2>
        <p className="text-sm text-muted-foreground">
          Only download your Collection on a browser you trust. Anyone with access to this browser
          profile can access its local storage. You can browse downloaded Notes and Decks without a
          connection. Deck media is prepared separately; Review history is not downloaded.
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
        {error ? (
          <p role="alert" className="text-sm text-destructive-text">
            {error}
          </p>
        ) : null}
        {import.meta.env.PROD ? (
          <div className="flex flex-wrap gap-2">
            {replica ? (
              <Button
                type="button"
                disabled={!canSync || syncing || busy !== null}
                onClick={() => void syncNow()}
              >
                {replica.sync.needsReseed ? "Refresh offline Collection" : "Sync now"}
              </Button>
            ) : null}
            {!ready && !replica?.sync.pending.length ? (
              <Button type="button" disabled={busy !== null} onClick={() => void download()}>
                Download Collection
              </Button>
            ) : null}
            {replica ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null || replica.sync.pending.length > 0}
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
      {replica && media ? (
        <DeckMediaPanel
          key={replica.replicaId}
          replica={replica}
          media={media}
          online={canSync}
          actions={mediaActions}
        />
      ) : null}
      {replica ? <OfflineSyncLedger replica={replica} online={canSync} /> : null}
    </section>
  );
}
