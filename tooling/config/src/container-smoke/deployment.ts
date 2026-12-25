// Harness for the container contract smoke test (#132) and the suites that reuse it.
//
// Each Deployment is one Compose project built from the reference `deploy/compose.yaml`
// plus an optional override. Secret files and bind-mounted directories are staged on the
// Docker daemon's host through a short-lived root helper container, so ownership and modes
// are exact on any daemon (a Linux runner, or a VM such as Colima that shares no host paths)
// and secret values never appear in a command line.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "../../../..");
export const REFERENCE_COMPOSE_FILE = join(REPO_ROOT, "deploy/compose.yaml");
export const REFERENCE_PROXY_COMPOSE_FILE = join(REPO_ROOT, "deploy/compose.caddy.yaml");
export const REFERENCE_CADDYFILE = join(REPO_ROOT, "deploy/Caddyfile");
export const SERVICE = "openstudy";
export const PROXY_SERVICE = "caddy";
export const CONTAINER_PORT = 3000;
export const RUNTIME_UID = 1000;
export const RUNTIME_GID = 1000;

/** Compose secret names the reference file mounts at `/run/secrets/<name>`. */
export const SECRET_NAMES = ["better_auth_secret", "app_signing_key"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export const SMOKE_ORIGIN = "https://openstudy.smoke.invalid";
const STAGE_ROOT = process.env.OPENSTUDY_SMOKE_STAGE_ROOT ?? "/tmp/openstudy-smoke";

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface StagedFile {
  readonly content: string;
  readonly uid: number;
  readonly gid: number;
  /** Octal mode, e.g. "0400". */
  readonly mode: string;
}

export interface StagedDirectory {
  readonly uid: number;
  readonly gid: number;
  readonly mode: string;
}

export interface DeploymentOptions {
  readonly image: string;
  /** Replaces the default generated secret files (1000:1000, 0400, 48 random bytes). */
  readonly secrets?: Partial<Record<SecretName, StagedFile>>;
  /** Directories to stage under the project's stage path, e.g. a bind-mounted data dir. */
  readonly directories?: Readonly<Record<string, StagedDirectory>>;
  /** Compose override YAML applied after the reference file, given the project's stage path. */
  readonly override?: (stagePath: string) => string;
  /** Extra Compose interpolation variables (the reference file's `${...}` inputs). */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Adds the reference Caddy proxy (`deploy/compose.caddy.yaml` with `deploy/Caddyfile`), using a
   * local certificate authority and loopback-only random host ports.
   */
  readonly proxy?: boolean;
}

export function generateSecret(): string {
  return randomBytes(48).toString("base64url");
}

export async function runCommand(
  cmd: readonly string[],
  options: {
    readonly env?: Record<string, string | undefined>;
    readonly stdin?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<CommandResult> {
  const proc = Bun.spawn([...cmd], {
    env: options.env ?? process.env,
    stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeoutMs,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function mustRun(cmd: readonly string[], options?: Parameters<typeof runCommand>[1]) {
  const result = await runCommand(cmd, options);
  if (result.exitCode !== 0) {
    throw new Error(`\`${cmd.join(" ")}\` exited ${result.exitCode}:\n${result.stderr}`);
  }
  return result;
}

let smokeImage: Promise<string> | undefined;

/**
 * Returns the image under test: `OPENSTUDY_SMOKE_IMAGE` when set (CI builds it with a layer
 * cache), otherwise a fresh `docker build` of this checkout tagged per worktree. Built once per
 * test process, however many suites ask for it.
 */
export function ensureSmokeImage(): Promise<string> {
  smokeImage ??= resolveSmokeImage();
  return smokeImage;
}

async function resolveSmokeImage(): Promise<string> {
  const provided = process.env.OPENSTUDY_SMOKE_IMAGE;
  if (provided) {
    await mustRun(["docker", "image", "inspect", "--format", "{{.Id}}", provided]);
    return provided;
  }
  const worktreeId = createHash("sha256").update(REPO_ROOT).digest("hex").slice(0, 12);
  const tag = `openstudy-smoke:local-${worktreeId}`;
  const proc = Bun.spawn(["docker", "build", "--tag", tag, REPO_ROOT], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await proc.exited) !== 0) {
    throw new Error(`docker build of ${REPO_ROOT} failed`);
  }
  return tag;
}

/** How many migrations the start that wrote these service logs applied. */
export function migrationsApplied(logs: string): number {
  const count = /Instance ready \(.*migrations_applied=(\d+)\)/.exec(logs)?.[1];
  if (count === undefined) {
    throw new Error(`The logs show no ready Instance:\n${logs}`);
  }
  return Number(count);
}

export class Deployment {
  readonly project: string;
  /** The project's stage path on the Docker daemon host. */
  readonly stagePath: string;
  readonly secretValues: Readonly<Record<SecretName, string>>;
  readonly #image: string;
  readonly #composeFiles: string[];
  readonly #env: Record<string, string | undefined>;
  readonly #clientDir: string;

  private constructor(fields: {
    project: string;
    image: string;
    composeFiles: string[];
    env: Record<string, string | undefined>;
    clientDir: string;
    secretValues: Record<SecretName, string>;
  }) {
    this.project = fields.project;
    this.stagePath = `${STAGE_ROOT}/${fields.project}`;
    this.#image = fields.image;
    this.#composeFiles = fields.composeFiles;
    this.#env = fields.env;
    this.#clientDir = fields.clientDir;
    this.secretValues = fields.secretValues;
  }

  static async create(options: DeploymentOptions): Promise<Deployment> {
    const project = `openstudy-smoke-${randomUUID().slice(0, 8)}`;
    const stagePath = `${STAGE_ROOT}/${project}`;
    const clientDir = await mkdtemp(join(tmpdir(), `${project}-`));
    const composeFiles = [REFERENCE_COMPOSE_FILE];
    if (options.proxy) {
      const proxyOverridePath = join(clientDir, "compose.proxy-smoke.yaml");
      // Random loopback host ports instead of the reference 80/443, so lanes never collide.
      await writeFile(
        proxyOverridePath,
        [
          "services:",
          `  ${PROXY_SERVICE}:`,
          "    ports: !override",
          '      - "127.0.0.1::80"',
          '      - "127.0.0.1::443"',
        ].join("\n"),
      );
      composeFiles.push(REFERENCE_PROXY_COMPOSE_FILE, proxyOverridePath);
    }
    if (options.override) {
      const overridePath = join(clientDir, "compose.override.yaml");
      await writeFile(overridePath, options.override(stagePath));
      composeFiles.push(overridePath);
    }

    const secretFiles = Object.fromEntries(
      SECRET_NAMES.map((name) => [
        name,
        options.secrets?.[name] ?? {
          content: generateSecret(),
          uid: RUNTIME_UID,
          gid: RUNTIME_GID,
          mode: "0400",
        },
      ]),
    ) as Record<SecretName, StagedFile>;

    const deployment = new Deployment({
      project,
      image: options.image,
      composeFiles,
      clientDir,
      env: {
        ...process.env,
        OPENSTUDY_IMAGE: options.image,
        OPENSTUDY_ORIGIN: SMOKE_ORIGIN,
        OPENSTUDY_HTTP_PORT: "0",
        OPENSTUDY_SECRETS_DIR: `${stagePath}/secrets`,
        ...(options.proxy
          ? {
              OPENSTUDY_CADDYFILE: `${stagePath}/Caddyfile`,
              OPENSTUDY_CADDY_GLOBAL_OPTIONS: "local_certs",
            }
          : {}),
        ...options.env,
      },
      secretValues: Object.fromEntries(
        SECRET_NAMES.map((name) => [name, secretFiles[name].content]),
      ) as Record<SecretName, string>,
    });

    await deployment.#stage("", { uid: 0, gid: 0, mode: "0755" });
    await deployment.#stage("secrets", { uid: 0, gid: 0, mode: "0755" });
    for (const name of SECRET_NAMES) {
      await deployment.stageFile(`secrets/${name}`, secretFiles[name]);
    }
    for (const [path, dir] of Object.entries(options.directories ?? {})) {
      await deployment.#stage(path, dir);
    }
    if (options.proxy) {
      await deployment.stageFile("Caddyfile", {
        content: await readFile(REFERENCE_CADDYFILE, "utf8"),
        uid: 0,
        gid: 0,
        mode: "0444",
      });
    }
    return deployment;
  }

  /** Runs a shell script as root in a helper container with the stage root at `/stage`. */
  async #helper(script: string, stdin?: string): Promise<CommandResult> {
    return mustRun(
      [
        "docker",
        "run",
        "--rm",
        ...(stdin === undefined ? [] : ["--interactive"]),
        "--user",
        "0:0",
        "--network",
        "none",
        "--entrypoint",
        "sh",
        "--volume",
        `${STAGE_ROOT}:/stage`,
        this.#image,
        "-euc",
        script,
      ],
      { stdin },
    );
  }

  #stagedPath(relative: string): string {
    if (relative.split("/").some((part) => part === "..")) {
      throw new Error(`Stage path must stay inside the project: ${relative}`);
    }
    return relative ? `/stage/${this.project}/${relative}` : `/stage/${this.project}`;
  }

  async #stage(relative: string, dir: StagedDirectory): Promise<void> {
    const path = this.#stagedPath(relative);
    await this.#helper(
      `mkdir -p '${path}' && chown ${dir.uid}:${dir.gid} '${path}' && chmod ${dir.mode} '${path}'`,
    );
  }

  /** Writes a file on the daemon host; the content travels over stdin only. */
  async stageFile(relative: string, file: StagedFile): Promise<void> {
    const path = this.#stagedPath(relative);
    await this.#helper(
      `cat > '${path}' && chown ${file.uid}:${file.gid} '${path}' && chmod ${file.mode} '${path}'`,
      file.content,
    );
  }

  /** `uid:gid:octal-mode` of a staged path, then the names of its entries if it is a directory. */
  async inspectStaged(relative: string): Promise<{ owner: string; entries: string[] }> {
    const path = this.#stagedPath(relative);
    const { stdout } = await this.#helper(
      `stat -c '%u:%g:%a' '${path}'; if [ -d '${path}' ]; then ls -A '${path}'; fi`,
    );
    const [owner = "", ...entries] = stdout.trim().split("\n").filter(Boolean);
    return { owner, entries };
  }

  /**
   * Runs `docker compose` for this project. `image` swaps the service's image for this call only
   * (the project, its volume, and its secrets stay), which is how an upgrade test moves one data
   * volume between releases.
   */
  compose(
    args: readonly string[],
    options?: { timeoutMs?: number; image?: string; stdin?: string },
  ): Promise<CommandResult> {
    const files = this.#composeFiles.flatMap((file) => ["--file", file]);
    return runCommand(["docker", "compose", "--project-name", this.project, ...files, ...args], {
      env: options?.image ? { ...this.#env, OPENSTUDY_IMAGE: options.image } : this.#env,
      timeoutMs: options?.timeoutMs,
      stdin: options?.stdin,
    });
  }

  /** Starts (or recreates, when `image` differs or `forceRecreate` is set) the project's services. */
  async up(options?: { image?: string; forceRecreate?: boolean }): Promise<void> {
    const args = ["up", "--detach", "--quiet-pull"];
    if (options?.forceRecreate) args.push("--force-recreate");
    const result = await this.compose(args, options);
    if (result.exitCode !== 0) {
      throw new Error(`compose up failed:\n${result.stderr}`);
    }
  }

  /** Stops the service with SIGTERM and returns the container's exit code; the volume stays. */
  async stop(): Promise<number> {
    const stopped = await this.compose(["stop", "--timeout", "30", SERVICE]);
    if (stopped.exitCode !== 0) {
      throw new Error(`compose stop failed:\n${stopped.stderr}`);
    }
    const ids = await this.compose(["ps", "--all", "--quiet", SERVICE]);
    const id = ids.stdout.trim().split("\n")[0];
    if (ids.exitCode !== 0 || !id) {
      throw new Error(`Could not find the stopped container:\n${ids.stderr}`);
    }
    const state = await mustRun(["docker", "inspect", "--format", "{{.State.ExitCode}}", id]);
    return Number(state.stdout.trim());
  }

  /**
   * Runs the service once in the foreground (no restart policy) and returns its exit code and
   * output: the way to observe a startup that must fail closed.
   */
  run(extraArgs: readonly string[] = [], options?: { image?: string }): Promise<CommandResult> {
    return this.compose(["run", "--rm", "--no-TTY", ...extraArgs, SERVICE], {
      timeoutMs: 90_000,
      image: options?.image,
    });
  }

  /** `host:port` on the Docker host where a service's container port is published. */
  async publishedAddress(service: string, containerPort: number): Promise<string> {
    const result = await this.compose(["port", service, String(containerPort)]);
    const hostPort = result.stdout.trim().split("\n")[0];
    if (result.exitCode !== 0 || !hostPort) {
      throw new Error(`Could not resolve the published port:\n${result.stderr}`);
    }
    return hostPort;
  }

  async baseUrl(): Promise<string> {
    return `http://${await this.publishedAddress(SERVICE, CONTAINER_PORT)}`;
  }

  /** Writes a file next to the client-side Compose files (removed by `down()`). */
  async writeClientFile(name: string, content: string): Promise<string> {
    const path = join(this.#clientDir, name);
    await writeFile(path, content);
    return path;
  }

  /** Polls a probe path until it answers 200, failing with the service logs after the deadline. */
  async waitForProbe(path: string, timeoutMs = 60_000): Promise<Response> {
    const url = `${await this.baseUrl()}${path}`;
    const deadline = Date.now() + timeoutMs;
    let last = "no response";
    while (Date.now() < deadline) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        if (response.ok) {
          return response;
        }
        last = `HTTP ${response.status}`;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      await Bun.sleep(500);
    }
    throw new Error(
      `${path} did not answer 200 within ${timeoutMs}ms (last: ${last}).\n${await this.logs()}`,
    );
  }

  /** Runs a command in a running service container; `stdin` is piped to it (never argv). */
  async exec(
    command: readonly string[],
    service: string = SERVICE,
    options?: { stdin?: string },
  ): Promise<string> {
    const result = await this.compose(["exec", "--no-TTY", service, ...command], options);
    if (result.exitCode !== 0) {
      throw new Error(`exec ${command.join(" ")} failed:\n${result.stderr}`);
    }
    return result.stdout;
  }

  async logs(service: string = SERVICE): Promise<string> {
    const result = await this.compose(["logs", "--no-color", "--no-log-prefix", service]);
    return `${result.stdout}${result.stderr}`;
  }

  /** Removes containers, the named volume, the staged files, and the client override. */
  async down(): Promise<void> {
    await this.compose(["down", "--volumes", "--remove-orphans", "--timeout", "5"]);
    await this.#helper(`rm -rf '${this.#stagedPath("")}'`);
    await rm(this.#clientDir, { recursive: true, force: true });
  }
}
