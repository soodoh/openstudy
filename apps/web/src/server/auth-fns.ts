import { createServerFn } from "@tanstack/react-start";
import {
  appendResponseHeader,
  getRequestHeaders,
  setResponseHeader,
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
import { refuse, withAdmittedSession } from "./server-fn-session";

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
    const metadata = runtime.getAuthMetadata();
    const admission = await runtime.admit(headers);
    const session = admission.status === "admitted" ? admission.session : null;
    // Only a signed-in page load issues a grant; otherwise the request's own grant is refreshed or locked.
    const offlineGrantUpdate =
      admission.status === "admitted"
        ? admission.account.getOfflineGrantCookieUpdate(headers)
        : runtime.getOfflineGrantCookieUpdate(headers);
    if (offlineGrantUpdate) appendResponseHeader("set-cookie", offlineGrantUpdate);
    setResponseHeader("cache-control", "no-store");
    return { metadata, session };
  },
);

export const getAdminPageData = createServerFn({ method: "GET" }).handler(
  (): Promise<AdminPageData> =>
    withAdmittedSession(async ({ session, admin }) => {
      if (session.user.role !== "admin") return refuse(403, { status: "forbidden" });

      const metadata = getGlobalInstanceRuntime().getAuthMetadata();
      const usersResult = await admin.listUsers();
      if (!usersResult.ok) {
        if (usersResult.status === 403) return refuse(403, { status: "forbidden" });
        throw new Error(usersResult.error);
      }

      let invitations: readonly AdminInvitationSummary[] = [];
      if (metadata.mode === "local") {
        const invitationsResult = await admin.listInvitations();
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
    }),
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
  (): Promise<PersonalAccessTokensPageData> =>
    withAdmittedSession(({ account }) => {
      setResponseHeader("cache-control", "no-store");
      const result = account.listPersonalAccessTokens();
      if (!result.ok) throw new Error(result.error);
      return { status: "ok", tokens: result.tokens };
    }),
);
