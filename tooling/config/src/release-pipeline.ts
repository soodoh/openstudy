export interface ComputeReleaseMetadataInput {
  readonly image: string;
  readonly sha: string;
  /** The openstudy version the Release run just pushed, or empty when it pushed none. */
  readonly releaseVersion?: string;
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

  const sha = input.sha.trim().toLowerCase();
  if (!HEX_SHA_RE.test(sha)) {
    throw new Error(`Invalid git commit SHA "${input.sha}".`);
  }
  const shortSha = sha.slice(0, 7);
  const created = input.created ?? new Date().toISOString();

  const tags: string[] = [`${image}:edge`, `${image}:sha-${shortSha}`];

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
