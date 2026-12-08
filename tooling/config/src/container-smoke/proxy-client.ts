// Drives the reference Caddy proxy of a `Deployment.create({ proxy: true })` from the test host.
// curl does the requests because they need what `fetch` cannot set: a TLS server name (SNI) that
// differs from the address dialled, and a `Host` header that differs from both.

import {
  type CommandResult,
  type Deployment,
  PROXY_SERVICE,
  runCommand,
  SMOKE_ORIGIN,
} from "./deployment";

/** Where Caddy's local certificate authority (`local_certs`) keeps its root certificate. */
const LOCAL_CA_ROOT = "/data/caddy/pki/authorities/local/root.crt";

export const CANONICAL_HOST = new URL(SMOKE_ORIGIN).hostname;

export interface ProxyRequest {
  readonly scheme?: "http" | "https";
  readonly method?: string;
  /** Host name in the URL: what curl resolves, sends as TLS SNI, and puts in `Host` by default. */
  readonly hostname?: string;
  /** Request headers; a `Host` entry replaces the URL's host name in the header only. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface ProxyResponse {
  /** curl's exit code: 0, or e.g. 35 (TLS handshake failed) or 52 (closed without a response). */
  readonly exitCode: number;
  readonly status: number | null;
  readonly headers: Headers;
  readonly body: string;
  readonly stderr: string;
}

export class ProxyClient {
  readonly #httpAddress: string;
  readonly #httpsAddress: string;
  readonly #caFile: string;

  private constructor(httpAddress: string, httpsAddress: string, caFile: string) {
    this.#httpAddress = httpAddress;
    this.#httpsAddress = httpsAddress;
    this.#caFile = caFile;
  }

  /** Resolves the proxy's published ports and trusts its local root certificate. */
  static async connect(deployment: Deployment, timeoutMs = 30_000): Promise<ProxyClient> {
    const httpAddress = await deployment.publishedAddress(PROXY_SERVICE, 80);
    const httpsAddress = await deployment.publishedAddress(PROXY_SERVICE, 443);
    const deadline = Date.now() + timeoutMs;
    let root: CommandResult;
    for (;;) {
      root = await deployment.compose(["exec", "--no-TTY", PROXY_SERVICE, "cat", LOCAL_CA_ROOT]);
      if (root.exitCode === 0 || Date.now() > deadline) break;
      await Bun.sleep(500);
    }
    if (root.exitCode !== 0) {
      throw new Error(`Caddy never wrote its local root certificate:\n${root.stderr}`);
    }
    const caFile = await deployment.writeClientFile("caddy-root.crt", root.stdout);
    return new ProxyClient(httpAddress, httpsAddress, caFile);
  }

  async request(path: string, request: ProxyRequest = {}): Promise<ProxyResponse> {
    const scheme = request.scheme ?? "https";
    const hostname = request.hostname ?? CANONICAL_HOST;
    const [ip, port] = (scheme === "https" ? this.#httpsAddress : this.#httpAddress).split(":");
    const args = [
      "curl",
      "--silent",
      "--show-error",
      "--include",
      "--max-time",
      "15",
      "--cacert",
      this.#caFile,
      "--resolve",
      `${hostname}:${port}:${ip}`,
      "--request",
      request.method ?? "GET",
      ...Object.entries(request.headers ?? {}).flatMap(([name, value]) => [
        "--header",
        `${name}: ${value}`,
      ]),
      ...(request.body === undefined ? [] : ["--data-raw", request.body]),
      `${scheme}://${hostname}:${port}${path}`,
    ];
    const result = await runCommand(args);
    const separator = result.stdout.indexOf("\r\n\r\n");
    const head = separator === -1 ? result.stdout : result.stdout.slice(0, separator);
    const [statusLine = "", ...headerLines] = head.split("\r\n");
    const headers = new Headers();
    for (const line of headerLines) {
      const colon = line.indexOf(":");
      if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
    const status = /^HTTP\/[\d.]+ (\d{3})/.exec(statusLine)?.[1];
    return {
      exitCode: result.exitCode,
      status: status === undefined ? null : Number(status),
      headers,
      body: separator === -1 ? "" : result.stdout.slice(separator + 4),
      stderr: result.stderr,
    };
  }

  /** Polls `path` through the proxy over HTTPS until it answers 200. */
  async waitFor(path: string, deployment: Deployment, timeoutMs = 60_000): Promise<ProxyResponse> {
    const deadline = Date.now() + timeoutMs;
    let last: ProxyResponse | undefined;
    while (Date.now() < deadline) {
      last = await this.request(path);
      if (last.status === 200) return last;
      await Bun.sleep(500);
    }
    throw new Error(
      `${path} did not answer 200 through the proxy within ${timeoutMs}ms (last: ${last?.status ?? last?.stderr}).\n${await deployment.logs()}\n${await deployment.logs(PROXY_SERVICE)}`,
    );
  }
}
