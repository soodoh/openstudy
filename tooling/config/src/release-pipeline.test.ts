import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateChangesetsConfig,
  validateDockerfile,
  validateReleaseWorkflow,
} from "./release-contracts";
import {
  DEFAULT_IMAGE_NAME,
  formatReleaseOutputs,
  type ReleaseChangesetsAdapter,
  type ReleaseGitHubAdapter,
  type ReleaseRegistryAdapter,
  runRelease,
} from "./release-pipeline";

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

const IMAGE = DEFAULT_IMAGE_NAME;
const FIXED_CREATED = "2026-12-24T18:00:00.000Z";

interface TestGitRepo {
  readonly dir: string;
  readonly originDir: string;
  readonly head: () => string;
  readonly originHead: () => string;
  readonly commitSubject: (ref?: string) => string;
  readonly writeFiles: (updates: Record<string, string>) => Promise<void>;
  readonly commit: (message: string, updates?: Record<string, string>) => Promise<string>;
}

async function createGitRepoWithOrigin(
  prefix: string,
  files: Record<string, string>,
): Promise<TestGitRepo> {
  const root = await createTempDir(prefix);
  const originDir = join(root, "origin.git");
  const dir = join(root, "work");
  await mkdir(originDir, { recursive: true });
  await mkdir(dir, { recursive: true });

  const runGit = (cwd: string, args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
    }
    return proc.stdout.toString().trim();
  };

  const writeFiles = async (updates: Record<string, string>) => {
    for (const [relPath, content] of Object.entries(updates)) {
      const fullPath = join(dir, relPath);
      await mkdir(join(fullPath, ".."), { recursive: true });
      await Bun.write(fullPath, content);
    }
  };

  runGit(originDir, ["init", "--bare", "-b", "main"]);
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.name", "OpenStudy Test"]);
  runGit(dir, ["config", "user.email", "test@openstudy.invalid"]);
  runGit(dir, ["remote", "add", "origin", originDir]);
  await writeFiles(files);
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "chore: initial"]);
  runGit(dir, ["push", "-u", "origin", "main"]);

  return {
    dir,
    originDir,
    head: () => runGit(dir, ["rev-parse", "HEAD"]),
    originHead: () => runGit(originDir, ["rev-parse", "refs/heads/main"]),
    commitSubject: (ref = "HEAD") => runGit(dir, ["log", "-1", "--format=%s", ref]),
    writeFiles,
    async commit(message, updates = {}) {
      await writeFiles(updates);
      runGit(dir, ["add", "."]);
      runGit(dir, ["commit", "-m", message]);
      runGit(dir, ["push", "origin", "HEAD:main"]);
      return runGit(dir, ["rev-parse", "HEAD"]);
    },
  };
}

function createSpyAdapters(overrides?: {
  pending?: boolean;
  onVersionPackages?: () => Promise<void>;
  hasRelease?: (version: string) => Promise<boolean>;
  hasImage?: (tag: string) => Promise<boolean>;
}) {
  const calls: {
    hasPending: number;
    versionPackages: number;
    hasRelease: string[];
    createRelease: Array<{ version: string; targetSha: string; notes: string }>;
    hasImage: string[];
  } = {
    hasPending: 0,
    versionPackages: 0,
    hasRelease: [],
    createRelease: [],
    hasImage: [],
  };

  const changesets: ReleaseChangesetsAdapter = {
    async hasPending() {
      calls.hasPending += 1;
      return overrides?.pending ?? false;
    },
    async versionPackages() {
      calls.versionPackages += 1;
      if (overrides?.onVersionPackages) {
        await overrides.onVersionPackages();
      }
    },
  };

  const github: ReleaseGitHubAdapter = {
    async hasRelease(version) {
      calls.hasRelease.push(version);
      if (!overrides?.hasRelease) {
        throw new Error(`Unexpected call to hasRelease(${version})`);
      }
      return overrides.hasRelease(version);
    },
    async createRelease(input) {
      calls.createRelease.push(input);
    },
  };

  const registry: ReleaseRegistryAdapter = {
    async hasImage(tag) {
      calls.hasImage.push(tag);
      if (!overrides?.hasImage) {
        throw new Error(`Unexpected call to hasImage(${tag})`);
      }
      return overrides.hasImage(tag);
    },
  };

  return { calls, changesets, github, registry };
}

describe("formatReleaseOutputs", () => {
  test("formats the 6 GITHUB_OUTPUT lines in order", () => {
    const sha = "abcdef1234567890abcdef1234567890abcdef12";
    const lines = formatReleaseOutputs({
      published: true,
      sha,
      shortSha: "abcdef1",
      version: "0.4.2",
      created: FIXED_CREATED,
      tags: [
        `${IMAGE}:edge`,
        `${IMAGE}:sha-abcdef1`,
        `${IMAGE}:0.4.2`,
        `${IMAGE}:0.4`,
        `${IMAGE}:latest`,
      ],
    });

    expect(lines).toEqual([
      "published=true",
      `sha=${sha}`,
      "short_sha=abcdef1",
      "version=0.4.2",
      `created=${FIXED_CREATED}`,
      `tags_json=${JSON.stringify([
        `${IMAGE}:edge`,
        `${IMAGE}:sha-abcdef1`,
        `${IMAGE}:0.4.2`,
        `${IMAGE}:0.4`,
        `${IMAGE}:latest`,
      ])}`,
    ]);
  });

  test("rejects newline characters in created or image tags so GITHUB_OUTPUT framing cannot be broken", () => {
    const base = {
      published: false,
      sha: "abcdef1234567890abcdef1234567890abcdef12",
      shortSha: "abcdef1",
      version: "edge-abcdef1",
      created: FIXED_CREATED,
      tags: [`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`],
    };

    expect(() =>
      formatReleaseOutputs({ ...base, created: `${FIXED_CREATED}\ninjected=true` }),
    ).toThrow(/newline/i);
    expect(() => formatReleaseOutputs({ ...base, tags: [`${IMAGE}\ninjected=true:edge`] })).toThrow(
      /newline/i,
    );
  });
});

describe("runRelease: fresh release state machine", () => {
  test.each([
    {
      label: "0.y.z stable release omits major-only :0 tag",
      from: "0.4.1",
      to: "0.4.2",
      expectedVersionTags: [`${IMAGE}:0.4.2`, `${IMAGE}:0.4`, `${IMAGE}:latest`],
      forbiddenTags: [`${IMAGE}:0`],
    },
    {
      label: "1.y.z stable release emits x.y.z, x.y, and latest",
      from: "1.2.2",
      to: "1.2.3",
      expectedVersionTags: [`${IMAGE}:1.2.3`, `${IMAGE}:1.2`, `${IMAGE}:latest`],
      forbiddenTags: [`${IMAGE}:1`],
    },
    {
      label: "prerelease emits only the prerelease tag without moving latest or minor",
      from: "0.9.0",
      to: "1.0.0-rc.1",
      expectedVersionTags: [`${IMAGE}:1.0.0-rc.1`],
      forbiddenTags: [`${IMAGE}:latest`, `${IMAGE}:1.0`, `${IMAGE}:1`],
    },
  ])(
    "commits, pushes, creates GitHub Release, and emits tags for $label",
    async ({ from, to, expectedVersionTags, forbiddenTags }) => {
      const repo = await createGitRepoWithOrigin("openstudy-fresh-release-", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: from }),
        "apps/web/CHANGELOG.md": `# openstudy\n\n## ${from}\n\n- Prior release.\n`,
      });
      const initialSha = repo.head();
      const spy = createSpyAdapters({
        pending: true,
        async onVersionPackages() {
          await repo.writeFiles({
            "apps/web/package.json": JSON.stringify({ name: "openstudy", version: to }),
            "apps/web/CHANGELOG.md": `# openstudy\n\n## ${to}\n\n### Patch Changes\n\n- Fresh bump to ${to}.\n\n## ${from}\n\n- Prior release.\n`,
          });
        },
      });

      const result = await runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: FIXED_CREATED,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      });

      const pushedSha = repo.originHead();
      expect(pushedSha).not.toBe(initialSha);
      expect(repo.head()).toBe(pushedSha);
      expect(repo.commitSubject()).toBe("chore: release");
      expect(spy.calls.hasRelease).toEqual([]);
      expect(spy.calls.hasImage).toEqual([]);
      expect(spy.calls.createRelease).toEqual([
        {
          version: to,
          targetSha: pushedSha,
          notes: `### Patch Changes\n\n- Fresh bump to ${to}.\n`,
        },
      ]);

      const shortSha = pushedSha.slice(0, 7);
      expect(result).toEqual({
        outcome: "fresh-release",
        createdRelease: true,
        metadata: {
          published: true,
          sha: pushedSha,
          shortSha,
          version: to,
          created: FIXED_CREATED,
          tags: [`${IMAGE}:edge`, `${IMAGE}:sha-${shortSha}`, ...expectedVersionTags],
        },
      });
      for (const forbidden of forbiddenTags) {
        expect(result.metadata.tags).not.toContain(forbidden);
      }
    },
  );

  test("returns edge-only when pending changesets produce no file changes or no version bump", async () => {
    const noFilesRepo = await createGitRepoWithOrigin("openstudy-pending-noop-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    const noFilesSpy = createSpyAdapters({ pending: true });
    const noFilesResult = await runRelease({
      repoRoot: noFilesRepo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: noFilesSpy.changesets,
      github: noFilesSpy.github,
      registry: noFilesSpy.registry,
    });
    const noFilesSha = noFilesRepo.head();
    expect(noFilesResult).toEqual({
      outcome: "edge-only",
      createdRelease: false,
      metadata: {
        published: false,
        sha: noFilesSha,
        shortSha: noFilesSha.slice(0, 7),
        version: `edge-${noFilesSha.slice(0, 7)}`,
        created: FIXED_CREATED,
        tags: [`${IMAGE}:edge`, `${IMAGE}:sha-${noFilesSha.slice(0, 7)}`],
      },
    });
    expect(noFilesSpy.calls.createRelease).toEqual([]);
    expect(noFilesSpy.calls.hasRelease).toEqual([]);
    expect(noFilesSpy.calls.hasImage).toEqual([]);

    const sameVersionRepo = await createGitRepoWithOrigin("openstudy-pending-same-version-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      ".changeset/empty.md": "---\n---\n\nEmpty changeset.\n",
    });
    const sameVersionSpy = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        await rm(join(sameVersionRepo.dir, ".changeset/empty.md"));
      },
    });
    const sameVersionResult = await runRelease({
      repoRoot: sameVersionRepo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: sameVersionSpy.changesets,
      github: sameVersionSpy.github,
      registry: sameVersionSpy.registry,
    });
    const newSha = sameVersionRepo.originHead();
    expect(sameVersionRepo.head()).toBe(newSha);
    expect(sameVersionResult).toEqual({
      outcome: "edge-only",
      createdRelease: false,
      metadata: {
        published: false,
        sha: newSha,
        shortSha: newSha.slice(0, 7),
        version: `edge-${newSha.slice(0, 7)}`,
        created: FIXED_CREATED,
        tags: [`${IMAGE}:edge`, `${IMAGE}:sha-${newSha.slice(0, 7)}`],
      },
    });
    expect(sameVersionSpy.calls.createRelease).toEqual([]);
    expect(sameVersionSpy.calls.hasRelease).toEqual([]);
    expect(sameVersionSpy.calls.hasImage).toEqual([]);
  });

  test("rejects newline characters in image or created before mutating git", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-invalid-meta-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.0.0" }),
    });
    const spy = createSpyAdapters({ pending: false });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        image: `${IMAGE}\nevil=true`,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/newline/i);

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: `${FIXED_CREATED}\nevil=true`,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/newline/i);
  });

  test("rejects missing apps/web/package.json version before calling hasPending", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-missing-version-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "" }),
    });
    const spy = createSpyAdapters({ pending: true });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/apps\/web\/package\.json/);
    expect(spy.calls.hasPending).toBe(0);
  });
});

describe("runRelease: pre-push validation aborts and push failure", () => {
  test.each([
    {
      label: "missing apps/web/CHANGELOG.md",
      toVersion: "1.1.0",
      changelog: null,
      expectedError: /apps\/web\/CHANGELOG\.md/,
    },
    {
      label: "missing ## <version> heading",
      toVersion: "2.0.0",
      changelog: "# openstudy\n\n## 1.0.0\n\n- Old.\n",
      expectedError: /apps\/web\/CHANGELOG\.md has no "## 2\.0\.0" entry/,
    },
    {
      label: "version prefix mismatch (1.0.0 vs 1.0.0-rc.1)",
      toVersion: "1.0.0",
      changelog: "# openstudy\n\n## 1.0.0-rc.1\n\n- RC.\n\n## 1.0.1\n\n- Next.\n",
      expectedError: /apps\/web\/CHANGELOG\.md has no "## 1\.0\.0" entry/,
    },
    {
      label: "empty changelog entry",
      toVersion: "1.1.0",
      changelog: "# openstudy\n\n## 1.1.0\n\n## 1.0.0\n\n- Stable.\n",
      expectedError: /The "## 1\.1\.0" entry in apps\/web\/CHANGELOG\.md is empty/,
    },
    {
      label: "invalid SemVer version",
      toVersion: "v1.2",
      changelog: "# openstudy\n\n## v1.2\n\n- Bad.\n",
      expectedError: /SemVer/i,
    },
    {
      label: "placeholder 0.0.0 bump",
      toVersion: "0.0.0",
      changelog: "# openstudy\n\n## 0.0.0\n\n- Placeholder.\n",
      expectedError: /0\.0\.0/,
    },
  ])("aborts before commit or push on $label", async ({ toVersion, changelog, expectedError }) => {
    const repo = await createGitRepoWithOrigin("openstudy-prepush-abort-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.8.0" }),
    });
    const initialSha = repo.head();
    const spy = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        const updates: Record<string, string> = {
          "apps/web/package.json": JSON.stringify({ name: "openstudy", version: toVersion }),
        };
        if (changelog !== null) {
          updates["apps/web/CHANGELOG.md"] = changelog;
        }
        await repo.writeFiles(updates);
      },
    });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: FIXED_CREATED,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(expectedError);

    expect(repo.head()).toBe(initialSha);
    expect(repo.originHead()).toBe(initialSha);
    expect(spy.calls.createRelease).toEqual([]);
  });

  test("aborts without creating GitHub Release when pushing to origin fails", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-push-reject-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 0.3.14\n\n- Old.\n",
    });
    const initialOriginSha = repo.originHead();
    const hookPath = join(repo.originDir, "hooks", "pre-receive");
    await Bun.write(hookPath, "#!/bin/sh\necho 'remote rejected push' >&2\nexit 1\n");
    Bun.spawnSync(["chmod", "+x", hookPath]);

    const spy = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        await repo.writeFiles({
          "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
          "apps/web/CHANGELOG.md": "# openstudy\n\n## 0.3.15\n\n- New.\n\n## 0.3.14\n\n- Old.\n",
        });
      },
    });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: FIXED_CREATED,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/git push/);

    expect(repo.originHead()).toBe(initialOriginSha);
    expect(spy.calls.createRelease).toEqual([]);
  });
});

describe("runRelease: changelog extraction fidelity", () => {
  const SAMPLE_CHANGELOG = `# openstudy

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

  test.each([
    {
      label: "preserves indented ## subheadings and stops at next unindented ##",
      version: "1.0.0",
      expected:
        "### Major Changes\n\n- Stable release.\n\n  ## Indented headings belong to their entry\n",
    },
    {
      label: "distinguishes prerelease from stable",
      version: "1.0.0-rc.1",
      expected: "### Patch Changes\n\n- Release candidate fix.\n",
    },
    {
      label: "reads the last entry to EOF",
      version: "0.9.0",
      expected: "### Minor Changes\n\n- Oldest entry.\n",
    },
  ])("$label", async ({ version, expected }) => {
    const repo = await createGitRepoWithOrigin("openstudy-changelog-fidelity-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.1.0" }),
    });
    const spy = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        await repo.writeFiles({
          "apps/web/package.json": JSON.stringify({ name: "openstudy", version }),
          "apps/web/CHANGELOG.md": SAMPLE_CHANGELOG,
        });
      },
    });

    await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: spy.changesets,
      github: spy.github,
      registry: spy.registry,
    });

    expect(spy.calls.createRelease[0]?.notes).toBe(expected);
  });

  test("matches committed apps/web/CHANGELOG.md 0.3.13 boundary and 0.2.0 upgrade notes", async () => {
    const committedChangelog = await readFile(join(REPO_ROOT, "apps/web/CHANGELOG.md"), "utf8");

    const repo313 = await createGitRepoWithOrigin("openstudy-changelog-0313-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.12" }),
    });
    const spy313 = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        await repo313.writeFiles({
          "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.13" }),
          "apps/web/CHANGELOG.md": committedChangelog,
        });
      },
    });
    await runRelease({
      repoRoot: repo313.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: spy313.changesets,
      github: spy313.github,
      registry: spy313.registry,
    });
    const notes313 = spy313.calls.createRelease[0]?.notes ?? "";
    expect(notes313).toStartWith("### Patch Changes\n\n- 94129b8:");
    expect(notes313).not.toContain("b36dcf7");

    const repo020 = await createGitRepoWithOrigin("openstudy-changelog-020-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.1.0" }),
    });
    const spy020 = createSpyAdapters({
      pending: true,
      async onVersionPackages() {
        await repo020.writeFiles({
          "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.2.0" }),
          "apps/web/CHANGELOG.md": committedChangelog,
        });
      },
    });
    await runRelease({
      repoRoot: repo020.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: spy020.changesets,
      github: spy020.github,
      registry: spy020.registry,
    });
    const notes020 = spy020.calls.createRelease[0]?.notes ?? "";
    expect(notes020).toStartWith("### Minor Changes\n");
    expect(notes020).toContain("**Upgrade notes (from 0.1.0)**");
    expect(notes020).toContain("Card templates can no longer navigate their frame");
    expect(notes020).not.toContain("## 0.1.0");
  });
});

describe("runRelease: no-pending and interrupted-release recovery", () => {
  test("returns edge-only for placeholder 0.0.0 without remote lookups or GitHub tokens", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-placeholder-000-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.0.0" }),
    });
    const headSha = repo.head();
    const spy = createSpyAdapters({ pending: false });

    // Omit github/registry overrides AND omit githubToken/githubRepo to prove zero remote calls.
    const result = await runRelease({
      repoRoot: repo.dir,
      env: { PATH: process.env.PATH },
      created: FIXED_CREATED,
      changesets: spy.changesets,
    });

    expect(result).toEqual({
      outcome: "edge-only",
      createdRelease: false,
      metadata: {
        published: false,
        sha: headSha,
        shortSha: headSha.slice(0, 7),
        version: `edge-${headSha.slice(0, 7)}`,
        created: FIXED_CREATED,
        tags: [`${IMAGE}:edge`, `${IMAGE}:sha-${headSha.slice(0, 7)}`],
      },
    });
  });

  test("returns edge-only at HEAD when both GitHub Release and GHCR image exist", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-already-published-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    const headSha = repo.head();
    const spy = createSpyAdapters({
      pending: false,
      hasRelease: async (version) => version === "0.3.14",
      hasImage: async (tag) => tag === "0.3.14",
    });

    const result = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: spy.changesets,
      github: spy.github,
      registry: spy.registry,
    });

    expect(spy.calls.hasRelease).toEqual(["0.3.14"]);
    expect(spy.calls.hasImage).toEqual(["0.3.14"]);
    expect(spy.calls.createRelease).toEqual([]);
    expect(result).toEqual({
      outcome: "edge-only",
      createdRelease: false,
      metadata: {
        published: false,
        sha: headSha,
        shortSha: headSha.slice(0, 7),
        version: `edge-${headSha.slice(0, 7)}`,
        created: FIXED_CREATED,
        tags: [`${IMAGE}:edge`, `${IMAGE}:sha-${headSha.slice(0, 7)}`],
      },
    });
  });

  test("recovers a missing GitHub Release at HEAD and behind later commits without querying GHCR", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-recover-release-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 0.3.14\n\n- Previous.\n",
      "README.md": "initial\n",
    });
    const releaseSha = await repo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
      "apps/web/CHANGELOG.md":
        "# openstudy\n\n## 0.3.15\n\n- Recovered notes.\n\n## 0.3.14\n\n- Previous.\n",
    });

    const atHeadSpy = createSpyAdapters({
      pending: false,
      hasRelease: async () => false,
    });
    const atHead = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: atHeadSpy.changesets,
      github: atHeadSpy.github,
      registry: atHeadSpy.registry,
    });

    expect(atHeadSpy.calls.hasImage).toEqual([]);
    expect(atHeadSpy.calls.createRelease).toEqual([
      {
        version: "0.3.15",
        targetSha: releaseSha,
        notes: "- Recovered notes.\n",
      },
    ]);
    expect(atHead).toEqual({
      outcome: "recovered-release",
      createdRelease: true,
      metadata: {
        published: true,
        sha: releaseSha,
        shortSha: releaseSha.slice(0, 7),
        version: "0.3.15",
        created: FIXED_CREATED,
        tags: [
          `${IMAGE}:edge`,
          `${IMAGE}:sha-${releaseSha.slice(0, 7)}`,
          `${IMAGE}:0.3.15`,
          `${IMAGE}:0.3`,
          `${IMAGE}:latest`,
        ],
      },
    });

    // Advance main with docs and non-bumping package.json metadata commits.
    await repo.commit("docs: update readme", { "README.md": "updated\n" });
    await repo.commit("chore: update package metadata", {
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        version: "0.3.15",
        private: true,
      }),
    });

    const behindSpy = createSpyAdapters({
      pending: false,
      hasRelease: async () => false,
    });
    const behind = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: behindSpy.changesets,
      github: behindSpy.github,
      registry: behindSpy.registry,
    });

    expect(behindSpy.calls.hasImage).toEqual([]);
    expect(behindSpy.calls.createRelease).toEqual([
      {
        version: "0.3.15",
        targetSha: releaseSha,
        notes: "- Recovered notes.\n",
      },
    ]);
    expect(behind).toEqual({
      outcome: "recovered-release",
      createdRelease: true,
      metadata: {
        published: true,
        sha: releaseSha,
        shortSha: releaseSha.slice(0, 7),
        version: "0.3.15",
        created: FIXED_CREATED,
        tags: [
          `${IMAGE}:sha-${releaseSha.slice(0, 7)}`,
          `${IMAGE}:0.3.15`,
          `${IMAGE}:0.3`,
          `${IMAGE}:latest`,
        ],
      },
    });
    expect(behind.metadata.tags).not.toContain(`${IMAGE}:edge`);
  });

  test("aborts missing-release recovery before createRelease when changelog notes are missing", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-recover-missing-notes-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    await repo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 0.3.14\n\n- Old.\n",
    });

    const spy = createSpyAdapters({
      pending: false,
      hasRelease: async () => false,
    });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: FIXED_CREATED,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/apps\/web\/CHANGELOG\.md has no "## 0\.3\.15" entry/);
    expect(spy.calls.createRelease).toEqual([]);
  });

  test("recovers a missing container image without reading CHANGELOG.md or recreating the GitHub Release", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-recover-image-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    // Intentionally omit apps/web/CHANGELOG.md to prove image-only recovery skips changelog extraction.
    const releaseSha = await repo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
    });

    const atHeadSpy = createSpyAdapters({
      pending: false,
      hasRelease: async () => true,
      hasImage: async () => false,
    });
    const atHead = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: atHeadSpy.changesets,
      github: atHeadSpy.github,
      registry: atHeadSpy.registry,
    });

    expect(atHeadSpy.calls.createRelease).toEqual([]);
    expect(atHead).toEqual({
      outcome: "recovered-image",
      createdRelease: false,
      metadata: {
        published: true,
        sha: releaseSha,
        shortSha: releaseSha.slice(0, 7),
        version: "0.3.15",
        created: FIXED_CREATED,
        tags: [
          `${IMAGE}:edge`,
          `${IMAGE}:sha-${releaseSha.slice(0, 7)}`,
          `${IMAGE}:0.3.15`,
          `${IMAGE}:0.3`,
          `${IMAGE}:latest`,
        ],
      },
    });

    await repo.commit("docs: after release", { "README.md": "later\n" });

    const behindSpy = createSpyAdapters({
      pending: false,
      hasRelease: async () => true,
      hasImage: async () => false,
    });
    const behind = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      changesets: behindSpy.changesets,
      github: behindSpy.github,
      registry: behindSpy.registry,
    });

    expect(behindSpy.calls.createRelease).toEqual([]);
    expect(behind).toEqual({
      outcome: "recovered-image",
      createdRelease: false,
      metadata: {
        published: true,
        sha: releaseSha,
        shortSha: releaseSha.slice(0, 7),
        version: "0.3.15",
        created: FIXED_CREATED,
        tags: [
          `${IMAGE}:sha-${releaseSha.slice(0, 7)}`,
          `${IMAGE}:0.3.15`,
          `${IMAGE}:0.3`,
          `${IMAGE}:latest`,
        ],
      },
    });
    expect(behind.metadata.tags).not.toContain(`${IMAGE}:edge`);
  });

  test("fails recovery when no first-parent commit introduced the working-tree version", async () => {
    const repo = await createGitRepoWithOrigin("openstudy-recover-uncommitted-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    await repo.writeFiles({
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "9.9.9" }),
    });
    const spy = createSpyAdapters({
      pending: false,
      hasRelease: async () => false,
    });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: process.env,
        created: FIXED_CREATED,
        changesets: spy.changesets,
        github: spy.github,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/9\.9\.9/);
    expect(spy.calls.createRelease).toEqual([]);
  });
});

describe("runRelease: production adapters and secret isolation", () => {
  test("production gh adapter handles gh api (200 / HTTP 404 / HTTP 502) and gh release create flags, notes file, and cleanup", async () => {
    const binDir = await createTempDir("openstudy-prod-gh-");
    const captureDir = await createTempDir("openstudy-prod-gh-capture-");
    const ghPath = join(binDir, "gh");
    const argsFile = join(captureDir, "create-args.txt");
    const notesCopyFile = join(captureDir, "captured-notes.md");
    const notesPathFile = join(captureDir, "notes-path.txt");
    const envFile = join(captureDir, "gh-env.txt");

    await Bun.write(
      ghPath,
      `#!/bin/sh
if [ "$1" = "api" ]; then
  printf 'api:%s:%s\\n' "$GH_TOKEN" "$GH_REPO" >> "${envFile}"
  case "$2" in
    repos/soodoh/openstudy/releases/tags/v0.3.14)
      echo '{"tag_name":"v0.3.14"}'
      exit 0
      ;;
    repos/soodoh/openstudy/releases/tags/v0.3.15)
      echo 'gh: Not Found (HTTP 404)' >&2
      exit 1
      ;;
    *)
      echo 'gh: Bad Gateway (HTTP 502)' >&2
      exit 1
      ;;
  esac
fi
if [ "$1" = "release" ] && [ "$2" = "create" ]; then
  printf 'create:%s:%s\\n' "$GH_TOKEN" "$GH_REPO" >> "${envFile}"
  printf '%s\\n' "$@" > "${argsFile}"
  prev=""
  for arg in "$@"; do
    if [ "$prev" = "--notes-file" ]; then
      printf '%s' "$arg" > "${notesPathFile}"
      cp "$arg" "${notesCopyFile}"
    fi
    prev="$arg"
  done
  exit 0
fi
exit 2
`,
    );
    Bun.spawnSync(["chmod", "+x", ghPath]);
    const envWithFakeGh = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` };

    // 1. Existing release (200) -> proceeds to registry check -> edge-only.
    const existingRepo = await createGitRepoWithOrigin("openstudy-gh-200-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    const existingSpy = createSpyAdapters({
      pending: false,
      hasImage: async () => true,
    });
    const existingRes = await runRelease({
      repoRoot: existingRepo.dir,
      env: envWithFakeGh,
      created: FIXED_CREATED,
      githubRepo: "soodoh/openstudy",
      githubToken: "gh-secret-tok",
      changesets: existingSpy.changesets,
      registry: existingSpy.registry,
    });
    expect(existingRes.outcome).toBe("edge-only");
    expect(existingSpy.calls.hasImage).toEqual(["0.3.14"]);

    // 2. Missing release (HTTP 404) -> recovers and calls gh release create with exact flags and notes.
    const missingRepo = await createGitRepoWithOrigin("openstudy-gh-404-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    const releaseSha = await missingRepo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
      "apps/web/CHANGELOG.md":
        "# openstudy\n\n## 0.3.15\n\n### Patch Changes\n\n- Fixed recovery.\n",
    });
    const missingSpy = createSpyAdapters({ pending: false });
    const recovered = await runRelease({
      repoRoot: missingRepo.dir,
      env: envWithFakeGh,
      created: FIXED_CREATED,
      githubRepo: "soodoh/openstudy",
      githubToken: "gh-secret-tok",
      changesets: missingSpy.changesets,
      registry: missingSpy.registry,
    });
    expect(recovered.outcome).toBe("recovered-release");
    expect(recovered.createdRelease).toBe(true);

    const recordedArgs = (await readFile(argsFile, "utf8")).trim().split("\n");
    const recordedNotesPath = await readFile(notesPathFile, "utf8");
    expect(recordedArgs).toEqual([
      "release",
      "create",
      "v0.3.15",
      "--repo",
      "soodoh/openstudy",
      "--target",
      releaseSha,
      "--notes-file",
      recordedNotesPath,
      "--generate-notes",
    ]);
    expect(await readFile(notesCopyFile, "utf8")).toBe("### Patch Changes\n\n- Fixed recovery.\n");
    expect(await Bun.file(recordedNotesPath).exists()).toBe(false);
    expect(await readFile(envFile, "utf8")).toContain("api:gh-secret-tok:soodoh/openstudy\n");
    expect(await readFile(envFile, "utf8")).toContain("create:gh-secret-tok:soodoh/openstudy\n");

    // 3. API failure (HTTP 502) throws.
    const errorRepo = await createGitRepoWithOrigin("openstudy-gh-502-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.16" }),
    });
    const errorSpy = createSpyAdapters({ pending: false });
    await expect(
      runRelease({
        repoRoot: errorRepo.dir,
        env: envWithFakeGh,
        created: FIXED_CREATED,
        githubRepo: "soodoh/openstudy",
        githubToken: "gh-secret-tok",
        changesets: errorSpy.changesets,
        registry: errorSpy.registry,
      }),
    ).rejects.toThrow(/502/);
  });

  test("production GHCR adapter normalizes repo, exchanges Basic auth pull token, sends manifest Accept header, and handles 200 / 404 / 500", async () => {
    const seen: {
      auth?: string | null;
      accept?: string | null;
      method?: string;
      scope?: string | null;
      service?: string | null;
    } = {};
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/token") {
          seen.auth = req.headers.get("authorization");
          seen.scope = url.searchParams.get("scope");
          seen.service = url.searchParams.get("service");
          return Response.json({ token: "pull-tok" });
        }
        if (url.pathname.startsWith("/v2/soodoh/openstudy/manifests/")) {
          seen.method = req.method;
          seen.accept = req.headers.get("accept");
          if (req.headers.get("authorization") !== "Bearer pull-tok") {
            return new Response(null, { status: 401 });
          }
          const tag = url.pathname.split("/").at(-1);
          if (tag === "0.3.14") return new Response(null, { status: 200 });
          if (tag === "0.3.15") return new Response(null, { status: 404 });
          return new Response(null, { status: 500 });
        }
        return new Response(null, { status: 404 });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;

      // 200 -> image exists -> edge-only
      const repo200 = await createGitRepoWithOrigin("openstudy-ghcr-200-", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      });
      const spy200 = createSpyAdapters({ pending: false, hasRelease: async () => true });
      const res200 = await runRelease({
        repoRoot: repo200.dir,
        env: process.env,
        image: "ghcr.io/Soodoh/OpenStudy",
        created: FIXED_CREATED,
        githubActor: "octocat",
        githubToken: "gh-tok",
        registryUrl: origin,
        changesets: spy200.changesets,
        github: spy200.github,
      });
      expect(res200.outcome).toBe("edge-only");
      expect(seen.service).toBe("ghcr.io");
      expect(seen.scope).toBe("repository:soodoh/openstudy:pull");
      expect(seen.auth).toBe(`Basic ${btoa("octocat:gh-tok")}`);
      expect(seen.method).toBe("HEAD");
      expect(seen.accept).toContain("application/vnd.oci.image.index.v1+json");
      expect(seen.accept).toContain("application/vnd.docker.distribution.manifest.list.v2+json");

      // 404 -> image missing -> recovered-image
      const repo404 = await createGitRepoWithOrigin("openstudy-ghcr-404-", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      });
      const releaseSha = await repo404.commit("chore: release", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
      });
      const spy404 = createSpyAdapters({ pending: false, hasRelease: async () => true });
      const res404 = await runRelease({
        repoRoot: repo404.dir,
        env: process.env,
        image: IMAGE,
        created: FIXED_CREATED,
        githubActor: "octocat",
        githubToken: "gh-tok",
        registryUrl: origin,
        changesets: spy404.changesets,
        github: spy404.github,
      });
      expect(res404.outcome).toBe("recovered-image");
      expect(res404.metadata.sha).toBe(releaseSha);
      expect(res404.metadata.version).toBe("0.3.15");

      // 500 -> throws
      const repo500 = await createGitRepoWithOrigin("openstudy-ghcr-500-", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.16" }),
      });
      const spy500 = createSpyAdapters({ pending: false, hasRelease: async () => true });
      await expect(
        runRelease({
          repoRoot: repo500.dir,
          env: process.env,
          image: IMAGE,
          created: FIXED_CREATED,
          githubActor: "octocat",
          githubToken: "gh-tok",
          registryUrl: origin,
          changesets: spy500.changesets,
          github: spy500.github,
        }),
      ).rejects.toThrow(/500/);
    } finally {
      server.stop(true);
    }
  });

  test("scrubs GH_TOKEN and GITHUB_TOKEN from changeset status, version-packages, and git while passing GH_TOKEN only to gh and GHCR", async () => {
    const realGit = Bun.which("git");
    const realBunx = Bun.which("bunx");
    if (!realGit || !realBunx) {
      throw new Error("Expected git and bunx on PATH.");
    }

    const binDir = await createTempDir("openstudy-scrub-bin-");
    const logDir = await createTempDir("openstudy-scrub-log-");
    const logFile = join(logDir, "env-audit.log");
    const statusPathFile = join(logDir, "status-path.txt");

    const writeWrapper = async (name: string, body: string) => {
      const fullPath = join(binDir, name);
      await Bun.write(fullPath, body);
      Bun.spawnSync(["chmod", "+x", fullPath]);
    };

    await writeWrapper(
      "git",
      `#!/bin/sh
printf 'git:%s:%s\\n' "\${GH_TOKEN+set}" "\${GITHUB_TOKEN+set}" >> "${logFile}"
exec "${realGit}" "$@"
`,
    );
    await writeWrapper(
      "bunx",
      `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --output=*) printf '%s' "\${arg#--output=}" > "${statusPathFile}" ;;
  esac
done
printf 'bunx:%s:%s\\n' "\${GH_TOKEN+set}" "\${GITHUB_TOKEN+set}" >> "${logFile}"
exec "${realBunx}" "$@"
`,
    );
    await writeWrapper(
      "gh",
      `#!/bin/sh
printf 'gh:%s:%s:%s:%s\\n' "$1" "$GH_TOKEN" "\${GITHUB_TOKEN+set}" "$GH_REPO" >> "${logFile}"
if [ "$1" = "api" ]; then
  echo '{"tag_name":"v0.2.0"}'
  exit 0
fi
exit 0
`,
    );

    const realConfig = await readFile(join(REPO_ROOT, ".changeset", "config.json"), "utf8");
    const repo = await createGitRepoWithOrigin("openstudy-scrub-repo-", {
      ".gitignore": "node_modules/\n",
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        packageManager: "bun@1.4.5",
        workspaces: ["apps/*"],
        scripts: {
          "version-packages": `sh -c 'printf "version-packages:%s:%s\\n" "\${GH_TOKEN+set}" "\${GITHUB_TOKEN+set}" >> "${logFile}"' && bunx --bun changeset version`,
        },
      }),
      "bun.lock": "{}\n",
      ".changeset/config.json": realConfig,
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        version: "0.1.0",
        private: true,
      }),
    });
    await symlink(join(REPO_ROOT, "node_modules"), join(repo.dir, "node_modules"));
    await repo.commit("feat: add release changeset", {
      ".changeset/bump.md": `---\n"openstudy": minor\n---\n\nMinor feature.\n`,
    });

    const dirtyEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GH_TOKEN: "top-secret-gh-token",
      GITHUB_TOKEN: "top-secret-github-token",
    };

    // 1. Fresh release path exercises bunx (changeset status), version-packages, git, and gh release create.
    const fresh = await runRelease({
      repoRoot: repo.dir,
      env: dirtyEnv,
      created: FIXED_CREATED,
      githubRepo: "soodoh/openstudy",
      githubToken: "top-secret-gh-token",
      githubActor: "octocat",
    });
    expect(fresh.outcome).toBe("fresh-release");
    const recordedStatusPath = await readFile(statusPathFile, "utf8");
    expect(await Bun.file(recordedStatusPath).exists()).toBe(false);

    // 2. No-pending path exercises bunx (changeset status), git, gh api, and GHCR token exchange.
    const ghcrAuth: { header: string | null } = { header: null };
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/token") {
          ghcrAuth.header = req.headers.get("authorization");
          return Response.json({ token: "pull-tok" });
        }
        return new Response(null, { status: 200 });
      },
    });
    try {
      const noPending = await runRelease({
        repoRoot: repo.dir,
        env: dirtyEnv,
        created: FIXED_CREATED,
        githubRepo: "soodoh/openstudy",
        githubToken: "top-secret-gh-token",
        githubActor: "octocat",
        registryUrl: `http://127.0.0.1:${server.port}`,
      });
      expect(noPending.outcome).toBe("edge-only");
    } finally {
      server.stop(true);
    }

    const lines = (await readFile(logFile, "utf8")).trim().split("\n");
    const gitLines = lines.filter((line) => line.startsWith("git:"));
    const bunxLines = lines.filter((line) => line.startsWith("bunx:"));
    const versionLines = lines.filter((line) => line.startsWith("version-packages:"));
    const ghLines = lines.filter((line) => line.startsWith("gh:"));

    expect(gitLines.length).toBeGreaterThan(0);
    expect(bunxLines.length).toBeGreaterThan(0);
    expect(versionLines).toEqual(["version-packages::"]);
    for (const line of gitLines) {
      expect(line).toBe("git::");
    }
    for (const line of bunxLines) {
      expect(line).toBe("bunx::");
    }
    expect(ghLines).toEqual([
      "gh:release:top-secret-gh-token::soodoh/openstudy",
      "gh:api:top-secret-gh-token::soodoh/openstudy",
    ]);
    expect(ghcrAuth.header).toBe(`Basic ${btoa("octocat:top-secret-gh-token")}`);
  });

  test("cleans up temp files when changeset status returns invalid JSON or gh release create fails", async () => {
    const binDir = await createTempDir("openstudy-cleanup-err-bin-");
    const captureDir = await createTempDir("openstudy-cleanup-err-cap-");
    const statusPathFile = join(captureDir, "status-path.txt");
    const notesPathFile = join(captureDir, "notes-path.txt");

    const bunxPath = join(binDir, "bunx");
    await Bun.write(
      bunxPath,
      `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --output=*)
      printf '%s' "\${arg#--output=}" > "${statusPathFile}"
      printf '{}' > "\${arg#--output=}"
      ;;
  esac
done
exit 0
`,
    );
    Bun.spawnSync(["chmod", "+x", bunxPath]);

    const ghPath = join(binDir, "gh");
    await Bun.write(
      ghPath,
      `#!/bin/sh
if [ "$1" = "api" ]; then
  echo 'gh: Not Found (HTTP 404)' >&2
  exit 1
fi
prev=""
for arg in "$@"; do
  if [ "$prev" = "--notes-file" ]; then
    printf '%s' "$arg" > "${notesPathFile}"
  fi
  prev="$arg"
done
echo 'gh: release creation failed' >&2
exit 1
`,
    );
    Bun.spawnSync(["chmod", "+x", ghPath]);

    const repo = await createGitRepoWithOrigin("openstudy-cleanup-err-repo-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      "apps/web/CHANGELOG.md": "# openstudy\n\n## 0.3.14\n\n- Entry.\n",
    });

    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
        created: FIXED_CREATED,
      }),
    ).rejects.toThrow(/releases array/);
    expect(await Bun.file(await readFile(statusPathFile, "utf8")).exists()).toBe(false);

    const spy = createSpyAdapters({ pending: false });
    await expect(
      runRelease({
        repoRoot: repo.dir,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
        created: FIXED_CREATED,
        githubRepo: "soodoh/openstudy",
        githubToken: "gh-secret",
        changesets: spy.changesets,
        registry: spy.registry,
      }),
    ).rejects.toThrow(/gh release create/);
    expect(await Bun.file(await readFile(notesPathFile, "utf8")).exists()).toBe(false);
  });
});

describe("run-release.ts, as the Release job runs it", () => {
  const SCRIPT = join(REPO_ROOT, "tooling/config/scripts/run-release.ts");

  async function writeFakeBunxNoPending(binDir: string): Promise<void> {
    const bunxPath = join(binDir, "bunx");
    await Bun.write(
      bunxPath,
      `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --output=*) printf '{"changesets":[],"releases":[]}' > "\${arg#--output=}" ;;
  esac
done
exit 0
`,
    );
    Bun.spawnSync(["chmod", "+x", bunxPath]);
  }

  test("appends the 6 formatted outputs to GITHUB_OUTPUT and logs a summary, or prints only the 6 lines to stdout when unset", async () => {
    const binDir = await createTempDir("openstudy-run-release-bin-");
    await writeFakeBunxNoPending(binDir);

    const repo = await createGitRepoWithOrigin("openstudy-run-release-cli-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.0.0" }),
    });
    const headSha = repo.head();
    const shortSha = headSha.slice(0, 7);
    const outputFile = join(repo.dir, "github-output.txt");
    const baseEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      IMAGE_NAME: IMAGE,
    };

    const withOutput = Bun.spawnSync([process.execPath, SCRIPT], {
      cwd: repo.dir,
      env: { ...baseEnv, GITHUB_OUTPUT: outputFile },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(withOutput.exitCode).toBe(0);
    expect(withOutput.stderr.toString()).toBe("");
    expect(withOutput.stdout.toString().trim()).toContain("edge-only");

    const fileLines = (await readFile(outputFile, "utf8")).trim().split("\n");
    expect(fileLines).toHaveLength(6);
    expect(fileLines[0]).toBe("published=false");
    expect(fileLines[1]).toBe(`sha=${headSha}`);
    expect(fileLines[2]).toBe(`short_sha=${shortSha}`);
    expect(fileLines[3]).toBe(`version=edge-${shortSha}`);
    expect(fileLines[4]).toMatch(/^created=\d{4}-\d{2}-\d{2}T/);
    expect(fileLines[5]).toBe(
      `tags_json=${JSON.stringify([`${IMAGE}:edge`, `${IMAGE}:sha-${shortSha}`])}`,
    );

    const withoutOutput = Bun.spawnSync([process.execPath, SCRIPT], {
      cwd: repo.dir,
      env: { ...baseEnv, GITHUB_OUTPUT: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(withoutOutput.exitCode).toBe(0);
    expect(withoutOutput.stderr.toString()).toBe("");

    const stdoutLines = withoutOutput.stdout.toString().trim().split("\n");
    expect(stdoutLines).toHaveLength(6);
    expect(stdoutLines[0]).toBe("published=false");
    expect(stdoutLines[1]).toBe(`sha=${headSha}`);
    expect(stdoutLines[2]).toBe(`short_sha=${shortSha}`);
    expect(stdoutLines[3]).toBe(`version=edge-${shortSha}`);
    expect(stdoutLines[4]).toMatch(/^created=\d{4}-\d{2}-\d{2}T/);
    expect(stdoutLines[5]).toBe(
      `tags_json=${JSON.stringify([`${IMAGE}:edge`, `${IMAGE}:sha-${shortSha}`])}`,
    );
  });

  test("ignores REGISTRY_URL from the environment so GH_TOKEN cannot be redirected", async () => {
    const binDir = await createTempDir("openstudy-run-release-reg-bin-");
    await writeFakeBunxNoPending(binDir);
    const ghPath = join(binDir, "gh");
    await Bun.write(ghPath, '#!/bin/sh\necho \'{"tag_name":"v0.3.14"}\'\nexit 0\n');
    Bun.spawnSync(["chmod", "+x", ghPath]);

    let decoyHits = 0;
    const decoyServer = Bun.serve({
      port: 0,
      fetch() {
        decoyHits += 1;
        return Response.json({ token: "decoy" });
      },
    });

    try {
      const repo = await createGitRepoWithOrigin("openstudy-run-release-reg-", {
        "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      });

      const proc = Bun.spawnSync([process.execPath, SCRIPT], {
        cwd: repo.dir,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          IMAGE_NAME: "127.0.0.1:1/soodoh/openstudy",
          GH_REPO: "soodoh/openstudy",
          GH_TOKEN: "gh-secret",
          GITHUB_ACTOR: "octocat",
          REGISTRY_URL: `http://127.0.0.1:${decoyServer.port}`,
          GITHUB_OUTPUT: "",
        },
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(proc.exitCode).not.toBe(0);
      expect(proc.stderr.toString()).toContain("127.0.0.1:1");
      expect(decoyHits).toBe(0);
    } finally {
      decoyServer.stop(true);
    }
  });
});

// Keep retained suites temporarily until all slices are complete
describe("pin-previous-release.ts, as the Release job runs it", () => {
  const SCRIPT = join(REPO_ROOT, "tooling/config/scripts/pin-previous-release.ts");
  const PIN_PATH = "tooling/config/src/container-smoke/previous-release.ts";
  const OLD_DIGEST = `sha256:${"a".repeat(64)}`;
  const NEW_DIGEST = `sha256:${"b".repeat(64)}`;

  async function committedPinAt(tag: string, digest: string): Promise<string> {
    const committed = await readFile(join(REPO_ROOT, PIN_PATH), "utf8");
    return committed
      .replace(/tag: "[^"]*",/, () => `tag: "${tag}",`)
      .replace(/digest: "sha256:[^"]*",/, () => `digest: "${digest}",`);
  }

  async function pin(current: string, version: string, digest: string) {
    const repoDir = await createTempDir("openstudy-release-pin-test-");
    const pinFile = join(repoDir, PIN_PATH);
    await Bun.write(pinFile, current);
    const proc = Bun.spawnSync([process.execPath, SCRIPT], {
      cwd: repoDir,
      env: { ...process.env, RELEASE_VERSION: version, RELEASE_DIGEST: digest },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: proc.exitCode,
      stderr: proc.stderr.toString(),
      pinFile,
      source: await readFile(pinFile, "utf8"),
    };
  }

  test.each([
    ["0.4.0", "0.4.1"],
    ["0.9.0", "0.10.0"],
    ["0.10.0", "1.0.0"],
    ["0.4.1", "0.4.1"],
  ])("moves the pin from %s to the %s release and its digest", async (from, to) => {
    const result = await pin(await committedPinAt(from, OLD_DIGEST), to, NEW_DIGEST);

    expect(result.exitCode).toBe(0);
    expect(result.source).toBe(await committedPinAt(to, NEW_DIGEST));
    const { PREVIOUS_RELEASE } = await import(result.pinFile);
    expect(PREVIOUS_RELEASE).toEqual({
      repository: IMAGE,
      tag: to,
      digest: NEW_DIGEST,
    });
  });

  test("strips SemVer build metadata before writing the pinned tag", async () => {
    const result = await pin(
      await committedPinAt("0.4.0", OLD_DIGEST),
      "0.4.1+build.1",
      NEW_DIGEST,
    );

    expect(result.exitCode).toBe(0);
    expect(result.source).toBe(await committedPinAt("0.4.1", NEW_DIGEST));
  });

  test.each([
    ["an older release, as when an old run is re-run", "0.3.9"],
    ["a prerelease, which is not the latest release", "1.0.0-rc.1"],
  ])("leaves the pin alone for %s", async (_label, version) => {
    const current = await committedPinAt("0.10.0", OLD_DIGEST);

    const result = await pin(current, version, NEW_DIGEST);

    expect(result.exitCode).toBe(0);
    expect(result.source).toBe(current);
  });

  test.each([
    ["no version", "", NEW_DIGEST],
    ["a digest that is not a sha256", "0.4.1", "null"],
  ])("fails without touching the pin given %s", async (_label, version, digest) => {
    const current = await committedPinAt("0.4.0", OLD_DIGEST);

    const result = await pin(current, version, digest);

    expect(result.exitCode).not.toBe(0);
    expect(result.source).toBe(current);
  });

  test("fails when the pin file no longer has the fields it rewrites", async () => {
    const result = await pin("export const PREVIOUS_RELEASE = pins.latest;\n", "0.4.1", NEW_DIGEST);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("previous-release.ts");
  });
});

describe("Changesets configuration & versioning", () => {
  test("validates repo .changeset/config.json anchors solely on openstudy with privatePackages version & tag", async () => {
    const violations = await validateChangesetsConfig(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  test("versions only openstudy, commits and pushes, and writes apps/web/CHANGELOG.md via real @changesets/cli", async () => {
    const realConfig = await readFile(join(REPO_ROOT, ".changeset", "config.json"), "utf8");
    const repo = await createGitRepoWithOrigin("openstudy-changesets-e2e-", {
      ".gitignore": "node_modules/\n",
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        packageManager: "bun@1.4.5",
        workspaces: ["apps/*", "packages/*", "tooling/*"],
        scripts: { "version-packages": "bunx --bun changeset version" },
      }),
      "bun.lock": "{}\n",
      ".changeset/config.json": realConfig,
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        version: "0.0.0",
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
    });
    await symlink(join(REPO_ROOT, "node_modules"), join(repo.dir, "node_modules"));
    await repo.commit("feat: add container release changeset", {
      ".changeset/release.md": `---\n"openstudy": minor\n---\n\nAdd deployable multi-arch container image.\n`,
    });

    const spy = createSpyAdapters();
    const result = await runRelease({
      repoRoot: repo.dir,
      env: process.env,
      created: FIXED_CREATED,
      github: spy.github,
      registry: spy.registry,
    });

    const webPkg = JSON.parse(await readFile(join(repo.dir, "apps/web/package.json"), "utf8")) as {
      version: string;
    };
    const landingPkg = JSON.parse(
      await readFile(join(repo.dir, "apps/landing/package.json"), "utf8"),
    ) as { version: string };
    const domainPkg = JSON.parse(
      await readFile(join(repo.dir, "packages/domain/package.json"), "utf8"),
    ) as { version: string };
    expect(webPkg.version).toBe("0.1.0");
    expect(landingPkg.version).toBe("0.0.0");
    expect(domainPkg.version).toBe("0.0.0");

    const pushedSha = repo.originHead();
    expect(result.outcome).toBe("fresh-release");
    expect(result.metadata.version).toBe("0.1.0");
    expect(result.metadata.sha).toBe(pushedSha);
    expect(result.metadata.tags).toEqual([
      `${IMAGE}:edge`,
      `${IMAGE}:sha-${pushedSha.slice(0, 7)}`,
      `${IMAGE}:0.1.0`,
      `${IMAGE}:0.1`,
      `${IMAGE}:latest`,
    ]);
    expect(spy.calls.createRelease).toHaveLength(1);
    expect(spy.calls.createRelease[0]?.version).toBe("0.1.0");
    expect(spy.calls.createRelease[0]?.targetSha).toBe(pushedSha);
    expect(spy.calls.createRelease[0]?.notes).toContain(
      "Add deployable multi-arch container image.",
    );
  });
});

describe("GHCR release workflow validation", () => {
  test("validates .github/workflows/release.yml parses cleanly and enforces single-step release pipeline, native multi-arch, and manifest merge rules", async () => {
    const violations = await validateReleaseWorkflow(REPO_ROOT);
    expect(violations).toEqual([]);
  });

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
    [
      "runs without the release environment",
      "    environment:\n      name: release\n      deployment: false\n    # Only after CI passed",
      "    environment:\n      name: other\n      deployment: false\n    # Only after CI passed",
      "environment",
    ],
    [
      "drops packages: read permission",
      "    permissions:\n      contents: write\n      packages: read",
      "    permissions:\n      contents: write",
      "packages: read",
    ],
    [
      "uses a shallow checkout",
      "          fetch-depth: 0",
      "          fetch-depth: 1",
      "fetch-depth: 0",
    ],
    [
      "skips run-release.ts",
      "run: bun tooling/config/scripts/run-release.ts",
      "run: echo skipped",
      "run-release.ts",
    ],
    [
      "swallows a failed run-release.ts command",
      "run: bun tooling/config/scripts/run-release.ts",
      "run: bun tooling/config/scripts/run-release.ts || true",
      "run-release.ts",
    ],
    [
      "continues after a failed run-release.ts step",
      "run: bun tooling/config/scripts/run-release.ts",
      "continue-on-error: true\n        run: bun tooling/config/scripts/run-release.ts",
      "run-release.ts",
    ],
    [
      "omits GH_TOKEN from run-release.ts",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n",
      "",
      "GH_TOKEN",
    ],
    [
      "omits GH_REPO from run-release.ts",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "          GH_REPO: ${{ github.repository }}\n",
      "",
      "GH_REPO",
    ],
    [
      "omits GITHUB_ACTOR from run-release.ts",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "          GITHUB_ACTOR: ${{ github.actor }}\n",
      "",
      "GITHUB_ACTOR",
    ],
    [
      "omits IMAGE_NAME from run-release.ts",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "          IMAGE_NAME: ${{ env.IMAGE_NAME }}\n",
      "",
      "IMAGE_NAME",
    ],
    [
      "unwires a release job output from the run-release.ts step",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "      published: ${{ steps.release.outputs.published }}",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "      published: ${{ steps.other.outputs.published }}",
      "published",
    ],
  ])("rejects a release job that %s", async (_label, find, replacement, expected) => {
    expect(await validateEditedWorkflow(find, replacement)).toEqual([
      expect.stringContaining(expected),
    ]);
  });

  test.each([
    ["has no job moving the upgrade test's pin", "  pin-upgrade-test:", "  something-else:"],
    ["pins before the image is published", "needs: [release, merge-manifest]", "needs: [release]"],
    ["pins an image that is not a release", "needs.release.outputs.published == 'true'", "true"],
    [
      "reads the version from somewhere other than release",
      "      - name: Move the pin\n        env:\n          RELEASE_VERSION:",
      "      - name: Move the pin\n        env:\n          RELEASE_VERSION: 0.0.1 #",
    ],
    [
      "reads the digest from somewhere other than merge-manifest",
      "needs.merge-manifest.outputs.digest",
      "needs.other.outputs.digest",
    ],
    [
      "runs without the release environment",
      "  pin-upgrade-test:\n    name: Pin Upgrade Test to Release\n    needs: [release, merge-manifest]\n    if: needs.release.outputs.published == 'true'\n    # For RELEASE_DEPLOY_KEY, as in the release job.\n    environment:\n      name: release",
      "  pin-upgrade-test:\n    name: Pin Upgrade Test to Release\n    needs: [release, merge-manifest]\n    if: needs.release.outputs.published == 'true'\n    environment:\n      name: other",
    ],
    ["never runs the pin script", "bun tooling/config/scripts/pin-previous-release.ts", "true"],
    ["never pushes the moved pin", '{VERSION}"\n          git push origin HEAD:main', '{VERSION}"'],
    [
      "ignores a failed pin",
      "run: bun tooling/config/scripts/pin-previous-release.ts",
      "continue-on-error: true\n        run: bun tooling/config/scripts/pin-previous-release.ts",
    ],
  ])("rejects a workflow that %s", async (_label, find, replacement) => {
    expect(await validateEditedWorkflow(find, replacement)).toEqual([
      expect.stringContaining("pin-upgrade-test"),
    ]);
  });

  test("rejects a merge-manifest job that does not expose the image index digest", async () => {
    expect(
      await validateEditedWorkflow("    outputs:\n      digest:", "    outputs:\n      other:"),
    ).toEqual([expect.stringContaining("digest")]);
  });
});

describe("Dockerfile & container contract validation", () => {
  test("validates root Dockerfile and .dockerignore enforce turbo prune, oven/bun:1-slim, non-root numeric UID/GID, /data volume, and thin Bun entrypoint", async () => {
    const violations = await validateDockerfile(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});
