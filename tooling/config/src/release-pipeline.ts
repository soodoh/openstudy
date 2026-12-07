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
