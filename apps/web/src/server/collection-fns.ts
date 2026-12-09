import { createServerFn } from "@tanstack/react-start";
import { readLastActiveStudyTargetFromCookieHeader } from "../lib/last-active-study";
import type {
  CollectionBrowserData,
  CollectionOverviewData,
  NoteTypesOverviewData,
  QueryCollectionBrowserRequest,
  StudyLastActiveTarget,
  StudySessionData,
  TrashOverviewData,
} from "./runtime-registry";
import { withSessionCollection } from "./server-fn-session";

export type CollectionOverviewPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly overview: CollectionOverviewData };

export const getCollectionOverviewFn = createServerFn({ method: "GET" }).handler(
  (): Promise<CollectionOverviewPageData> =>
    withSessionCollection(
      ({ collection }) => collection.getCollectionOverview(),
      (overview) => ({ status: "ok", overview }),
    ),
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
  .handler(
    ({ data }): Promise<StudySessionPageData> =>
      withSessionCollection(
        ({ collection, session }, headers) => {
          const lastActiveTarget: StudyLastActiveTarget | null = data.lastFilteredDeckId
            ? { kind: "filtered_deck", filteredDeckId: data.lastFilteredDeckId }
            : data.lastDeckId
              ? { kind: "deck", deckId: data.lastDeckId }
              : readLastActiveStudyTargetFromCookieHeader(headers.get("cookie"), session.user.id);
          return collection.getStudySession({
            deckId: data.deckId,
            filteredDeckId: data.filteredDeckId,
            lastActiveTarget,
            studyEarly: data.studyEarly,
          });
        },
        (session) => ({ status: "ok", session }),
        { notFound: (error) => ({ status: "not_found", error }) },
      ),
  );

export type CollectionTrashPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly trash: TrashOverviewData };

export const getCollectionTrashFn = createServerFn({ method: "GET" }).handler(
  (): Promise<CollectionTrashPageData> =>
    withSessionCollection(
      ({ collection }) => collection.getCollectionTrash(),
      (trash) => ({ status: "ok", trash }),
    ),
);

export type NoteTypesOverviewPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly overview: NoteTypesOverviewData };

export const getNoteTypesOverviewFn = createServerFn({ method: "GET" }).handler(
  (): Promise<NoteTypesOverviewPageData> =>
    withSessionCollection(
      ({ collection }) => collection.getNoteTypesOverview(),
      (overview) => ({ status: "ok", overview }),
    ),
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
  .handler(
    ({ data }): Promise<CollectionBrowserPageData> =>
      withSessionCollection(
        ({ collection }) => collection.queryCollectionBrowser(data),
        (browser) => ({ status: "ok", browser }),
      ),
  );
