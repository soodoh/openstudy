import { createContext, useEffect, useState } from "react";
import { type OfflineReplicaView, readOfflineReplica, subscribeToReplicaChanges } from "./replica";
import { syncOfflineCollection } from "./replica-sync";

export const OfflineReplicaContext = createContext<OfflineReplicaView | null>(null);

export function useOfflineReplica(userId?: string): OfflineReplicaView | null | undefined {
  const [replica, setReplica] = useState<OfflineReplicaView | null>();
  useEffect(() => {
    if (!userId) {
      setReplica(null);
      return;
    }
    let generation = 0;
    function load(grantChanged = false) {
      if (grantChanged) setReplica(null);
      const request = ++generation;
      void readOfflineReplica(userId)
        .catch(() => null)
        .then((loaded) => {
          if (request === generation) setReplica(loaded);
        });
    }
    const unsubscribe = subscribeToReplicaChanges(load);
    const reconnect = () => void syncOfflineCollection(userId);
    window.addEventListener("online", reconnect);
    load();
    return () => {
      generation++;
      unsubscribe();
      window.removeEventListener("online", reconnect);
    };
  }, [userId]);
  return userId && replica && replica.snapshot.collection.userId !== userId ? null : replica;
}
