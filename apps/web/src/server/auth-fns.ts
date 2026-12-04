import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import {
  type ActiveSessionInfo,
  type AuthPublicMetadata,
  getGlobalInstanceRuntime,
  type InvitationPreview,
} from "./runtime-registry";

export interface ServerAuthState {
  readonly metadata: AuthPublicMetadata;
  readonly session: ActiveSessionInfo | null;
}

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
