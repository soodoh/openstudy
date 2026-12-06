import { createContext, useEffect, useState } from "react";
import { type OfflineBrowserIdentity, readOfflineIdentity } from "./identity";
import {
  hasLocalGrant,
  readOfflineReplica,
  recoverOfflineCollection,
  subscribeToReplicaChanges,
} from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { checkOfflineSession, type OfflineSessionStatus } from "./session";

export const OfflineSessionContext = createContext<OfflineSessionStatus | undefined>(undefined);

const probeInterval = 4_000;
const maxSyncRetryDelay = 30_000;

export function useOfflineIdentity() {
  const [identity, setIdentity] = useState<ReturnType<typeof readOfflineIdentity>>();
  useEffect(() => {
    function update() {
      const next = readOfflineIdentity();
      setIdentity((current) =>
        current?.grant === next.grant &&
        current?.locked === next.locked &&
        current?.signedOut === next.signedOut
          ? current
          : next,
      );
    }
    const unsubscribe = subscribeToReplicaChanges(update);
    update();
    return unsubscribe;
  }, []);
  return identity;
}

export function useLocalGrant(grant: string | undefined) {
  const [confirmedGrant, setConfirmedGrant] = useState<string>();
  useEffect(() => {
    if (!grant) return;
    let active = true;
    void hasLocalGrant(grant)
      .catch(() => false)
      .then((ready) => {
        if (active) setConfirmedGrant(ready ? grant : undefined);
      });
    return () => {
      active = false;
    };
  }, [grant]);
  return Boolean(grant && confirmedGrant === grant);
}

export function useConnection() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    function update() {
      setOnline(navigator.onLine);
    }
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    update();
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

export function useOfflineSession(
  identity: OfflineBrowserIdentity | undefined,
  {
    expectedUserId,
    resume = true,
  }: { readonly expectedUserId?: string; readonly resume?: boolean } = {},
) {
  const [result, setResult] = useState<{ grant: string; status: OfflineSessionStatus }>();
  const grant = identity?.locked || identity?.signedOut ? undefined : identity?.grant;
  const userId = identity?.userId;
  useEffect(() => {
    if (!grant || !userId || (expectedUserId && expectedUserId !== userId)) return;
    const owner = { grant, userId };
    let active = true;
    let checking = false;
    let previous: OfflineSessionStatus | undefined;
    let attempt = 0;
    let retryAt = Infinity;
    let retryDelay = probeInterval;

    function pauseSync() {
      ++attempt;
      retryAt = Infinity;
      retryDelay = probeInterval;
    }

    function scheduleSyncRetry() {
      retryAt = Date.now() + retryDelay;
      retryDelay = Math.min(retryDelay * 2, maxSyncRetryDelay);
    }

    async function poll() {
      if (checking || !grant || !userId) return;
      checking = true;
      try {
        const status = await checkOfflineSession(owner);
        if (!active) return;
        setResult({ grant, status });
        const prior = previous;
        previous = status;
        if (!resume) return;
        if (status !== "active") {
          pauseSync();
          return;
        }
        const resumed = prior !== "active";
        if (!resumed && Date.now() < retryAt) return;
        retryAt = Infinity;
        const replica = await recoverOfflineCollection(owner)
          .then(() => readOfflineReplica(userId))
          .catch(() => {
            // A storage error is retryable; a successfully read missing replica is not.
            if (active && previous === "active") scheduleSyncRetry();
            return null;
          });
        if (!active || previous !== "active" || replica?.grant !== grant) return;
        const hasWork = replica.sync.pending.length > 0;
        if (!hasWork && !(resumed && prior !== undefined)) return;
        const currentAttempt = ++attempt;
        // A pass started before expiry or disconnect can still be failing. Resume
        // behind it, rather than treating its outcome as the recovery attempt.
        void syncOfflineCollection(userId, { afterCurrent: resumed && prior !== undefined }).then(
          (finished) => {
            if (!active || currentAttempt !== attempt) return;
            if (finished) retryDelay = probeInterval;
            else if (hasWork) scheduleSyncRetry();
          },
        );
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, probeInterval);
    function disconnected() {
      pauseSync();
      previous = "unreachable";
      if (grant) setResult({ grant, status: "unreachable" });
    }
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    window.addEventListener("offline", disconnected);
    void poll();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
      window.removeEventListener("offline", disconnected);
    };
  }, [expectedUserId, grant, resume, userId]);
  return result?.grant === grant ? result?.status : undefined;
}
