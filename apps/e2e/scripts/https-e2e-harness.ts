import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateSelfSignedLocalhostCert } from "openstudy/test-helpers/tls";

export interface ManagedHttpsOpenStudyServer {
  readonly origin: string;
  readonly tlsSpkiHash: string;
  readonly dataDir: string;
  readonly adminScriptPath: string;
  /**
   * Stops the Instance process, runs `whileStopped` (for cold backup and restore of `dataDir`),
   * then starts it again behind the same origin and certificate.
   */
  restart(whileStopped?: () => void | Promise<void>): Promise<void>;
  /**
   * Rewrite the body of `GET pathname` responses until cleared with `null`, for example to serve
   * a redeployed build's Service Worker script.
   */
  rewriteResponseText(pathname: string, rewrite: ((body: string) => string) | null): void;
  stop(): Promise<void>;
}

function writeReadOnlySecret(secretsDir: string, name: string, value?: string): string {
  const filePath = join(secretsDir, name);
  const content = value ?? randomBytes(32).toString("hex");
  writeFileSync(filePath, `${content}\n`, { mode: 0o600 });
  chmodSync(filePath, 0o400);
  return filePath;
}

class InstanceExitedError extends Error {}

const MAX_PORT_ATTEMPTS = 3;

async function waitForReady(
  url: string,
  hasExited: () => boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited()) {
      throw new InstanceExitedError(`OpenStudy server exited before it was ready at ${url}`);
    }
    try {
      const res = await fetch(url);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Server still booting
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for OpenStudy server readiness at ${url}`);
}

export function allocateEphemeralPort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("ok"),
  });
  const port = probe.port ?? 0;
  probe.stop(true);
  if (!port) {
    throw new Error("Could not allocate an ephemeral port");
  }
  return port;
}

export async function startHttpsOpenStudyServer(options: {
  mode: "local" | "oidc";
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    extraCaCertPath: string;
  };
  smtp?: {
    host: string;
    port: number;
    from: string;
    tlsMode?: "starttls" | "smtps" | "none";
  };
  /** Overrides for the harness's own tests; specs leave this unset. */
  instance?: {
    /** Script run with `bun` instead of the built Instance's `start.ts`. */
    entrypoint?: string;
    /** Extra environment for the Instance process. */
    env?: Record<string, string>;
    /** Picks the internal port for each start attempt. */
    allocatePort?: () => number;
    /** Upper bound on `EADDRINUSE` retries per start. Defaults to 3. */
    maxPortAttempts?: number;
  };
}): Promise<ManagedHttpsOpenStudyServer> {
  const tempRoot = mkdtempSync(join(tmpdir(), `openstudy-e2e-${options.mode}-`));
  const dataDir = join(tempRoot, "data");
  const secretsDir = join(tempRoot, "secrets");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(secretsDir, { recursive: true });

  const secretFiles: string[] = [];
  const betterAuthSecretFile = writeReadOnlySecret(secretsDir, "better_auth_secret");
  const appSigningKeyFile = writeReadOnlySecret(secretsDir, "app_signing_key");
  secretFiles.push(betterAuthSecretFile, appSigningKeyFile);

  const tlsCert = generateSelfSignedLocalhostCert({ dir: tempRoot });
  // The port the running Instance holds; the proxy follows it across retries and restarts.
  let upstreamPort = 0;

  let tlsOrigin = "";
  const responseRewrites = new Map<string, (body: string) => string>();
  const tlsProxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: {
      cert: tlsCert.cert,
      key: tlsCert.key,
    },
    async fetch(request) {
      const incomingUrl = new URL(request.url);
      const targetUrl = `http://127.0.0.1:${upstreamPort}${incomingUrl.pathname}${incomingUrl.search}`;
      const forwardHeaders = new Headers(request.headers);
      forwardHeaders.set("x-forwarded-proto", "https");
      forwardHeaders.set("x-forwarded-host", incomingUrl.host);
      const rewrite = request.method === "GET" ? responseRewrites.get(incomingUrl.pathname) : null;
      if (rewrite) {
        // A rewritten body must not be validated against the upstream representation.
        forwardHeaders.delete("if-none-match");
        forwardHeaders.delete("if-modified-since");
      }

      const upstream = await fetch(targetUrl, {
        method: request.method,
        headers: forwardHeaders,
        body:
          request.method === "GET" || request.method === "HEAD"
            ? undefined
            : await request.arrayBuffer(),
        redirect: "manual",
      }).catch(() => null);
      // Like a reverse proxy while the Instance restarts.
      if (!upstream) return new Response(null, { status: 502 });

      const responseHeaders = new Headers();
      for (const [key, value] of upstream.headers.entries()) {
        const name = key.toLowerCase();
        if (name === "set-cookie") {
          continue;
        }
        if (
          rewrite &&
          ["content-length", "content-encoding", "etag", "last-modified"].includes(name)
        ) {
          continue;
        }
        responseHeaders.append(key, value);
      }
      for (const cookie of upstream.headers.getSetCookie()) {
        responseHeaders.append("set-cookie", cookie);
      }

      return new Response(rewrite ? rewrite(await upstream.text()) : upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
      });
    },
  });

  tlsOrigin = `https://127.0.0.1:${tlsProxy.port}`;

  const env: Record<string, string | undefined> = {
    ...process.env,
    HOST: "127.0.0.1",
    OPENSTUDY_ORIGIN: tlsOrigin,
    OPENSTUDY_DATA_DIR: dataDir,
    OPENSTUDY_AUTH_MODE: options.mode,
    OPENSTUDY_BETTER_AUTH_SECRET_FILE: betterAuthSecretFile,
    OPENSTUDY_APP_SIGNING_KEY_FILE: appSigningKeyFile,
    AUTO_MIGRATE: "true",
  };

  if (options.mode === "oidc") {
    if (!options.oidc) {
      throw new Error("OIDC options are required for mode='oidc'");
    }
    const oidcSecretFile = writeReadOnlySecret(
      secretsDir,
      "oidc_client_secret",
      options.oidc.clientSecret,
    );
    secretFiles.push(oidcSecretFile);
    env.OPENSTUDY_OIDC_ISSUER = options.oidc.issuer;
    env.OPENSTUDY_OIDC_CLIENT_ID = options.oidc.clientId;
    env.OPENSTUDY_OIDC_CLIENT_SECRET_FILE = oidcSecretFile;
    env.NODE_EXTRA_CA_CERTS = options.oidc.extraCaCertPath;
  }

  if (options.smtp) {
    env.OPENSTUDY_SMTP_HOST = options.smtp.host;
    env.OPENSTUDY_SMTP_PORT = String(options.smtp.port);
    env.OPENSTUDY_SMTP_FROM = options.smtp.from;
    env.OPENSTUDY_SMTP_TLS_MODE = options.smtp.tlsMode ?? "none";
  }

  Object.assign(env, options.instance?.env);

  const startEntrypoint =
    options.instance?.entrypoint ?? resolve(import.meta.dir, "../../web/scripts/start.ts");
  const adminScriptPath = resolve(import.meta.dir, "../../web/scripts/admin.ts");
  const allocatePort = options.instance?.allocatePort ?? allocateEphemeralPort;
  const maxPortAttempts = options.instance?.maxPortAttempts ?? MAX_PORT_ATTEMPTS;

  /**
   * Starts the Instance on a freshly chosen internal port. The port is only reserved once the
   * Instance binds it, so when the Instance reports `EADDRINUSE` the start is retried on another
   * port. Any other startup failure throws at once with the child's stderr.
   */
  async function startInstance() {
    for (let attempt = 1; ; attempt += 1) {
      const port = allocatePort();
      const child = Bun.spawn(["bun", startEntrypoint], {
        env: { ...env, PORT: String(port) },
        stdout: "pipe",
        stderr: "pipe",
      });
      let exited = false;
      void child.exited.then(() => {
        exited = true;
      });
      try {
        await waitForReady(`http://127.0.0.1:${port}/health/ready`, () => exited);
      } catch (error) {
        child.kill("SIGTERM");
        await child.exited;
        const stderr = await new Response(child.stderr).text();
        if (error instanceof InstanceExitedError && stderr.includes("EADDRINUSE")) {
          if (attempt < maxPortAttempts) continue;
          throw new Error(
            `OpenStudy server could not bind an internal port after ${attempt} attempts\n${stderr}`,
          );
        }
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`);
      }
      upstreamPort = port;
      return child;
    }
  }

  let child: Awaited<ReturnType<typeof startInstance>> | undefined;
  async function stopInstance() {
    child?.kill("SIGTERM");
    await child?.exited;
    child = undefined;
  }

  try {
    child = await startInstance();
  } catch (error) {
    tlsProxy.stop(true);
    rmSync(tempRoot, { recursive: true, force: true });
    throw error;
  }

  return {
    origin: tlsOrigin,
    tlsSpkiHash: createHash("sha256")
      .update(new X509Certificate(tlsCert.cert).publicKey.export({ type: "spki", format: "der" }))
      .digest("base64"),
    dataDir,
    adminScriptPath,
    async restart(whileStopped) {
      await stopInstance();
      await whileStopped?.();
      child = await startInstance();
    },
    rewriteResponseText(pathname, rewrite) {
      if (rewrite) responseRewrites.set(pathname, rewrite);
      else responseRewrites.delete(pathname);
    },
    async stop() {
      await stopInstance();
      tlsProxy.stop(true);
      for (const filePath of secretFiles) {
        try {
          chmodSync(filePath, 0o600);
        } catch {
          // Ignore cleanup chmod failures
        }
      }
      rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}
