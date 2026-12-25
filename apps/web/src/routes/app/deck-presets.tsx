import type { DeckPresetConfig, RescheduleMode } from "@openstudy/domain";
import { DeckPresetManager, type DeckPresetReschedulePreviewSummary } from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { getHttpErrorStatus } from "../../lib/http-error";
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
  const { overview: collectionOverview, setOverview } = useCollection();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOverview(loaderData.overview);
  }, [loaderData.overview, setOverview]);

  const activeOverview = collectionOverview ?? loaderData.overview;

  const handleCreatePreset = useCallback(
    async ({
      name,
      config,
    }: {
      readonly name: string;
      readonly config: DeckPresetConfig;
    }): Promise<{ readonly presetId: string }> => {
      setBusy(true);
      try {
        const response = await fetch("/api/collection/deck-presets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            name,
            config,
            baseRevision: activeOverview.collection.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          presetId?: string;
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok || !body?.presetId) {
          throw new Error(body?.error ?? "Could not create Deck Preset.");
        }
        if (body.overview) {
          setOverview(body.overview);
        }
        return { presetId: body.presetId };
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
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
      setBusy(true);
      try {
        const response = await fetch(
          `/api/collection/deck-presets/${encodeURIComponent(presetId)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              name,
              config,
              baseRevision: activeOverview.collection.revision,
              operationId: createOperationId(),
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save Deck Preset.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleDeletePreset = useCallback(
    async ({ presetId }: { readonly presetId: string }) => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/collection/deck-presets/${encodeURIComponent(presetId)}`,
          {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              baseRevision: activeOverview.collection.revision,
              operationId: createOperationId(),
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not delete Deck Preset.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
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
    async ({
      presetId,
      mode,
    }: {
      readonly presetId: string;
      readonly mode: RescheduleMode;
    }): Promise<{ readonly affectedCount: number }> => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/collection/deck-presets/${encodeURIComponent(presetId)}/reschedule`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              mode,
              baseRevision: activeOverview.collection.revision,
              operationId: createOperationId(),
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          affectedCount?: number;
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not reschedule Cards.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        return { affectedCount: body?.affectedCount ?? 0 };
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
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
