import {
  schema as dbSchema,
  ensureUserCollectionSeeded,
  type OpenStudyDatabase,
} from "@openstudy/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { validateAuthorizationCode } from "better-auth/oauth2";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import {
  isLocallySignedOut,
  localSignOutCookie,
  OFFLINE_COOKIE_OPTIONS,
  OFFLINE_EXISTING_SESSION_COOKIE,
  OFFLINE_SIGN_OUT_GUARD,
  OFFLINE_SIGNED_OUT,
  OFFLINE_USER_COOKIE,
  offlineRevocationCookie,
  readBrowserGrant,
} from "../offline/identity";
import type { InstanceConfig } from "./config";
import { createEmailVerificationService } from "./email-verification";
import {
  createLocalInvitation,
  listLocalInvitations,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  previewLocalInvitation,
  redeemLocalInvitationRecord,
  revokeLocalInvitation,
  validatePassword,
} from "./invitations";
import { getOfflineGrantCookieUpdate, issueOfflineGrant } from "./offline-grant";
import { clearRequiredPasswordReset } from "./restore-prep";
import type {
  ActiveSessionInfo,
  AdminListInvitationsResult,
  AdminRevokeInvitationResult,
  AuthPublicMetadata,
  CreateInvitationInput,
  CreateInvitationResult,
  InvitationPreview,
  RedeemInvitationInput,
  RequestEmailVerificationResult,
  RuntimeUserRole,
  VerifyEmailResult,
} from "./runtime-registry";
import { createSmtpMailSender, type MailSender } from "./smtp";

export const SESSION_ABSOLUTE_EXPIRY_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const OIDC_PROVIDER_ID = "oidc";
const AUTH_BASE_PATH = "/api/auth";

const JSON_NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

const DISABLED_BETTER_AUTH_PATHS = [
  "/get-access-token",
  "/refresh-token",
  "/account-info",
  "/delete-user",
  "/change-email",
  "/send-verification-email",
  "/verify-email",
];

const OIDC_DISCOVERY_TIMEOUT_MS = 10_000;
const OIDC_DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1000;

export function formatOidcSubjectKey(issuer: string, subject: string): string {
  return JSON.stringify([issuer, subject]);
}

function buildOidcDiscoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

function isValidHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function parseBooleanClaim(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  return false;
}

function hasAudience(aud: unknown, expectedClientId: string): boolean {
  if (typeof aud === "string") {
    return aud === expectedClientId;
  }
  if (Array.isArray(aud)) {
    return aud.includes(expectedClientId);
  }
  return false;
}

interface VerifiedOidcIdTokenClaims {
  readonly iss: string;
  readonly sub: string;
  readonly raw: Record<string, unknown>;
}

function parseVerifiedOidcIdTokenClaims(
  idToken: string | undefined,
  expectedIssuer: string,
  expectedClientId: string,
): VerifiedOidcIdTokenClaims | null {
  if (!idToken) {
    return null;
  }
  let raw: Record<string, unknown>;
  try {
    raw = decodeJwt(idToken) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (
    raw.iss !== expectedIssuer ||
    typeof raw.sub !== "string" ||
    raw.sub.trim().length === 0 ||
    !hasAudience(raw.aud, expectedClientId)
  ) {
    return null;
  }

  return {
    iss: raw.iss,
    sub: raw.sub,
    raw,
  };
}

interface VerifiedOidcDiscovery {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  readonly signingAlgs: readonly string[];
  readonly userInfoEndpoint: string | null;
}

function createOidcDiscoveryVerifier(expectedIssuer: string, discoveryUrl: string) {
  let cached: { readonly doc: VerifiedOidcDiscovery; readonly expiresAt: number } | null = null;

  return async function verifyDiscovery(): Promise<VerifiedOidcDiscovery | null> {
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.doc;
    }

    let response: Response;
    try {
      response = await fetch(discoveryUrl, {
        method: "GET",
        signal: AbortSignal.timeout(OIDC_DISCOVERY_TIMEOUT_MS),
      });
    } catch {
      return null;
    }

    if (!response.ok) {
      return null;
    }

    let body: Record<string, unknown>;
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      return null;
    }

    const signingAlgs = body.id_token_signing_alg_values_supported;
    const hasSigningAlgs =
      Array.isArray(signingAlgs) &&
      signingAlgs.length > 0 &&
      signingAlgs.every((alg): alg is string => typeof alg === "string" && alg.length > 0);

    if (
      body.issuer !== expectedIssuer ||
      !isValidHttpsUrl(body.authorization_endpoint) ||
      !isValidHttpsUrl(body.token_endpoint) ||
      !isValidHttpsUrl(body.jwks_uri) ||
      !hasSigningAlgs
    ) {
      return null;
    }

    let userInfoEndpoint: string | null = null;
    if (body.userinfo_endpoint !== undefined && body.userinfo_endpoint !== null) {
      if (!isValidHttpsUrl(body.userinfo_endpoint)) {
        return null;
      }
      userInfoEndpoint = body.userinfo_endpoint;
    }

    const doc: VerifiedOidcDiscovery = {
      issuer: body.issuer,
      authorizationEndpoint: body.authorization_endpoint,
      tokenEndpoint: body.token_endpoint,
      jwksUri: body.jwks_uri,
      jwks: createRemoteJWKSet(new URL(body.jwks_uri)),
      signingAlgs,
      userInfoEndpoint,
    };
    cached = { doc, expiresAt: now + OIDC_DISCOVERY_CACHE_TTL_MS };
    return doc;
  };
}

export interface CreateAuthServiceOptions {
  readonly sendMail?: MailSender;
  readonly now?: () => number;
}

export interface AuthService {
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
  requestEmailVerification(userId: string): Promise<RequestEmailVerificationResult>;
  verifyEmail(token: string): VerifyEmailResult;
}

interface LiveUserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: string;
  readonly email_verified: number;
  readonly disabled_at: number | null;
  readonly password_reset_required_at: number | null;
}

function readLiveUser(connection: OpenStudyDatabase, userId: string): LiveUserRow | null {
  return (
    connection.sqlite
      .query<LiveUserRow, [string]>(
        "SELECT id, email, name, role, email_verified, disabled_at, password_reset_required_at FROM user WHERE id = ? LIMIT 1",
      )
      .get(userId) ?? null
  );
}

function guardLocalAdminInvitationAccess(
  database: OpenStudyDatabase,
  authMode: "local" | "oidc",
  adminUserId: string,
): { readonly ok: false; readonly status: number; readonly error: string } | null {
  const adminUser = readLiveUser(database, adminUserId);
  if (!adminUser || adminUser.disabled_at !== null || adminUser.role !== "admin") {
    return { ok: false, status: 403, error: "Instance Admin access required." };
  }
  if (authMode !== "local") {
    return {
      ok: false,
      status: 404,
      error: "Invitations are only available in local authentication mode.",
    };
  }
  return null;
}

function isSessionTokenOwnedByDisabledUser(
  connection: OpenStudyDatabase,
  sessionToken: string,
): boolean {
  const row = connection.sqlite
    .query<{ disabled_at: number | null }, [string]>(
      "SELECT u.disabled_at FROM session s JOIN user u ON u.id = s.user_id WHERE s.token = ? LIMIT 1",
    )
    .get(sessionToken);
  return row !== null && row.disabled_at !== null;
}

function isBoundOidcSubjectDisabled(connection: OpenStudyDatabase, subjectKey: string): boolean {
  const row = connection.sqlite
    .query<{ disabled_at: number | null }, [string, string]>(
      "SELECT u.disabled_at FROM account a JOIN user u ON u.id = a.user_id WHERE a.provider_id = ? AND a.account_id = ? LIMIT 1",
    )
    .get(OIDC_PROVIDER_ID, subjectKey);
  return row !== null && row.disabled_at !== null;
}

export function createAuthService(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  options?: CreateAuthServiceOptions,
): AuthService {
  const isOidcMode = config.auth.mode === "oidc";
  const passwordResetUsers = new WeakMap<Request, string>();
  const mailSender: MailSender | null =
    !isOidcMode && config.smtp
      ? (options?.sendMail ?? createSmtpMailSender(config.smtp, config.secrets))
      : null;
  const emailVerification = createEmailVerificationService({
    database,
    authMode: config.auth.mode,
    origin: config.origin,
    mailSender,
    now: options?.now,
  });

  const plugins = [];
  let verifyOidcDiscovery: (() => Promise<VerifiedOidcDiscovery | null>) | null = null;

  if (config.auth.mode === "oidc") {
    const oidcConfig = config.auth;
    const clientSecret = config.secrets.getOidcClientSecret();
    if (!clientSecret) {
      throw new Error("OIDC client secret is required in OIDC mode.");
    }

    const discoveryUrl = buildOidcDiscoveryUrl(oidcConfig.issuer);
    verifyOidcDiscovery = createOidcDiscoveryVerifier(oidcConfig.issuer, discoveryUrl);

    plugins.push(
      genericOAuth({
        config: [
          {
            providerId: OIDC_PROVIDER_ID,
            discoveryUrl,
            clientId: oidcConfig.clientId,
            clientSecret,
            scopes: ["openid", "profile", "email"],
            pkce: true,
            requireIdTokenVerification: true,
            overrideUserInfo: true,
            disableProviderLogout: true,
            getToken: async (data) => {
              const discovery = verifyOidcDiscovery ? await verifyOidcDiscovery() : null;
              if (!discovery) {
                throw new APIError("SERVICE_UNAVAILABLE", {
                  code: "OIDC_METADATA_INVALID",
                  message: "OIDC discovery metadata failed HTTPS and issuer verification.",
                });
              }
              return validateAuthorizationCode({
                code: data.code,
                codeVerifier: data.codeVerifier,
                redirectURI: data.redirectURI,
                tokenEndpoint: discovery.tokenEndpoint,
                options: {
                  clientId: oidcConfig.clientId,
                  clientSecret,
                  redirectURI: data.redirectURI,
                },
              });
            },
            accountSubject: ({ tokens }) => {
              const verified = parseVerifiedOidcIdTokenClaims(
                tokens.idToken,
                oidcConfig.issuer,
                oidcConfig.clientId,
              );
              if (!verified) {
                return "";
              }
              return formatOidcSubjectKey(verified.iss, verified.sub);
            },
            getUserInfo: async (tokens) => {
              // Fail closed: verify ID token cryptographically against the verified HTTPS
              // discovery JWKS (in addition to Better Auth's nonce & JWKS verification).
              const discovery = verifyOidcDiscovery ? await verifyOidcDiscovery() : null;
              if (!discovery || !tokens.idToken) {
                return null;
              }
              try {
                await jwtVerify(tokens.idToken, discovery.jwks, {
                  issuer: oidcConfig.issuer,
                  audience: oidcConfig.clientId,
                  algorithms: [...discovery.signingAlgs],
                  clockTolerance: 30,
                });
              } catch {
                return null;
              }

              const verified = parseVerifiedOidcIdTokenClaims(
                tokens.idToken,
                oidcConfig.issuer,
                oidcConfig.clientId,
              );
              if (!verified) {
                return null;
              }

              // Reject disabled Users immediately before Better Auth can mutate their
              // stored profile or OAuth token records, while retaining their binding.
              const subjectKey = formatOidcSubjectKey(verified.iss, verified.sub);
              if (isBoundOidcSubjectDisabled(database, subjectKey)) {
                return null;
              }

              const claims = verified.raw;
              let email = typeof claims.email === "string" ? claims.email.trim() : "";
              let name =
                typeof claims.name === "string" && claims.name.trim().length > 0
                  ? claims.name.trim()
                  : "";
              let picture = typeof claims.picture === "string" ? claims.picture : undefined;
              let emailVerified = parseBooleanClaim(claims.email_verified);

              if (!email && tokens.accessToken && discovery.userInfoEndpoint) {
                try {
                  const uiRes = await fetch(discovery.userInfoEndpoint, {
                    headers: { Authorization: `Bearer ${tokens.accessToken}` },
                  });
                  if (uiRes.ok) {
                    const ui = (await uiRes.json()) as Record<string, unknown>;
                    // OIDC Core 5.3.4: UserInfo sub MUST match ID token sub
                    if (ui.sub !== verified.sub) {
                      return null;
                    }
                    if (typeof ui.email === "string") {
                      email = ui.email.trim();
                    }
                    if (!name && typeof ui.name === "string") {
                      name = ui.name.trim();
                    }
                    if (!picture && typeof ui.picture === "string") {
                      picture = ui.picture;
                    }
                    if (ui.email_verified !== undefined) {
                      emailVerified = parseBooleanClaim(ui.email_verified);
                    }
                  }
                } catch {
                  return null;
                }
              }

              if (!email) {
                return null;
              }

              return {
                id: verified.sub,
                sub: verified.sub,
                email: email.toLowerCase(),
                emailVerified,
                name: name || email.toLowerCase(),
                image: picture,
              };
            },
          },
        ],
      }),
    );
  }

  const auth = betterAuth({
    baseURL: config.origin,
    basePath: AUTH_BASE_PATH,
    secret: config.secrets.getBetterAuthSecret(),
    trustedOrigins: [config.origin],
    disabledPaths: DISABLED_BETTER_AUTH_PATHS,
    database: drizzleAdapter(database.db, {
      provider: "sqlite",
      schema: {
        user: dbSchema.user,
        session: dbSchema.session,
        account: dbSchema.account,
        verification: dbSchema.verification,
        userRelations: dbSchema.userRelations,
        sessionRelations: dbSchema.sessionRelations,
        accountRelations: dbSchema.accountRelations,
      },
    }),
    user: {
      additionalFields: {
        role: {
          type: ["user", "admin"],
          required: false,
          defaultValue: "user",
          input: false,
        },
        disabledAt: {
          type: "date",
          required: false,
          input: false,
        },
      },
    },
    session: {
      expiresIn: SESSION_ABSOLUTE_EXPIRY_SECONDS,
      disableSessionRefresh: true,
      cookieCache: {
        enabled: false,
      },
    },
    account: {
      accountLinking: {
        enabled: false,
      },
    },
    emailAndPassword:
      config.auth.mode === "local"
        ? {
            enabled: true,
            disableSignUp: true,
            requireEmailVerification: false,
            revokeSessionsOnPasswordReset: true,
            onPasswordReset: async ({ user: resetUser }, request) => {
              clearRequiredPasswordReset(database, resetUser.id);
              if (request) passwordResetUsers.set(request, resetUser.id);
            },
            minPasswordLength: MIN_PASSWORD_LENGTH,
            maxPasswordLength: MAX_PASSWORD_LENGTH,
            ...(mailSender
              ? {
                  sendResetPassword: async ({ user: resetUser, url }) => {
                    const liveUser = readLiveUser(database, resetUser.id);
                    if (!liveUser?.email_verified || liveUser.disabled_at !== null) {
                      return;
                    }
                    await mailSender({
                      to: liveUser.email,
                      subject: "OpenStudy password reset",
                      text: `Reset your OpenStudy password using this link:\n\n${url}\n\nIf you did not request this, you can ignore this email.`,
                    });
                  },
                }
              : {}),
          }
        : {
            enabled: false,
          },
    advanced: {
      // Trust only the configured origin (#133). Better Auth turns its Origin and callback URL
      // checks off by itself when NODE_ENV=test or TEST is set, so pin them on; and never derive
      // the base URL from client-controlled X-Forwarded-Host / X-Forwarded-Proto.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      trustedProxyHeaders: false,
      useSecureCookies: true,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
      },
    },
    plugins,
    databaseHooks: {
      session: {
        create: {
          before: async (sessionData) => {
            const liveUser = readLiveUser(database, sessionData.userId);
            if (!liveUser || liveUser.disabled_at !== null) {
              throw new APIError("FORBIDDEN", {
                code: "USER_DISABLED",
                message: "This User is disabled.",
              });
            }
            // Checked here, after Better Auth verified the password, so the refusal tells nothing
            // to someone who doesn't already know it (restore-prep sets the flag, ADR-0012).
            if (liveUser.password_reset_required_at !== null) {
              throw new APIError("FORBIDDEN", {
                code: "PASSWORD_RESET_REQUIRED",
                message:
                  "A password reset is required before you can sign in. Reset your password, or ask your Instance Admin to reset it.",
              });
            }
            return { data: sessionData };
          },
          after: async (createdSession) => {
            ensureUserCollectionSeeded(database, createdSession.userId);
          },
        },
      },
      verification: {
        create: {
          before: async (verificationData) => {
            if (verificationData.identifier.startsWith("reset-password:")) {
              const liveUser = readLiveUser(database, verificationData.value);
              if (!liveUser?.email_verified || liveUser.disabled_at !== null) {
                return false;
              }
            }
            return { data: verificationData };
          },
        },
      },
      user: {
        create: {
          after: async (createdUser) => {
            ensureUserCollectionSeeded(database, createdUser.id);
          },
        },
        update: {
          before: async (userData) => {
            // Never allow profile syncs to escalate role or re-enable disabled users.
            // Better Auth merges returned data with `{ ...actualData, ...result.data }`,
            // so explicitly assign `undefined` to strip fields from the UPDATE payload.
            const sanitized: Record<string, unknown> = {
              ...userData,
              role: undefined,
              disabledAt: undefined,
            };

            if (typeof userData.email === "string") {
              const normalizedEmail = userData.email.trim().toLowerCase();
              const existingOwner = database.sqlite
                .query<{ id: string }, [string]>(
                  "SELECT id FROM user WHERE lower(email) = ? LIMIT 1",
                )
                .get(normalizedEmail);

              if (existingOwner) {
                // Either unchanged email for same user (no-op) or collides with another user:
                // preserve current email & ownership without violating UNIQUE constraint.
                sanitized.email = undefined;
              } else {
                sanitized.email = normalizedEmail;
              }
            }

            return { data: sanitized };
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const path = ctx.path;

        // Disable self-service account linking/relinking in all modes
        if (path === "/link-social" || path === "/unlink-account") {
          throw new APIError("FORBIDDEN", {
            code: "ACCOUNT_LINKING_DISABLED",
            message: "Self-service identity linking is disabled.",
          });
        }

        // Enforce live active-User state across ALL authenticated Better Auth endpoints
        // (except /sign-out so cookies can still be cleared, and /get-session which returns null).
        if (path !== "/sign-out" && path !== "/get-session") {
          const sessionToken = await ctx.getSignedCookie(
            ctx.context.authCookies.sessionToken.name,
            ctx.context.secret,
          );
          if (sessionToken && isSessionTokenOwnedByDisabledUser(database, sessionToken)) {
            throw new APIError("FORBIDDEN", {
              code: "USER_DISABLED",
              message: "This User is disabled.",
            });
          }
        }

        if (config.auth.mode === "local") {
          if (path === "/sign-up/email") {
            throw new APIError("FORBIDDEN", {
              code: "SIGNUP_DISABLED",
              message: "Public signup is disabled; an invitation is required.",
            });
          }
          if (path === "/sign-in/social" || path.startsWith("/callback/")) {
            throw new APIError("FORBIDDEN", {
              code: "OIDC_DISABLED",
              message: "OIDC sign-in is not enabled on this Instance.",
            });
          }
          if (path === "/reset-password") {
            const body = ctx.body as { token?: unknown } | undefined;
            const query = ctx.query as { token?: unknown } | undefined;
            const resetToken =
              (typeof body?.token === "string" && body.token.length > 0 ? body.token : null) ??
              (typeof query?.token === "string" && query.token.length > 0 ? query.token : null);
            if (resetToken) {
              const verificationRow = database.sqlite
                .query<{ value: string }, [string]>(
                  "SELECT value FROM verification WHERE identifier = ? LIMIT 1",
                )
                .get(`reset-password:${resetToken}`);
              if (verificationRow) {
                const liveUser = readLiveUser(database, verificationRow.value);
                if (!liveUser?.email_verified || liveUser.disabled_at !== null) {
                  throw new APIError("FORBIDDEN", {
                    code: "USER_DISABLED",
                    message: "Password reset is not permitted for this User.",
                  });
                }
              }
            }
          }
          return;
        }

        // OIDC mode: never keep a local email/password fallback
        if (
          path === "/sign-in/email" ||
          path === "/sign-up/email" ||
          path === "/request-password-reset" ||
          path === "/reset-password" ||
          path.startsWith("/reset-password/")
        ) {
          throw new APIError("FORBIDDEN", {
            code: "LOCAL_AUTH_DISABLED",
            message: "Local password authentication is disabled in OIDC mode.",
          });
        }

        if (path === "/sign-in/social") {
          const body = ctx.body as { provider?: unknown; idToken?: unknown } | undefined;
          if (body?.idToken !== undefined) {
            throw new APIError("BAD_REQUEST", {
              code: "ID_TOKEN_SIGN_IN_DISABLED",
              message: "Direct ID token sign-in is disabled; use the authorization-code flow.",
            });
          }
          if (body?.provider !== OIDC_PROVIDER_ID) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_PROVIDER",
              message: "Only the configured OIDC provider is supported.",
            });
          }
        }

        const isOidcFlowRoute =
          path === "/sign-in/social" ||
          (path === "/callback/:id" && ctx.params?.id === OIDC_PROVIDER_ID);
        if (isOidcFlowRoute) {
          // Enforce HTTPS + exact issuer on ALL discovered OIDC endpoints before redirecting
          // or processing callbacks.
          const discovery = verifyOidcDiscovery ? await verifyOidcDiscovery() : null;
          if (!discovery) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "OIDC_METADATA_INVALID",
              message: "OIDC discovery metadata failed HTTPS and issuer verification.",
            });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (config.auth.mode === "oidc" && ctx.path === "/sign-in/social") {
          const provider = ctx.context.socialProviders.find((p) => p.id === OIDC_PROVIDER_ID);
          if (!provider || provider.issuer !== config.auth.issuer || !provider.idToken) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "OIDC_METADATA_INVALID",
              message: "OIDC provider discovery metadata failed verification.",
            });
          }
          const returned = ctx.context.returned as { url?: unknown } | undefined;
          if (typeof returned?.url === "string" && !isValidHttpsUrl(returned.url)) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "OIDC_HTTPS_REQUIRED",
              message: "OIDC authorization endpoint must use HTTPS.",
            });
          }
        }

        const signedInUser = ctx.context.newSession?.user.id;
        if (ctx.path === "/sign-out") {
          const marker = localSignOutCookie(ctx.headers?.get(OFFLINE_SIGN_OUT_GUARD) ?? undefined);
          if (marker) ctx.setCookie(marker, "1", OFFLINE_COOKIE_OPTIONS);
          else ctx.setCookie(OFFLINE_USER_COOKIE, OFFLINE_SIGNED_OUT, OFFLINE_COOKIE_OPTIONS);
        } else if (signedInUser) {
          const previous =
            ctx.getCookie(OFFLINE_USER_COOKIE) ?? ctx.getCookie(OFFLINE_EXISTING_SESSION_COOKIE);
          const revocation = offlineRevocationCookie(previous);
          const grant = issueOfflineGrant(
            config.secrets.getAppSigningKey(),
            signedInUser,
            (revocation && ctx.getCookie(revocation) === "1") ||
              isLocallySignedOut(ctx.headers?.get("cookie") ?? "", previous ?? undefined)
              ? null
              : previous,
          );
          ctx.setCookie(OFFLINE_USER_COOKIE, grant, OFFLINE_COOKIE_OPTIONS);
        }

        if (ctx.path === "/get-session") {
          const returned = ctx.context.returned as { user?: { id?: string } } | null | undefined;
          if (returned?.user?.id) {
            const liveUser = readLiveUser(database, returned.user.id);
            if (!liveUser || liveUser.disabled_at !== null) {
              return ctx.json(null);
            }
          }
        }
      }),
    },
  });

  return {
    getAuthMetadata(): AuthPublicMetadata {
      const localMailEnabled = config.auth.mode === "local" && mailSender !== null;
      return {
        mode: config.auth.mode,
        passwordResetEnabled: localMailEnabled,
        emailVerificationEnabled: localMailEnabled,
      };
    },

    isTrustedRequestOrigin(headers: Headers): boolean {
      const origin = headers.get("origin");
      if (origin !== null) {
        return origin.replace(/\/+$/, "") === config.origin;
      }
      const referer = headers.get("referer");
      if (referer !== null) {
        try {
          return new URL(referer).origin === config.origin;
        } catch {
          return false;
        }
      }
      const fetchSite = headers.get("sec-fetch-site");
      if (fetchSite !== null) {
        return fetchSite === "same-origin" || fetchSite === "none";
      }
      return true;
    },

    async handleAuthRequest(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname.slice(AUTH_BASE_PATH.length);
      const cookies = request.headers.get("cookie") ?? "";
      const expectedGrant = request.headers.get(OFFLINE_SIGN_OUT_GUARD);
      if (
        path === "/sign-out" &&
        expectedGrant !== null &&
        expectedGrant !== (readBrowserGrant(cookies) ?? "")
      ) {
        return new Response(null, { status: 409 });
      }
      // An offline sign-out cannot revoke an HttpOnly session token. Do not let
      // the old session resume in this browser once the connection returns.
      if (
        isLocallySignedOut(cookies) &&
        path !== "/sign-out" &&
        !path.startsWith("/sign-in/") &&
        !path.startsWith("/callback/") &&
        path !== "/request-password-reset" &&
        path !== "/reset-password" &&
        !path.startsWith("/reset-password/")
      ) {
        return path === "/get-session"
          ? Response.json(null, { headers: JSON_NO_STORE_HEADERS })
          : new Response(null, { status: 401 });
      }
      const response = await auth.handler(request);
      const cookie = getOfflineGrantCookieUpdate(
        database,
        config.secrets.getAppSigningKey(),
        request.headers,
        { passwordResetUserId: response.ok ? passwordResetUsers.get(request) : undefined },
      );
      if (!cookie) return response;
      const headers = new Headers(response.headers);
      headers.append("set-cookie", cookie);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },

    async getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null> {
      if (isLocallySignedOut(headers.get("cookie") ?? "")) return null;
      const result = await auth.api.getSession({ headers });
      if (!result?.session || !result.user) {
        return null;
      }

      const expiresAt = new Date(result.session.expiresAt);
      if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        return null;
      }

      const liveUser = readLiveUser(database, result.user.id);
      if (!liveUser || liveUser.disabled_at !== null) {
        return null;
      }

      const role: RuntimeUserRole = liveUser.role === "admin" ? "admin" : "user";

      return {
        user: {
          id: liveUser.id,
          email: liveUser.email,
          name: liveUser.name,
          role,
          emailVerified: Boolean(liveUser.email_verified),
        },
        session: {
          id: result.session.id,
          expiresAt: expiresAt.toISOString(),
        },
      };
    },

    previewInvitation(token: string): InvitationPreview {
      if (config.auth.mode !== "local") {
        return { valid: false, reason: "unsupported_mode" };
      }
      return previewLocalInvitation(database, token);
    },

    async createInvitation(
      adminUserId: string,
      input: CreateInvitationInput,
    ): Promise<CreateInvitationResult> {
      const denied = guardLocalAdminInvitationAccess(database, config.auth.mode, adminUserId);
      if (denied) {
        return denied;
      }
      return createLocalInvitation(database, adminUserId, input, config.origin);
    },

    async listInvitations(adminUserId: string): Promise<AdminListInvitationsResult> {
      const denied = guardLocalAdminInvitationAccess(database, config.auth.mode, adminUserId);
      if (denied) {
        return denied;
      }
      return listLocalInvitations(database);
    },

    async revokeInvitation(
      adminUserId: string,
      invitationId: string,
    ): Promise<AdminRevokeInvitationResult> {
      const denied = guardLocalAdminInvitationAccess(database, config.auth.mode, adminUserId);
      if (denied) {
        return denied;
      }
      return revokeLocalInvitation(database, invitationId);
    },

    requestEmailVerification(userId: string): Promise<RequestEmailVerificationResult> {
      return emailVerification.requestEmailVerification(userId);
    },

    verifyEmail(token: string): VerifyEmailResult {
      return emailVerification.verifyEmail(token);
    },

    async redeemInvitation(input: RedeemInvitationInput): Promise<Response> {
      if (config.auth.mode !== "local") {
        return new Response(
          JSON.stringify({ error: "Invitations are only available in local mode." }),
          { status: 404, headers: JSON_NO_STORE_HEADERS },
        );
      }

      const passwordError = validatePassword(input.password);
      if (passwordError) {
        return new Response(JSON.stringify({ error: passwordError }), {
          status: 400,
          headers: JSON_NO_STORE_HEADERS,
        });
      }

      const passwordHash = await hashPassword(input.password);
      const redeemed = redeemLocalInvitationRecord(database, {
        token: input.token,
        name: input.name,
        passwordHash,
        timezone: input.timezone,
        timezoneAutomatic: input.timezoneAutomatic,
      });

      if (!redeemed.ok) {
        return new Response(JSON.stringify({ error: redeemed.error }), {
          status: redeemed.status,
          headers: JSON_NO_STORE_HEADERS,
        });
      }

      // Create an authentic Better Auth session cookie using the newly minted credentials
      const signInHeaders = new Headers();
      signInHeaders.set("content-type", "application/json");
      signInHeaders.set("origin", config.origin);
      const forwardedUserAgent = input.headers.get("user-agent");
      if (forwardedUserAgent) {
        signInHeaders.set("user-agent", forwardedUserAgent);
      }

      const signInResponse = await auth.handler(
        new Request(`${config.origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: signInHeaders,
          body: JSON.stringify({
            email: redeemed.user.email,
            password: input.password,
          }),
        }),
      );

      const responseHeaders = new Headers(JSON_NO_STORE_HEADERS);
      for (const cookie of signInResponse.headers.getSetCookie()) {
        responseHeaders.append("set-cookie", cookie);
      }

      return new Response(JSON.stringify({ user: redeemed.user }), {
        status: 201,
        headers: responseHeaders,
      });
    },
  };
}
