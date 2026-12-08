import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import { readLastActiveStudyTargetFromCookieHeader } from "../lib/last-active-study";
import {
  type CollectionBrowserData,
  type CollectionOverviewData,
  getGlobalInstanceRuntime,
  mediaViewerOf,
  type NoteTypesOverviewData,
  type QueryCollectionBrowserRequest,
  type StudyLastActiveTarget,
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
  .validator(
    (input: {
      readonly deckId?: string;
      readonly filteredDeckId?: string;
      readonly lastDeckId?: string;
      readonly lastFilteredDeckId?: string;
      readonly studyEarly?: boolean;
    }) => ({
      deckId:
        typeof input?.deckId === "string" && input.deckId.length > 0 ? input.deckId : undefined,
      filteredDeckId:
        typeof input?.filteredDeckId === "string" && input.filteredDeckId.length > 0
          ? input.filteredDeckId
          : undefined,
      lastDeckId:
        typeof input?.lastDeckId === "string" && input.lastDeckId.length > 0
          ? input.lastDeckId
          : undefined,
      lastFilteredDeckId:
        typeof input?.lastFilteredDeckId === "string" && input.lastFilteredDeckId.length > 0
          ? input.lastFilteredDeckId
          : undefined,
      studyEarly: input?.studyEarly === true,
    }),
  )
  .handler(async ({ data }): Promise<StudySessionPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const lastActiveTarget: StudyLastActiveTarget | null = data.lastFilteredDeckId
      ? { kind: "filtered_deck", filteredDeckId: data.lastFilteredDeckId }
      : data.lastDeckId
        ? { kind: "deck", deckId: data.lastDeckId }
        : readLastActiveStudyTargetFromCookieHeader(headers.get("cookie"), session.user.id);

    const result = await runtime.getStudySession(mediaViewerOf(session), {
      deckId: data.deckId,
      filteredDeckId: data.filteredDeckId,
      lastActiveTarget,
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

export type NoteTypesOverviewPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly overview: NoteTypesOverviewData };

export const getNoteTypesOverviewFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<NoteTypesOverviewPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = runtime.getNoteTypesOverview(mediaViewerOf(session));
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

export type CollectionBrowserPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly browser: CollectionBrowserData };

export const getCollectionBrowserFn = createServerFn({ method: "GET" })
  .validator((input?: QueryCollectionBrowserRequest) => ({
    mode: input?.mode === "notes" ? ("notes" as const) : ("cards" as const),
    query: typeof input?.query === "string" ? input.query : "",
    sortBy: typeof input?.sortBy === "string" ? input.sortBy : undefined,
    sortDirection:
      input?.sortDirection === "asc" || input?.sortDirection === "desc"
        ? input.sortDirection
        : undefined,
  }))
  .handler(async ({ data }): Promise<CollectionBrowserPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    const result = runtime.queryCollectionBrowser(session.user.id, data);
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      throw new Error(result.error);
    }
    return { status: "ok", browser: result.data };
  });
