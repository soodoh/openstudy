import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface PublishedPackageEntry {
  readonly name: string;
  readonly version: string;
}

export interface ComputeReleaseMetadataInput {
  readonly image: string;
  readonly sha: string;
  readonly published: boolean;
  readonly publishedPackagesJson: string;
  readonly created?: string;
}

export interface ReleaseMetadata {
  readonly published: boolean;
  readonly shortSha: string;
  readonly version: string;
  readonly created: string;
  readonly tags: readonly string[];
}

export interface RunReleaseTagOptions {
  readonly repoRoot: string;
  readonly env: Record<string, string | undefined>;
  readonly changesetBin?: string;
  readonly outputFile?: string;
}

export interface RunReleaseTagResult {
  readonly exitCode: number;
  readonly skippedPlaceholder: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parsePublishedPackages(raw: string): PublishedPackageEntry[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new Error("publishedPackagesJson must decode to a JSON array.");
  }

  const entries: PublishedPackageEntry[] = [];
  for (const item of parsed) {
    if (
      typeof item === "object" &&
      item !== null &&
      "name" in item &&
      "version" in item &&
      typeof item.name === "string" &&
      typeof item.version === "string"
    ) {
      entries.push({ name: item.name, version: item.version });
    }
  }
  return entries;
}

function buildEdgeMetadata(
  shortSha: string,
  created: string,
  tags: readonly string[],
): ReleaseMetadata {
  return {
    published: false,
    shortSha,
    version: `edge-${shortSha}`,
    created,
    tags,
  };
}

async function ensureEmptyFile(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await Bun.write(filePath, "");
}

export function computeReleaseMetadata(input: ComputeReleaseMetadataInput): ReleaseMetadata {
  const image = input.image.trim().replace(/\/+$/, "");
  if (!image) {
    throw new Error("Container image name must be non-empty.");
  }

  const sha = input.sha.trim();
  if (!HEX_SHA_RE.test(sha)) {
    throw new Error(`Invalid git commit SHA "${input.sha}".`);
  }
  const shortSha = sha.slice(0, 7).toLowerCase();
  const created = input.created ?? new Date().toISOString();

  const tags: string[] = [`${image}:edge`, `${image}:sha-${shortSha}`];

  if (!input.published) {
    return buildEdgeMetadata(shortSha, created, tags);
  }

  const packages = parsePublishedPackages(input.publishedPackagesJson);
  const openstudyRelease = packages.find((pkg) => pkg.name === "openstudy");
  if (!openstudyRelease) {
    return buildEdgeMetadata(shortSha, created, tags);
  }

  const rawVersion = openstudyRelease.version.trim();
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
    shortSha,
    version: stableVersion,
    created,
    tags,
  };
}

export async function runReleaseTag(options: RunReleaseTagOptions): Promise<RunReleaseTagResult> {
  const webPkgPath = join(options.repoRoot, "apps", "web", "package.json");
  const webPkg = (await Bun.file(webPkgPath).json()) as { name?: string; version?: string };

  if (webPkg.name !== "openstudy") {
    throw new Error(
      `Expected apps/web/package.json name to be "openstudy", found "${String(webPkg.name)}".`,
    );
  }

  if (!webPkg.version || webPkg.version === "0.0.0") {
    if (options.outputFile) {
      await ensureEmptyFile(options.outputFile);
    }
    return {
      exitCode: 0,
      skippedPlaceholder: true,
      stdout: "[openstudy:release] Skipping git tag for unreleased placeholder version 0.0.0.\n",
      stderr: "",
    };
  }

  // Always invoke Changesets via Bun (never the `#!/usr/bin/env node` bin shebang) per ADR-0002.
  const cmd = options.changesetBin
    ? [process.execPath, options.changesetBin, "git-tag"]
    : ["bunx", "--bun", "changeset", "git-tag"];

  const childEnv: Record<string, string | undefined> = {
    ...options.env,
    ...(options.outputFile ? { CHANGESETS_OUTPUT: options.outputFile } : {}),
  };

  const proc = Bun.spawnSync(cmd, {
    cwd: options.repoRoot,
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  });

  // Ensure CHANGESETS_OUTPUT exists even when git-tag finds no untagged releases,
  // so changesets/action@v2 reads 0 events cleanly without emitting a missing-file warning.
  if (proc.exitCode === 0 && options.outputFile && !(await Bun.file(options.outputFile).exists())) {
    await ensureEmptyFile(options.outputFile);
  }

  return {
    exitCode: proc.exitCode,
    skippedPlaceholder: false,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}
