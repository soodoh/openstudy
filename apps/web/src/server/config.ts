import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { DEFAULT_DATA_DIR } from "@openstudy/db";

export type AuthMode = "local" | "oidc";
export type SmtpTlsMode = "starttls" | "smtps" | "none";

export interface LocalAuthConfig {
  readonly mode: "local";
}

export interface OidcAuthConfig {
  readonly mode: "oidc";
  readonly issuer: string;
  readonly clientId: string;
}

export type AuthConfig = LocalAuthConfig | OidcAuthConfig;

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly tlsMode: SmtpTlsMode;
  readonly from: string;
  readonly username: string | null;
}

export interface OperatorLimitsConfig {
  readonly maxUploadBytes: number;
  readonly maxApiBodyBytes: number;
  /** Per-file cap for public API (`/api/v1`) Media Asset uploads; the web cap is `maxUploadBytes`. */
  readonly apiMaxUploadBytes: number;
  /** Public API requests per User per minute, across all of the User's PATs. */
  readonly apiRateLimitPerMin: number;
  /** Public API Media Asset uploads per User per minute (a sublimit of `apiRateLimitPerMin`). */
  readonly apiUploadRateLimitPerMin: number;
}

export interface SecretStore {
  getBetterAuthSecret(): string;
  getAppSigningKey(): string;
  getOidcClientSecret(): string | null;
  getSmtpPassword(): string | null;
  toJSON(): string;
}

export interface InstanceConfig {
  readonly origin: string;
  readonly dataDir: string;
  readonly autoMigrate: boolean;
  readonly auth: AuthConfig;
  readonly smtp: SmtpConfig | null;
  readonly limits: OperatorLimitsConfig;
  readonly secrets: SecretStore;
}

export interface ConfigIssue {
  readonly variable: string;
  readonly message: string;
}

export class InstanceConfigError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    const lines = issues.map((issue) => `- ${issue.variable}: ${issue.message}`);
    super(`Invalid OpenStudy instance configuration:\n${lines.join("\n")}`);
    this.name = "InstanceConfigError";
    this.issues = issues;
  }
}

const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB
const MIN_UPLOAD_BYTES = 1024;
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB

/** `OPENSTUDY_MAX_API_BODY_BYTES` when unset; the OpenAPI `413` examples quote it. */
export const DEFAULT_MAX_API_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MIN_API_BODY_BYTES = 1024;
const MAX_API_BODY_BYTES = 64 * 1024 * 1024; // 64 MiB

/** `OPENSTUDY_API_MAX_UPLOAD_BYTES` when unset; the OpenAPI `413` example quotes it. */
export const DEFAULT_API_MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MiB

const DEFAULT_API_RATE_LIMIT_PER_MIN = 120;
const MIN_API_RATE_LIMIT_PER_MIN = 1;
const MAX_API_RATE_LIMIT_PER_MIN = 100_000;
const DEFAULT_API_UPLOAD_RATE_LIMIT_PER_MIN = 10;

const MIN_CRYPTO_SECRET_LENGTH = 32;
const MAX_SECRET_FILE_BYTES = 64 * 1024;

const FORBIDDEN_RAW_SECRET_ENV_VARS: readonly {
  readonly rawVar: string;
  readonly fileVar: string;
}[] = [
  { rawVar: "OPENSTUDY_BETTER_AUTH_SECRET", fileVar: "OPENSTUDY_BETTER_AUTH_SECRET_FILE" },
  { rawVar: "BETTER_AUTH_SECRET", fileVar: "OPENSTUDY_BETTER_AUTH_SECRET_FILE" },
  { rawVar: "OPENSTUDY_APP_SIGNING_KEY", fileVar: "OPENSTUDY_APP_SIGNING_KEY_FILE" },
  { rawVar: "OPENSTUDY_OIDC_CLIENT_SECRET", fileVar: "OPENSTUDY_OIDC_CLIENT_SECRET_FILE" },
  { rawVar: "OPENSTUDY_SMTP_PASSWORD", fileVar: "OPENSTUDY_SMTP_PASSWORD_FILE" },
];

const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom");

function createRedactedSecretStore(values: {
  betterAuthSecret: string;
  appSigningKey: string;
  oidcClientSecret: string | null;
  smtpPassword: string | null;
}): SecretStore {
  const store: SecretStore & { [INSPECT_CUSTOM](): string } = {
    getBetterAuthSecret: () => values.betterAuthSecret,
    getAppSigningKey: () => values.appSigningKey,
    getOidcClientSecret: () => values.oidcClientSecret,
    getSmtpPassword: () => values.smtpPassword,
    toJSON: () => "[REDACTED]",
    [INSPECT_CUSTOM]: () => "[REDACTED]",
  };
  return Object.freeze(store);
}

function getTrimmedEnv(env: Record<string, string | undefined>, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseCanonicalOrigin(raw: string | undefined, issues: ConfigIssue[]): string | null {
  if (!raw) {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Required canonical HTTPS origin is missing (e.g. https://study.example.com).",
    });
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must be a valid canonical https:// origin URL.",
    });
    return null;
  }

  if (parsed.protocol !== "https:") {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must use the https:// scheme (public TLS termination is required).",
    });
    return null;
  }

  if (!parsed.hostname) {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must include a non-empty hostname.",
    });
    return null;
  }

  if (parsed.username || parsed.password) {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must not include embedded username or password credentials.",
    });
    return null;
  }

  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must be served at root '/' without a subpath.",
    });
    return null;
  }

  if (parsed.search || parsed.hash || raw.includes("?") || raw.includes("#")) {
    issues.push({
      variable: "OPENSTUDY_ORIGIN",
      message: "Must not include a query string or fragment.",
    });
    return null;
  }

  return parsed.origin;
}

function parseOidcIssuerUrl(raw: string | undefined, issues: ConfigIssue[]): string | null {
  const variable = "OPENSTUDY_OIDC_ISSUER";
  if (!raw) {
    issues.push({
      variable,
      message: "Required when OPENSTUDY_AUTH_MODE=oidc.",
    });
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    issues.push({
      variable,
      message: "Must be a valid https:// URL.",
    });
    return null;
  }

  if (parsed.protocol !== "https:") {
    issues.push({
      variable,
      message: "Must use the https:// scheme.",
    });
    return null;
  }

  if (
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    raw.includes("?") ||
    raw.includes("#")
  ) {
    issues.push({
      variable,
      message: "Must be a clean https:// issuer URL without credentials, query, or fragment.",
    });
    return null;
  }

  return raw;
}

function parseAutoMigrate(raw: string | undefined, issues: ConfigIssue[]): boolean {
  if (raw === undefined) {
    return true;
  }
  const normalized = raw.toLowerCase();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  issues.push({
    variable: "AUTO_MIGRATE",
    message: 'Must be "true" or "false".',
  });
  return true;
}

function parseStrictPositiveInt(
  variable: string,
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
  issues: ConfigIssue[],
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  if (!/^\d+$/.test(raw)) {
    issues.push({
      variable,
      message: `Must be a base-10 integer between ${min} and ${max}.`,
    });
    return defaultValue;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    issues.push({
      variable,
      message: `Must be an integer between ${min} and ${max}.`,
    });
    return defaultValue;
  }
  return parsed;
}

function readSecretFromFile(
  variable: string,
  filePath: string | undefined,
  options: { minLength: number },
  issues: ConfigIssue[],
): string | null {
  if (!filePath) {
    issues.push({
      variable,
      message: "Required secret file path pointer is missing.",
    });
    return null;
  }

  if (!isAbsolute(filePath)) {
    issues.push({
      variable,
      message: "Secret file path must be an absolute path.",
    });
    return null;
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(filePath);
  } catch {
    issues.push({
      variable,
      message: "Secret file is missing or cannot be accessed by the runtime UID/GID.",
    });
    return null;
  }

  if (!stat.isFile()) {
    issues.push({
      variable,
      message: "Secret file path must point to a regular file.",
    });
    return null;
  }

  if ((stat.mode & 0o444) === 0) {
    issues.push({
      variable,
      message: "Secret file is not readable (no read permission bits set).",
    });
    return null;
  }

  if (stat.size > MAX_SECRET_FILE_BYTES) {
    issues.push({
      variable,
      message: `Secret file exceeds maximum allowed size (${MAX_SECRET_FILE_BYTES} bytes).`,
    });
    return null;
  }

  let rawContent: string;
  try {
    rawContent = readFileSync(filePath, "utf8");
  } catch {
    issues.push({
      variable,
      message: "Secret file could not be read by the runtime UID/GID.",
    });
    return null;
  }

  // Strip only trailing newline characters commonly appended by secret mounts or editors.
  const value = rawContent.replace(/(?:\r?\n)+$/, "");

  if (value.trim().length === 0) {
    issues.push({
      variable,
      message: "Secret file is empty or contains only whitespace.",
    });
    return null;
  }

  if (value !== value.trim()) {
    issues.push({
      variable,
      message: "Secret file must not have leading or trailing whitespace.",
    });
    return null;
  }

  if (hasControlChars(value)) {
    issues.push({
      variable,
      message: "Secret file must contain a single-line value with no control characters.",
    });
    return null;
  }

  if (value.length < options.minLength) {
    issues.push({
      variable,
      message: `Secret value is too short (minimum ${options.minLength} characters required).`,
    });
    return null;
  }

  return value;
}

function parseSmtpConfig(
  env: Record<string, string | undefined>,
  issues: ConfigIssue[],
): { smtp: SmtpConfig | null; smtpPassword: string | null } {
  const host = getTrimmedEnv(env, "OPENSTUDY_SMTP_HOST");
  const portRaw = getTrimmedEnv(env, "OPENSTUDY_SMTP_PORT");
  const tlsModeRaw = getTrimmedEnv(env, "OPENSTUDY_SMTP_TLS_MODE");
  const from = getTrimmedEnv(env, "OPENSTUDY_SMTP_FROM");
  const username = getTrimmedEnv(env, "OPENSTUDY_SMTP_USERNAME");
  const passwordFile = getTrimmedEnv(env, "OPENSTUDY_SMTP_PASSWORD_FILE");

  const anySmtpSet =
    host !== undefined ||
    portRaw !== undefined ||
    tlsModeRaw !== undefined ||
    from !== undefined ||
    username !== undefined ||
    passwordFile !== undefined;

  if (!anySmtpSet) {
    return { smtp: null, smtpPassword: null };
  }

  if (!host || /\s/.test(host) || host.includes("://")) {
    issues.push({
      variable: "OPENSTUDY_SMTP_HOST",
      message: "Required valid SMTP hostname when SMTP settings are configured.",
    });
  }

  const port = parseStrictPositiveInt("OPENSTUDY_SMTP_PORT", portRaw, 587, 1, 65535, issues);

  let tlsMode: SmtpTlsMode = "starttls";
  if (tlsModeRaw !== undefined) {
    const normalized = tlsModeRaw.toLowerCase();
    if (normalized === "starttls" || normalized === "smtps" || normalized === "none") {
      tlsMode = normalized;
    } else {
      issues.push({
        variable: "OPENSTUDY_SMTP_TLS_MODE",
        message: 'Must be one of "starttls", "smtps", or "none".',
      });
    }
  }

  if (!from || hasControlChars(from) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    issues.push({
      variable: "OPENSTUDY_SMTP_FROM",
      message: "Required valid sender email address when SMTP is configured.",
    });
  }

  let smtpPassword: string | null = null;
  if (username !== undefined || passwordFile !== undefined) {
    if (!username || hasControlChars(username)) {
      issues.push({
        variable: "OPENSTUDY_SMTP_USERNAME",
        message: "Required when OPENSTUDY_SMTP_PASSWORD_FILE is set.",
      });
    }
    smtpPassword = readSecretFromFile(
      "OPENSTUDY_SMTP_PASSWORD_FILE",
      passwordFile,
      { minLength: 1 },
      issues,
    );
  }

  if (!host || !from) {
    return { smtp: null, smtpPassword };
  }

  return {
    smtp: {
      host,
      port,
      tlsMode,
      from,
      username: username ?? null,
    },
    smtpPassword,
  };
}

export function loadInstanceConfig(
  env: Record<string, string | undefined> = process.env,
): InstanceConfig {
  const issues: ConfigIssue[] = [];

  for (const { rawVar, fileVar } of FORBIDDEN_RAW_SECRET_ENV_VARS) {
    if (env[rawVar] !== undefined && env[rawVar].length > 0) {
      issues.push({
        variable: rawVar,
        message: `Raw secrets in environment variables are forbidden; mount a read-only secret file and point ${fileVar} to it instead.`,
      });
    }
  }

  const origin = parseCanonicalOrigin(getTrimmedEnv(env, "OPENSTUDY_ORIGIN"), issues);

  let dataDir = DEFAULT_DATA_DIR;
  if (env.OPENSTUDY_DATA_DIR !== undefined) {
    const trimmedDataDir = env.OPENSTUDY_DATA_DIR.trim();
    if (!trimmedDataDir || !isAbsolute(trimmedDataDir)) {
      issues.push({
        variable: "OPENSTUDY_DATA_DIR",
        message: "Must be a non-empty absolute directory path.",
      });
    } else {
      dataDir = resolve(trimmedDataDir);
    }
  }

  const autoMigrate = parseAutoMigrate(getTrimmedEnv(env, "AUTO_MIGRATE"), issues);

  const rawAuthMode = getTrimmedEnv(env, "OPENSTUDY_AUTH_MODE");
  let auth: AuthConfig | null = null;
  let oidcClientSecret: string | null = null;

  if (rawAuthMode === "local") {
    for (const unexpected of [
      "OPENSTUDY_OIDC_ISSUER",
      "OPENSTUDY_OIDC_CLIENT_ID",
      "OPENSTUDY_OIDC_CLIENT_SECRET_FILE",
    ]) {
      if (getTrimmedEnv(env, unexpected) !== undefined) {
        issues.push({
          variable: unexpected,
          message: 'Must not be set when OPENSTUDY_AUTH_MODE="local".',
        });
      }
    }
    auth = { mode: "local" };
  } else if (rawAuthMode === "oidc") {
    const issuer = parseOidcIssuerUrl(getTrimmedEnv(env, "OPENSTUDY_OIDC_ISSUER"), issues);
    const clientId = getTrimmedEnv(env, "OPENSTUDY_OIDC_CLIENT_ID");
    if (!clientId || hasControlChars(clientId)) {
      issues.push({
        variable: "OPENSTUDY_OIDC_CLIENT_ID",
        message: 'Required non-empty string when OPENSTUDY_AUTH_MODE="oidc".',
      });
    }
    oidcClientSecret = readSecretFromFile(
      "OPENSTUDY_OIDC_CLIENT_SECRET_FILE",
      getTrimmedEnv(env, "OPENSTUDY_OIDC_CLIENT_SECRET_FILE"),
      { minLength: 1 },
      issues,
    );
    if (issuer && clientId) {
      auth = { mode: "oidc", issuer, clientId };
    }
  } else {
    issues.push({
      variable: "OPENSTUDY_AUTH_MODE",
      message: 'Required; must be either "local" or "oidc".',
    });
  }

  const betterAuthSecret = readSecretFromFile(
    "OPENSTUDY_BETTER_AUTH_SECRET_FILE",
    getTrimmedEnv(env, "OPENSTUDY_BETTER_AUTH_SECRET_FILE"),
    { minLength: MIN_CRYPTO_SECRET_LENGTH },
    issues,
  );
  const appSigningKey = readSecretFromFile(
    "OPENSTUDY_APP_SIGNING_KEY_FILE",
    getTrimmedEnv(env, "OPENSTUDY_APP_SIGNING_KEY_FILE"),
    { minLength: MIN_CRYPTO_SECRET_LENGTH },
    issues,
  );

  if (betterAuthSecret && appSigningKey && betterAuthSecret === appSigningKey) {
    issues.push({
      variable: "OPENSTUDY_APP_SIGNING_KEY_FILE",
      message:
        "Must be an independent cryptographically random value distinct from OPENSTUDY_BETTER_AUTH_SECRET_FILE.",
    });
  }

  const { smtp, smtpPassword } = parseSmtpConfig(env, issues);

  const limits: OperatorLimitsConfig = {
    maxUploadBytes: parseStrictPositiveInt(
      "OPENSTUDY_MAX_UPLOAD_BYTES",
      getTrimmedEnv(env, "OPENSTUDY_MAX_UPLOAD_BYTES"),
      DEFAULT_MAX_UPLOAD_BYTES,
      MIN_UPLOAD_BYTES,
      MAX_UPLOAD_BYTES,
      issues,
    ),
    maxApiBodyBytes: parseStrictPositiveInt(
      "OPENSTUDY_MAX_API_BODY_BYTES",
      getTrimmedEnv(env, "OPENSTUDY_MAX_API_BODY_BYTES"),
      DEFAULT_MAX_API_BODY_BYTES,
      MIN_API_BODY_BYTES,
      MAX_API_BODY_BYTES,
      issues,
    ),
    apiMaxUploadBytes: parseStrictPositiveInt(
      "OPENSTUDY_API_MAX_UPLOAD_BYTES",
      getTrimmedEnv(env, "OPENSTUDY_API_MAX_UPLOAD_BYTES"),
      DEFAULT_API_MAX_UPLOAD_BYTES,
      MIN_UPLOAD_BYTES,
      MAX_UPLOAD_BYTES,
      issues,
    ),
    apiRateLimitPerMin: parseStrictPositiveInt(
      "OPENSTUDY_API_RATE_LIMIT_PER_MIN",
      getTrimmedEnv(env, "OPENSTUDY_API_RATE_LIMIT_PER_MIN"),
      DEFAULT_API_RATE_LIMIT_PER_MIN,
      MIN_API_RATE_LIMIT_PER_MIN,
      MAX_API_RATE_LIMIT_PER_MIN,
      issues,
    ),
    apiUploadRateLimitPerMin: parseStrictPositiveInt(
      "OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN",
      getTrimmedEnv(env, "OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN"),
      DEFAULT_API_UPLOAD_RATE_LIMIT_PER_MIN,
      MIN_API_RATE_LIMIT_PER_MIN,
      MAX_API_RATE_LIMIT_PER_MIN,
      issues,
    ),
  };

  if (issues.length > 0 || !origin || !auth || !betterAuthSecret || !appSigningKey) {
    throw new InstanceConfigError(issues);
  }

  return Object.freeze({
    origin,
    dataDir,
    autoMigrate,
    auth,
    smtp,
    limits: Object.freeze(limits),
    secrets: createRedactedSecretStore({
      betterAuthSecret,
      appSigningKey,
      oidcClientSecret,
      smtpPassword,
    }),
  });
}
