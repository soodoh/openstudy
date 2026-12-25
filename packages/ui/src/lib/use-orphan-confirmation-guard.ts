import type { OrphanedCardImpactEntry } from "@openstudy/domain";
import { useCallback, useRef, useState } from "react";

export function buildOrphanSignature(
  orphanedCards: readonly OrphanedCardImpactEntry[] | null | undefined,
): string {
  if (!orphanedCards || orphanedCards.length === 0) {
    return "";
  }
  return orphanedCards
    .map((card) => card.cardId)
    .sort()
    .join(",");
}

export function useOrphanConfirmationGuard() {
  const [confirmed, setConfirmed] = useState(false);
  const signatureRef = useRef<string>("");

  const reset = useCallback(() => {
    signatureRef.current = "";
    setConfirmed(false);
  }, []);

  const syncOrphanedCards = useCallback(
    (orphanedCards: readonly OrphanedCardImpactEntry[] | null) => {
      const nextSignature = buildOrphanSignature(orphanedCards);
      if (nextSignature !== signatureRef.current) {
        signatureRef.current = nextSignature;
        setConfirmed(false);
      }
    },
    [],
  );

  return { confirmed, setConfirmed, reset, syncOrphanedCards } as const;
}
