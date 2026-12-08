import { afterEach, describe, expect, test } from "bun:test";
import { createPublicApiHarnessTracker, PUBLIC_API_TEST_ORIGIN } from "./public-api/test-harness";
import {
  handleListPersonalAccessTokensRequest,
  requireAdminApiRequest,
  requireAuthenticatedApiRequest,
  requireBrowserSessionApiRequest,
} from "./route-helpers";
import { createInstanceRuntime } from "./runtime";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "./runtime-registry";

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");
type GlobalHolder = Record<symbol, InstanceRuntimeHandle | undefined>;
const previousGlobalRuntime = (globalThis as GlobalHolder)[GLOBAL_RUNTIME_KEY];

const harnesses = createPublicApiHarnessTracker("openstudy-route-helpers-test-");

afterEach(() => {
  (globalThis as GlobalHolder)[GLOBAL_RUNTIME_KEY] = previousGlobalRuntime;
  harnesses.cleanup();
});

const PASSWORD = "route-helpers-password-001";

async function startSignedIn(role: "admin" | "user" = "user") {
  const harness = await harnesses.start();
  registerGlobalInstanceRuntime(harness.runtime);
  const email = `${role}@example.com`;
  const userId = await harness.seedUser({ email, password: PASSWORD, role });
  const cookie = await harness.signIn(email, PASSWORD);
  return { harness, userId, cookie };
}

function apiRequest(headers: Record<string, string> = {}): Request {
  return new Request(`${PUBLIC_API_TEST_ORIGIN}/api/collection/overview`, {
    method: "POST",
    headers,
  });
}

async function refusal(gate: { ok: true } | { ok: false; response: Response }) {
  if (gate.ok) throw new Error("Expected the gate to refuse the request");
  return { status: gate.response.status, body: await gate.response.json() };
}

describe("browser API gates", () => {
  test("a not-ready Instance answers 503 before the origin or the session is checked", async () => {
    registerGlobalInstanceRuntime(createInstanceRuntime());
    const request = apiRequest({ origin: "https://evil.example.com" });
    expect(
      await refusal(await requireAuthenticatedApiRequest(request, { verifyOrigin: true })),
    ).toEqual({ status: 503, body: { error: "Instance not ready" } });
    expect(await refusal(await requireAdminApiRequest(apiRequest()))).toEqual({
      status: 503,
      body: { error: "Instance not ready" },
    });
  });

  test("a cross-origin request answers 403 when the route verifies the origin", async () => {
    const { cookie } = await startSignedIn();
    const request = apiRequest({ cookie, origin: "https://evil.example.com" });
    expect(
      await refusal(await requireAuthenticatedApiRequest(request, { verifyOrigin: true })),
    ).toEqual({ status: 403, body: { error: "Cross-origin request rejected." } });
  });

  test("a request without a session answers 401", async () => {
    await startSignedIn();
    expect(await refusal(await requireAuthenticatedApiRequest(apiRequest()))).toEqual({
      status: 401,
      body: { error: "unauthorized" },
    });
  });

  test("an admitted request carries handles bound to its session User", async () => {
    const { userId, cookie } = await startSignedIn();
    const gate = await requireAuthenticatedApiRequest(
      apiRequest({ cookie, origin: PUBLIC_API_TEST_ORIGIN }),
      { verifyOrigin: true },
    );
    if (!gate.ok) throw new Error(`Gate refused: ${gate.response.status}`);
    expect(gate.session.user.id).toBe(userId);
    expect(gate.collection.getUserCollection()?.userId).toBe(userId);
    expect(gate.account.listPersonalAccessTokens()).toEqual({ ok: true, tokens: [] });
  });

  test("the admin gate answers 403 to a signed-in learner and admits an admin", async () => {
    const learner = await startSignedIn("user");
    expect(
      await refusal(await requireAdminApiRequest(apiRequest({ cookie: learner.cookie }))),
    ).toEqual({ status: 403, body: { error: "forbidden" } });

    const admin = await startSignedIn("admin");
    const gate = await requireAdminApiRequest(apiRequest({ cookie: admin.cookie }));
    if (!gate.ok) throw new Error(`Gate refused: ${gate.response.status}`);
    const users = await gate.admin.listUsers();
    expect(users.ok && users.users.map((user) => user.id)).toEqual([admin.userId]);
  });

  test("the browser-session gate refuses a Bearer credential with 401", async () => {
    const { cookie } = await startSignedIn();
    const request = apiRequest({ cookie, authorization: "Bearer os_pat_anything" });
    const { status, body } = await refusal(await requireBrowserSessionApiRequest(request));
    expect(status).toBe(401);
    expect(body).toEqual({
      error:
        "This endpoint requires a signed-in browser session; Bearer credentials are not accepted.",
    });
  });

  test("Personal Access Token routes list only the session User's tokens", async () => {
    const { harness, userId, cookie } = await startSignedIn();
    const other = await harness.seedUser({ email: "other@example.com" });
    const mine = harness.mintToken(userId, ["decks:read"]);
    harness.mintToken(other, ["decks:read"]);

    const response = await handleListPersonalAccessTokensRequest(apiRequest({ cookie }));
    expect(response.status).toBe(200);
    const { tokens } = (await response.json()) as { tokens: { id: string }[] };
    expect(tokens.map((token) => token.id)).toEqual([mine.id]);
  });
});
