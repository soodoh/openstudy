import type { DeckPresetConfig, RescheduleMode } from "@openstudy/domain";
import { DeckPresetManager, type DeckPresetReschedulePreviewSummary } from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { ApiError, getHttpErrorStatus, refreshOnStaleBaseRevision } from "../../lib/http-error";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import { getCollectionOverviewFn } from "../../server/collection-fns";
import type { CollectionOverviewData } from "../../server/runtime-registry";

export const Route = createFileRoute("/app/deck-presets")({
  loader: async () => {
    try {
      const result = await getCollectionOverviewFn();
      if (result.status !== "ok") {
        throw redirect({ to: "/sign-in" });
      }
      return { overview: result.overview };
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        throw redirect({ to: "/sign-in" });
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: formatPageTitle("Deck Presets") }] }),
  component: DeckPresetsPage,
});

function DeckPresetsPage() {
  const loaderData = Route.useLoaderData();
  const { overview: collectionOverview, setOverview, refreshOverview } = useCollection();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOverview(loaderData.overview);
  }, [loaderData.overview, setOverview]);

  const activeOverview = collectionOverview ?? loaderData.overview;

  const runDeckPresetMutation = useCallback(
    async <T,>(
      url: string,
      method: "POST" | "PATCH" | "DELETE",
      payload: Record<string, unknown>,
      fallbackError: string,
      parseSuccess: (
        body: {
          presetId?: string;
          affectedCount?: number;
          overview?: CollectionOverviewData;
          error?: string;
        } | null,
      ) => T,
    ): Promise<T> => {
      setBusy(true);
      try {
        return await refreshOnStaleBaseRevision(async () => {
          const response = await fetch(url, {
            method,
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              ...payload,
              baseRevision: activeOverview.collection.revision,
              operationId: createOperationId(),
            }),
          });
          const body = (await response.json().catch(() => null)) as {
            presetId?: string;
            affectedCount?: number;
            overview?: CollectionOverviewData;
            code?: string;
            error?: string;
          } | null;
          if (!response.ok) {
            throw new ApiError(body?.error ?? fallbackError, {
              status: response.status,
              code: body?.code,
            });
          }
          const result = parseSuccess(body);
          if (body?.overview) {
            setOverview(body.overview);
          }
          return result;
        }, refreshOverview);
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, refreshOverview, setOverview],
  );

  const handleCreatePreset = useCallback(
    ({
      name,
      config,
    }: {
      readonly name: string;
      readonly config: DeckPresetConfig;
    }): Promise<{ readonly presetId: string }> =>
      runDeckPresetMutation(
        "/api/collection/deck-presets",
        "POST",
        { name, config },
        "Could not create Deck Preset.",
        (body) => {
          if (!body?.presetId) {
            throw new Error(body?.error ?? "Could not create Deck Preset.");
          }
          return { presetId: body.presetId };
        },
      ),
    [runDeckPresetMutation],
  );

  const handleUpdatePreset = useCallback(
    async ({
      presetId,
      name,
      config,
    }: {
      readonly presetId: string;
      readonly name: string;
      readonly config: DeckPresetConfig;
    }) => {
      await runDeckPresetMutation(
        `/api/collection/deck-presets/${encodeURIComponent(presetId)}`,
        "PATCH",
        { name, config },
        "Could not save Deck Preset.",
        () => undefined,
      );
    },
    [runDeckPresetMutation],
  );

  const handleDeletePreset = useCallback(
    async ({ presetId }: { readonly presetId: string }) => {
      await runDeckPresetMutation(
        `/api/collection/deck-presets/${encodeURIComponent(presetId)}`,
        "DELETE",
        {},
        "Could not delete Deck Preset.",
        () => undefined,
      );
    },
    [runDeckPresetMutation],
  );

  const handlePreviewReschedule = useCallback(
    async ({
      presetId,
      mode,
    }: {
      readonly presetId: string;
      readonly mode: RescheduleMode;
    }): Promise<DeckPresetReschedulePreviewSummary> => {
      const response = await fetch(
        `/api/collection/deck-presets/${encodeURIComponent(presetId)}/reschedule-preview`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ mode }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        preview?: DeckPresetReschedulePreviewSummary;
        error?: string;
      } | null;
      if (!response.ok || !body?.preview) {
        throw new Error(body?.error ?? "Could not preview reschedule impact.");
      }
      return body.preview;
    },
    [],
  );

  const handleApplyReschedule = useCallback(
    ({
      presetId,
      mode,
    }: {
      readonly presetId: string;
      readonly mode: RescheduleMode;
    }): Promise<{ readonly affectedCount: number }> =>
      runDeckPresetMutation(
        `/api/collection/deck-presets/${encodeURIComponent(presetId)}/reschedule`,
        "POST",
        { mode },
        "Could not reschedule Cards.",
        (body) => ({ affectedCount: body?.affectedCount ?? 0 }),
      ),
    [runDeckPresetMutation],
  );

  return (
    <DeckPresetManager
      presets={activeOverview.presets}
      decks={activeOverview.decks}
      busy={busy}
      onCreatePreset={handleCreatePreset}
      onUpdatePreset={handleUpdatePreset}
      onDeletePreset={handleDeletePreset}
      onPreviewReschedule={handlePreviewReschedule}
      onApplyReschedule={handleApplyReschedule}
    />
  );
}
