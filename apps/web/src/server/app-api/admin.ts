import { jsonNoStore } from "../route-helpers";
import { accountAnswer } from "./account";
import { customOp, reject } from "./operation";

const createInvitation = (path: "/api/invitations" | "/api/admin/invitations") =>
  customOp({
    method: "POST",
    path,
    gate: "admin",
    async parse(request) {
      const body = await request.json();
      if (typeof body.email !== "string") reject(400, "email is required.");
      return {
        email: body.email as string,
        expiresInHours: typeof body.expiresInHours === "number" ? body.expiresInHours : undefined,
      };
    },
    handle: async (caller, input) =>
      accountAnswer(await caller.admin.createInvitation(input), (result) =>
        jsonNoStore(
          {
            invitation: {
              id: result.id,
              email: result.email,
              token: result.token,
              invitePath: result.invitePath,
              inviteUrl: result.inviteUrl,
              expiresAt: result.expiresAt,
            },
          },
          201,
        ),
      ),
  });

/**
 * Instance administration: Users (list, role, disabled) and Invitations (create, list, revoke).
 * The `admin` gate answers 403 early for a learner; the services check again.
 */
export const ADMIN_OPERATIONS = [
  createInvitation("/api/invitations"),
  createInvitation("/api/admin/invitations"),
  customOp({
    method: "GET",
    path: "/api/admin/invitations",
    gate: "admin",
    parse: () => undefined,
    handle: async (caller) =>
      accountAnswer(await caller.admin.listInvitations(), (result) =>
        jsonNoStore({ invitations: result.invitations }, 200),
      ),
  }),
  customOp({
    method: "POST",
    path: "/api/admin/invitations/$invitationId/revoke",
    gate: "admin",
    parse: (request) => request.params.invitationId as string,
    handle: async (caller, invitationId) =>
      accountAnswer(await caller.admin.revokeInvitation(invitationId), (result) =>
        jsonNoStore({ invitation: result.invitation }, 200),
      ),
  }),
  customOp({
    method: "GET",
    path: "/api/admin/users",
    gate: "admin",
    parse: () => undefined,
    handle: async (caller) =>
      accountAnswer(await caller.admin.listUsers(), (result) =>
        jsonNoStore({ users: result.users }, 200),
      ),
  }),
  customOp({
    method: "PATCH",
    path: "/api/admin/users/$userId/role",
    gate: "admin",
    async parse(request) {
      const userId = request.params.userId as string;
      const body = await request.json();
      if (body.role !== "admin" && body.role !== "user") {
        reject(400, 'role must be "admin" or "user".');
      }
      return { userId, role: body.role as "admin" | "user" };
    },
    handle: async (caller, input) =>
      accountAnswer(await caller.admin.setUserRole(input.userId, input.role), (result) =>
        jsonNoStore({ user: result.user }, 200),
      ),
  }),
  customOp({
    method: "PATCH",
    path: "/api/admin/users/$userId/status",
    gate: "admin",
    async parse(request) {
      const userId = request.params.userId as string;
      const body = await request.json();
      if (typeof body.disabled !== "boolean") reject(400, "disabled boolean is required.");
      return { userId, disabled: body.disabled as boolean };
    },
    handle: async (caller, input) =>
      accountAnswer(await caller.admin.setUserDisabled(input.userId, input.disabled), (result) =>
        jsonNoStore({ user: result.user }, 200),
      ),
  }),
] as const;
