import { afterEach, describe, expect, test } from "bun:test";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-account-test-");

afterEach(() => tracker.cleanup());

describe("the session probe", () => {
  test("answers the signed-in User, 401 when signed out, and 503 when not ready", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const signedIn = await harness.call("GET", "/api/session", { cookie });
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({ user: { id: userId } });

    const signedOut = await harness.call("GET", "/api/session");
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: "unauthorized" });

    tracker.registerUnreadyRuntime();
    expect((await harness.call("GET", "/api/session", { cookie })).status).toBe(503);
  });
});

describe("Personal Access Token routes", () => {
  test("list only the session User's tokens", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const other = await harness.seedUser({ email: "other@example.com" });
    const mine = harness.mintToken(userId, ["decks:read"]);
    harness.mintToken(other, ["decks:read"]);

    const response = await harness.call("GET", "/api/personal-access-tokens", { cookie });
    expect(response.status).toBe(200);
    const { tokens } = (await response.json()) as { tokens: { id: string }[] };
    expect(tokens.map((token) => token.id)).toEqual([mine.id]);
  });

  test("create (201 with the secret once) and revoke one of the User's tokens", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const created = await harness.call("POST", "/api/personal-access-tokens", {
      cookie,
      json: { label: "CLI", scopes: ["decks:read"] },
    });
    expect(created.status).toBe(201);
    const { token, secret } = (await created.json()) as { token: { id: string }; secret: string };
    expect(typeof secret).toBe("string");

    const revoked = await harness.call("POST", `/api/personal-access-tokens/${token.id}/revoke`, {
      cookie,
    });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({ token: { id: token.id } });
  });

  test("create refuses a body that is not a JSON object", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const response = await harness.call("POST", "/api/personal-access-tokens", {
      cookie,
      json: ["label"],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON payload." });
  });
});

describe("invitation preview and redeem", () => {
  test("an unknown token answers 404, and a redeem without credentials 400", async () => {
    const harness = await tracker.start();
    const preview = await harness.call("GET", "/api/invitations/unknown");
    expect(preview.status).toBe(404);
    expect(preview.headers.get("cache-control")).toBe("no-store");
    expect(await preview.json()).toMatchObject({ valid: false });

    const redeem = await harness.call("POST", "/api/invitations/unknown", { json: { name: "A" } });
    expect(redeem.status).toBe(400);
    expect(await redeem.json()).toEqual({ error: "name and password are required." });
  });
});
