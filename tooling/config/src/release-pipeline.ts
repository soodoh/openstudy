export interface ReleaseDecision {
  /** Version to publish ("" for an edge-only build). */
  readonly version: string;
  /** Commit SHA to build, tag, and target when creating the GitHub Release. */
  readonly sha: string;
  /** False when recovering a release commit behind main's tip, so `:edge` does not move back. */
  readonly includeEdge: boolean;
  /** True when the job must extract release notes (if not already extracted) and create `v<version>`. */
  readonly createRelease: boolean;
}

export interface ResolveReleaseDecisionInput {
  readonly pending: boolean;
  readonly changed: boolean;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly headSha: string;
  readonly hasGitHubRelease: (version: string) => Promise<boolean>;
  readonly hasContainerImage: (version: string) => Promise<boolean>;
  readonly findVersionCommit: (version: string) => Promise<string>;
}

function normalizeSha(value: string, label: string): string {
  const sha = value.trim().toLowerCase();
  if (!HEX_SHA_RE.test(sha)) {
    throw new Error(`Invalid ${label} "${value}".`);
  }
  return sha;
}

/**
 * Decides whether the Release job publishes a version (from a fresh bump or by recovering an
 * interrupted release) or emits an edge-only build for main's tip.
 */
export async function resolveReleaseDecision(
  input: ResolveReleaseDecisionInput,
): Promise<ReleaseDecision> {
  const afterVersion = input.afterVersion.trim();
  if (!afterVersion) {
    throw new Error("apps/web/package.json is missing a version.");
  }
  const headSha = normalizeSha(input.headSha, "git commit SHA");

  if (input.pending) {
    if (input.changed && afterVersion !== input.beforeVersion.trim()) {
      return { version: afterVersion, sha: headSha, includeEdge: true, createRelease: true };
    }
    return { version: "", sha: headSha, includeEdge: true, createRelease: false };
  }

  if (afterVersion === "0.0.0") {
    return { version: "", sha: headSha, includeEdge: true, createRelease: false };
  }

  const releaseExists = await input.hasGitHubRelease(afterVersion);
  if (releaseExists) {
    const imageExists = await input.hasContainerImage(afterVersion);
    if (imageExists) {
      return { version: "", sha: headSha, includeEdge: true, createRelease: false };
    }
  }

  const releaseSha = normalizeSha(
    await input.findVersionCommit(afterVersion),
    `release commit SHA for version "${afterVersion}"`,
  );

  return {
    version: afterVersion,
    sha: releaseSha,
    includeEdge: releaseSha === headSha,
    createRelease: !releaseExists,
  };
}

const REGISTRY_TIMEOUT_MS = 30_000;
const MANIFEST_ACCEPT_HEADER = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function readPackageVersionAtRef(repoRoot: string, ref: string): string | null {
  const proc = Bun.spawnSync(["git", "show", `${ref}:apps/web/package.json`], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    return null;
  }
  const pkg = JSON.parse(proc.stdout.toString()) as { version?: unknown };
  return typeof pkg.version === "string" ? pkg.version : null;
}

/**
 * Returns the most recent first-parent commit that introduced `version` into `apps/web/package.json`.
 */
export function findVersionCommit(repoRoot: string, version: string): string {
  const logProc = Bun.spawnSync(
    ["git", "log", "--first-parent", "--format=%H", "HEAD", "--", "apps/web/package.json"],
    { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
  );
  if (logProc.exitCode !== 0) {
    throw new Error(`git log failed: ${logProc.stderr.toString().trim()}`);
  }
  const commits = logProc.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  for (const commit of commits) {
    if (readPackageVersionAtRef(repoRoot, commit) !== version) {
      continue;
    }
    const parentProc = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${commit}^1`], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (parentProc.exitCode !== 0) {
      return commit;
    }
    if (readPackageVersionAtRef(repoRoot, `${commit}^1`) !== version) {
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
export function githubReleaseExists({
  repo,
  version,
  env,
}: {
  readonly repo: string;
  readonly version: string;
  readonly env?: Record<string, string | undefined>;
}): boolean {
  const proc = Bun.spawnSync(["gh", "api", `repos/${repo}/releases/tags/v${version}`], {
    ...(env ? { env } : {}),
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

/**
 * Checks whether `<image>:<tag>` has a published manifest in an OCI registry (GHCR by default),
 * distinguishing HTTP 404 from auth/rate-limit/server failures.
 */
export async function containerImageExists({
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

export interface ComputeReleaseMetadataInput {
  readonly image: string;
  readonly sha: string;
  /** The openstudy version the Release run just pushed, or empty when it pushed none. */
  readonly releaseVersion?: string;
  /** Include `:edge` in the emitted tags. Set false when recovering a commit behind main's tip. */
  readonly includeEdge?: boolean;
  readonly created?: string;
}

export interface ReleaseMetadata {
  readonly published: boolean;
  readonly sha: string;
  readonly shortSha: string;
  readonly version: string;
  readonly created: string;
  readonly tags: readonly string[];
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function computeReleaseMetadata(input: ComputeReleaseMetadataInput): ReleaseMetadata {
  const image = input.image.trim().replace(/\/+$/, "");
  if (!image) {
    throw new Error("Container image name must be non-empty.");
  }

  const sha = normalizeSha(input.sha, "git commit SHA");
  const shortSha = sha.slice(0, 7);
  const created = input.created ?? new Date().toISOString();

  const tags: string[] =
    input.includeEdge === false
      ? [`${image}:sha-${shortSha}`]
      : [`${image}:edge`, `${image}:sha-${shortSha}`];

  const rawVersion = input.releaseVersion?.trim() ?? "";
  if (!rawVersion) {
    return { published: false, sha, shortSha, version: `edge-${shortSha}`, created, tags };
  }
  if (rawVersion === "0.0.0") {
    throw new Error("Refusing to publish unreleased placeholder version 0.0.0.");
  }

  const match = SEMVER_RE.exec(rawVersion);
  if (!match) {
    throw new Error(`Invalid SemVer release version "${rawVersion}".`);
  }

  const major = match[1];
  const minor = match[2];
  const patch = match[3];
  const prerelease = match[4];

  if (prerelease) {
    const preVersion = `${major}.${minor}.${patch}-${prerelease}`;
    tags.push(`${image}:${preVersion}`);
    return {
      published: true,
      sha,
      shortSha,
      version: preVersion,
      created,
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
    created,
    tags,
  };
}

/**
 * The body of `version`'s entry in `apps/web/CHANGELOG.md`, which becomes the GitHub Release
 * notes. Changesets indents everything inside an entry, so only a version heading starts a
 * line with "## ".
 */
export function extractReleaseNotes(changelog: string, version: string): string {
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
