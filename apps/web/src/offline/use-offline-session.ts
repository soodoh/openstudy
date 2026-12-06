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
    async function poll() {
      if (checking || !grant || !userId) return;
      checking = true;
      try {
        const status = await checkOfflineSession(owner);
        if (!active) return;
        setResult({ grant, status });
        const prior = previous;
        previous = status;
        if (resume && status === "active" && prior !== "active") {
          await recoverOfflineCollection(owner).catch(() => false);
          const replica = await readOfflineReplica(userId).catch(() => null);
          if (
            active &&
            replica?.grant === grant &&
            (prior !== undefined || replica.sync.pending.length)
          ) {
            void syncOfflineCollection(userId);
          }
        }
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, 4_000);
    function disconnected() {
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
