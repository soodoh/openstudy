import { afterEach, describe, expect, test } from "bun:test";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-admin-test-");

afterEach(() => tracker.cleanup());

async function signedInAdmin() {
  const harness = await tracker.start();
  const admin = await harness.signedInUser({ role: "admin", email: "admin@example.com" });
  return { harness, ...admin };
}

describe("admin routes", () => {
  test("an admin creates an Invitation on either path, and it is listed", async () => {
    const { harness, cookie } = await signedInAdmin();
    for (const [path, email] of [
      ["/api/invitations", "a@example.com"],
      ["/api/admin/invitations", "b@example.com"],
    ] as const) {
      const response = await harness.call("POST", path, { cookie, json: { email } });
      expect(response.status).toBe(201);
      const { invitation } = (await response.json()) as { invitation: Record<string, unknown> };
      expect(Object.keys(invitation)).toEqual([
        "id",
        "email",
        "token",
        "invitePath",
        "inviteUrl",
        "expiresAt",
      ]);
    }
    const listed = await harness.call("GET", "/api/admin/invitations", { cookie });
    const { invitations } = (await listed.json()) as { invitations: { email: string }[] };
    expect(invitations.map((entry) => entry.email).sort()).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
  });

  test("an Invitation needs an email", async () => {
    const { harness, cookie } = await signedInAdmin();
    const response = await harness.call("POST", "/api/admin/invitations", { cookie, json: {} });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "email is required." });
  });

  test("an admin changes a User's role and disabled state, with checked bodies", async () => {
    const { harness, cookie } = await signedInAdmin();
    const learner = await harness.seedUser({ email: "learner@example.com" });
    const badRole = await harness.call("PATCH", `/api/admin/users/${learner}/role`, {
      cookie,
      json: { role: "owner" },
    });
    expect(badRole.status).toBe(400);
    expect(await badRole.json()).toEqual({ error: 'role must be "admin" or "user".' });

    const disabled = await harness.call("PATCH", `/api/admin/users/${learner}/status`, {
      cookie,
      json: { disabled: true },
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ user: { id: learner } });

    const users = await harness.call("GET", "/api/admin/users", { cookie });
    const body = (await users.json()) as { users: { id: string }[] };
    expect(body.users.map((user) => user.id)).toContain(learner);
  });
});
