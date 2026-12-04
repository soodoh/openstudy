export interface ReadinessResult {
  readonly ready: boolean;
}

export interface ReadinessProbeTarget {
  checkReadiness(): ReadinessResult;
}

export type RuntimeAuthMode = "local" | "oidc";
export type RuntimeUserRole = "user" | "admin";

export interface AuthPublicMetadata {
  readonly mode: RuntimeAuthMode;
  readonly passwordResetEnabled: boolean;
}

export interface ActiveSessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
}

export interface ActiveSessionInfo {
  readonly user: ActiveSessionUser;
  readonly session: {
    readonly id: string;
    readonly expiresAt: string;
  };
}

export type InvitationInvalidReason =
  | "not_found"
  | "expired"
  | "used"
  | "revoked"
  | "unsupported_mode";

export type InvitationPreview =
  | {
      readonly valid: true;
      readonly email: string;
      readonly expiresAt: string;
    }
  | {
      readonly valid: false;
      readonly reason: InvitationInvalidReason;
    };

export interface CreateInvitationInput {
  readonly email: string;
  readonly expiresInHours?: number;
}

export type AdminUserStatus = "active" | "disabled";

export interface AdminUserSummary {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
  readonly status: AdminUserStatus;
  readonly disabledAt: string | null;
  readonly identityProvider: RuntimeAuthMode;
  readonly createdAt: string;
}

export type AdminListUsersResult =
  | {
      readonly ok: true;
      readonly users: readonly AdminUserSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminMutateUserResult =
  | {
      readonly ok: true;
      readonly user: AdminUserSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminInvitationStatus = "pending" | "redeemed" | "revoked" | "expired";

export interface AdminInvitationSummary {
  readonly id: string;
  readonly email: string;
  readonly status: AdminInvitationStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly redeemedAt: string | null;
  readonly revokedAt: string | null;
}

export type AdminListInvitationsResult =
  | {
      readonly ok: true;
      readonly invitations: readonly AdminInvitationSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminRevokeInvitationResult =
  | {
      readonly ok: true;
      readonly invitation: AdminInvitationSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type CreateInvitationResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly email: string;
      readonly token: string;
      readonly invitePath: string;
      readonly expiresAt: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export interface RedeemInvitationInput {
  readonly token: string;
  readonly name: string;
  readonly password: string;
  readonly headers: Headers;
}

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
  getAuthMetadata(): AuthPublicMetadata;
  isTrustedRequestOrigin(headers: Headers): boolean;
  handleAuthRequest(request: Request): Promise<Response>;
  getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null>;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  createInvitation(
    adminUserId: string,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
  listInvitations(adminUserId: string): Promise<AdminListInvitationsResult>;
  revokeInvitation(adminUserId: string, invitationId: string): Promise<AdminRevokeInvitationResult>;
  listUsers(adminUserId: string): Promise<AdminListUsersResult>;
  setUserRole(
    adminUserId: string,
    targetUserId: string,
    role: RuntimeUserRole,
  ): Promise<AdminMutateUserResult>;
  setUserDisabled(
    adminUserId: string,
    targetUserId: string,
    disabled: boolean,
  ): Promise<AdminMutateUserResult>;
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: InstanceRuntimeHandle;
};

const UNREADY_RUNTIME: InstanceRuntimeHandle = {
  checkReadiness: () => ({ ready: false }),
  getAuthMetadata: () => ({ mode: "local", passwordResetEnabled: false }),
  isTrustedRequestOrigin: () => false,
  handleAuthRequest: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  getActiveSession: async () => null,
  previewInvitation: () => ({ valid: false, reason: "unsupported_mode" }),
  redeemInvitation: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  createInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listInvitations: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  revokeInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listUsers: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserRole: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserDisabled: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
};

export function getGlobalInstanceRuntime(): InstanceRuntimeHandle {
  const holder = globalThis as GlobalWithRuntime;
  return holder[GLOBAL_RUNTIME_KEY] ?? UNREADY_RUNTIME;
}

export function registerGlobalInstanceRuntime(handle: InstanceRuntimeHandle): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY] = handle;
}

export function getGlobalReadinessTarget(): ReadinessProbeTarget {
  return getGlobalInstanceRuntime();
}

export const API_JSON_NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export function jsonNoStore(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: API_JSON_NO_STORE_HEADERS,
  });
}

export type AdminApiGateResult =
  | {
      readonly ok: true;
      readonly session: ActiveSessionInfo;
      readonly runtime: InstanceRuntimeHandle;
    }
  | { readonly ok: false; readonly response: Response };

export async function requireAdminApiRequest(
  request: Request,
  options?: { readonly verifyOrigin?: boolean },
): Promise<AdminApiGateResult> {
  const runtime = getGlobalInstanceRuntime();
  if (options?.verifyOrigin && !runtime.isTrustedRequestOrigin(request.headers)) {
    return { ok: false, response: jsonNoStore({ error: "Cross-origin request rejected." }, 403) };
  }
  const session = await runtime.getActiveSession(request.headers);
  if (!session) {
    return { ok: false, response: jsonNoStore({ error: "unauthorized" }, 401) };
  }
  if (session.user.role !== "admin") {
    return { ok: false, response: jsonNoStore({ error: "forbidden" }, 403) };
  }
  return { ok: true, session, runtime };
}

export async function handleCreateInvitationApiRequest(request: Request): Promise<Response> {
  const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
  if (!gate.ok) {
    return gate.response;
  }

  let body: { email?: unknown; expiresInHours?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; expiresInHours?: unknown };
  } catch {
    return jsonNoStore({ error: "Invalid JSON payload." }, 400);
  }

  if (typeof body.email !== "string") {
    return jsonNoStore({ error: "email is required." }, 400);
  }

  const result = await gate.runtime.createInvitation(gate.session.user.id, {
    email: body.email,
    expiresInHours: typeof body.expiresInHours === "number" ? body.expiresInHours : undefined,
  });

  if (!result.ok) {
    return jsonNoStore({ error: result.error }, result.status);
  }

  return jsonNoStore(
    {
      invitation: {
        id: result.id,
        email: result.email,
        token: result.token,
        invitePath: result.invitePath,
        expiresAt: result.expiresAt,
      },
    },
    201,
  );
}
