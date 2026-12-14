import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { VISUAL_PLAYWRIGHT_IMAGE, visualImageReference } from "./visual-image";

export type VisualSuiteName = "ui" | "e2e";

export const VISUAL_IN_CONTAINER_ENV = "OPENSTUDY_VISUAL_IN_CONTAINER";
export const VISUAL_SNAPSHOT_STAGE_DIR_ENV = "OPENSTUDY_VISUAL_SNAPSHOT_STAGE_DIR";
export const CONTAINER_WORKSPACE_DIR = "/workspace";
export const CONTAINER_SNAPSHOT_STAGE_DIR = "/tmp/openstudy-visual-updated-snapshots";

export const VISUAL_SUITES: Readonly<
  Record<VisualSuiteName, { readonly dir: string; readonly needsWebBuild: boolean }>
> = {
  ui: { dir: "packages/ui", needsWebBuild: false },
  e2e: { dir: "apps/e2e", needsWebBuild: true },
};

const ALL_SUITES: readonly VisualSuiteName[] = ["ui", "e2e"];

const VISUAL_SNAPSHOT_FILE_PATTERN =
  /^(packages\/ui|apps\/e2e)\/tests\/(?:.+\/)?[^/]+-snapshots\/.+\.png$/;

const PLAYWRIGHT_OPTIONS_WITH_VALUE = new Set([
  "-c",
  "--config",
  "-g",
  "--grep",
  "--grep-invert",
  "-j",
  "--workers",
  "--max-failures",
  "--output",
  "--project",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--shard",
  "--timeout",
  "--trace",
  "--update-source-method",
]);

export type VisualUpdateMode = "all" | "changed" | "missing";

function isActiveUpdateMode(value: string): value is VisualUpdateMode {
  return value === "all" || value === "changed" || value === "missing";
}

function assertSupportedUpdateMode(mode: string): VisualUpdateMode {
  if (mode === "default") {
    throw new Error(
      'Snapshot update mode "default" is not supported by the visual runner (Playwright exits non-zero when creating missing snapshots). Use "missing", "changed", "all", or "none".',
    );
  }
  if (isActiveUpdateMode(mode)) {
    return mode;
  }
  throw new Error(
    `Invalid snapshot update mode "${mode}". Expected "all", "changed", "missing", or "none".`,
  );
}

export interface AvailableVisualSpecs {
  readonly ui: readonly string[];
  readonly e2e: readonly string[];
}

export interface ParseVisualRunnerOptions {
  readonly availableSpecs?: AvailableVisualSpecs;
}

export interface ParsedVisualRunnerArgs {
  readonly help: boolean;
  readonly suites: readonly VisualSuiteName[];
  readonly update: boolean;
  readonly updateMode?: VisualUpdateMode;
  readonly playwrightArgs: readonly string[];
  readonly inContainer: boolean;
  readonly needsWebBuild: boolean;
}

export const CONTAINER_BOOTSTRAP_SCRIPT = [
  'BUN_VERSION=$(node -p \'const m = /^bun@(\\d+\\.\\d+\\.\\d+)$/.exec(require("./package.json").packageManager || ""); if (!m) { console.error("Missing pinned bun@x.y.z in package.json"); process.exit(1); } m[1];\')',
  `BUN_NPM_PREFIX="\${OPENSTUDY_VISUAL_BUN_NPM_PREFIX:-/opt/bun-npm}"`,
  `BOOTSTRAP_ATTEMPTS="\${OPENSTUDY_VISUAL_BOOTSTRAP_ATTEMPTS:-3}"`,
  `BOOTSTRAP_TIMEOUT_SEC="\${OPENSTUDY_VISUAL_BOOTSTRAP_TIMEOUT_SEC:-60}"`,
  `BOOTSTRAP_KILL_AFTER_SEC="\${OPENSTUDY_VISUAL_BOOTSTRAP_KILL_AFTER_SEC:-5}"`,
  `BOOTSTRAP_RETRY_DELAY_SEC="\${OPENSTUDY_VISUAL_BOOTSTRAP_RETRY_DELAY_SEC:-1}"`,
  "run_with_retry() {",
  '  local label="$1"',
  "  shift",
  "  local attempt=1",
  "  local exit_code=1",
  '  while [ "$attempt" -le "$BOOTSTRAP_ATTEMPTS" ]; do',
  '    if timeout --kill-after="$BOOTSTRAP_KILL_AFTER_SEC" "$BOOTSTRAP_TIMEOUT_SEC" "$@"; then',
  "      return 0",
  "    else",
  "      exit_code=$?",
  "    fi",
  '    if [ "$attempt" -lt "$BOOTSTRAP_ATTEMPTS" ]; then',
  '      printf "Visual runner bootstrap: %s failed (exit %s) on attempt %s/%s; retrying...\\n" "$label" "$exit_code" "$attempt" "$BOOTSTRAP_ATTEMPTS" >&2',
  '      if [ "$BOOTSTRAP_RETRY_DELAY_SEC" != "0" ]; then',
  '        sleep "$BOOTSTRAP_RETRY_DELAY_SEC"',
  "      fi",
  "    fi",
  "    attempt=$((attempt + 1))",
  "  done",
  '  printf "Visual runner bootstrap: %s failed after %s attempts (last exit %s).\\n" "$label" "$BOOTSTRAP_ATTEMPTS" "$exit_code" >&2',
  '  return "$exit_code"',
  "}",
  'run_with_retry "npm install bun@$BUN_VERSION" env NODE_OPTIONS="--dns-result-order=ipv4first" npm install --global --prefix "$BUN_NPM_PREFIX" --no-fund --no-audit --no-update-notifier --fetch-timeout=15000 --fetch-retries=3 --allow-scripts=bun "bun@$BUN_VERSION" >/dev/null',
  'export PATH="$BUN_NPM_PREFIX/bin:$PATH"',
  'run_with_retry "bun install" bun install --frozen-lockfile --ignore-scripts',
  'exec bun tooling/config/scripts/visual-test.ts "$@"',
].join("\n");

export const VISUAL_RUNNER_HELP = `Usage: bun run test:visual [ui|e2e|all] [--update|-u] [--] [playwright args...]

Runs visual regression tests inside the digest-pinned Linux/amd64 Playwright container
using docker create + docker cp (no host volume bind mounts).

Suites:
  ui      Run @openstudy/ui visual story specs (skips apps/web build)
  e2e     Run @openstudy/e2e visual specs (builds apps/web inside the container)
  all     Run both ui and e2e visual suites (default)

Options:
  --suite <ui|e2e|all>   Explicitly select suite(s)
  --update, -u           Update reference PNGs and copy only updated PNGs back
                         (forbidden when GITHUB_ACTIONS=true; allowed with CI=true)
  -h, --help             Show this help message

Examples:
  bun run test:visual
  bun run test:visual ui
  bun run test:visual --update smoke.visual.spec.ts
  bun run test:visual ui --update -g "primary Button"
`;

function parseSuiteOption(raw: string): readonly VisualSuiteName[] {
  if (raw === "ui") return ["ui"];
  if (raw === "e2e") return ["e2e"];
  if (raw === "all") return ALL_SUITES;
  throw new Error(`Invalid visual suite "${raw}". Expected "ui", "e2e", or "all".`);
}

function collectPositionalFilterIndices(args: readonly string[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--") {
      for (let j = i + 1; j < args.length; j += 1) {
        indices.push(j);
      }
      break;
    }
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && PLAYWRIGHT_OPTIONS_WITH_VALUE.has(arg)) {
        i += 1;
      }
      continue;
    }
    indices.push(i);
  }
  return indices;
}

function matchesSpecFilter(specPath: string, filter: string): boolean {
  const normalizedSpec = specPath.replaceAll("\\", "/");
  const normalizedFilter = filter
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/:\d+(?::\d+)?$/, "");
  if (normalizedSpec.includes(normalizedFilter)) {
    return true;
  }
  try {
    return new RegExp(normalizedFilter).test(normalizedSpec);
  } catch {
    return false;
  }
}

function stripWorkspacePrefix(arg: string, suite: VisualSuiteName): string {
  const normalized = arg.replaceAll("\\", "/").replace(/^\.\//, "");
  const prefix = `${VISUAL_SUITES[suite].dir}/`;
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : arg;
}

function ownerSuiteForPositionalArg(arg: string): VisualSuiteName | null {
  const normalized = arg.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalized.startsWith(`${VISUAL_SUITES.ui.dir}/`)) return "ui";
  if (normalized.startsWith(`${VISUAL_SUITES.e2e.dir}/`)) return "e2e";
  return null;
}

/**
 * Routes and strips workspace-prefixed positional filters for a specific suite.
 * Returns `null` when positional filters were given and all of them target other suites.
 */
export function resolvePlaywrightArgsForSuite(
  args: readonly string[],
  suite: VisualSuiteName,
): readonly string[] | null {
  const positionalIndices = collectPositionalFilterIndices(args);
  if (positionalIndices.length === 0) {
    return args;
  }
  const positionalSet = new Set(positionalIndices);
  let keptPositional = 0;
  const resolved: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (!positionalSet.has(i)) {
      resolved.push(arg);
      continue;
    }
    const owner = ownerSuiteForPositionalArg(arg);
    if (owner === null) {
      resolved.push(arg);
      keptPositional += 1;
    } else if (owner === suite) {
      resolved.push(stripWorkspacePrefix(arg, suite));
      keptPositional += 1;
    }
  }

  return keptPositional > 0 ? resolved : null;
}

export function parseVisualRunnerArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  options: ParseVisualRunnerOptions = {},
): ParsedVisualRunnerArgs {
  let explicitSuite: readonly VisualSuiteName[] | undefined;
  let update = false;
  let updateMode: VisualUpdateMode | undefined;
  let help = false;
  let passthrough = false;
  let expectOptionValue = false;
  const rawPlaywrightArgs: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (expectOptionValue) {
      rawPlaywrightArgs.push(arg);
      expectOptionValue = false;
      continue;
    }

    // Parse and strip Playwright/runner snapshot-update flags everywhere, including after `--`,
    // so GITHUB_ACTIONS=true cannot be bypassed and local/T3 runs always stage updated PNGs.
    if (arg === "--update") {
      update = true;
      updateMode = "all";
      continue;
    }
    if (arg === "-u" || arg === "--update-snapshots") {
      const next = argv[i + 1];
      if (next === "none") {
        update = false;
        updateMode = undefined;
        i += 1;
      } else if (next === "default") {
        assertSupportedUpdateMode(next);
      } else if (next !== undefined && isActiveUpdateMode(next)) {
        update = true;
        updateMode = next;
        i += 1;
      } else {
        update = true;
        updateMode = "all";
      }
      continue;
    }
    if (arg.startsWith("--update-snapshots=") || arg.startsWith("-u=")) {
      const mode = arg.slice(arg.indexOf("=") + 1);
      if (mode === "none") {
        update = false;
        updateMode = undefined;
      } else {
        update = true;
        updateMode = assertSupportedUpdateMode(mode);
      }
      continue;
    }

    if (!arg.includes("=") && PLAYWRIGHT_OPTIONS_WITH_VALUE.has(arg)) {
      rawPlaywrightArgs.push(arg);
      expectOptionValue = true;
      continue;
    }

    if (passthrough) {
      rawPlaywrightArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      passthrough = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg.startsWith("--suite=")) {
      explicitSuite = parseSuiteOption(arg.slice("--suite=".length));
      continue;
    }
    if (arg === "--suite") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error('Missing value for "--suite". Expected "ui", "e2e", or "all".');
      }
      explicitSuite = parseSuiteOption(value);
      i += 1;
      continue;
    }
    if (
      explicitSuite === undefined &&
      rawPlaywrightArgs.length === 0 &&
      (arg === "ui" || arg === "e2e" || arg === "all")
    ) {
      explicitSuite = parseSuiteOption(arg);
      continue;
    }
    rawPlaywrightArgs.push(arg);
  }

  if (update && env.GITHUB_ACTIONS === "true") {
    throw new Error(
      "Visual snapshot updates (--update) are refused when GITHUB_ACTIONS=true. " +
        "Run visual tests in compare-only mode in GitHub Actions, or update references locally / in T3.",
    );
  }

  let suites: readonly VisualSuiteName[] = explicitSuite ?? ALL_SUITES;
  const playwrightArgs = [...rawPlaywrightArgs];
  const positionalIndices = collectPositionalFilterIndices(playwrightArgs);

  if (explicitSuite === undefined && positionalIndices.length > 0) {
    const positionalArgs = positionalIndices.flatMap((idx) => {
      const value = playwrightArgs[idx];
      return value === undefined ? [] : [value.replaceAll("\\", "/").replace(/^\.\//, "")];
    });
    const allUiPrefixed = positionalArgs.every((arg) => arg.startsWith("packages/ui/"));
    const allE2ePrefixed = positionalArgs.every((arg) => arg.startsWith("apps/e2e/"));

    if (allUiPrefixed) {
      suites = ["ui"];
    } else if (allE2ePrefixed) {
      suites = ["e2e"];
    } else if (options.availableSpecs) {
      const uiMatches = options.availableSpecs.ui.some((spec) =>
        positionalArgs.some((filter) => matchesSpecFilter(spec, filter)),
      );
      const e2eMatches = options.availableSpecs.e2e.some((spec) =>
        positionalArgs.some((filter) => matchesSpecFilter(spec, filter)),
      );
      if (uiMatches && !e2eMatches) {
        suites = ["ui"];
      } else if (e2eMatches && !uiMatches) {
        suites = ["e2e"];
      }
    }
  }

  const [singleSuite] = suites;
  if (suites.length === 1 && singleSuite !== undefined) {
    for (const idx of positionalIndices) {
      const existing = playwrightArgs[idx];
      if (existing !== undefined) {
        playwrightArgs[idx] = stripWorkspacePrefix(existing, singleSuite);
      }
    }
  }

  return {
    help,
    suites,
    update,
    ...(updateMode !== undefined ? { updateMode } : {}),
    playwrightArgs,
    inContainer: env[VISUAL_IN_CONTAINER_ENV] === "1",
    needsWebBuild: suites.includes("e2e"),
  };
}

export async function discoverVisualSpecs(repoRoot: string): Promise<AvailableVisualSpecs> {
  const glob = new Bun.Glob("tests/**/*.visual.spec.ts");
  const scanSuite = async (suiteDir: string): Promise<string[]> => {
    const absDir = join(repoRoot, suiteDir);
    if (!existsSync(absDir)) {
      return [];
    }
    const specs: string[] = [];
    for await (const match of glob.scan({ cwd: absDir })) {
      specs.push(match.replaceAll("\\", "/"));
    }
    return specs.sort();
  };

  const [ui, e2e] = await Promise.all([
    scanSuite(VISUAL_SUITES.ui.dir),
    scanSuite(VISUAL_SUITES.e2e.dir),
  ]);
  return { ui, e2e };
}

export interface BuildDockerCreateOptions {
  readonly containerName: string;
  readonly forwardArgs: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function buildDockerCreateArgs(options: BuildDockerCreateOptions): string[] {
  const args: string[] = [
    "create",
    "--name",
    options.containerName,
    "--platform",
    VISUAL_PLAYWRIGHT_IMAGE.platform,
    "--shm-size=1g",
    "--init",
    "-w",
    CONTAINER_WORKSPACE_DIR,
    "-e",
    `${VISUAL_IN_CONTAINER_ENV}=1`,
    "-e",
    `${VISUAL_SNAPSHOT_STAGE_DIR_ENV}=${CONTAINER_SNAPSHOT_STAGE_DIR}`,
  ];

  for (const key of ["CI", "GITHUB_ACTIONS", "PLAYWRIGHT_WORKERS", "FORCE_COLOR"] as const) {
    const value = options.env[key];
    if (value !== undefined) {
      args.push("-e", `${key}=${value}`);
    }
  }

  args.push(
    visualImageReference(VISUAL_PLAYWRIGHT_IMAGE),
    "bash",
    "-euo",
    "pipefail",
    "-c",
    CONTAINER_BOOTSTRAP_SCRIPT,
    "--",
    ...options.forwardArgs,
  );

  return args;
}

function toPosixPath(filePath: string): string {
  return filePath.split(sep).join("/");
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await Bun.file(filePath).arrayBuffer();
  return createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
}

export async function snapshotManifest(repoRoot: string): Promise<Map<string, string>> {
  const manifest = new Map<string, string>();
  const glob = new Bun.Glob("tests/**/*-snapshots/**/*.png");

  for (const suite of ALL_SUITES) {
    const suiteDir = VISUAL_SUITES[suite].dir;
    const absSuiteDir = join(repoRoot, suiteDir);
    if (!existsSync(absSuiteDir)) {
      continue;
    }
    for await (const match of glob.scan({ cwd: absSuiteDir })) {
      const relPath = toPosixPath(join(suiteDir, match));
      const hash = await sha256File(join(repoRoot, relPath));
      manifest.set(relPath, hash);
    }
  }

  return manifest;
}

export async function stageUpdatedSnapshots(
  repoRoot: string,
  before: ReadonlyMap<string, string>,
  stageDir: string,
): Promise<string[]> {
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const after = await snapshotManifest(repoRoot);
  const updated: string[] = [];

  for (const [relPath, hash] of after) {
    if (before.get(relPath) !== hash) {
      const dest = join(stageDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(repoRoot, relPath), dest);
      updated.push(relPath);
    }
  }

  return updated.sort();
}

export async function applyStagedSnapshots(stageDir: string, repoRoot: string): Promise<string[]> {
  if (!existsSync(stageDir)) {
    return [];
  }
  const applied: string[] = [];
  const glob = new Bun.Glob("**/*");
  const resolvedRoot = resolve(repoRoot);

  for await (const match of glob.scan({ cwd: stageDir, onlyFiles: true })) {
    const relPath = toPosixPath(match);
    if (!VISUAL_SNAPSHOT_FILE_PATTERN.test(relPath)) {
      throw new Error(`Unexpected staged snapshot path: "${relPath}"`);
    }
    const dest = resolve(resolvedRoot, relPath);
    const relCheck = toPosixPath(relative(resolvedRoot, dest));
    if (relCheck.startsWith("..") || relCheck !== relPath) {
      throw new Error(`Unexpected staged snapshot path: "${relPath}"`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(stageDir, match), dest);
    applied.push(relPath);
  }

  return applied.sort();
}

export interface InContainerExecutionOptions {
  readonly repoRoot: string;
  readonly snapshotStageDir?: string;
  readonly runCommand?: (cmd: string[], cwd: string) => Promise<number>;
}

async function defaultRunCommand(cmd: string[], cwd: string): Promise<number> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

function hasGrepFilter(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg === "-g" ||
      arg === "--grep" ||
      arg === "--grep-invert" ||
      arg.startsWith("--grep=") ||
      arg.startsWith("--grep-invert="),
  );
}

export function interpretPlaywrightListResult(
  suite: VisualSuiteName,
  exitCode: number,
  stdout: string,
  stderr: string,
): boolean {
  if (exitCode === 0) {
    return !/Total:\s+0\s+tests?\b/.test(stdout);
  }
  const combined = `${stdout}\n${stderr}`;
  if (/No tests found/i.test(combined) || /Total:\s+0\s+tests?\b/.test(combined)) {
    return false;
  }
  const detail = (stderr || stdout).trim() || `exit code ${exitCode}`;
  throw new Error(`Visual runner: failed to list ${suite} tests (exit ${exitCode}): ${detail}`);
}

async function suiteHasMatchingTests(
  repoRoot: string,
  suite: VisualSuiteName,
  playwrightArgs: readonly string[],
): Promise<boolean> {
  const proc = Bun.spawn(
    ["bun", "run", "--cwd", VISUAL_SUITES[suite].dir, "test:visual", "--list", ...playwrightArgs],
    {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return interpretPlaywrightListResult(suite, exitCode, stdout, stderr);
}

export async function executeVisualSuitesInContainer(
  parsed: ParsedVisualRunnerArgs,
  options: InContainerExecutionOptions,
): Promise<number> {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const suitePlans = new Map<VisualSuiteName, readonly string[]>();
  for (const suite of parsed.suites) {
    const resolvedArgs = resolvePlaywrightArgsForSuite(parsed.playwrightArgs, suite);
    if (resolvedArgs !== null) {
      suitePlans.set(suite, resolvedArgs);
    }
  }
  let suitesToRun = [...suitePlans.keys()];
  if (suitesToRun.length === 0) {
    console.error("Visual runner: no visual tests matched the provided filter.");
    return 1;
  }

  // When running across multiple suites with a --grep filter, narrow to suites with matches so
  // non-matching suites do not fail with "No tests found" and UI-only greps skip apps/web build.
  if (!options.runCommand && suitesToRun.length > 1 && hasGrepFilter(parsed.playwrightArgs)) {
    const matched: VisualSuiteName[] = [];
    for (const suite of suitesToRun) {
      const suiteArgs = suitePlans.get(suite) ?? parsed.playwrightArgs;
      if (await suiteHasMatchingTests(options.repoRoot, suite, suiteArgs)) {
        matched.push(suite);
      }
    }
    if (matched.length === 0) {
      console.error("Visual runner: no visual tests matched the provided filter.");
      return 1;
    }
    suitesToRun = matched;
  }

  let beforeManifest: Map<string, string> | undefined;
  if (parsed.update && options.snapshotStageDir) {
    beforeManifest = await snapshotManifest(options.repoRoot);
    rmSync(options.snapshotStageDir, { recursive: true, force: true });
    mkdirSync(options.snapshotStageDir, { recursive: true });
  }

  if (suitesToRun.includes("e2e")) {
    const buildExit = await runCommand(
      ["bun", "run", "--cwd", "apps/web", "build"],
      options.repoRoot,
    );
    if (buildExit !== 0) {
      return buildExit;
    }
  }

  let exitCode = 0;
  const updateFlag = `--update-snapshots=${parsed.update ? (parsed.updateMode ?? "all") : "none"}`;
  for (const suite of suitesToRun) {
    const suiteDir = VISUAL_SUITES[suite].dir;
    const suiteArgs = suitePlans.get(suite) ?? parsed.playwrightArgs;
    const cmd = ["bun", "run", "--cwd", suiteDir, "test:visual", updateFlag, ...suiteArgs];
    const suiteExit = await runCommand(cmd, options.repoRoot);
    if (suiteExit !== 0 && exitCode === 0) {
      exitCode = suiteExit;
    }
  }

  if (parsed.update && options.snapshotStageDir && beforeManifest && exitCode === 0) {
    const updated = await stageUpdatedSnapshots(
      options.repoRoot,
      beforeManifest,
      options.snapshotStageDir,
    );
    if (updated.length === 0) {
      console.log("Visual runner: 0 reference PNGs changed.");
    } else {
      console.log(`Visual runner: staged ${updated.length} updated reference PNG(s).`);
    }
  }

  return exitCode;
}

const TAR_EXCLUDES = [
  ".git",
  "node_modules",
  ".turbo",
  ".vite",
  ".output",
  "dist",
  "test-results",
  "playwright-report",
  "blob-report",
  "coverage",
  ".DS_Store",
  "*.tsbuildinfo",
  ".env",
  "deploy/secrets",
] as const;

const PRUNED_ENV_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  ".turbo",
  ".vite",
  ".output",
  "dist",
  "test-results",
  "playwright-report",
  "blob-report",
  "coverage",
]);

function collectExcludedEnvFiles(repoRoot: string): string[] {
  const excluded: string[] = [];
  const walk = (absDir: string, relDir: string) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (PRUNED_ENV_SCAN_DIRS.has(entry.name) || relPath === "deploy/secrets") {
          continue;
        }
        walk(join(absDir, entry.name), relPath);
        continue;
      }
      if (entry.name.startsWith(".env.") && entry.name !== ".env.example") {
        excluded.push(`./${relPath}`);
      }
    }
  };
  walk(repoRoot, "");
  return excluded.sort();
}

export async function buildTarArchiveArgs(repoRoot: string): Promise<string[]> {
  const excludes: string[] = [...TAR_EXCLUDES, ...collectExcludedEnvFiles(repoRoot)];
  return ["-cf", "-", ...excludes.map((pattern) => `--exclude=${pattern}`), "-C", repoRoot, "."];
}

async function copyWorkspaceIntoContainer(
  repoRoot: string,
  containerId: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const tarArgs = await buildTarArchiveArgs(repoRoot);
  const tarProc = Bun.spawn(["tar", ...tarArgs], {
    cwd: repoRoot,
    env: { ...env, COPYFILE_DISABLE: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const cpProc = Bun.spawn(["docker", "cp", "-", `${containerId}:${CONTAINER_WORKSPACE_DIR}`], {
    cwd: repoRoot,
    stdin: tarProc.stdout,
    stdout: "ignore",
    stderr: "pipe",
  });

  const [tarExit, cpExit, tarStderr, cpStderr] = await Promise.all([
    tarProc.exited,
    cpProc.exited,
    new Response(tarProc.stderr).text(),
    new Response(cpProc.stderr).text(),
  ]);

  if (tarExit !== 0) {
    throw new Error(
      `Failed to archive working tree with tar (exit ${tarExit}): ${tarStderr.trim()}`,
    );
  }
  if (cpExit !== 0) {
    throw new Error(
      `Failed to copy working tree into container (exit ${cpExit}): ${cpStderr.trim()}`,
    );
  }
}

async function listArtifactFiles(rootDir: string, repoRoot: string): Promise<string[]> {
  if (!existsSync(rootDir)) {
    return [];
  }
  const files: string[] = [];
  const glob = new Bun.Glob("**/*");
  for await (const match of glob.scan({ cwd: rootDir, onlyFiles: true })) {
    files.push(toPosixPath(relative(repoRoot, join(rootDir, match))));
  }
  return files.sort();
}

async function extractFailureArtifacts(
  containerId: string,
  suites: readonly VisualSuiteName[],
  repoRoot: string,
): Promise<string[]> {
  const extracted: string[] = [];
  for (const suite of suites) {
    const suiteDir = VISUAL_SUITES[suite].dir;
    const localResultsDir = join(repoRoot, suiteDir, "test-results");
    rmSync(localResultsDir, { recursive: true, force: true });

    const cpProc = Bun.spawn(
      [
        "docker",
        "cp",
        `${containerId}:${CONTAINER_WORKSPACE_DIR}/${suiteDir}/test-results`,
        localResultsDir,
      ],
      {
        cwd: repoRoot,
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    const cpExit = await cpProc.exited;
    if (cpExit === 0) {
      extracted.push(...(await listArtifactFiles(localResultsDir, repoRoot)));
    }
  }
  return extracted;
}

async function extractUpdatedSnapshots(containerId: string, repoRoot: string): Promise<string[]> {
  const tempDir = mkdtempSync(join(tmpdir(), "openstudy-visual-extract-"));
  try {
    const cpProc = Bun.spawn(
      ["docker", "cp", `${containerId}:${CONTAINER_SNAPSHOT_STAGE_DIR}/.`, tempDir],
      {
        cwd: repoRoot,
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const cpExit = await cpProc.exited;
    if (cpExit !== 0) {
      const stderr = await new Response(cpProc.stderr).text();
      throw new Error(`Failed to copy updated snapshots from container: ${stderr.trim()}`);
    }
    return await applyStagedSnapshots(tempDir, repoRoot);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function buildContainerForwardArgs(parsed: ParsedVisualRunnerArgs): string[] {
  const [singleSuite] = parsed.suites;
  const suiteArg = parsed.suites.length === 1 && singleSuite !== undefined ? singleSuite : "all";
  return [
    suiteArg,
    ...(parsed.update ? [`--update-snapshots=${parsed.updateMode ?? "all"}`] : []),
    ...(parsed.playwrightArgs.length > 0 ? ["--", ...parsed.playwrightArgs] : []),
  ];
}

export async function runVisualTestsInDocker(
  parsed: ParsedVisualRunnerArgs,
  options: {
    readonly repoRoot: string;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
): Promise<number> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const containerName = `openstudy-visual-${suffix}`;
  const createArgs = buildDockerCreateArgs({
    containerName,
    forwardArgs: buildContainerForwardArgs(parsed),
    env: options.env,
  });

  const createProc = Bun.spawn(["docker", ...createArgs], {
    cwd: options.repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [createExit, createStdout, createStderr] = await Promise.all([
    createProc.exited,
    new Response(createProc.stdout).text(),
    new Response(createProc.stderr).text(),
  ]);
  if (createExit !== 0) {
    throw new Error(`docker create failed (exit ${createExit}): ${createStderr.trim()}`);
  }
  const containerId = createStdout.trim();

  let cleanedUp = false;
  const cleanupSync = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    Bun.spawnSync(["docker", "rm", "-f", containerId], {
      stdout: "ignore",
      stderr: "ignore",
    });
  };

  const onSignal = (signal: NodeJS.Signals) => {
    cleanupSync();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    console.log(
      `Visual runner: copying working tree into ${visualImageReference(VISUAL_PLAYWRIGHT_IMAGE)}...`,
    );
    await copyWorkspaceIntoContainer(options.repoRoot, containerId, options.env);

    const startProc = Bun.spawn(["docker", "start", "-a", containerId], {
      cwd: options.repoRoot,
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await startProc.exited;

    if (parsed.update && exitCode === 0) {
      const applied = await extractUpdatedSnapshots(containerId, options.repoRoot);
      if (applied.length === 0) {
        console.log("Visual runner: all matching reference PNGs are already up to date.");
      } else {
        console.log("Visual runner: updated reference PNG(s):");
        for (const file of applied) {
          console.log(`  - ${file}`);
        }
      }
    } else if (exitCode !== 0) {
      const artifacts = await extractFailureArtifacts(containerId, parsed.suites, options.repoRoot);
      if (artifacts.length > 0) {
        console.error("Visual runner: extracted failure artifacts:");
        for (const file of artifacts) {
          console.error(`  - ${file}`);
        }
      }
    }

    return exitCode;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanupSync();
  }
}
