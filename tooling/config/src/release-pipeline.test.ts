import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateChangesetsConfig,
  validateDockerfile,
  validateReleaseWorkflow,
} from "./release-contracts";
import { computeReleaseMetadata, extractReleaseNotes } from "./release-pipeline";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const IMAGE = "ghcr.io/soodoh/openstudy";
const SHA = "abcdef1234567890abcdef1234567890abcdef12";

describe("computeReleaseMetadata", () => {
  test("tags a regular push to main with edge and sha-<short> only", () => {
    const meta = computeReleaseMetadata({ image: IMAGE, sha: SHA, releaseVersion: "" });

    expect(meta.published).toBe(false);
    expect(meta.sha).toBe(SHA);
    expect(meta.shortSha).toBe("abcdef1");
    expect(meta.version).toBe("edge-abcdef1");
    expect(meta.tags).toEqual([`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`]);
  });

  test("tags a 0.y.z stable release with x.y.z, x.y, latest, edge, and sha-<short> while omitting major-only 0", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      releaseVersion: "0.4.2",
    });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("0.4.2");
    expect(meta.tags).toEqual([
      `${IMAGE}:edge`,
      `${IMAGE}:sha-abcdef1`,
      `${IMAGE}:0.4.2`,
      `${IMAGE}:0.4`,
      `${IMAGE}:latest`,
    ]);
    expect(meta.tags).not.toContain(`${IMAGE}:0`);
  });

  test("tags a 1.y.z stable release with x.y.z, x.y, latest, edge, and sha-<short>", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      releaseVersion: "1.2.3",
    });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("1.2.3");
    expect(meta.tags).toEqual([
      `${IMAGE}:edge`,
      `${IMAGE}:sha-abcdef1`,
      `${IMAGE}:1.2.3`,
      `${IMAGE}:1.2`,
      `${IMAGE}:latest`,
    ]);
  });

  test("tags a prerelease with the prerelease tag without moving latest or minor tags", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      releaseVersion: "1.0.0-rc.1",
    });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("1.0.0-rc.1");
    expect(meta.tags).toEqual([`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`, `${IMAGE}:1.0.0-rc.1`]);
    expect(meta.tags).not.toContain(`${IMAGE}:latest`);
    expect(meta.tags).not.toContain(`${IMAGE}:1.0`);
    expect(meta.tags).not.toContain(`${IMAGE}:1`);
  });

  test("rejects invalid git SHAs and invalid semver versions", () => {
    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: "not-a-sha!",
      }),
    ).toThrow(/SHA/i);

    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: SHA,
        releaseVersion: "0.0.0",
      }),
    ).toThrow(/0\.0\.0/);

    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: SHA,
        releaseVersion: "v1.2",
      }),
    ).toThrow(/semver/i);
  });
});

describe("extractReleaseNotes", () => {
  const CHANGELOG = `# openstudy

## 1.0.0-rc.1

### Patch Changes

- Release candidate fix.

## 1.0.0

### Major Changes

- Stable release.

  ## Indented headings belong to their entry

## 0.9.0

### Minor Changes

- Oldest entry.
`;

  test("returns one version's entry, up to the next version heading", () => {
    expect(extractReleaseNotes(CHANGELOG, "1.0.0")).toBe(
      "### Major Changes\n\n- Stable release.\n\n  ## Indented headings belong to their entry\n",
    );
  });

  test("tells a prerelease apart from its stable version", () => {
    expect(extractReleaseNotes(CHANGELOG, "1.0.0-rc.1")).toBe(
      "### Patch Changes\n\n- Release candidate fix.\n",
    );
  });

  test("reads the last entry to the end of the file", () => {
    expect(extractReleaseNotes(CHANGELOG, "0.9.0")).toBe("### Minor Changes\n\n- Oldest entry.\n");
  });

  test("rejects a version without an entry, including a prefix of one that has one", () => {
    for (const version of ["2.0.0", "1.0", "0.9"]) {
      expect(() => extractReleaseNotes(CHANGELOG, version)).toThrow(
        `apps/web/CHANGELOG.md has no "## ${version}" entry`,
      );
    }
  });

  test("rejects an empty entry", () => {
    expect(() => extractReleaseNotes("## 1.1.0\n\n## 1.0.0\n\n- Stable.\n", "1.1.0")).toThrow(
      'The "## 1.1.0" entry in apps/web/CHANGELOG.md is empty',
    );
  });

  test("stops the committed 0.3.13 entry before the 0.3.12 one", async () => {
    const changelog = await readFile(join(REPO_ROOT, "apps/web/CHANGELOG.md"), "utf8");

    const notes = extractReleaseNotes(changelog, "0.3.13");

    expect(notes).toStartWith("### Patch Changes\n\n- 94129b8:");
    expect(notes).not.toContain("b36dcf7");
  });

  test("carries the 0.2.0 upgrade notes from the committed changelog", async () => {
    const changelog = await readFile(join(REPO_ROOT, "apps/web/CHANGELOG.md"), "utf8");

    const notes = extractReleaseNotes(changelog, "0.2.0");

    expect(notes).toStartWith("### Minor Changes\n");
    expect(notes).toContain("**Upgrade notes (from 0.1.0)**");
    expect(notes).toContain("Card templates can no longer navigate their frame");
    expect(notes).not.toContain("## 0.1.0");
  });
});

describe("extract-release-notes.ts, as the Release job runs it", () => {
  const SCRIPT = join(REPO_ROOT, "tooling/config/scripts/extract-release-notes.ts");

  async function runFromRepoRoot(files: Record<string, string>) {
    const repoDir = await createTempDir("openstudy-release-notes-test-");
    for (const [relPath, content] of Object.entries(files)) {
      await Bun.write(join(repoDir, relPath), content);
    }
    const proc = Bun.spawnSync([process.execPath, SCRIPT], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: proc.exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
  }

  const PACKAGE_JSON = JSON.stringify({ name: "openstudy", version: "1.1.0" });

  test("prints the entry for the version in apps/web/package.json", async () => {
    const result = await runFromRepoRoot({
      "apps/web/package.json": PACKAGE_JSON,
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 1.1.0\n\n- New.\n\n## 1.0.0\n\n- Old.\n",
    });

    expect(result).toEqual({ exitCode: 0, stdout: "- New.\n", stderr: "" });
  });

  test("fails and names the version when the changelog has no entry for it", async () => {
    const result = await runFromRepoRoot({
      "apps/web/package.json": PACKAGE_JSON,
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 1.0.0\n\n- Old.\n",
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain('apps/web/CHANGELOG.md has no "## 1.1.0" entry');
  });

  test("fails and names the changelog when it is missing", async () => {
    const result = await runFromRepoRoot({ "apps/web/package.json": PACKAGE_JSON });

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("apps/web/CHANGELOG.md");
  });
});

describe("Changesets configuration & versioning", () => {
  test("validates repo .changeset/config.json anchors solely on openstudy with privatePackages version & tag", async () => {
    const violations = await validateChangesetsConfig(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  test("versions only openstudy and writes apps/web/CHANGELOG.md", async () => {
    // Add a minor changeset for openstudy and run `changeset version`, as the Release job does.
    const repoDir = await versionWorkspaceFixture({
      webVersion: "0.0.0",
      changeset: `---\n"openstudy": minor\n---\n\nAdd deployable multi-arch container image.\n`,
    });

    const webPkg = JSON.parse(await readFile(join(repoDir, "apps/web/package.json"), "utf8")) as {
      version: string;
    };
    const landingPkg = JSON.parse(
      await readFile(join(repoDir, "apps/landing/package.json"), "utf8"),
    ) as { version: string };
    const domainPkg = JSON.parse(
      await readFile(join(repoDir, "packages/domain/package.json"), "utf8"),
    ) as { version: string };
    expect(webPkg.version).toBe("0.1.0");
    expect(landingPkg.version).toBe("0.0.0");
    expect(domainPkg.version).toBe("0.0.0");

    const changelog = await readFile(join(repoDir, "apps/web/CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## 0.1.0");
    expect(changelog).toContain("Add deployable multi-arch container image.");
  });

  test("releases a minor changeset on the 0.1.0 baseline as 0.2.0, tagged 0.2.0, 0.2, and latest", async () => {
    const repoDir = await versionWorkspaceFixture({
      webVersion: "0.1.0",
      changeset: `---\n"openstudy": minor\n---\n\nNext 0.x minor release.\n`,
    });
    const { version } = JSON.parse(
      await readFile(join(repoDir, "apps/web/package.json"), "utf8"),
    ) as { version: string };

    const meta = computeReleaseMetadata({ image: IMAGE, sha: SHA, releaseVersion: version });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("0.2.0");
    const versionTags = meta.tags.filter(
      (tag) => tag !== `${IMAGE}:edge` && tag !== `${IMAGE}:sha-${SHA.slice(0, 7)}`,
    );
    expect(versionTags).toEqual([`${IMAGE}:0.2.0`, `${IMAGE}:0.2`, `${IMAGE}:latest`]);
  });
});

/** A throwaway git workspace shaped like this repo, with `changeset version` already run on it. */
async function versionWorkspaceFixture({
  webVersion,
  changeset,
}: {
  readonly webVersion: string;
  readonly changeset: string;
}): Promise<string> {
  const repoDir = await createTempDir("openstudy-changesets-test-");
  const realConfig = await readFile(join(REPO_ROOT, ".changeset", "config.json"), "utf8");

  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "openstudy-workspace",
      private: true,
      packageManager: "bun@1.4.5",
      workspaces: ["apps/*", "packages/*", "tooling/*"],
    }),
    "bun.lock": "{}\n",
    ".changeset/config.json": realConfig,
    "apps/web/package.json": JSON.stringify({
      name: "openstudy",
      version: webVersion,
      private: true,
    }),
    "apps/landing/package.json": JSON.stringify({
      name: "@openstudy/landing",
      version: "0.0.0",
      private: true,
    }),
    "apps/e2e/package.json": JSON.stringify({
      name: "@openstudy/e2e",
      version: "0.0.0",
      private: true,
    }),
    "tooling/config/package.json": JSON.stringify({
      name: "@openstudy/config",
      version: "0.0.0",
      private: true,
    }),
    "packages/domain/package.json": JSON.stringify({
      name: "@openstudy/domain",
      version: "0.0.0",
      private: true,
    }),
  };

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(repoDir, relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await Bun.write(fullPath, content);
  }

  const runGit = (args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
    }
    return proc.stdout.toString().trim();
  };

  runGit(["init", "-b", "main"]);
  runGit(["config", "user.name", "OpenStudy Test"]);
  runGit(["config", "user.email", "test@openstudy.invalid"]);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: initial fixture"]);

  const changesetBin = join(REPO_ROOT, "node_modules", ".bin", "changeset");

  await Bun.write(join(repoDir, ".changeset", "release.md"), changeset);

  const versionProc = Bun.spawnSync([process.execPath, changesetBin, "version"], {
    cwd: repoDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (versionProc.exitCode !== 0) {
    throw new Error(`changeset version failed: ${versionProc.stderr.toString()}`);
  }
  return repoDir;
}

describe("GHCR release workflow validation", () => {
  test("validates .github/workflows/release.yml parses cleanly and enforces direct-push versioning, native multi-arch, and manifest merge rules", async () => {
    const violations = await validateReleaseWorkflow(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  const EXTRACT =
    'bun tooling/config/scripts/extract-release-notes.ts > "$RUNNER_TEMP/release-notes.md"';
  const NOTES_FLAG = ' --notes-file "$RUNNER_TEMP/release-notes.md"';

  /** Validates a copy of the committed release.yml with `find` replaced. */
  async function validateEditedWorkflow(find: string, replacement: string): Promise<string[]> {
    const committed = await readFile(join(REPO_ROOT, ".github/workflows/release.yml"), "utf8");
    expect(committed).toContain(find);
    const repoDir = await createTempDir("openstudy-release-workflow-test-");
    await Bun.write(
      join(repoDir, ".github/workflows/release.yml"),
      committed.replace(find, () => replacement),
    );
    return validateReleaseWorkflow(repoDir);
  }

  test.each([
    ["omits the changelog notes", NOTES_FLAG, ""],
    ["reads notes from another file", NOTES_FLAG, ' --notes-file "$RUNNER_TEMP/other.md"'],
    ["omits the pull request list", " --generate-notes\n", "\n"],
  ])("rejects a GitHub Release that %s", async (_label, find, replacement) => {
    expect(await validateEditedWorkflow(find, replacement)).toEqual([
      expect.stringContaining("--notes-file"),
    ]);
  });

  test.each([
    ["never extracts the changelog entry", EXTRACT, "echo skipped"],
    ["ignores a failed extraction", EXTRACT, `${EXTRACT} || true`],
    [
      "continues after a failed extraction step",
      `run: ${EXTRACT}`,
      `continue-on-error: true\n        run: ${EXTRACT}`,
    ],
  ])("rejects a release job that %s", async (_label, find, replacement) => {
    expect(await validateEditedWorkflow(find, replacement)).toEqual([
      expect.stringContaining("extract-release-notes.ts"),
    ]);
  });

  test("rejects a release job that extracts the entry only after pushing the release", async () => {
    const committed = await readFile(join(REPO_ROOT, ".github/workflows/release.yml"), "utf8");
    const nextStep = "      - name: Compute container release metadata and tags";
    const extractedLate = committed
      .replace(EXTRACT, () => "echo skipped")
      .replace(nextStep, () => `      - run: ${EXTRACT}\n\n${nextStep}`);

    expect(await validateEditedWorkflow(committed, extractedLate)).toEqual([
      expect.stringContaining("before pushing"),
    ]);
  });
});

describe("Dockerfile & container contract validation", () => {
  test("validates root Dockerfile and .dockerignore enforce turbo prune, oven/bun:1-slim, non-root numeric UID/GID, /data volume, and thin Bun entrypoint", async () => {
    const violations = await validateDockerfile(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});
