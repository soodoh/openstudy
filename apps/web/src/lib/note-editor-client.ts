import type { OrphanConfirmationImpact } from "@openstudy/domain";
import {
  ImageOcclusionFieldEditor,
  type NoteEditorCustomFieldRegistry,
  type NoteEditorDuplicateResult,
  type NoteEditorOrphanedCardInfo,
  type NoteEditorResolvedMedia,
  type NoteEditorUploadedMedia,
} from "@openstudy/ui";
import type {
  CollectionOverviewData,
  NoteDetailData,
  NoteDuplicateCheckResult,
  SignedMediaUrlsData,
  TrashOverviewData,
  UploadMediaAssetData,
} from "../server/runtime-registry";
import { ApiError, isStaleBaseRevisionError, STALE_COLLECTION_MESSAGE } from "./http-error";
import { createOperationId } from "./operation-id";

export const NOTE_EDITOR_CUSTOM_FIELD_EDITORS: NoteEditorCustomFieldRegistry = {
  image_occlusion: ImageOcclusionFieldEditor,
};

export async function uploadCollectionMediaFile(
  file: File,
  options?: { readonly onRevisionChange?: (revision: number) => void },
): Promise<NoteEditorUploadedMedia> {
  const formData = new FormData();
  formData.append("file", file, file.name || "upload");
  const operationId = createOperationId();
  if (operationId) {
    formData.append("operationId", operationId);
  }

  const response = await fetch("/api/media", {
    method: "POST",
    credentials: "same-origin",
    body: formData,
  });

  const body = (await response.json().catch(() => null)) as
    | (UploadMediaAssetData & {
        receipt?: { resultingRevision?: number };
        error?: string;
      })
    | { error?: string }
    | null;

  if (!response.ok || !body || !("mediaAsset" in body) || !body.mediaAsset) {
    throw new Error(body?.error ?? `Could not upload "${file.name}".`);
  }

  if (typeof body.receipt?.resultingRevision === "number") {
    options?.onRevisionChange?.(body.receipt.resultingRevision);
  }

  return {
    mediaAssetId: body.mediaAsset.id,
    uri: body.uri,
    url: body.url,
    expiresAt: body.expiresAt,
    mimeType: body.mediaAsset.mimeType,
    originalFilename: body.mediaAsset.originalFilename,
  };
}

export async function resolveCollectionMediaUrls(
  mediaAssetIds: readonly string[],
): Promise<NoteEditorResolvedMedia> {
  if (mediaAssetIds.length === 0) {
    return { urls: {}, mimeTypes: {} };
  }

  const response = await fetch("/api/media/sign", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ mediaAssetIds }),
  });

  if (!response.ok) {
    return { urls: {}, mimeTypes: {} };
  }

  const body = (await response.json().catch(() => null)) as SignedMediaUrlsData | null;
  if (!body) {
    return { urls: {}, mimeTypes: {} };
  }

  return {
    urls: body.urls ?? {},
    mimeTypes: body.mimeTypes ?? {},
    allowedMediaOrigin: body.allowedMediaOrigin ?? null,
  };
}

export async function checkCollectionNoteDuplicateApi(
  noteTypeId: string,
  sortFieldValue: string,
  excludeNoteId?: string,
): Promise<NoteEditorDuplicateResult> {
  const params = new URLSearchParams({
    noteTypeId,
    value: sortFieldValue,
  });
  if (excludeNoteId) {
    params.set("excludeNoteId", excludeNoteId);
  }
  const response = await fetch(`/api/collection/notes/duplicate-check?${params.toString()}`, {
    credentials: "same-origin",
  });
  if (!response.ok) {
    return { isDuplicate: false, matchingCount: 0 };
  }
  const payload = (await response.json().catch(() => null)) as {
    duplicate?: NoteDuplicateCheckResult;
  } | null;
  return {
    isDuplicate: Boolean(payload?.duplicate?.isDuplicate),
    matchingCount: payload?.duplicate?.matchingCount ?? 0,
  };
}

export type PatchCollectionNoteResult =
  | {
      readonly status: "saved";
      readonly noteId: string;
      readonly noteDetail?: NoteDetailData;
      readonly trash?: TrashOverviewData;
      readonly overview?: CollectionOverviewData;
    }
  | {
      readonly status: "orphan_confirmation_required";
      readonly impact: OrphanConfirmationImpact;
    };

export function extractOrphanedCardsForEditor(
  noteDetail: NoteDetailData,
  preferredLabelsByCardId?: Readonly<Record<string, string>>,
): readonly NoteEditorOrphanedCardInfo[] {
  return noteDetail.cards
    .filter((card) => card.trashedAt !== null && card.trashReason === "orphan")
    .map((card) => {
      const preferred = preferredLabelsByCardId?.[card.id];
      const repsSuffix =
        card.scheduling.reps > 0
          ? ` (${card.scheduling.reps} ${card.scheduling.reps === 1 ? "review" : "reviews"})`
          : "";
      return {
        generationKey: card.generationKey,
        label: preferred ? `${preferred}${repsSuffix}` : `Orphaned Card${repsSuffix}`,
      };
    });
}

export type FetchNoteDetailResult =
  | { readonly status: "ok"; readonly noteDetail: NoteDetailData }
  | { readonly status: "not_found" }
  | { readonly status: "error" };

export async function getCollectionNoteDetailApi(
  noteId: string,
  options?: { readonly signal?: AbortSignal; readonly fallbackError?: string },
): Promise<NoteDetailData> {
  const response = await fetch(`/api/collection/notes/${encodeURIComponent(noteId)}`, {
    credentials: "same-origin",
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const body = (await response.json().catch(() => null)) as {
    noteDetail?: NoteDetailData;
    code?: string;
    error?: string;
  } | null;
  if (!response.ok || !body?.noteDetail) {
    throw new ApiError(body?.error ?? options?.fallbackError ?? "Could not load Note.", {
      status: response.status,
      code: body?.code,
    });
  }
  return body.noteDetail;
}

export async function fetchCollectionNoteDetailApi(noteId: string): Promise<FetchNoteDetailResult> {
  try {
    return { status: "ok", noteDetail: await getCollectionNoteDetailApi(noteId) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { status: "not_found" };
    }
    return { status: "error" };
  }
}

export const STALE_NOTE_CHANGED_MESSAGE =
  "This Note changed elsewhere. Close and reopen the editor to load the latest version.";
export const STALE_NOTE_MISSING_MESSAGE =
  "This Note was moved to Trash or removed elsewhere. Close the editor to continue.";

export type StaleNoteRefreshOutcome =
  | { readonly status: "refreshed"; readonly noteDetail: NoteDetailData; readonly message: string }
  | { readonly status: "conflict"; readonly message: string };

export function hasNoteContentChanged(previous: NoteDetailData, current: NoteDetailData): boolean {
  if (previous.note.noteTypeId !== current.note.noteTypeId) {
    return true;
  }
  const prevFields = previous.note.fields;
  const nextFields = current.note.fields;
  const prevKeys = Object.keys(prevFields);
  const nextKeys = Object.keys(nextFields);
  if (prevKeys.length !== nextKeys.length) {
    return true;
  }
  for (const key of prevKeys) {
    if (!Object.hasOwn(nextFields, key) || prevFields[key] !== nextFields[key]) {
      return true;
    }
  }
  if (previous.note.tags.length !== current.note.tags.length) {
    return true;
  }
  return previous.note.tags.some((tag, index) => tag !== current.note.tags[index]);
}

export function resolveStaleNoteRefresh(
  previous: NoteDetailData,
  detailResult: FetchNoteDetailResult,
): StaleNoteRefreshOutcome {
  if (
    detailResult.status === "not_found" ||
    (detailResult.status === "ok" &&
      previous.note.trashedAt === null &&
      detailResult.noteDetail.note.trashedAt !== null)
  ) {
    return { status: "conflict", message: STALE_NOTE_MISSING_MESSAGE };
  }
  if (detailResult.status === "error") {
    return { status: "conflict", message: STALE_COLLECTION_MESSAGE };
  }
  if (hasNoteContentChanged(previous, detailResult.noteDetail)) {
    return { status: "conflict", message: STALE_NOTE_CHANGED_MESSAGE };
  }
  return {
    status: "refreshed",
    noteDetail: detailResult.noteDetail,
    message: STALE_COLLECTION_MESSAGE,
  };
}

export async function patchCollectionNoteApi(input: {
  readonly noteId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly defaultDeckId?: string;
  readonly confirmOrphanCards: boolean;
  readonly baseRevision?: number | null;
}): Promise<PatchCollectionNoteResult> {
  const response = await fetch(`/api/collection/notes/${encodeURIComponent(input.noteId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      fields: input.fields,
      tags: input.tags,
      defaultDeckId: input.defaultDeckId,
      confirmOrphanCards: input.confirmOrphanCards,
      ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
      operationId: createOperationId(),
    }),
  });

  const body = (await response.json().catch(() => null)) as {
    code?: string;
    error?: string;
    impact?: OrphanConfirmationImpact;
    noteDetail?: NoteDetailData;
    trash?: TrashOverviewData;
    overview?: CollectionOverviewData;
  } | null;

  if (response.status === 409 && body?.code === "ORPHAN_CONFIRMATION_REQUIRED" && body.impact) {
    return {
      status: "orphan_confirmation_required",
      impact: body.impact,
    };
  }

  if (!response.ok) {
    throw new ApiError(body?.error ?? "Could not save Note changes.", {
      status: response.status,
      code: body?.code,
    });
  }

  return {
    status: "saved",
    noteId: input.noteId,
    noteDetail: body?.noteDetail,
    trash: body?.trash,
    overview: body?.overview,
  };
}

export type PatchCollectionNoteWithStaleRecoveryResult =
  | PatchCollectionNoteResult
  | {
      readonly status: "stale_refreshed";
      readonly message: string;
      readonly noteDetail: NoteDetailData;
    }
  | {
      readonly status: "stale_conflict";
      readonly message: string;
    };

export async function patchCollectionNoteWithStaleRecovery(input: {
  readonly currentDetail: NoteDetailData;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly defaultDeckId?: string;
  readonly confirmOrphanCards: boolean;
  readonly refreshCollection?: () => Promise<unknown>;
}): Promise<PatchCollectionNoteWithStaleRecoveryResult> {
  try {
    return await patchCollectionNoteApi({
      noteId: input.currentDetail.note.id,
      fields: input.fields,
      tags: input.tags,
      defaultDeckId: input.defaultDeckId,
      confirmOrphanCards: input.confirmOrphanCards,
      baseRevision: input.currentDetail.revision,
    });
  } catch (error) {
    if (!isStaleBaseRevisionError(error)) {
      throw error;
    }
    const [detailResult] = await Promise.all([
      fetchCollectionNoteDetailApi(input.currentDetail.note.id),
      input.refreshCollection ? input.refreshCollection().catch(() => null) : Promise.resolve(null),
    ]);
    const resolution = resolveStaleNoteRefresh(input.currentDetail, detailResult);
    if (resolution.status === "refreshed") {
      return {
        status: "stale_refreshed",
        message: resolution.message,
        noteDetail: resolution.noteDetail,
      };
    }
    return {
      status: "stale_conflict",
      message: resolution.message,
    };
  }
}
