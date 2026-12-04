import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export interface OidcStubUser {
  readonly sub: string;
  readonly email: string;
  readonly name?: string;
  readonly emailVerified?: boolean;
  readonly extraClaims?: Record<string, unknown>;
}

export interface OidcStubFaults {
  omitJwksUri?: boolean;
  httpTokenEndpoint?: boolean;
  httpJwksUri?: boolean;
  overrideDiscoveryIssuer?: string;
  overrideIdTokenIssuer?: string;
  overrideIdTokenAudience?: string;
  overrideIdTokenNonce?: string;
  signWithWrongKey?: boolean;
  omitIdToken?: boolean;
}

export interface RecordedAuthRequest {
  readonly clientId: string | null;
  readonly redirectUri: string | null;
  readonly state: string | null;
  readonly nonce: string | null;
  readonly codeChallenge: string | null;
  readonly codeChallengeMethod: string | null;
  readonly scope: string | null;
}

export interface OidcTestStub {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly certPath: string;
  readonly cert: string;
  readonly key: string;
  readonly recordedAuthRequests: RecordedAuthRequest[];
  setNextUser(user: OidcStubUser): void;
  setFaults(faults: OidcStubFaults): void;
  installScopedFetchTls(): () => void;
  stop(): void;
}

interface IssuedCode {
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly nonce: string | null;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly user: OidcStubUser;
}

function sha256Base64Url(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("base64url");
}

function generateSelfSignedCert(): {
  dir: string;
  certPath: string;
  keyPath: string;
  cert: string;
  key: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-oidc-cert-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  const result = Bun.spawnSync([
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1,DNS:localhost",
  ]);
  if (result.exitCode !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`Failed to generate test TLS cert: ${new TextDecoder().decode(result.stderr)}`);
  }
  return {
    dir,
    certPath,
    keyPath,
    cert: readFileSync(certPath, "utf8"),
    key: readFileSync(keyPath, "utf8"),
  };
}

export async function startOidcTestStub(options?: {
  clientId?: string;
  clientSecret?: string;
  initialUser?: OidcStubUser;
  faults?: OidcStubFaults;
}): Promise<OidcTestStub> {
  const clientId = options?.clientId ?? "openstudy-test-client";
  const clientSecret = options?.clientSecret ?? "openstudy-test-oidc-secret-001";

  const [{ publicKey, privateKey }, wrongKeys] = await Promise.all([
    generateKeyPair("RS256"),
    generateKeyPair("RS256"),
  ]);
  const publicJwk = await exportJWK(publicKey);
  const tlsFiles = generateSelfSignedCert();

  let nextUser: OidcStubUser = options?.initialUser ?? {
    sub: "oidc-sub-alice",
    email: "alice@example.com",
    name: "Alice Learner",
    emailVerified: true,
  };
  let faults: OidcStubFaults = { ...options?.faults };
  const recordedAuthRequests: RecordedAuthRequest[] = [];
  const issuedCodes = new Map<string, IssuedCode>();
  const accessTokens = new Map<string, OidcStubUser>();

  let issuer = "";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: {
      cert: tlsFiles.cert,
      key: tlsFiles.key,
    },
    async fetch(request) {
      const url = new URL(request.url);

      if (url.pathname === "/.well-known/openid-configuration") {
        const discovery: Record<string, unknown> = {
          issuer: faults.overrideDiscoveryIssuer ?? issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: faults.httpTokenEndpoint
            ? `${issuer.replace("https://", "http://")}/token`
            : `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        };
        if (!faults.omitJwksUri) {
          discovery.jwks_uri = faults.httpJwksUri
            ? `${issuer.replace("https://", "http://")}/jwks`
            : `${issuer}/jwks`;
        }
        return Response.json(discovery);
      }

      if (url.pathname === "/jwks") {
        return Response.json({
          keys: [
            {
              ...publicJwk,
              kid: "stub-key-1",
              alg: "RS256",
              use: "sig",
            },
          ],
        });
      }

      if (url.pathname === "/authorize") {
        const reqClientId = url.searchParams.get("client_id");
        const redirectUri = url.searchParams.get("redirect_uri");
        const state = url.searchParams.get("state");
        const nonce = url.searchParams.get("nonce");
        const codeChallenge = url.searchParams.get("code_challenge");
        const codeChallengeMethod = url.searchParams.get("code_challenge_method");
        const scope = url.searchParams.get("scope");

        recordedAuthRequests.push({
          clientId: reqClientId,
          redirectUri,
          state,
          nonce,
          codeChallenge,
          codeChallengeMethod,
          scope,
        });

        if (!redirectUri || !state || reqClientId !== clientId || !codeChallenge) {
          return new Response("Invalid authorization request", { status: 400 });
        }

        const code = randomBytes(16).toString("base64url");
        issuedCodes.set(code, {
          codeChallenge,
          codeChallengeMethod: codeChallengeMethod ?? "",
          nonce,
          redirectUri,
          clientId: reqClientId,
          user: { ...nextUser },
        });

        const callbackUrl = new URL(redirectUri);
        callbackUrl.searchParams.set("code", code);
        callbackUrl.searchParams.set("state", state);
        callbackUrl.searchParams.set("iss", faults.overrideDiscoveryIssuer ?? issuer);
        return Response.redirect(callbackUrl.toString(), 302);
      }

      if (url.pathname === "/token" && request.method === "POST") {
        const bodyText = await request.text();
        const params = new URLSearchParams(bodyText);

        let reqClientId = params.get("client_id");
        let reqClientSecret = params.get("client_secret");
        const authHeader = request.headers.get("authorization");
        if (authHeader?.startsWith("Basic ")) {
          const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf8");
          const sep = decoded.indexOf(":");
          if (sep !== -1) {
            reqClientId = decodeURIComponent(decoded.slice(0, sep));
            reqClientSecret = decodeURIComponent(decoded.slice(sep + 1));
          }
        }

        if (reqClientId !== clientId || reqClientSecret !== clientSecret) {
          return Response.json({ error: "invalid_client" }, { status: 401 });
        }

        const code = params.get("code");
        const codeVerifier = params.get("code_verifier");
        const redirectUri = params.get("redirect_uri");
        if (!code || !codeVerifier) {
          return Response.json({ error: "invalid_request" }, { status: 400 });
        }

        const issued = issuedCodes.get(code);
        issuedCodes.delete(code);
        if (!issued || issued.redirectUri !== redirectUri) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }

        if (
          issued.codeChallengeMethod !== "S256" ||
          sha256Base64Url(codeVerifier) !== issued.codeChallenge
        ) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }

        const accessToken = randomBytes(16).toString("base64url");
        accessTokens.set(accessToken, issued.user);

        const tokenPayload: Record<string, unknown> = {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid profile email",
        };

        if (!faults.omitIdToken) {
          const claims: Record<string, unknown> = {
            email: issued.user.email,
            email_verified: issued.user.emailVerified ?? true,
            name: issued.user.name ?? issued.user.email,
            ...(issued.user.extraClaims ?? {}),
          };
          const effectiveNonce = faults.overrideIdTokenNonce ?? issued.nonce;
          if (effectiveNonce) {
            claims.nonce = effectiveNonce;
          }

          const signingKey = faults.signWithWrongKey ? wrongKeys.privateKey : privateKey;
          const idToken = await new SignJWT(claims)
            .setProtectedHeader({ alg: "RS256", kid: "stub-key-1" })
            .setIssuer(faults.overrideIdTokenIssuer ?? issuer)
            .setSubject(issued.user.sub)
            .setAudience(faults.overrideIdTokenAudience ?? clientId)
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(signingKey);

          tokenPayload.id_token = idToken;
        }

        return Response.json(tokenPayload);
      }

      if (url.pathname === "/userinfo") {
        const authHeader = request.headers.get("authorization");
        const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
        const userInfo = accessTokens.get(token);
        if (!userInfo) {
          return Response.json({ error: "invalid_token" }, { status: 401 });
        }
        return Response.json({
          sub: userInfo.sub,
          email: userInfo.email,
          email_verified: userInfo.emailVerified ?? true,
          name: userInfo.name ?? userInfo.email,
        });
      }

      return new Response("Not Found", { status: 404 });
    },
  });

  issuer = `https://127.0.0.1:${server.port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    certPath: tlsFiles.certPath,
    cert: tlsFiles.cert,
    key: tlsFiles.key,
    recordedAuthRequests,
    setNextUser(user) {
      nextUser = user;
    },
    setFaults(nextFaults) {
      faults = { ...nextFaults };
    },
    installScopedFetchTls() {
      const originalFetch = globalThis.fetch;
      const stubOrigin = issuer;
      const caCert = tlsFiles.cert;
      globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
        const targetUrl =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (targetUrl.startsWith(stubOrigin)) {
          return originalFetch(input, {
            ...init,
            tls: { ca: caCert },
          } as RequestInit);
        }
        return originalFetch(input, init);
      }) as typeof globalThis.fetch;

      return () => {
        globalThis.fetch = originalFetch;
      };
    },
    stop() {
      server.stop(true);
      rmSync(tlsFiles.dir, { recursive: true, force: true });
    },
  };
}
