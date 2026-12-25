import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_IMAGE_NAME = "ghcr.io/soodoh/openstudy";

export interface ReleaseMetadata {
  readonly published: boolean;
  readonly sha: string;
  readonly shortSha: string;
  readonly version: string;
  readonly created: string;
  readonly tags: readonly string[];
}

export type ReleaseOutcome =
  | "fresh-release"
  | "recovered-release"
  | "recovered-image"
  | "edge-only";

export interface ReleaseRunResult {
  readonly outcome: ReleaseOutcome;
  readonly metadata: ReleaseMetadata;
  readonly createdRelease: boolean;
}

export interface ReleaseChangesetsAdapter {
  hasPending(): Promise<boolean>;
  versionPackages(): Promise<void>;
}

export interface ReleaseGitHubAdapter {
  hasRelease(version: string): Promise<boolean>;
  createRelease(input: {
    readonly version: string;
    readonly targetSha: string;
    readonly notes: string;
  }): Promise<void>;
}

export interface ReleaseRegistryAdapter {
  hasImage(tag: string): Promise<boolean>;
}

export interface RunReleaseOptions {
  readonly repoRoot: string;
  /** Subprocess environment supplied by the CLI (`process.env`). `GH_TOKEN` and `GITHUB_TOKEN` are scrubbed before git and changesets calls. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly image?: string;
  readonly created?: string;
  readonly githubRepo?: string;
  readonly githubToken?: string;
  readonly githubActor?: string;
  /** Test-only override for the OCI registry origin; never wired from env in `run-release.ts`. */
  readonly registryUrl?: string;
  /** Optional seam overrides; omitted in production to use real Changesets CLI, `gh`, and GHCR HTTP. */
  readonly changesets?: ReleaseChangesetsAdapter;
  readonly github?: ReleaseGitHubAdapter;
  readonly registry?: ReleaseRegistryAdapter;
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NEWLINE_RE = /[\r\n]/;
const REGISTRY_TIMEOUT_MS = 30_000;
const MANIFEST_ACCEPT_HEADER = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function requireConfig(value: string | undefined, label: string): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    throw new Error(`${label} must be set when interacting with GitHub or GHCR.`);
  }
  return trimmed;
}

function assertNoNewlines(value: string, label: string): void {
  if (NEWLINE_RE.test(value)) {
    throw new Error(`${label} must not contain newline characters.`);
  }
}

function scrubGitHubTokens(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env };
  delete next.GH_TOKEN;
  delete next.GITHUB_TOKEN;
  return next;
}

function normalizeSha(value: string, label: string): string {
  const sha = value.trim().toLowerCase();
  if (!HEX_SHA_RE.test(sha)) {
    throw new Error(`Invalid ${label} "${value}".`);
  }
  return sha;
}

function validateReleaseVersion(version: string): {
  readonly major: string;
  readonly minor: string;
  readonly patch: string;
  readonly prerelease: string | undefined;
} {
  const trimmed = version.trim();
  if (trimmed === "0.0.0") {
    throw new Error("Refusing to publish unreleased placeholder version 0.0.0.");
  }
  const match = SEMVER_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid SemVer release version "${trimmed}".`);
  }
  return {
    major: match[1] as string,
    minor: match[2] as string,
    patch: match[3] as string,
    prerelease: match[4],
  };
}

function runGit(
  repoRoot: string,
  env: Record<string, string | undefined>,
  args: readonly string[],
): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: repoRoot,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const detail = proc.stderr.toString().trim() || proc.stdout.toString().trim();
    throw new Error(`git ${args.join(" ")} failed: ${detail || `exit ${proc.exitCode}`}`);
  }
  return proc.stdout.toString();
}

async function readWebPackageVersion(repoRoot: string): Promise<string> {
  const pkgFile = Bun.file(join(repoRoot, "apps/web/package.json"));
  if (!(await pkgFile.exists())) {
    throw new Error("Missing apps/web/package.json.");
  }
  const pkg = (await pkgFile.json()) as { version?: unknown };
  const version = typeof pkg.version === "string" ? pkg.version.trim() : "";
  if (!version) {
    throw new Error("apps/web/package.json is missing a version.");
  }
  return version;
}

async function checkPendingChangesets(
  repoRoot: string,
  scrubbedEnv: Record<string, string | undefined>,
): Promise<boolean> {
  const tempDir = await mkdtemp(join(tmpdir(), "openstudy-changeset-status-"));
  try {
    const statusPath = join(tempDir, "changeset-status.json");
    const proc = Bun.spawnSync(["bunx", "--bun", "changeset", "status", `--output=${statusPath}`], {
      cwd: repoRoot,
      env: scrubbedEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      const detail = proc.stderr.toString().trim() || proc.stdout.toString().trim();
      throw new Error(`changeset status failed: ${detail || `exit ${proc.exitCode}`}`);
    }
    const parsed = (await Bun.file(statusPath).json()) as { releases?: unknown };
    if (!Array.isArray(parsed.releases)) {
      throw new Error("changeset status output is missing a releases array.");
    }
    return parsed.releases.length > 0;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function runVersionPackages(
  repoRoot: string,
  scrubbedEnv: Record<string, string | undefined>,
): Promise<void> {
  const proc = Bun.spawnSync(["bun", "run", "version-packages"], {
    cwd: repoRoot,
    env: scrubbedEnv,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const detail = proc.stderr.toString().trim() || proc.stdout.toString().trim();
    throw new Error(`bun run version-packages failed: ${detail || `exit ${proc.exitCode}`}`);
  }
}

function commitAndPushRelease(
  repoRoot: string,
  scrubbedEnv: Record<string, string | undefined>,
): boolean {
  const status = runGit(repoRoot, scrubbedEnv, ["status", "--porcelain"]);
  if (!status.trim()) {
    return false;
  }
  runGit(repoRoot, scrubbedEnv, ["add", "-A"]);
  runGit(repoRoot, scrubbedEnv, ["commit", "-m", "chore: release"]);
  runGit(repoRoot, scrubbedEnv, ["push", "origin", "HEAD:main"]);
  return true;
}

function readPackageVersionAtRef(
  repoRoot: string,
  env: Record<string, string | undefined>,
  ref: string,
): string | null {
  const proc = Bun.spawnSync(["git", "show", `${ref}:apps/web/package.json`], {
    cwd: repoRoot,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    return null;
  }
  const pkg = JSON.parse(proc.stdout.toString()) as { version?: unknown };
  return typeof pkg.version === "string" ? pkg.version.trim() : null;
}

/**
 * Returns the most recent first-parent commit that introduced `version` into `apps/web/package.json`.
 */
function findVersionCommit(
  repoRoot: string,
  env: Record<string, string | undefined>,
  version: string,
): string {
  const stdout = runGit(repoRoot, env, [
    "log",
    "--first-parent",
    "--format=%H",
    "HEAD",
    "--",
    "apps/web/package.json",
  ]);
  const commits = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  for (const commit of commits) {
    if (readPackageVersionAtRef(repoRoot, env, commit) !== version) {
      continue;
    }
    const parentProc = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${commit}^1`], {
      cwd: repoRoot,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (parentProc.exitCode !== 0) {
      return commit;
    }
    if (readPackageVersionAtRef(repoRoot, env, `${commit}^1`) !== version) {
      return commit;
    }
  }

  throw new Error(
    `Could not find commit introducing openstudy version "${version}" in apps/web/package.json.`,
  );
}

/**
 * Checks whether GitHub Release `v<version>` exists, distinguishing HTTP 404 from API failures.
 */
function githubReleaseExists({
  repoRoot,
  repo,
  version,
  token,
  scrubbedEnv,
}: {
  readonly repoRoot: string;
  readonly repo: string;
  readonly version: string;
  readonly token: string;
  readonly scrubbedEnv: Record<string, string | undefined>;
}): boolean {
  const proc = Bun.spawnSync(["gh", "api", `repos/${repo}/releases/tags/v${version}`], {
    cwd: repoRoot,
    env: { ...scrubbedEnv, GH_TOKEN: token, GH_REPO: repo },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode === 0) {
    return true;
  }
  const stderr = proc.stderr.toString().trim();
  if (/\bHTTP 404\b/.test(stderr)) {
    return false;
  }
  throw new Error(
    `GitHub Release lookup for v${version} failed: ${stderr || `exit ${proc.exitCode}`}`,
  );
}

async function createGitHubRelease({
  repoRoot,
  repo,
  token,
  scrubbedEnv,
  version,
  targetSha,
  notes,
}: {
  readonly repoRoot: string;
  readonly repo: string;
  readonly token: string;
  readonly scrubbedEnv: Record<string, string | undefined>;
  readonly version: string;
  readonly targetSha: string;
  readonly notes: string;
}): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "openstudy-release-notes-"));
  try {
    const notesPath = join(tempDir, "release-notes.md");
    await Bun.write(notesPath, notes);
    const proc = Bun.spawnSync(
      [
        "gh",
        "release",
        "create",
        `v${version}`,
        "--repo",
        repo,
        "--target",
        targetSha,
        "--notes-file",
        notesPath,
        "--generate-notes",
      ],
      {
        cwd: repoRoot,
        env: { ...scrubbedEnv, GH_TOKEN: token, GH_REPO: repo },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (proc.exitCode !== 0) {
      const detail = proc.stderr.toString().trim() || proc.stdout.toString().trim();
      throw new Error(
        `gh release create for v${version} failed: ${detail || `exit ${proc.exitCode}`}`,
      );
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Checks whether `<image>:<tag>` has a published manifest in an OCI registry (GHCR by default),
 * distinguishing HTTP 404 from auth/rate-limit/server failures.
 */
async function containerImageExists({
  image,
  tag,
  actor,
  token,
  registryUrl,
}: {
  readonly image: string;
  readonly tag: string;
  readonly actor?: string;
  readonly token?: string;
  readonly registryUrl?: string;
}): Promise<boolean> {
  const normalized = image.trim().replace(/\/+$/, "");
  const slashIndex = normalized.indexOf("/");
  if (slashIndex <= 0 || slashIndex === normalized.length - 1) {
    throw new Error(`Invalid container image name "${image}".`);
  }
  const registryHost = normalized.slice(0, slashIndex).toLowerCase();
  const repository = normalized.slice(slashIndex + 1).toLowerCase();
  const origin = (registryUrl ?? `https://${registryHost}`).replace(/\/+$/, "");

  const tokenHeaders: Record<string, string> = {};
  if (token) {
    const username = actor?.trim() || "x-access-token";
    tokenHeaders.Authorization = `Basic ${btoa(`${username}:${token}`)}`;
  }
  const tokenUrl = `${origin}/token?service=${encodeURIComponent(registryHost)}&scope=${encodeURIComponent(`repository:${repository}:pull`)}`;
  const tokenRes = await fetch(tokenUrl, {
    headers: tokenHeaders,
    signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
  });
  if (!tokenRes.ok) {
    throw new Error(
      `Registry token request for ${registryHost}/${repository} failed with HTTP ${tokenRes.status}.`,
    );
  }
  const tokenBody = (await tokenRes.json()) as { token?: unknown };
  if (typeof tokenBody.token !== "string" || !tokenBody.token) {
    throw new Error(`Registry token response for ${registryHost}/${repository} omitted token.`);
  }

  const manifestUrl = `${origin}/v2/${repository}/manifests/${encodeURIComponent(tag)}`;
  const manifestRes = await fetch(manifestUrl, {
    method: "HEAD",
    headers: {
      Authorization: `Bearer ${tokenBody.token}`,
      Accept: MANIFEST_ACCEPT_HEADER,
    },
    signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
  });
  if (manifestRes.status === 200) {
    return true;
  }
  if (manifestRes.status === 404) {
    return false;
  }
  throw new Error(
    `Registry manifest check for ${registryHost}/${repository}:${tag} failed with HTTP ${manifestRes.status}.`,
  );
}

/**
 * The body of `version`'s entry in `apps/web/CHANGELOG.md`, which becomes the GitHub Release
 * notes. Changesets indents everything inside an entry, so only a version heading starts a
 * line with "## ".
 */
function extractReleaseNotes(changelog: string, version: string): string {
  const lines = changelog.split("\n");
  const heading = lines.findIndex((line) => line.trimEnd() === `## ${version}`);
  if (heading === -1) {
    throw new Error(`apps/web/CHANGELOG.md has no "## ${version}" entry.`);
  }

  const next = lines.findIndex((line, index) => index > heading && line.startsWith("## "));
  const notes = lines
    .slice(heading + 1, next === -1 ? lines.length : next)
    .join("\n")
    .trim();
  if (!notes) {
    throw new Error(`The "## ${version}" entry in apps/web/CHANGELOG.md is empty.`);
  }
  return `${notes}\n`;
}

async function readReleaseNotesFromRepo(repoRoot: string, version: string): Promise<string> {
  const changelogFile = Bun.file(join(repoRoot, "apps/web/CHANGELOG.md"));
  if (!(await changelogFile.exists())) {
    throw new Error(`Missing apps/web/CHANGELOG.md for version "${version}".`);
  }
  const changelog = await changelogFile.text();
  return extractReleaseNotes(changelog, version);
}

function computeReleaseMetadata(input: {
  readonly image: string;
  readonly sha: string;
  readonly releaseVersion?: string;
  readonly includeEdge?: boolean;
  readonly created: string;
}): ReleaseMetadata {
  const image = input.image.trim().replace(/\/+$/, "");
  if (!image) {
    throw new Error("Container image name must be non-empty.");
  }
  assertNoNewlines(image, "Container image name");
  assertNoNewlines(input.created, "Release created timestamp");

  const sha = normalizeSha(input.sha, "git commit SHA");
  const shortSha = sha.slice(0, 7);

  const tags: string[] =
    input.includeEdge === false
      ? [`${image}:sha-${shortSha}`]
      : [`${image}:edge`, `${image}:sha-${shortSha}`];

  const rawVersion = input.releaseVersion?.trim() ?? "";
  if (!rawVersion) {
    return {
      published: false,
      sha,
      shortSha,
      version: `edge-${shortSha}`,
      created: input.created,
      tags,
    };
  }

  const { major, minor, patch, prerelease } = validateReleaseVersion(rawVersion);

  if (prerelease) {
    const preVersion = `${major}.${minor}.${patch}-${prerelease}`;
    tags.push(`${image}:${preVersion}`);
    return {
      published: true,
      sha,
      shortSha,
      version: preVersion,
      created: input.created,
      tags,
    };
  }

  const stableVersion = `${major}.${minor}.${patch}`;
  tags.push(`${image}:${stableVersion}`, `${image}:${major}.${minor}`, `${image}:latest`);

  return {
    published: true,
    sha,
    shortSha,
    version: stableVersion,
    created: input.created,
    tags,
  };
}

export async function runRelease(options: RunReleaseOptions): Promise<ReleaseRunResult> {
  const image = (options.image ?? DEFAULT_IMAGE_NAME).trim().replace(/\/+$/, "");
  if (!image) {
    throw new Error("Container image name must be non-empty.");
  }
  assertNoNewlines(image, "Container image name");

  const created = options.created ?? new Date().toISOString();
  assertNoNewlines(created, "Release created timestamp");

  const scrubbedEnv = scrubGitHubTokens(options.env);
  const changesets: ReleaseChangesetsAdapter = options.changesets ?? {
    hasPending: () => checkPendingChangesets(options.repoRoot, scrubbedEnv),
    versionPackages: () => runVersionPackages(options.repoRoot, scrubbedEnv),
  };
  const github: ReleaseGitHubAdapter = options.github ?? {
    hasRelease: async (version) =>
      githubReleaseExists({
        repoRoot: options.repoRoot,
        repo: requireConfig(options.githubRepo, "GH_REPO"),
        version,
        token: requireConfig(options.githubToken, "GH_TOKEN"),
        scrubbedEnv,
      }),
    createRelease: ({ version, targetSha, notes }) =>
      createGitHubRelease({
        repoRoot: options.repoRoot,
        repo: requireConfig(options.githubRepo, "GH_REPO"),
        token: requireConfig(options.githubToken, "GH_TOKEN"),
        scrubbedEnv,
        version,
        targetSha,
        notes,
      }),
  };
  const registry: ReleaseRegistryAdapter = options.registry ?? {
    hasImage: (tag) =>
      containerImageExists({
        image,
        tag,
        actor: options.githubActor,
        token: requireConfig(options.githubToken, "GH_TOKEN"),
        registryUrl: options.registryUrl,
      }),
  };

  const beforeVersion = await readWebPackageVersion(options.repoRoot);
  const pending = await changesets.hasPending();

  if (pending) {
    await changesets.versionPackages();
    const afterVersion = await readWebPackageVersion(options.repoRoot);
    const bumped = afterVersion !== beforeVersion;
    let notes: string | undefined;

    if (bumped) {
      validateReleaseVersion(afterVersion);
      notes = await readReleaseNotesFromRepo(options.repoRoot, afterVersion);
    }

    const changed = commitAndPushRelease(options.repoRoot, scrubbedEnv);
    const headSha = normalizeSha(
      runGit(options.repoRoot, scrubbedEnv, ["rev-parse", "HEAD"]),
      "git commit SHA",
    );

    if (changed && bumped && notes !== undefined) {
      const metadata = computeReleaseMetadata({
        image,
        sha: headSha,
        releaseVersion: afterVersion,
        includeEdge: true,
        created,
      });
      await github.createRelease({
        version: afterVersion,
        targetSha: headSha,
        notes,
      });
      return {
        outcome: "fresh-release",
        metadata,
        createdRelease: true,
      };
    }

    const metadata = computeReleaseMetadata({
      image,
      sha: headSha,
      releaseVersion: "",
      includeEdge: true,
      created,
    });
    return {
      outcome: "edge-only",
      metadata,
      createdRelease: false,
    };
  }

  const headSha = normalizeSha(
    runGit(options.repoRoot, scrubbedEnv, ["rev-parse", "HEAD"]),
    "git commit SHA",
  );

  if (beforeVersion === "0.0.0") {
    const metadata = computeReleaseMetadata({
      image,
      sha: headSha,
      releaseVersion: "",
      includeEdge: true,
      created,
    });
    return {
      outcome: "edge-only",
      metadata,
      createdRelease: false,
    };
  }

  const releaseExists = await github.hasRelease(beforeVersion);
  if (releaseExists) {
    const imageExists = await registry.hasImage(beforeVersion);
    if (imageExists) {
      const metadata = computeReleaseMetadata({
        image,
        sha: headSha,
        releaseVersion: "",
        includeEdge: true,
        created,
      });
      return {
        outcome: "edge-only",
        metadata,
        createdRelease: false,
      };
    }

    const releaseSha = normalizeSha(
      findVersionCommit(options.repoRoot, scrubbedEnv, beforeVersion),
      `release commit SHA for version "${beforeVersion}"`,
    );
    const metadata = computeReleaseMetadata({
      image,
      sha: releaseSha,
      releaseVersion: beforeVersion,
      includeEdge: releaseSha === headSha,
      created,
    });
    return {
      outcome: "recovered-image",
      metadata,
      createdRelease: false,
    };
  }

  const releaseSha = normalizeSha(
    findVersionCommit(options.repoRoot, scrubbedEnv, beforeVersion),
    `release commit SHA for version "${beforeVersion}"`,
  );
  validateReleaseVersion(beforeVersion);
  const notes = await readReleaseNotesFromRepo(options.repoRoot, beforeVersion);
  const metadata = computeReleaseMetadata({
    image,
    sha: releaseSha,
    releaseVersion: beforeVersion,
    includeEdge: releaseSha === headSha,
    created,
  });
  await github.createRelease({
    version: beforeVersion,
    targetSha: releaseSha,
    notes,
  });
  return {
    outcome: "recovered-release",
    metadata,
    createdRelease: true,
  };
}

export function formatReleaseOutputs(metadata: ReleaseMetadata): readonly string[] {
  assertNoNewlines(metadata.sha, "Release SHA");
  assertNoNewlines(metadata.shortSha, "Release short SHA");
  assertNoNewlines(metadata.version, "Release version");
  assertNoNewlines(metadata.created, "Release created timestamp");
  for (const tag of metadata.tags) {
    assertNoNewlines(tag, "Container image tag");
  }

  return [
    `published=${String(metadata.published)}`,
    `sha=${metadata.sha}`,
    `short_sha=${metadata.shortSha}`,
    `version=${metadata.version}`,
    `created=${metadata.created}`,
    `tags_json=${JSON.stringify(metadata.tags)}`,
  ];
}

const PINNED_TAG_RE = /\btag: "([^"]*)",/;
const PINNED_DIGEST_RE = /\bdigest: "sha256:[^"]*",/;

/**
 * `source`, the text of `container-smoke/previous-release.ts`, moved to a published release.
 * A prerelease, or a release older than the pinned one (an old run re-run), changes nothing.
 */
export function pinPreviousRelease(source: string, version: string, digest: string): string {
  const match = SEMVER_RE.exec(version);
  if (!match) {
    throw new Error(`Invalid SemVer release version "${version}".`);
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`Invalid image digest "${digest}".`);
  }

  const pinnedTag = PINNED_TAG_RE.exec(source)?.[1];
  if (!pinnedTag || !PINNED_DIGEST_RE.test(source)) {
    throw new Error("previous-release.ts has no tag and digest to move.");
  }
  const prerelease = match[4];
  if (prerelease || Bun.semver.order(version, pinnedTag) < 0) {
    return source;
  }

  const stableVersion = `${match[1]}.${match[2]}.${match[3]}`;
  return source
    .replace(PINNED_TAG_RE, () => `tag: "${stableVersion}",`)
    .replace(PINNED_DIGEST_RE, () => `digest: "${digest}",`);
}
