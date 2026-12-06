import { Button } from "@openstudy/ui";
import { useEffect, useRef, useState } from "react";
import { clearLastActiveStudyTarget } from "../lib/last-active-study";
import { withoutOfflineEditors } from "./editor-lock";
import { markLocalSignOut, OFFLINE_SIGN_OUT_GUARD, readOfflineIdentity } from "./identity";
import { clearOfflineCollection, notifyReplicaChanged, readOfflineReplica } from "./replica";
import { syncOfflineCollection, withOfflineSyncLock } from "./replica-sync";
import { noteChangeLabel, type OfflinePendingChange } from "./sync-ledger";
import { PendingChangeAttempt } from "./sync-status";
import { useConnection, useOfflineIdentity, useOfflineSession } from "./use-offline-session";

export function signOutPath(returnTo: string): string {
  return `/sign-out?returnTo=${encodeURIComponent(returnTo)}`;
}

function returnPath() {
  const value = new URLSearchParams(location.search).get("returnTo");
  if (!value) return "/app";
  try {
    const url = new URL(value, location.origin);
    if (
      url.origin === location.origin &&
      (url.pathname === "/app" || url.pathname.startsWith("/app/"))
    ) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // A malformed return path must not prevent cancelling.
  }
  return "/app";
}

type SignOutMode = "clean" | "sync" | { readonly reviewedOperationIds: ReadonlySet<string> };

async function finishSignOut(
  grant: string | undefined,
  mode: SignOutMode,
): Promise<"online" | "local"> {
  return withOfflineSyncLock(() =>
    withoutOfflineEditors(async () => {
      const identity = readOfflineIdentity();
      if (identity.grant !== grant || identity.locked)
        throw new Error("The User changed. Try again from the current session.");
      if (!navigator.onLine && !identity.userId) throw new Error("Reconnect to complete sign-out.");
      if (grant && identity.userId) {
        const result = await clearOfflineCollection(
          grant,
          typeof mode === "object" ? mode : "verified",
        );
        switch (result) {
          case "cleared":
            break;
          case "sealed":
            throw new Error(
              "This device has sealed Pending Changes. Cancel and sign in as the same User to recover them first.",
            );
          case "pending":
            throw new Error(
              mode === "sync"
                ? "Sync did not verify all Pending Changes. Sign-out was cancelled and remaining changes are still on this device."
                : "Review the latest Pending Changes before discarding work on this device.",
            );
          case "access-changed":
            throw new Error("The User changed. Try again from the current session.");
          default: {
            const exhaustive: never = result;
            throw new Error(`Unhandled device cleanup outcome: ${exhaustive}`);
          }
        }
      }
      const ended =
        navigator.onLine &&
        (await fetch("/api/auth/sign-out", {
          method: "POST",
          headers: { "content-type": "application/json", [OFFLINE_SIGN_OUT_GUARD]: grant ?? "" },
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
          body: "{}",
        }).then(
          (response) => response.ok,
          () => false,
        ));
      if (ended) {
        if (identity.userId && readOfflineIdentity().grant === grant)
          clearLastActiveStudyTarget(identity.userId);
        notifyReplicaChanged();
        location.replace(typeof mode === "object" ? "/sign-in?device=discarded" : "/sign-in");
        return "online";
      }
      if (!grant || !identity.userId)
        throw new Error("Could not complete sign-out. Reconnect and try again.");
      markLocalSignOut(grant);
      clearLastActiveStudyTarget(identity.userId);
      notifyReplicaChanged();
      return "local";
    }),
  );
}

export function SignOutScreen() {
  const identity = useOfflineIdentity();
  const online = useConnection();
  const session = useOfflineSession(identity, undefined, false);
  const captured = useRef<{ grant?: string }>(undefined);
  const [pending, setPending] = useState<readonly OfflinePendingChange[]>();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [discarded, setDiscarded] = useState(false);

  useEffect(() => {
    if (!identity || identity.locked || identity.signedOut || captured.current) return;
    const { grant, userId } = identity;
    captured.current = { grant };
    void (async () => {
      try {
        const replica = userId ? await readOfflineReplica(userId) : null;
        const changes = replica?.grant === grant ? (replica?.sync.pending ?? []) : [];
        setPending(changes);
        if (!changes.length) {
          setBusy(true);
          await finishSignOut(grant, "clean");
        }
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Could not complete sign-out.");
        if (userId && readOfflineIdentity().grant === grant) {
          const replica = await readOfflineReplica(userId).catch(() => null);
          if (replica && replica.grant === grant) setPending(replica.sync.pending);
        }
      } finally {
        setBusy(false);
      }
    })();
  }, [identity]);

  if (identity?.locked) return <OfflineAccessLocked grant={identity.grant} />;
  if (identity?.signedOut) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
        <div role="alert">
          <h1 className="text-2xl font-semibold">Signed out on this device</h1>
          {discarded ? <p>Pending Changes were discarded from this device.</p> : null}
          {new URLSearchParams(location.search).get("device") === "cleared" ? (
            <p>The offline Collection was cleared from this device.</p>
          ) : null}
        </div>
        <p>
          The Instance session could not be ended over the network. It cannot resume on this
          browser. Reconnect and sign in to use OpenStudy again.
        </p>
        {online ? (
          <a href="/sign-in" className="underline">
            Go to sign in
          </a>
        ) : null}
      </main>
    );
  }

  const changedUser = captured.current && captured.current.grant !== identity?.grant;
  const hasWork = !changedUser && (pending?.length ?? 0) > 0;
  const syncUnavailable = !online
    ? "Reconnect to sync your Pending Changes before signing out."
    : session === "expired"
      ? "Your session expired. Sign in as the same User before syncing."
      : session === "unreachable"
        ? "The Instance could not be reached. Reconnect to sync first."
        : session !== "active"
          ? "Checking whether the Instance is reachable…"
          : null;

  async function submit(mode: "sync" | "discard") {
    const grant = captured.current?.grant;
    if (!grant || changedUser || (mode === "discard" && !confirmed)) return;
    if (readOfflineIdentity().grant !== grant) return;
    setBusy(true);
    setError(undefined);
    try {
      if (
        mode === "sync" &&
        !(await syncOfflineCollection(identity?.userId, { afterCurrent: true }))
      ) {
        throw new Error(
          "Sync did not finish. Sign-out was cancelled and unverified changes remain on this device.",
        );
      }
      const outcome = await finishSignOut(
        grant,
        mode === "sync"
          ? mode
          : { reviewedOperationIds: new Set(pending?.map(({ edit }) => edit.operationId)) },
      );
      if (mode === "discard" && outcome === "local") setDiscarded(true);
    } catch (failure) {
      if (mode === "discard") setConfirmed(false);
      if (identity?.userId && readOfflineIdentity().grant === grant) {
        const replica = await readOfflineReplica(identity.userId).catch(() => null);
        if (replica?.grant === grant && replica.sync.pending.length)
          setPending(replica.sync.pending);
      }
      setError(failure instanceof Error ? failure.message : "Could not complete sign-out.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">{hasWork ? "Sign-out Preflight" : "Signing out…"}</h1>
      {error || changedUser ? (
        <p role="alert" className="text-destructive-text">
          {changedUser ? "The User changed in another tab." : error}
        </p>
      ) : null}
      {hasWork ? (
        <>
          <p>
            These Pending Changes are saved only on this device or have not been verified on the
            Instance.
          </p>
          <ul className="space-y-2 rounded-md border border-border bg-card p-4">
            {pending?.map((entry) => (
              <li key={entry.id} className="break-words text-sm">
                <p className="font-semibold">{noteChangeLabel(entry.original ?? entry.edit)}</p>
                <PendingChangeAttempt entry={entry} />
                {entry.problem ? <p>{entry.problem.message}</p> : null}
              </li>
            ))}
          </ul>
          <Button
            type="button"
            disabled={busy || Boolean(syncUnavailable)}
            onClick={() => void submit("sync")}
          >
            Sync Pending Changes &amp; sign out
          </Button>
          <p role="status">{busy ? "Working…" : syncUnavailable}</p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              disabled={busy}
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            I understand this will permanently discard unverified work on this device.
          </label>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !confirmed}
            onClick={() => void submit("discard")}
          >
            Discard Pending Changes &amp; sign out
          </Button>
        </>
      ) : null}
      {hasWork || error || changedUser ? (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => location.replace(returnPath())}
        >
          Cancel
        </Button>
      ) : (
        <p role="status">Checking this device before signing out.</p>
      )}
    </main>
  );
}

export function OfflineAccessLocked({ grant }: { readonly grant?: string }) {
  const online = useConnection();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function clear() {
    if (!grant || !confirmed) return;
    setBusy(true);
    try {
      await withOfflineSyncLock(() =>
        withoutOfflineEditors(async () => {
          const identity = readOfflineIdentity();
          if (identity.grant !== grant || !identity.locked) throw new Error("User changed.");
          if ((await clearOfflineCollection(grant, "locked")) !== "cleared")
            throw new Error("User changed.");
          markLocalSignOut(grant);
          if (identity.userId) clearLastActiveStudyTarget(identity.userId);
          notifyReplicaChanged();
          location.replace(
            navigator.onLine ? "/sign-in?device=cleared" : "/sign-out?device=cleared",
          );
        }),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-4 p-6">
      <div role="alert">
        <h1 className="text-2xl font-semibold">Offline Collection locked</h1>
        <p>
          The Instance confirmed that access was revoked. Pending Changes are sealed until the same
          User signs in again or clears this device.
        </p>
      </div>
      {online ? (
        <a href="/sign-in?unlock=true" className="underline">
          Sign in to recover access
        </a>
      ) : (
        <p>Reconnect to sign in and recover access.</p>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          disabled={busy}
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        Permanently delete the offline Collection and its Pending Changes from this device.
      </label>
      <Button
        type="button"
        variant="destructive"
        disabled={busy || !confirmed}
        onClick={() => void clear()}
      >
        Clear offline Collection
      </Button>
      {error ? <p role="alert">Could not clear the device. Please try again.</p> : null}
    </main>
  );
}
