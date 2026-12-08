// Reference reverse proxy smoke test (#133): runs the image behind `deploy/compose.caddy.yaml`
// and `deploy/Caddyfile` and checks that only the canonical https:// origin reaches the app.
// Needs Docker and curl; run it with `bun run smoke:container`.

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  CONTAINER_PORT,
  Deployment,
  type DeploymentOptions,
  ensureSmokeImage,
  SERVICE,
  SMOKE_ORIGIN,
} from "./deployment";
import { CANONICAL_HOST, ProxyClient } from "./proxy-client";

const SPOOFED_HOST = "evil.smoke.invalid";

let image = "";
const deployments: Deployment[] = [];

async function deployBehindProxy(options: Omit<DeploymentOptions, "image" | "proxy"> = {}) {
  const deployment = await Deployment.create({ image, proxy: true, ...options });
  deployments.push(deployment);
  await deployment.up();
  return { deployment, proxy: await ProxyClient.connect(deployment) };
}

beforeAll(async () => {
  image = await ensureSmokeImage();
});

afterEach(async () => {
  for (const deployment of deployments.splice(0)) {
    await deployment.down();
  }
});

describe("reference Caddy proxy", () => {
  test("serves the app over HTTPS on the canonical host and keeps the app port private", async () => {
    const { deployment, proxy } = await deployBehindProxy();

    const ready = await proxy.waitFor("/health/ready", deployment);
    expect(JSON.parse(ready.body)).toEqual({ status: "ok" });

    const redirect = await proxy.request("/app/study?deck=1", { scheme: "http" });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get("location")).toBe(`${SMOKE_ORIGIN}/app/study?deck=1`);

    // Only the proxy publishes ports; the app listens on the Compose network alone.
    const ps = await deployment.compose(["ps", "--format", "json", SERVICE]);
    const app = JSON.parse(ps.stdout.trim().split("\n")[0] ?? "{}") as {
      Publishers?: Array<{ TargetPort: number; PublishedPort: number }>;
    };
    expect(app.Publishers).toEqual([
      expect.objectContaining({ TargetPort: CONTAINER_PORT, PublishedPort: 0 }),
    ]);
  });

  test("rejects every host name other than the canonical one", async () => {
    const { deployment, proxy } = await deployBehindProxy();
    await proxy.waitFor("/health/live", deployment);

    // Plain HTTP for another host: the connection closes with no response and no redirect.
    const http = await proxy.request("/", { scheme: "http", hostname: SPOOFED_HOST });
    expect(http.exitCode).toBe(52);
    expect(http.status).toBeNull();

    // HTTPS for another host: no certificate is offered, so the handshake fails.
    const tls = await proxy.request("/", { hostname: SPOOFED_HOST });
    expect(tls.exitCode).toBe(35);
    expect(tls.status).toBeNull();

    // A canonical TLS server name with another Host header is misdirected, not proxied.
    const misdirected = await proxy.request("/health/live", { headers: { host: SPOOFED_HOST } });
    expect(misdirected.status).toBe(421);
  });

  test("replaces or strips client forwarding headers before they reach the app", async () => {
    // The app never echoes request headers, so a stand-in on the app's service name and port
    // reports exactly what the proxy forwards to it.
    const echo = `Bun.serve({ port: ${CONTAINER_PORT}, hostname: "0.0.0.0", fetch: (request) => Response.json(Object.fromEntries(request.headers)) });`;
    const { deployment, proxy } = await deployBehindProxy({
      override: () =>
        [
          "services:",
          `  ${SERVICE}:`,
          "    command: !override",
          "      - bun",
          "      - --eval",
          `      - ${JSON.stringify(echo)}`,
        ].join("\n"),
    });
    await proxy.waitFor("/", deployment);

    const forwarded = await proxy.request("/", {
      headers: {
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-host": SPOOFED_HOST,
        "x-forwarded-proto": "http",
        "x-forwarded-port": "8080",
        "x-forwarded-server": SPOOFED_HOST,
        "x-forwarded-prefix": "/evil",
        "x-forwarded-scheme": "http",
        "x-forwarded-ssl": "off",
        "x-real-ip": "203.0.113.7",
        forwarded: `for=203.0.113.7;host=${SPOOFED_HOST};proto=http`,
      },
    });
    expect(forwarded.status).toBe(200);
    const received = JSON.parse(forwarded.body) as Record<string, string>;

    expect(new URL(`https://${received.host}`).hostname).toBe(CANONICAL_HOST);
    expect(new URL(`https://${received["x-forwarded-host"]}`).hostname).toBe(CANONICAL_HOST);
    expect(received["x-forwarded-proto"]).toBe("https");
    // Caddy records the address that connected to it, never the client's claim.
    expect(received["x-forwarded-for"]).toBeDefined();
    expect(received["x-forwarded-for"]).not.toContain("203.0.113.7");
    for (const stripped of [
      "forwarded",
      "x-real-ip",
      "x-forwarded-port",
      "x-forwarded-server",
      "x-forwarded-prefix",
      "x-forwarded-scheme",
      "x-forwarded-ssl",
    ]) {
      expect(received[stripped], stripped).toBeUndefined();
    }
    expect(forwarded.body).not.toContain(SPOOFED_HOST);
  });

  test("the app refuses a cross-origin write through the proxy whatever the forwarding headers say", async () => {
    const { deployment, proxy } = await deployBehindProxy();
    await proxy.waitFor("/health/ready", deployment);

    const signIn = (origin: string) =>
      proxy.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // A cookie makes Better Auth enforce the Origin check, as for any browser request.
          cookie: "openstudy-smoke=1",
          origin,
          "x-forwarded-host": new URL(origin).host,
          "x-forwarded-proto": new URL(origin).protocol.replace(":", ""),
          forwarded: `host=${new URL(origin).host};proto=${new URL(origin).protocol.replace(":", "")}`,
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "not-a-real-password-1" }),
      });

    expect((await signIn(`https://${SPOOFED_HOST}`)).status).toBe(403);
    expect((await signIn(`http://${CANONICAL_HOST}`)).status).toBe(403);
    // The canonical origin passes the Origin check and fails only on the credentials.
    expect((await signIn(SMOKE_ORIGIN)).status).toBe(401);
  });

  test("the PWA manifest and service worker keep relative URLs whatever the forwarding headers say", async () => {
    const { deployment, proxy } = await deployBehindProxy();
    await proxy.waitFor("/health/ready", deployment);
    const spoofed = {
      "x-forwarded-host": SPOOFED_HOST,
      forwarded: `host=${SPOOFED_HOST};proto=http`,
    };

    const manifest = await proxy.request("/manifest.webmanifest", { headers: spoofed });
    expect(manifest.status).toBe(200);
    expect(JSON.parse(manifest.body)).toMatchObject({ id: "/app", start_url: "/app", scope: "/" });
    expect(manifest.body).not.toContain(SPOOFED_HOST);

    const worker = await proxy.request("/service-worker.js", { headers: spoofed });
    expect(worker.status).toBe(200);
    expect(worker.body).not.toContain(SPOOFED_HOST);
  });
});
