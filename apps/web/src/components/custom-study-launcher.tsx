import {
  type CustomStudyCreateOrRebuildFilteredDeckPayload,
  CustomStudyDialog,
  type CustomStudyIncreaseLimitsPayload,
} from "@openstudy/ui";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { setDeckTodayLimitsApi } from "../lib/deck-client";
import {
  createFilteredDeckApi,
  previewFilteredDeckApi,
  updateFilteredDeckApi,
} from "../lib/filtered-deck-client";
import { refreshOnStaleBaseRevision } from "../lib/http-error";
import type { CollectionOverviewData } from "../server/runtime-registry";
import { useCollection } from "./collection-context";

export interface CustomStudyLauncherProps {
  readonly open: boolean;
  readonly overview: CollectionOverviewData | null;
  readonly initialDeckId?: string | null;
  readonly onClose: () => void;
  /** Optional hook when increasing today's limits on the currently active `/app/study` route. */
  readonly onLimitsUpdated?: (deckId: string) => Promise<void> | void;
}

export function CustomStudyLauncher({
  open,
  overview,
  initialDeckId,
  onClose,
  onLimitsUpdated,
}: CustomStudyLauncherProps) {
  const navigate = useNavigate();
  const { setOverview, refreshOverview } = useCollection();

  const handleIncreaseTodayLimits = useCallback(
    async (payload: CustomStudyIncreaseLimitsPayload) => {
      if (!overview) {
        throw new Error("Collection overview is not loaded yet.");
      }
      const res = await refreshOnStaleBaseRevision(
        () =>
          setDeckTodayLimitsApi({
            deckId: payload.deckId,
            limits: {
              studyDay: overview.studyDay,
              newPerDay: payload.newPerDay,
              reviewsPerDay: payload.reviewsPerDay,
            },
            baseRevision: overview.collection.revision,
            fallbackError: "Could not increase today's daily limits.",
          }),
        refreshOverview,
      );
      if (res.overview) {
        setOverview(res.overview);
      }
      if (onLimitsUpdated) {
        await onLimitsUpdated(payload.deckId);
        return;
      }
      await navigate({
        to: "/app/study",
        search: { deckId: payload.deckId },
      });
    },
    [overview, setOverview, refreshOverview, onLimitsUpdated, navigate],
  );

  const handleCreateOrRebuildFilteredDeck = useCallback(
    async (payload: CustomStudyCreateOrRebuildFilteredDeckPayload) => {
      if (!overview) {
        throw new Error("Collection overview is not loaded yet.");
      }
      let targetFilteredDeckId: string;
      if (payload.rebuildFilteredDeckId) {
        const rebuildFilteredDeckId = payload.rebuildFilteredDeckId;
        const res = await refreshOnStaleBaseRevision(
          () =>
            updateFilteredDeckApi({
              filteredDeckId: rebuildFilteredDeckId,
              filters: payload.filters,
              reschedule: payload.reschedule,
              cramDelays: payload.cramDelays,
              rebuildNow: true,
              baseRevision: overview.collection.revision,
            }),
          refreshOverview,
        );
        if (res.overview) {
          setOverview(res.overview);
        }
        targetFilteredDeckId = res.filteredDeckId;
      } else {
        const res = await refreshOnStaleBaseRevision(
          () =>
            createFilteredDeckApi({
              name: payload.name,
              filters: payload.filters,
              reschedule: payload.reschedule,
              cramDelays: payload.cramDelays,
              buildNow: true,
              baseRevision: overview.collection.revision,
            }),
          refreshOverview,
        );
        if (res.overview) {
          setOverview(res.overview);
        }
        targetFilteredDeckId = res.filteredDeckId;
      }

      await navigate({
        to: "/app/study",
        search: { filteredDeckId: targetFilteredDeckId },
      });
    },
    [overview, setOverview, refreshOverview, navigate],
  );

  if (!overview) {
    return null;
  }

  return (
    <CustomStudyDialog
      open={open}
      decks={overview.decks}
      presets={overview.presets}
      existingFilteredDecks={overview.filteredDecks}
      existingTags={overview.tags}
      currentStudyDay={overview.studyDay}
      initialDeckId={initialDeckId}
      onPreview={previewFilteredDeckApi}
      onIncreaseTodayLimits={handleIncreaseTodayLimits}
      onCreateOrRebuildFilteredDeck={handleCreateOrRebuildFilteredDeck}
      onClose={onClose}
    />
  );
}
