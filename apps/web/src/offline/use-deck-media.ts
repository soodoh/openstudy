import { addStudyDays, getStudyDay, getStudyDayStartAt } from "@openstudy/scheduler";
import { useEffect, useMemo, useState } from "react";
import { deckMediaReadiness, projectDeckMedia, readDownloadedMediaState } from "./deck-media";
import { type DownloadedMediaState, subscribeToDownloadedMedia } from "./downloaded-media-store";
import type { OfflineReplicaView } from "./replica";

export function useDeckMedia(replica: OfflineReplicaView | null) {
  const [loaded, setLoaded] = useState<{ generation: string; state: DownloadedMediaState }>();
  const [now, setNow] = useState(Date.now);
  const generation = replica?.generation;
  const grant = replica?.grant;
  const collection = replica?.snapshot.collection;
  const studyDay = collection ? getStudyDay(now, collection) : undefined;

  useEffect(() => {
    if (!collection || !studyDay) return;
    const refresh = () => setNow(Date.now());
    const rollover = getStudyDayStartAt(addStudyDays(studyDay, 1), collection);
    const timer = window.setTimeout(refresh, Math.max(1, rollover - Date.now()));
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [collection, studyDay]);

  useEffect(() => {
    if (!generation || !grant) return;
    const owner = { generation, grant };
    let request = 0;
    function load() {
      const current = ++request;
      void readDownloadedMediaState(owner)
        .catch(() => null)
        .then((state) => {
          if (current === request)
            setLoaded(state ? { generation: owner.generation, state } : undefined);
        });
    }
    const unsubscribe = subscribeToDownloadedMedia(load);
    load();
    return () => {
      request++;
      unsubscribe();
    };
  }, [generation, grant]);

  const state = loaded?.generation === generation ? loaded?.state : undefined;
  const windows = useMemo(
    () => (replica && studyDay ? projectDeckMedia(replica, studyDay) : null),
    [replica, studyDay],
  );
  return useMemo(() => {
    if (!state || !windows) return null;
    const readiness = new Map(
      [...windows].map(([id, window]) => [id, deckMediaReadiness(window, state, id)]),
    );
    return { state, readiness };
  }, [state, windows]);
}

export type DeckMediaView = NonNullable<ReturnType<typeof useDeckMedia>>;
