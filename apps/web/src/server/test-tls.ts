import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface GeneratedLocalhostTlsCert {
  readonly dir: string;
  readonly certPath: string;
  readonly keyPath: string;
  readonly cert: string;
  readonly key: string;
  cleanup(): void;
}

export function generateSelfSignedLocalhostCert(options?: {
  readonly dir?: string;
  readonly prefix?: string;
}): GeneratedLocalhostTlsCert {
  const ownsDir = !options?.dir;
  const dir = options?.dir ?? mkdtempSync(join(tmpdir(), options?.prefix ?? "openstudy-tls-"));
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
    if (ownsDir) {
      rmSync(dir, { recursive: true, force: true });
    }
    throw new Error(`Failed to generate test TLS cert: ${new TextDecoder().decode(result.stderr)}`);
  }

  return {
    dir,
    certPath,
    keyPath,
    cert: readFileSync(certPath, "utf8"),
    key: readFileSync(keyPath, "utf8"),
    cleanup() {
      if (ownsDir) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
