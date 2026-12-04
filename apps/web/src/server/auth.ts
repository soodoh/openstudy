import { schema as dbSchema, type OpenStudyDatabase } from "@openstudy/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";
import type { InstanceConfig } from "./config";
import {
  createLocalInvitation,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  previewLocalInvitation,
  redeemLocalInvitationRecord,
  validatePassword,
} from "./invitations";
import type {
  ActiveSessionInfo,
  AuthPublicMetadata,
  CreateInvitationInput,
  CreateInvitationResult,
  InvitationPreview,
  RedeemInvitationInput,
  RuntimeUserRole,
} from "./runtime-registry";
import { createSmtpMailSender, type MailSender } from "./smtp";

export const SESSION_ABSOLUTE_EXPIRY_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const OIDC_PROVIDER_ID = "oidc";

const JSON_NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export function formatOidcSubjectKey(issuer: string, subject: string): string {
  return JSON.stringify([issuer, subject]);
}

function buildOidcDiscoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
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

export interface CreateAuthServiceOptions {
  readonly sendMail?: MailSender;
}

export interface AuthService {
  getAuthMetadata(): AuthPublicMetadata;
  handleAuthRequest(request: Request): Promise<Response>;
  getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null>;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  createInvitation(
    adminUserId: string,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
}

interface LiveUserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: string;
  readonly email_verified: number;
  readonly disabled_at: number | null;
}

function readLiveUser(connection: OpenStudyDatabase, userId: string): LiveUserRow | null {
  return (
    connection.sqlite
      .query<LiveUserRow, [string]>(
        "SELECT id, email, name, role, email_verified, disabled_at FROM user WHERE id = ? LIMIT 1",
      )
      .get(userId) ?? null
  );
}

export function createAuthService(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  options?: CreateAuthServiceOptions,
): AuthService {
  const isOidcMode = config.auth.mode === "oidc";
  const mailSender: MailSender | null =
    !isOidcMode && config.smtp
      ? (options?.sendMail ?? createSmtpMailSender(config.smtp, config.secrets))
      : null;

  const plugins = [];

  if (config.auth.mode === "oidc") {
    const oidcConfig = config.auth;
    const clientSecret = config.secrets.getOidcClientSecret();
    if (!clientSecret) {
      throw new Error("OIDC client secret is required in OIDC mode.");
    }

    const discoveryUrl = buildOidcDiscoveryUrl(oidcConfig.issuer);
    let discoveredUserInfoUrl: string | null = null;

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
            accountSubject: ({ tokens }) => {
              if (!tokens.idToken) {
                return "";
              }
              try {
                const claims = decodeJwt(tokens.idToken);
                if (
                  claims.iss !== oidcConfig.issuer ||
                  typeof claims.sub !== "string" ||
                  claims.sub.trim().length === 0 ||
                  !hasAudience(claims.aud, oidcConfig.clientId)
                ) {
                  return "";
                }
                return formatOidcSubjectKey(claims.iss, claims.sub);
              } catch {
                return "";
              }
            },
            getUserInfo: async (tokens) => {
              // Fail closed: require a verified ID token (Better Auth verified signature,
              // issuer, audience, expiry, and nonce before invoking getUserInfo).
              if (!tokens.idToken) {
                return null;
              }
              let claims: Record<string, unknown>;
              try {
                claims = decodeJwt(tokens.idToken) as Record<string, unknown>;
              } catch {
                return null;
              }

              if (
                claims.iss !== oidcConfig.issuer ||
                typeof claims.sub !== "string" ||
                claims.sub.trim().length === 0 ||
                !hasAudience(claims.aud, oidcConfig.clientId)
              ) {
                return null;
              }

              let email = typeof claims.email === "string" ? claims.email.trim() : "";
              let name =
                typeof claims.name === "string" && claims.name.trim().length > 0
                  ? claims.name.trim()
                  : "";
              let picture = typeof claims.picture === "string" ? claims.picture : undefined;
              let emailVerified = parseBooleanClaim(claims.email_verified);

              if (!email && tokens.accessToken) {
                if (discoveredUserInfoUrl === null) {
                  try {
                    const discRes = await fetch(discoveryUrl);
                    if (discRes.ok) {
                      const discJson = (await discRes.json()) as {
                        issuer?: unknown;
                        userinfo_endpoint?: unknown;
                      };
                      if (
                        discJson.issuer === oidcConfig.issuer &&
                        typeof discJson.userinfo_endpoint === "string" &&
                        discJson.userinfo_endpoint.startsWith("https://")
                      ) {
                        discoveredUserInfoUrl = discJson.userinfo_endpoint;
                      }
                    }
                  } catch {
                    // Fail closed if email cannot be resolved.
                  }
                }

                if (discoveredUserInfoUrl) {
                  try {
                    const uiRes = await fetch(discoveredUserInfoUrl, {
                      headers: { Authorization: `Bearer ${tokens.accessToken}` },
                    });
                    if (uiRes.ok) {
                      const ui = (await uiRes.json()) as Record<string, unknown>;
                      // OIDC Core 5.3.4: UserInfo sub MUST match ID token sub
                      if (ui.sub !== claims.sub) {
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
              }

              if (!email) {
                return null;
              }

              return {
                id: claims.sub,
                sub: claims.sub,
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
    basePath: "/api/auth",
    secret: config.secrets.getBetterAuthSecret(),
    trustedOrigins: [config.origin],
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
                message: "This account is disabled.",
              });
            }
            return { data: sessionData };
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
            message: "Self-service account linking is disabled.",
          });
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
          if (typeof returned?.url === "string") {
            let parsedUrl: URL;
            try {
              parsedUrl = new URL(returned.url);
            } catch {
              throw new APIError("SERVICE_UNAVAILABLE", {
                code: "OIDC_METADATA_INVALID",
                message: "OIDC authorization URL is invalid.",
              });
            }
            if (parsedUrl.protocol !== "https:") {
              throw new APIError("SERVICE_UNAVAILABLE", {
                code: "OIDC_HTTPS_REQUIRED",
                message: "OIDC authorization endpoint must use HTTPS.",
              });
            }
          }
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
      return {
        mode: config.auth.mode,
        passwordResetEnabled: config.auth.mode === "local" && mailSender !== null,
      };
    },

    async handleAuthRequest(request: Request): Promise<Response> {
      return auth.handler(request);
    },

    async getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null> {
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
      if (config.auth.mode !== "local") {
        return {
          ok: false,
          status: 404,
          error: "Invitations are only available in local authentication mode.",
        };
      }
      const adminUser = readLiveUser(database, adminUserId);
      if (!adminUser || adminUser.disabled_at !== null || adminUser.role !== "admin") {
        return { ok: false, status: 403, error: "Instance Admin access required." };
      }
      return createLocalInvitation(database, adminUserId, input);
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
