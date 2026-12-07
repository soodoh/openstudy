import { createServerFn } from "@tanstack/react-start";
import {
  appendResponseHeader,
  getRequestHeaders,
  setResponseHeader,
  setResponseStatus,
} from "@tanstack/react-start/server";
import {
  type ActiveSessionInfo,
  type AdminInvitationSummary,
  type AdminUserSummary,
  type AuthPublicMetadata,
  getGlobalInstanceRuntime,
  type InvitationPreview,
  type PersonalAccessTokenSummary,
  type RuntimeAuthMode,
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
    const offlineGrantUpdate = runtime.getOfflineGrantCookieUpdate(headers, session?.user.id);
    if (offlineGrantUpdate) appendResponseHeader("set-cookie", offlineGrantUpdate);
    setResponseHeader("cache-control", "no-store");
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

export type PersonalAccessTokensPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly tokens: readonly PersonalAccessTokenSummary[] };

export const getPersonalAccessTokensPageData = createServerFn({ method: "GET" }).handler(
  async (): Promise<PersonalAccessTokensPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const session = await runtime.getActiveSession(getRequestHeaders());
    if (!session) return { status: "unauthenticated" };
    setResponseHeader("cache-control", "no-store");
    const result = runtime.listPersonalAccessTokens(session.user.id);
    if (!result.ok) throw new Error(result.error);
    return { status: "ok", tokens: result.tokens };
  },
);
