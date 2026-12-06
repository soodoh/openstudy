import { useState } from "react";
import { deckMediaErrorMessage } from "./deck-media";
import type { OfflineReplicaView } from "./replica";

type MediaActivity = { readonly owner: string; readonly busy?: string; readonly error?: string };

/** Keep the controls busy when reconciliation replaces data, without crossing a grant or replica. */
export function useDeckMediaActions(replica: OfflineReplicaView | null) {
  const owner = replica ? `${replica.replicaId}:${replica.grant}` : null;
  const [activity, setActivity] = useState<MediaActivity>();
  const current = activity?.owner === owner ? activity : undefined;

  async function run(action: string, execute: () => Promise<void>) {
    if (!owner || current?.busy) return;
    const pending = { owner, busy: action };
    setActivity(pending);
    try {
      await execute();
      setActivity((latest) => (latest === pending ? undefined : latest));
    } catch (failure) {
      setActivity((latest) =>
        latest === pending ? { owner, error: deckMediaErrorMessage(failure) } : latest,
      );
    }
  }

  return { run, busy: current?.busy, error: current?.error };
}

export type DeckMediaActions = ReturnType<typeof useDeckMediaActions>;
