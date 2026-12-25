import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateChangesetsConfig,
  validateDockerfile,
  validateReleaseWorkflow,
} from "./release-contracts";
import {
  computeReleaseMetadata,
  containerImageExists,
  extractReleaseNotes,
  findVersionCommit,
  githubReleaseExists,
  resolveReleaseDecision,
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

const IMAGE = "ghcr.io/soodoh/openstudy";
const SHA = "abcdef1234567890abcdef1234567890abcdef12";

describe("resolveReleaseDecision", () => {
  const RELEASE_SHA = "1111111111111111111111111111111111111111";
  const HEAD_SHA = "2222222222222222222222222222222222222222";

  function unexpected(label: string) {
    return async () => {
      throw new Error(`Unexpected call to ${label}`);
    };
  }

  test("publishes a fresh bumped version at HEAD with edge and release creation", async () => {
    const decision = await resolveReleaseDecision({
      pending: true,
      changed: true,
      beforeVersion: "0.3.14",
      afterVersion: "0.3.15",
      headSha: HEAD_SHA,
      hasGitHubRelease: unexpected("hasGitHubRelease"),
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: unexpected("findVersionCommit"),
    });

    expect(decision).toEqual({
      version: "0.3.15",
      sha: HEAD_SHA,
      includeEdge: true,
      createRelease: true,
    });
  });

  test("publishes edge-only when pending changesets produced no version bump", async () => {
    const unchanged = await resolveReleaseDecision({
      pending: true,
      changed: false,
      beforeVersion: "0.3.14",
      afterVersion: "0.3.14",
      headSha: HEAD_SHA,
      hasGitHubRelease: unexpected("hasGitHubRelease"),
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: unexpected("findVersionCommit"),
    });
    const sameVersion = await resolveReleaseDecision({
      pending: true,
      changed: true,
      beforeVersion: "0.3.14",
      afterVersion: "0.3.14",
      headSha: HEAD_SHA,
      hasGitHubRelease: unexpected("hasGitHubRelease"),
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: unexpected("findVersionCommit"),
    });

    const expected = { version: "", sha: HEAD_SHA, includeEdge: true, createRelease: false };
    expect(unchanged).toEqual(expected);
    expect(sameVersion).toEqual(expected);
  });

  test("publishes edge-only for placeholder version 0.0.0 without remote lookups", async () => {
    const decision = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.0.0",
      afterVersion: "0.0.0",
      headSha: HEAD_SHA,
      hasGitHubRelease: unexpected("hasGitHubRelease"),
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: unexpected("findVersionCommit"),
    });

    expect(decision).toEqual({
      version: "",
      sha: HEAD_SHA,
      includeEdge: true,
      createRelease: false,
    });
  });

  test("publishes edge-only when no changesets are pending and both release and image exist", async () => {
    const decision = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.3.14",
      afterVersion: "0.3.14",
      headSha: HEAD_SHA,
      hasGitHubRelease: async (version) => version === "0.3.14",
      hasContainerImage: async (version) => version === "0.3.14",
      findVersionCommit: unexpected("findVersionCommit"),
    });

    expect(decision).toEqual({
      version: "",
      sha: HEAD_SHA,
      includeEdge: true,
      createRelease: false,
    });
  });

  test("recovers a missing GitHub Release at HEAD with edge and release creation", async () => {
    const decision = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.3.15",
      afterVersion: "0.3.15",
      headSha: RELEASE_SHA,
      hasGitHubRelease: async () => false,
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: async () => RELEASE_SHA,
    });

    expect(decision).toEqual({
      version: "0.3.15",
      sha: RELEASE_SHA,
      includeEdge: true,
      createRelease: true,
    });
  });

  test("recovers a missing GitHub Release behind HEAD without moving edge backwards", async () => {
    const decision = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.3.15",
      afterVersion: "0.3.15",
      headSha: HEAD_SHA,
      hasGitHubRelease: async () => false,
      hasContainerImage: unexpected("hasContainerImage"),
      findVersionCommit: async () => RELEASE_SHA,
    });

    expect(decision).toEqual({
      version: "0.3.15",
      sha: RELEASE_SHA,
      includeEdge: false,
      createRelease: true,
    });
  });

  test("recovers a missing container image after GitHub Release already exists without recreating the release", async () => {
    const atHead = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.3.15",
      afterVersion: "0.3.15",
      headSha: RELEASE_SHA,
      hasGitHubRelease: async () => true,
      hasContainerImage: async () => false,
      findVersionCommit: async () => RELEASE_SHA,
    });
    const behindHead = await resolveReleaseDecision({
      pending: false,
      changed: false,
      beforeVersion: "0.3.15",
      afterVersion: "0.3.15",
      headSha: HEAD_SHA,
      hasGitHubRelease: async () => true,
      hasContainerImage: async () => false,
      findVersionCommit: async () => RELEASE_SHA,
    });

    expect(atHead).toEqual({
      version: "0.3.15",
      sha: RELEASE_SHA,
      includeEdge: true,
      createRelease: false,
    });
    expect(behindHead).toEqual({
      version: "0.3.15",
      sha: RELEASE_SHA,
      includeEdge: false,
      createRelease: false,
    });
  });
});

async function createGitRepo(
  prefix: string,
  files: Record<string, string>,
): Promise<{
  dir: string;
  head: () => string;
  commit: (message: string, updates?: Record<string, string>) => Promise<string>;
}> {
  const dir = await createTempDir(prefix);
  const runGit = (args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd: dir,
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

  runGit(["init", "-b", "main"]);
  runGit(["config", "user.name", "OpenStudy Test"]);
  runGit(["config", "user.email", "test@openstudy.invalid"]);
  await writeFiles(files);
  runGit(["add", "."]);
  runGit(["commit", "-m", "chore: initial"]);
  return {
    dir,
    head: () => runGit(["rev-parse", "HEAD"]),
    async commit(message, updates = {}) {
      await writeFiles(updates);
      runGit(["add", "."]);
      runGit(["commit", "-m", message]);
      return runGit(["rev-parse", "HEAD"]);
    },
  };
}

describe("release recovery lookups", () => {
  test("findVersionCommit returns the release commit when it is HEAD or behind later commits", async () => {
    const repo = await createGitRepo("openstudy-release-lookup-test-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
      "README.md": "v0.3.14\n",
    });
    const releaseSha = await repo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
    });
    expect(findVersionCommit(repo.dir, "0.3.15")).toBe(releaseSha);

    await repo.commit("chore: update docs", { "README.md": "docs\n" });
    await repo.commit("chore: update package metadata", {
      "apps/web/package.json": JSON.stringify({
        name: "openstudy",
        version: "0.3.15",
        private: true,
      }),
    });
    expect(findVersionCommit(repo.dir, "0.3.15")).toBe(releaseSha);
    expect(() => findVersionCommit(repo.dir, "9.9.9")).toThrow(/9\.9\.9/);
  });

  test("githubReleaseExists distinguishes existing release, HTTP 404, and API errors", async () => {
    const binDir = await createTempDir("openstudy-fake-gh-");
    const ghPath = join(binDir, "gh");
    await Bun.write(
      ghPath,
      `#!/bin/sh
case "$1:$2" in
  api:repos/soodoh/openstudy/releases/tags/v0.3.14)
    echo '{"tag_name":"v0.3.14"}'
    exit 0
    ;;
  api:repos/soodoh/openstudy/releases/tags/v0.3.15)
    echo 'gh: Not Found (HTTP 404)' >&2
    exit 1
    ;;
  *)
    echo 'gh: Bad Gateway (HTTP 502)' >&2
    exit 1
    ;;
esac
`,
    );
    Bun.spawnSync(["chmod", "+x", ghPath]);
    const pathWithFakeGh = `${binDir}:${process.env.PATH ?? ""}`;

    expect(
      githubReleaseExists({
        repo: "soodoh/openstudy",
        version: "0.3.14",
        env: { ...process.env, PATH: pathWithFakeGh },
      }),
    ).toBe(true);
    expect(
      githubReleaseExists({
        repo: "soodoh/openstudy",
        version: "0.3.15",
        env: { ...process.env, PATH: pathWithFakeGh },
      }),
    ).toBe(false);
    expect(() =>
      githubReleaseExists({
        repo: "soodoh/openstudy",
        version: "0.3.16",
        env: { ...process.env, PATH: pathWithFakeGh },
      }),
    ).toThrow(/502/);
  });

  test("containerImageExists exchanges a pull token and distinguishes 200, 404, and registry errors", async () => {
    const seen: {
      auth?: string | null;
      accept?: string | null;
      method?: string;
      scope?: string | null;
    } = {};
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/token") {
          seen.auth = req.headers.get("authorization");
          seen.scope = url.searchParams.get("scope");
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
      expect(
        await containerImageExists({
          image: "ghcr.io/Soodoh/OpenStudy",
          tag: "0.3.14",
          actor: "octocat",
          token: "gh-tok",
          registryUrl: origin,
        }),
      ).toBe(true);
      expect(seen.scope).toBe("repository:soodoh/openstudy:pull");
      expect(seen.auth).toBe(`Basic ${btoa("octocat:gh-tok")}`);
      expect(seen.method).toBe("HEAD");
      expect(seen.accept).toContain("application/vnd.oci.image.index.v1+json");

      expect(
        await containerImageExists({
          image: IMAGE,
          tag: "0.3.15",
          actor: "octocat",
          token: "gh-tok",
          registryUrl: origin,
        }),
      ).toBe(false);

      await expect(
        containerImageExists({
          image: IMAGE,
          tag: "0.3.16",
          actor: "octocat",
          token: "gh-tok",
          registryUrl: origin,
        }),
      ).rejects.toThrow(/500/);
    } finally {
      server.stop(true);
    }
  });
});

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

  test("omits edge when recovering a release commit behind main's tip", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      releaseVersion: "0.4.2",
      includeEdge: false,
    });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("0.4.2");
    expect(meta.tags).toEqual([
      `${IMAGE}:sha-abcdef1`,
      `${IMAGE}:0.4.2`,
      `${IMAGE}:0.4`,
      `${IMAGE}:latest`,
    ]);
    expect(meta.tags).not.toContain(`${IMAGE}:edge`);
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

describe("detect-release.ts and compute-release-metadata.ts, as the Release job runs them", () => {
  const DETECT_SCRIPT = join(REPO_ROOT, "tooling/config/scripts/detect-release.ts");
  const META_SCRIPT = join(REPO_ROOT, "tooling/config/scripts/compute-release-metadata.ts");

  function runScript(script: string, cwd: string, env: Record<string, string | undefined>) {
    const proc = Bun.spawnSync([process.execPath, script], {
      cwd,
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: proc.exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
  }

  test("detect-release.ts writes outputs for fresh bump, edge-only, and missing-release recovery", async () => {
    const placeholderRepo = await createGitRepo("openstudy-detect-placeholder-test-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.0.0" }),
    });
    const placeholderOutput = join(placeholderRepo.dir, "github-output.txt");
    const placeholder = runScript(DETECT_SCRIPT, placeholderRepo.dir, {
      PENDING: "false",
      CHANGED: "",
      BEFORE_VERSION: "0.0.0",
      GITHUB_OUTPUT: placeholderOutput,
    });
    expect(placeholder.exitCode).toBe(0);
    expect(await readFile(placeholderOutput, "utf8")).toBe(
      `version=\nsha=${placeholderRepo.head()}\ninclude_edge=true\ncreate_release=false\n`,
    );

    const repo = await createGitRepo("openstudy-detect-release-test-", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.14" }),
    });
    const releaseSha = await repo.commit("chore: release", {
      "apps/web/package.json": JSON.stringify({ name: "openstudy", version: "0.3.15" }),
    });
    const outputFile = join(repo.dir, "github-output.txt");

    const fresh = runScript(DETECT_SCRIPT, repo.dir, {
      PENDING: "true",
      CHANGED: "true",
      BEFORE_VERSION: "0.3.14",
      GITHUB_OUTPUT: outputFile,
    });
    expect(fresh.exitCode).toBe(0);
    expect(await readFile(outputFile, "utf8")).toBe(
      `version=0.3.15\nsha=${releaseSha}\ninclude_edge=true\ncreate_release=true\n`,
    );

    await Bun.write(outputFile, "");
    const unchanged = runScript(DETECT_SCRIPT, repo.dir, {
      PENDING: "true",
      CHANGED: "false",
      BEFORE_VERSION: "0.3.15",
      GITHUB_OUTPUT: outputFile,
    });
    expect(unchanged.exitCode).toBe(0);
    expect(await readFile(outputFile, "utf8")).toBe(
      `version=\nsha=${releaseSha}\ninclude_edge=true\ncreate_release=false\n`,
    );

    const binDir = await createTempDir("openstudy-detect-gh-");
    const ghPath = join(binDir, "gh");
    await Bun.write(ghPath, "#!/bin/sh\necho 'gh: Not Found (HTTP 404)' >&2\nexit 1\n");
    Bun.spawnSync(["chmod", "+x", ghPath]);
    const recoveryEnv = {
      PENDING: "false",
      CHANGED: "",
      BEFORE_VERSION: "0.3.15",
      GH_REPO: "soodoh/openstudy",
      GH_TOKEN: "gh-tok",
      GITHUB_ACTOR: "octocat",
      IMAGE_NAME: IMAGE,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: outputFile,
    };

    await Bun.write(outputFile, "");
    const recoveredAtHead = runScript(DETECT_SCRIPT, repo.dir, recoveryEnv);
    expect(recoveredAtHead.exitCode).toBe(0);
    expect(await readFile(outputFile, "utf8")).toBe(
      `version=0.3.15\nsha=${releaseSha}\ninclude_edge=true\ncreate_release=true\n`,
    );

    await repo.commit("docs: later commit", { "README.md": "after release\n" });
    await Bun.write(outputFile, "");
    const recoveredBehindHead = runScript(DETECT_SCRIPT, repo.dir, recoveryEnv);
    expect(recoveredBehindHead.exitCode).toBe(0);
    expect(await readFile(outputFile, "utf8")).toBe(
      `version=0.3.15\nsha=${releaseSha}\ninclude_edge=false\ncreate_release=true\n`,
    );
  });

  test("compute-release-metadata.ts honors INCLUDE_EDGE=false and rejects invalid values", async () => {
    const dir = await createTempDir("openstudy-meta-script-test-");
    const omitted = runScript(META_SCRIPT, dir, {
      IMAGE_NAME: IMAGE,
      RELEASE_SHA: SHA,
      RELEASE_VERSION: "0.3.15",
      INCLUDE_EDGE: "false",
      GITHUB_OUTPUT: "",
    });
    expect(omitted.exitCode).toBe(0);
    expect(omitted.stdout).toContain(
      `tags_json=${JSON.stringify([`${IMAGE}:sha-abcdef1`, `${IMAGE}:0.3.15`, `${IMAGE}:0.3`, `${IMAGE}:latest`])}`,
    );

    const invalid = runScript(META_SCRIPT, dir, {
      IMAGE_NAME: IMAGE,
      RELEASE_SHA: SHA,
      RELEASE_VERSION: "0.3.15",
      INCLUDE_EDGE: "no",
      GITHUB_OUTPUT: "",
    });
    expect(invalid.exitCode).not.toBe(0);
    expect(invalid.stderr).toContain("INCLUDE_EDGE");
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

describe("pin-previous-release.ts, as the Release job runs it", () => {
  const SCRIPT = join(REPO_ROOT, "tooling/config/scripts/pin-previous-release.ts");
  const PIN_PATH = "tooling/config/src/container-smoke/previous-release.ts";
  const OLD_DIGEST = `sha256:${"a".repeat(64)}`;
  const NEW_DIGEST = `sha256:${"b".repeat(64)}`;

  /** The committed pin file, with a fixed release in place of whichever one it names today. */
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
    // A rebuilt image keeps the version and changes the digest.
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

  test.each([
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
      "skips detect-release.ts",
      "run: bun tooling/config/scripts/detect-release.ts",
      "run: echo skipped",
      "detect-release.ts",
    ],
    [
      "ignores a failed detect-release.ts step",
      "run: bun tooling/config/scripts/detect-release.ts",
      "continue-on-error: true\n        run: bun tooling/config/scripts/detect-release.ts",
      "detect-release.ts",
    ],
    [
      "drops recovery release notes extraction",
      `      - name: Extract release notes for recovery\n        if: steps.version.outputs.create_release == 'true' && steps.commit.outputs.changed != 'true'\n        run: ${EXTRACT}\n\n`,
      "",
      "recovery",
    ],
    [
      "continues after a failed recovery extraction step",
      `      - name: Extract release notes for recovery\n        if: steps.version.outputs.create_release == 'true' && steps.commit.outputs.changed != 'true'\n        run: ${EXTRACT}`,
      `      - name: Extract release notes for recovery\n        if: steps.version.outputs.create_release == 'true' && steps.commit.outputs.changed != 'true'\n        continue-on-error: true\n        run: ${EXTRACT}`,
      "extract-release-notes.ts",
    ],
    [
      "guards Create GitHub Release with version instead of create_release",
      "      - name: Create GitHub Release\n        if: steps.version.outputs.create_release == 'true'",
      "      - name: Create GitHub Release\n        if: steps.version.outputs.version != ''",
      "create_release",
    ],
    [
      "drops INCLUDE_EDGE from metadata computation",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
      "          INCLUDE_EDGE: ${{ steps.version.outputs.include_edge }}\n",
      "",
      "INCLUDE_EDGE",
    ],
    [
      "removes compute-release-metadata.ts",
      "run: bun tooling/config/scripts/compute-release-metadata.ts",
      "run: echo skipped",
      "compute-release-metadata.ts",
    ],
  ])("rejects a release job that %s", async (_label, find, replacement, expected) => {
    expect(await validateEditedWorkflow(find, replacement)).toEqual([
      expect.stringContaining(expected),
    ]);
  });
});

describe("Dockerfile & container contract validation", () => {
  test("validates root Dockerfile and .dockerignore enforce turbo prune, oven/bun:1-slim, non-root numeric UID/GID, /data volume, and thin Bun entrypoint", async () => {
    const violations = await validateDockerfile(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});
