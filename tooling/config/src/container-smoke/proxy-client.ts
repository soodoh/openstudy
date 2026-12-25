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
/** Where the daemon-side curl container mounts the staged root certificate read-only. */
export const REMOTE_CA_PATH = "/tmp/caddy-root.crt";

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

export interface ProxyCurlTarget {
  readonly isRemote: boolean;
  readonly proxyImage: string;
  readonly httpAddress: string;
  readonly httpsAddress: string;
  readonly caFile: string;
}

export interface ProxyCurlCommand {
  readonly cmd: string[];
  readonly stdin?: string;
}

const CURL_BASE_ARGS = ["--silent", "--show-error", "--include", "--max-time", "15"] as const;

function formatCurlConfigValue(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t")
    .replaceAll("\v", "\\v");
  return `"${escaped}"`;
}

/**
 * Builds the curl command for a proxy request: direct on the test host when `DOCKER_HOST` is
 * local, or inside a `--network host` Caddy helper container (which ships curl) with all
 * request-specific options passed via `--config -` on stdin when remote.
 */
export function buildProxyCurlCommand(
  path: string,
  request: ProxyRequest,
  target: ProxyCurlTarget,
): ProxyCurlCommand {
  const scheme = request.scheme ?? "https";
  const hostname = request.hostname ?? CANONICAL_HOST;
  const [ip, port] = (scheme === "https" ? target.httpsAddress : target.httpAddress).split(":");
  const method = request.method ?? "GET";
  const resolveEntry = `${hostname}:${port}:${ip}`;
  const headerEntries = Object.entries(request.headers ?? {});
  const url = `${scheme}://${hostname}:${port}${path}`;
  const requestOptions: Array<readonly [string, string]> = [
    ["cacert", target.isRemote ? REMOTE_CA_PATH : target.caFile],
    ["resolve", resolveEntry],
    ["request", method],
    ...headerEntries.map(([name, value]) => ["header", `${name}: ${value}`] as const),
    ...(request.body === undefined ? [] : ([["data-raw", request.body]] as const)),
  ];

  if (!target.isRemote) {
    return {
      cmd: [
        "curl",
        ...CURL_BASE_ARGS,
        ...requestOptions.flatMap(([name, value]) => [`--${name}`, value]),
        url,
      ],
    };
  }

  const configLines = [
    ...requestOptions.map(([name, value]) => `${name} = ${formatCurlConfigValue(value)}`),
    `url = ${formatCurlConfigValue(url)}`,
  ];
  return {
    cmd: [
      "docker",
      "run",
      "--rm",
      "--interactive",
      "--network",
      "host",
      "--volume",
      `${target.caFile}:${REMOTE_CA_PATH}:ro`,
      "--entrypoint",
      "curl",
      target.proxyImage,
      ...CURL_BASE_ARGS,
      "--config",
      "-",
    ],
    stdin: `${configLines.join("\n")}\n`,
  };
}

export class ProxyClient {
  readonly #target: ProxyCurlTarget;
  readonly #env: Record<string, string | undefined>;

  private constructor(target: ProxyCurlTarget, env: Record<string, string | undefined>) {
    this.#target = target;
    this.#env = env;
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
    let caFile: string;
    if (deployment.isRemote) {
      await deployment.stageFile("caddy-root.crt", {
        content: root.stdout,
        uid: 0,
        gid: 0,
        mode: "0444",
      });
      caFile = `${deployment.stagePath}/caddy-root.crt`;
    } else {
      caFile = await deployment.writeClientFile("caddy-root.crt", root.stdout);
    }
    return new ProxyClient(
      {
        isRemote: deployment.isRemote,
        proxyImage: deployment.proxyImage,
        httpAddress,
        httpsAddress,
        caFile,
      },
      deployment.dockerEnv,
    );
  }

  async request(path: string, request: ProxyRequest = {}): Promise<ProxyResponse> {
    const { cmd, stdin } = buildProxyCurlCommand(path, request, this.#target);
    const result = await runCommand(cmd, {
      stdin,
      ...(this.#target.isRemote ? { env: this.#env } : {}),
    });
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
