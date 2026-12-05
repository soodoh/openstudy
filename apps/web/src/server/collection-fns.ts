import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import {
  type CollectionOverviewData,
  getGlobalInstanceRuntime,
  type NoteTypesWorkspaceData,
  type StudySessionData,
  type TrashOverviewData,
} from "./runtime-registry";

export type CollectionOverviewPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly overview: CollectionOverviewData };

export const getCollectionOverviewFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<CollectionOverviewPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = runtime.getCollectionOverview(session.user.id);
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      throw new Error(result.error);
    }
    return { status: "ok", overview: result.data };
  },
);

export type StudySessionPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "not_found"; readonly error: string }
  | { readonly status: "ok"; readonly session: StudySessionData };

export const getStudySessionFn = createServerFn({ method: "GET" })
  .validator((input: { readonly deckId?: string; readonly studyEarly?: boolean }) => ({
    deckId: typeof input?.deckId === "string" && input.deckId.length > 0 ? input.deckId : undefined,
    studyEarly: input?.studyEarly === true,
  }))
  .handler(async ({ data }): Promise<StudySessionPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = await runtime.getStudySession(session.user.id, {
      deckId: data.deckId,
      studyEarly: data.studyEarly,
    });
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      if (result.status === 404) {
        setResponseStatus(404);
        return { status: "not_found", error: result.error };
      }
      throw new Error(result.error);
    }
    return { status: "ok", session: result.data };
  });

export type CollectionTrashPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly trash: TrashOverviewData };

export const getCollectionTrashFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<CollectionTrashPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = runtime.getCollectionTrash(session.user.id);
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      throw new Error(result.error);
    }
    return { status: "ok", trash: result.data };
  },
);

export type NoteTypesWorkspacePageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly workspace: NoteTypesWorkspaceData };

export const getNoteTypesWorkspaceFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<NoteTypesWorkspacePageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = runtime.getNoteTypesWorkspace(session.user.id);
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      throw new Error(result.error);
    }
    return { status: "ok", workspace: result.data };
  },
);
