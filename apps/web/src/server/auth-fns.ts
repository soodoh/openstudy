import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import {
  type ActiveSessionInfo,
  type AdminInvitationSummary,
  type AdminUserSummary,
  type AuthPublicMetadata,
  type CollectionOverviewData,
  getGlobalInstanceRuntime,
  type InvitationPreview,
  type RuntimeAuthMode,
  type StudySessionData,
} from "./runtime-registry";

export interface ServerAuthState {
  readonly metadata: AuthPublicMetadata;
  readonly session: ActiveSessionInfo | null;
}

export type AdminPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | {
      readonly status: "ok";
      readonly mode: RuntimeAuthMode;
      readonly currentUserId: string;
      readonly users: readonly AdminUserSummary[];
      readonly invitations: readonly AdminInvitationSummary[];
    };

export const getServerAuthState = createServerFn({ method: "GET" }).handler(
  async (): Promise<ServerAuthState> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const [metadata, session] = await Promise.all([
      Promise.resolve(runtime.getAuthMetadata()),
      runtime.getActiveSession(headers),
    ]);
    return { metadata, session };
  },
);

export const getAdminPageData = createServerFn({ method: "GET" }).handler(
  async (): Promise<AdminPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const headers = getRequestHeaders();
    const session = await runtime.getActiveSession(headers);
    if (!session) {
      return { status: "unauthenticated" };
    }
    if (session.user.role !== "admin") {
      setResponseStatus(403);
      return { status: "forbidden" };
    }

    const metadata = runtime.getAuthMetadata();
    const usersResult = await runtime.listUsers(session.user.id);
    if (!usersResult.ok) {
      if (usersResult.status === 403) {
        setResponseStatus(403);
        return { status: "forbidden" };
      }
      throw new Error(usersResult.error);
    }

    let invitations: readonly AdminInvitationSummary[] = [];
    if (metadata.mode === "local") {
      const invitationsResult = await runtime.listInvitations(session.user.id);
      if (invitationsResult.ok) {
        invitations = invitationsResult.invitations;
      }
    }

    return {
      status: "ok",
      mode: metadata.mode,
      currentUserId: session.user.id,
      users: usersResult.users,
      invitations,
    };
  },
);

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

export const getInvitationPreviewFn = createServerFn({ method: "GET" })
  .validator((token: string) => token)
  .handler(
    async ({
      data: token,
    }): Promise<{ readonly metadata: AuthPublicMetadata; readonly preview: InvitationPreview }> => {
      const runtime = getGlobalInstanceRuntime();
      return {
        metadata: runtime.getAuthMetadata(),
        preview: runtime.previewInvitation(token),
      };
    },
  );
