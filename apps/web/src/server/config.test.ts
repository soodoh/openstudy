import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InstanceConfigError, loadInstanceConfig } from "./config";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-config-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeSecretFile(dir: string, name: string, value: string, mode = 0o400): string {
  const filePath = join(dir, name);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // File does not exist yet.
  }
  writeFileSync(filePath, value, { mode: 0o600 });
  chmodSync(filePath, mode);
  return filePath;
}

function createValidLocalEnv(baseDir: string): Record<string, string> {
  const dataDir = join(baseDir, "data");
  mkdirSync(dataDir, { recursive: true });
  const secretsDir = join(baseDir, "secrets");
  mkdirSync(secretsDir, { recursive: true });

  return {
    OPENSTUDY_ORIGIN: "https://study.example.com/",
    OPENSTUDY_DATA_DIR: dataDir,
    OPENSTUDY_AUTH_MODE: "local",
    OPENSTUDY_BETTER_AUTH_SECRET_FILE: writeSecretFile(
      secretsDir,
      "better_auth_secret",
      "ba-super-secret-value-at-least-32-chars-long-001\n",
    ),
    OPENSTUDY_APP_SIGNING_KEY_FILE: writeSecretFile(
      secretsDir,
      "app_signing_key",
      "app-signing-key-distinct-at-least-32-chars-002\n",
    ),
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore cleanup chmod failures.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadInstanceConfig", () => {
  test("loads a valid local-mode configuration with canonical origin, defaults, and redacted secrets", () => {
    const dir = createTempDir();
    const env = createValidLocalEnv(dir);

    const config = loadInstanceConfig(env);

    expect(config.origin).toBe("https://study.example.com");
    expect(config.dataDir).toBe(join(dir, "data"));
    expect(config.autoMigrate).toBe(true);
    expect(config.auth).toEqual({ mode: "local" });
    expect(config.smtp).toBeNull();
    expect(config.limits).toEqual({
      maxUploadBytes: 25 * 1024 * 1024,
      maxApiBodyBytes: 2 * 1024 * 1024,
      apiRateLimitPerMin: 120,
    });
    expect(config.secrets.getBetterAuthSecret()).toBe(
      "ba-super-secret-value-at-least-32-chars-long-001",
    );
    expect(config.secrets.getAppSigningKey()).toBe(
      "app-signing-key-distinct-at-least-32-chars-002",
    );
    expect(config.secrets.getOidcClientSecret()).toBeNull();
    expect(config.secrets.getSmtpPassword()).toBeNull();

    const serialized = JSON.stringify(config);
    const inspected = Bun.inspect(config);
    expect(serialized).not.toContain("ba-super-secret");
    expect(serialized).not.toContain("app-signing-key-distinct");
    expect(inspected).not.toContain("ba-super-secret");
    expect(inspected).not.toContain("app-signing-key-distinct");
  });

  test("loads a valid OIDC + authenticated SMTP configuration and custom limits", () => {
    const dir = createTempDir();
    const base = createValidLocalEnv(dir);
    const secretsDir = join(dir, "secrets");

    const config = loadInstanceConfig({
      ...base,
      AUTO_MIGRATE: "false",
      OPENSTUDY_AUTH_MODE: "oidc",
      OPENSTUDY_OIDC_ISSUER: "https://idp.example.com/realms/openstudy",
      OPENSTUDY_OIDC_CLIENT_ID: "openstudy-web",
      OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
        secretsDir,
        "oidc_client_secret",
        "oidc-client-secret-token-xyz\n",
      ),
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "465",
      OPENSTUDY_SMTP_TLS_MODE: "smtps",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
      OPENSTUDY_SMTP_USERNAME: "mailer",
      OPENSTUDY_SMTP_PASSWORD_FILE: writeSecretFile(
        secretsDir,
        "smtp_password",
        "smtp-password-secret-xyz",
      ),
      OPENSTUDY_MAX_UPLOAD_BYTES: "10485760",
      OPENSTUDY_MAX_API_BODY_BYTES: "524288",
      OPENSTUDY_API_RATE_LIMIT_PER_MIN: "60",
    });

    expect(config.autoMigrate).toBe(false);
    expect(config.auth).toEqual({
      mode: "oidc",
      issuer: "https://idp.example.com/realms/openstudy",
      clientId: "openstudy-web",
    });
    expect(config.smtp).toEqual({
      host: "mail.example.com",
      port: 465,
      tlsMode: "smtps",
      from: "noreply@example.com",
      username: "mailer",
    });
    expect(config.limits).toEqual({
      maxUploadBytes: 10_485_760,
      maxApiBodyBytes: 524_288,
      apiRateLimitPerMin: 60,
    });
    expect(config.secrets.getOidcClientSecret()).toBe("oidc-client-secret-token-xyz");
    expect(config.secrets.getSmtpPassword()).toBe("smtp-password-secret-xyz");

    const serialized = JSON.stringify(config);
    expect(serialized).not.toContain("oidc-client-secret-token-xyz");
    expect(serialized).not.toContain("smtp-password-secret-xyz");
  });

  test.each([
    ["missing origin", undefined],
    ["http origin", "http://study.example.com"],
    ["subpath origin", "https://study.example.com/openstudy"],
    ["query string origin", "https://study.example.com/?foo=bar"],
    ["fragment origin", "https://study.example.com/#section"],
    ["credentials in origin", "https://user:pass@study.example.com"],
    ["malformed URL", "not-a-url"],
  ])("fails closed on invalid canonical origin (%s)", (_label, invalidOrigin) => {
    const dir = createTempDir();
    const env = createValidLocalEnv(dir);
    if (invalidOrigin === undefined) {
      delete env.OPENSTUDY_ORIGIN;
    } else {
      env.OPENSTUDY_ORIGIN = invalidOrigin;
    }

    expect(() => loadInstanceConfig(env)).toThrow(InstanceConfigError);
  });

  test("fails closed when required secret files are missing, unreadable, directories, short, or non-independent without leaking secret material", () => {
    const dir = createTempDir();
    const secretsDir = join(dir, "secrets");

    // Missing file
    const missingEnv = createValidLocalEnv(dir);
    missingEnv.OPENSTUDY_BETTER_AUTH_SECRET_FILE = join(secretsDir, "does-not-exist");
    expect(() => loadInstanceConfig(missingEnv)).toThrow(InstanceConfigError);

    // Unreadable file (0o000)
    const unreadableEnv = createValidLocalEnv(dir);
    const unreadablePath = writeSecretFile(
      secretsDir,
      "unreadable_secret",
      "secret-that-cannot-be-read-and-must-not-leak-0001",
      0o000,
    );
    unreadableEnv.OPENSTUDY_BETTER_AUTH_SECRET_FILE = unreadablePath;
    try {
      expect(() => loadInstanceConfig(unreadableEnv)).toThrow(InstanceConfigError);
    } finally {
      chmodSync(unreadablePath, 0o600);
    }

    // Directory instead of regular file
    const dirAsFileEnv = createValidLocalEnv(dir);
    dirAsFileEnv.OPENSTUDY_APP_SIGNING_KEY_FILE = secretsDir;
    expect(() => loadInstanceConfig(dirAsFileEnv)).toThrow(InstanceConfigError);

    // Too short — verify the secret string itself is NEVER in the error message
    const shortSecret = "too-short-secret-leak-canary";
    const shortEnv = createValidLocalEnv(dir);
    shortEnv.OPENSTUDY_BETTER_AUTH_SECRET_FILE = writeSecretFile(
      secretsDir,
      "short_secret",
      shortSecret,
    );
    try {
      loadInstanceConfig(shortEnv);
      throw new Error("Expected loadInstanceConfig to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InstanceConfigError);
      expect((error as Error).message).not.toContain(shortSecret);
    }

    // Embedded newline — verify secret is NEVER leaked
    const multilineSecret = "line1-canary-secret-12345678901234567890\nline2-canary";
    const multilineEnv = createValidLocalEnv(dir);
    multilineEnv.OPENSTUDY_APP_SIGNING_KEY_FILE = writeSecretFile(
      secretsDir,
      "multiline_secret",
      multilineSecret,
    );
    try {
      loadInstanceConfig(multilineEnv);
      throw new Error("Expected loadInstanceConfig to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InstanceConfigError);
      expect((error as Error).message).not.toContain("line1-canary");
      expect((error as Error).message).not.toContain("line2-canary");
    }

    // Non-independent (identical) Better Auth secret and app signing key
    const duplicateValue = "identical-secret-value-canary-32-chars-minimum-999";
    const dupEnv = createValidLocalEnv(dir);
    dupEnv.OPENSTUDY_BETTER_AUTH_SECRET_FILE = writeSecretFile(secretsDir, "dup_a", duplicateValue);
    dupEnv.OPENSTUDY_APP_SIGNING_KEY_FILE = writeSecretFile(secretsDir, "dup_b", duplicateValue);
    try {
      loadInstanceConfig(dupEnv);
      throw new Error("Expected loadInstanceConfig to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InstanceConfigError);
      expect((error as Error).message).not.toContain(duplicateValue);
    }
  });

  test("rejects raw secret environment variables without echoing their values", () => {
    const dir = createTempDir();
    const rawSecretCanary = "raw-env-secret-canary-must-never-appear-in-logs";
    const env = {
      ...createValidLocalEnv(dir),
      OPENSTUDY_BETTER_AUTH_SECRET: rawSecretCanary,
    };

    try {
      loadInstanceConfig(env);
      throw new Error("Expected loadInstanceConfig to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(InstanceConfigError);
      expect((error as Error).message).toContain("OPENSTUDY_BETTER_AUTH_SECRET_FILE");
      expect((error as Error).message).not.toContain(rawSecretCanary);
    }
  });

  test("fails closed on invalid auth mode, OIDC/local mismatch, partial SMTP, and invalid limits or AUTO_MIGRATE", () => {
    const dir = createTempDir();

    // Missing OIDC fields in oidc mode
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_AUTH_MODE: "oidc",
      }),
    ).toThrow(InstanceConfigError);

    // Non-HTTPS OIDC issuer
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_AUTH_MODE: "oidc",
        OPENSTUDY_OIDC_ISSUER: "http://idp.example.com",
        OPENSTUDY_OIDC_CLIENT_ID: "client",
        OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
          join(dir, "secrets"),
          "oidc_s",
          "valid-oidc-secret",
        ),
      }),
    ).toThrow(InstanceConfigError);

    // Stray OIDC vars in local mode
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_OIDC_ISSUER: "https://idp.example.com",
      }),
    ).toThrow(InstanceConfigError);

    // Partial SMTP (username without password file)
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_SMTP_HOST: "mail.example.com",
        OPENSTUDY_SMTP_FROM: "noreply@example.com",
        OPENSTUDY_SMTP_USERNAME: "mailer",
      }),
    ).toThrow(InstanceConfigError);

    // Invalid AUTO_MIGRATE
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        AUTO_MIGRATE: "yes",
      }),
    ).toThrow(InstanceConfigError);

    // Invalid operator limits
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_MAX_UPLOAD_BYTES: "10mb",
      }),
    ).toThrow(InstanceConfigError);

    // Relative data dir
    expect(() =>
      loadInstanceConfig({
        ...createValidLocalEnv(dir),
        OPENSTUDY_DATA_DIR: "./relative-data",
      }),
    ).toThrow(InstanceConfigError);
  });
});
