import type { MediaAsset, OrphanConfirmationImpact } from "@openstudy/domain";
import {
  type NoteTypeCreatePayload,
  NoteTypeEditor,
  type NoteTypeSaveResult,
  type NoteTypeUpdatePayload,
  type NoteTypeUploadMediaResult,
} from "@openstudy/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCollection } from "../../components/collection-context";
import {
  getHttpErrorStatus,
  isStaleRevisionResponse,
  STALE_COLLECTION_MESSAGE,
} from "../../lib/http-error";
import { useSignedMediaUrlRefresh } from "../../lib/media-capability-refresh";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import { getNoteTypesOverviewFn } from "../../server/collection-fns";
import type { CollectionOverviewData, NoteTypesOverviewData } from "../../server/runtime-registry";

export const Route = createFileRoute("/app/note-types")({
  loader: async () => {
    try {
      const result = await getNoteTypesOverviewFn();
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
  head: () => ({ meta: [{ title: formatPageTitle("Note Types") }] }),
  component: NoteTypesPage,
});

function NoteTypesPage() {
  const loaderData = Route.useLoaderData();
  const { overview, setOverview, refreshOverview } = useCollection();

  const [noteTypesOverview, setNoteTypesOverview] = useState<NoteTypesOverviewData>(
    loaderData.overview,
  );

  useEffect(() => {
    setNoteTypesOverview(loaderData.overview);
  }, [loaderData.overview]);

  const currentRevision = Math.max(noteTypesOverview.revision, overview?.collection.revision ?? 0);

  const refreshNoteTypesState = useCallback(async (): Promise<void> => {
    const fetchFreshNoteTypes = async (): Promise<NoteTypesOverviewData | null> => {
      const response = await fetch("/api/collection/note-types", {
        credentials: "same-origin",
      });
      if (!response.ok) {
        return null;
      }
      const body = (await response.json().catch(() => null)) as {
        overview?: NoteTypesOverviewData;
      } | null;
      return body?.overview ?? null;
    };

    const [freshNoteTypes] = await Promise.all([
      fetchFreshNoteTypes().catch(() => null),
      refreshOverview().catch(() => null),
    ]);
    if (freshNoteTypes) {
      setNoteTypesOverview(freshNoteTypes);
    }
  }, [refreshOverview]);

  const mediaAssetIds = useMemo(
    () => Object.keys(noteTypesOverview.mediaUrls),
    [noteTypesOverview.mediaUrls],
  );

  const signedSources = useMemo(
    () => [
      {
        urls: noteTypesOverview.mediaUrls,
        expiresAt: noteTypesOverview.mediaUrlsExpiresAt,
      },
    ],
    [noteTypesOverview.mediaUrls, noteTypesOverview.mediaUrlsExpiresAt],
  );

  const activeMediaUrls = useSignedMediaUrlRefresh({
    cardKey: `note-types-overview:${noteTypesOverview.collectionId}`,
    mediaAssetIds,
    sources: signedSources,
  });

  const handleCreateNoteType = useCallback(
    async (payload: NoteTypeCreatePayload): Promise<{ readonly noteTypeId: string }> => {
      const response = await fetch("/api/collection/note-types", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          ...payload,
          operationId: createOperationId(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        noteTypeId?: string;
        noteTypesOverview?: NoteTypesOverviewData;
        overview?: CollectionOverviewData;
        error?: string;
      } | null;

      if (!response.ok || !body?.noteTypeId) {
        throw new Error(body?.error ?? "Could not create Note Type.");
      }

      if (body.noteTypesOverview) {
        setNoteTypesOverview(body.noteTypesOverview);
      }
      if (body.overview) {
        setOverview(body.overview);
      }
      return { noteTypeId: body.noteTypeId };
    },
    [setOverview],
  );

  const handleUpdateNoteType = useCallback(
    async (payload: NoteTypeUpdatePayload): Promise<NoteTypeSaveResult> => {
      const response = await fetch(
        `/api/collection/note-types/${encodeURIComponent(payload.noteTypeId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            name: payload.name,
            css: payload.css,
            fields: payload.fields,
            cardTemplates: payload.cardTemplates,
            confirmOrphanCards: payload.confirmOrphanCards,
            baseRevision: currentRevision,
            operationId: createOperationId(),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        code?: string;
        error?: string;
        impact?: OrphanConfirmationImpact;
        noteTypesOverview?: NoteTypesOverviewData;
        overview?: CollectionOverviewData;
      } | null;

      if (response.status === 409 && body?.code === "ORPHAN_CONFIRMATION_REQUIRED" && body.impact) {
        return {
          ok: false,
          code: body.code,
          error: body.error ?? "Confirm moving Orphaned Cards to Trash before saving.",
          impact: body.impact,
        };
      }

      if (isStaleRevisionResponse(response, body)) {
        await refreshNoteTypesState();
        return {
          ok: false,
          code: body?.code,
          error: STALE_COLLECTION_MESSAGE,
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          code: body?.code,
          error: body?.error ?? "Could not save Note Type changes.",
        };
      }

      if (body?.noteTypesOverview) {
        setNoteTypesOverview(body.noteTypesOverview);
      }
      if (body?.overview) {
        setOverview(body.overview);
      }
      return { ok: true };
    },
    [currentRevision, refreshNoteTypesState, setOverview],
  );

  const handleDeleteNoteType = useCallback(
    async (noteTypeId: string): Promise<void> => {
      const response = await fetch(`/api/collection/note-types/${encodeURIComponent(noteTypeId)}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          baseRevision: currentRevision,
          operationId: createOperationId(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        code?: string;
        error?: string;
        noteTypesOverview?: NoteTypesOverviewData;
        overview?: CollectionOverviewData;
      } | null;

      if (isStaleRevisionResponse(response, body)) {
        await refreshNoteTypesState();
        throw new Error(STALE_COLLECTION_MESSAGE);
      }

      if (!response.ok) {
        throw new Error(body?.error ?? "Could not delete Note Type.");
      }

      if (body?.noteTypesOverview) {
        setNoteTypesOverview(body.noteTypesOverview);
      }
      if (body?.overview) {
        setOverview(body.overview);
      }
    },
    [currentRevision, refreshNoteTypesState, setOverview],
  );

  const handleUploadStaticMediaAsset = useCallback(
    async (file: File): Promise<NoteTypeUploadMediaResult> => {
      const formData = new FormData();
      formData.append("file", file, file.name);
      formData.append("isStaticTemplateAsset", "true");
      const operationId = createOperationId();
      if (operationId) {
        formData.append("operationId", operationId);
      }

      const response = await fetch("/api/media", {
        method: "POST",
        credentials: "same-origin",
        body: formData,
      });
      const body = (await response.json().catch(() => null)) as {
        mediaAsset?: MediaAsset;
        uri?: string;
        url?: string;
        expiresAt?: number;
        receipt?: { resultingRevision?: number };
        error?: string;
      } | null;

      if (!response.ok || !body?.mediaAsset || !body.uri || !body.url) {
        throw new Error(body?.error ?? "Could not upload static template Media Asset.");
      }

      const uploadedAsset = body.mediaAsset;
      const uploadedUrl = body.url;
      const uploadedExpiresAt = typeof body.expiresAt === "number" ? body.expiresAt : null;
      const nextRevision = body.receipt?.resultingRevision;

      setNoteTypesOverview((prev) => ({
        ...prev,
        revision: typeof nextRevision === "number" ? nextRevision : prev.revision,
        staticMediaAssets: [
          uploadedAsset,
          ...prev.staticMediaAssets.filter((item) => item.id !== uploadedAsset.id),
        ],
        mediaUrls: {
          ...prev.mediaUrls,
          [uploadedAsset.id]: uploadedUrl,
        },
        mediaUrlsExpiresAt:
          prev.mediaUrlsExpiresAt !== null && uploadedExpiresAt !== null
            ? Math.min(prev.mediaUrlsExpiresAt, uploadedExpiresAt)
            : (uploadedExpiresAt ?? prev.mediaUrlsExpiresAt),
        mediaMimeTypes: {
          ...prev.mediaMimeTypes,
          [uploadedAsset.id]: uploadedAsset.mimeType,
        },
      }));

      return {
        mediaAsset: uploadedAsset,
        uri: body.uri,
        url: uploadedUrl,
      };
    },
    [],
  );

  const handleDeleteStaticMediaAsset = useCallback(async (mediaAssetId: string): Promise<void> => {
    const response = await fetch(`/api/media/${encodeURIComponent(mediaAssetId)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        operationId: createOperationId(),
      }),
    });
    const body = (await response.json().catch(() => null)) as {
      receipt?: { resultingRevision?: number };
      error?: string;
    } | null;

    if (!response.ok) {
      throw new Error(body?.error ?? "Could not delete Media Asset.");
    }

    const nextRevision = body?.receipt?.resultingRevision;
    setNoteTypesOverview((prev) => {
      const nextUrls = { ...prev.mediaUrls };
      delete nextUrls[mediaAssetId];
      const nextMimes = { ...prev.mediaMimeTypes };
      delete nextMimes[mediaAssetId];
      return {
        ...prev,
        revision: typeof nextRevision === "number" ? nextRevision : prev.revision,
        staticMediaAssets: prev.staticMediaAssets.filter((item) => item.id !== mediaAssetId),
        mediaUrls: nextUrls,
        mediaMimeTypes: nextMimes,
      };
    });
  }, []);

  return (
    <NoteTypeEditor
      noteTypes={noteTypesOverview.noteTypes}
      usageByNoteTypeId={noteTypesOverview.usageByNoteTypeId}
      activeDecks={noteTypesOverview.activeDecks}
      staticMediaAssets={noteTypesOverview.staticMediaAssets}
      mediaUrls={activeMediaUrls}
      mediaMimeTypes={noteTypesOverview.mediaMimeTypes}
      allowedMediaOrigin={noteTypesOverview.allowedMediaOrigin}
      onCreateNoteType={handleCreateNoteType}
      onUpdateNoteType={handleUpdateNoteType}
      onDeleteNoteType={handleDeleteNoteType}
      onUploadStaticMediaAsset={handleUploadStaticMediaAsset}
      onDeleteStaticMediaAsset={handleDeleteStaticMediaAsset}
    />
  );
}
