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

describe("email verification routes", () => {
  const smtpEnv = {
    OPENSTUDY_SMTP_HOST: "mail.example.com",
    OPENSTUDY_SMTP_PORT: "587",
    OPENSTUDY_SMTP_FROM: "noreply@example.com",
  };

  test("requests and consumes a verification link via browser session, returning Retry-After on rate limit and 502 on mail failure", async () => {
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    let failSend = false;
    const harness = await tracker.start(smtpEnv, {
      sendMail: async (message) => {
        if (failSend) {
          failSend = false;
          throw new Error("SMTP timeout");
        }
        sent.push(message);
      },
    });
    const { cookie } = await harness.signedInUser({ email: "verify-me@example.com" });

    // Refuses Bearer credentials (browser_session gate), unauthenticated, and cross-origin
    expect(
      (
        await harness.call("POST", "/api/email-verification", {
          cookie,
          headers: { authorization: "Bearer osp_anything" },
        })
      ).status,
    ).toBe(401);
    expect((await harness.call("POST", "/api/email-verification")).status).toBe(401);
    expect(
      (await harness.call("POST", "/api/email-verification", { cookie, crossOrigin: true })).status,
    ).toBe(403);

    // Mail send failure surfaces 502 with error message to the signed-in User
    failSend = true;
    const failed = await harness.call("POST", "/api/email-verification", { cookie });
    expect(failed.status).toBe(502);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(await failed.json()).toMatchObject({
      error: expect.stringMatching(/verification email/i),
    });

    // Request succeeds (200), followed by another request, then rate-limited (429 + Retry-After)
    const first = await harness.call("POST", "/api/email-verification", { cookie });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toMatchObject({ sent: true, email: "verify-me@example.com" });

    const second = await harness.call("POST", "/api/email-verification", { cookie });
    expect(second.status).toBe(200);

    // 4th attempt within the 15-minute window (counting the failed send) is rate-limited
    const limited = await harness.call("POST", "/api/email-verification", { cookie });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    // Consume token without needing a browser session cookie
    const token = sent.at(-1)?.text.match(/\/verify-email\/([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeDefined();

    const verified = await harness.call("POST", `/api/email-verification/${token}`);
    expect(verified.status).toBe(200);
    expect(verified.headers.get("cache-control")).toBe("no-store");
    expect(await verified.json()).toEqual({ verified: true });

    // Session now reports emailVerified = true
    const session = await harness.call("GET", "/api/session", { cookie });
    expect(await session.json()).toMatchObject({ user: { emailVerified: true } });

    // Reusing the token answers 404 invalid
    const reused = await harness.call("POST", `/api/email-verification/${token}`);
    expect(reused.status).toBe(404);
    expect(await reused.json()).toMatchObject({ reason: "invalid" });

    // Not-ready runtime answers 503 on token verification too
    tracker.registerUnreadyRuntime();
    expect((await harness.call("POST", `/api/email-verification/${token}`)).status).toBe(503);
  });

  test("answers 404 when SMTP is not configured", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();

    expect((await harness.call("POST", "/api/email-verification", { cookie })).status).toBe(404);
    const verify = await harness.call("POST", "/api/email-verification/some-token");
    expect(verify.status).toBe(404);
    expect(await verify.json()).toMatchObject({ reason: "unavailable" });
  });
});
