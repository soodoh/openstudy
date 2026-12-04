import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateChangesetsConfig,
  validateDockerfile,
  validateReleaseWorkflow,
} from "./release-contracts";
import { computeReleaseMetadata, runReleaseTag } from "./release-pipeline";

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
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      published: false,
      publishedPackagesJson: "[]",
    });

    expect(meta.published).toBe(false);
    expect(meta.shortSha).toBe("abcdef1");
    expect(meta.version).toBe("edge-abcdef1");
    expect(meta.tags).toEqual([`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`]);
  });

  test("tags a 0.y.z stable release with x.y.z, x.y, latest, edge, and sha-<short> while omitting major-only 0", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      published: true,
      publishedPackagesJson: JSON.stringify([{ name: "openstudy", version: "0.4.2" }]),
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
      published: true,
      publishedPackagesJson: JSON.stringify([{ name: "openstudy", version: "1.2.3" }]),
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
      published: true,
      publishedPackagesJson: JSON.stringify([{ name: "openstudy", version: "1.0.0-rc.1" }]),
    });

    expect(meta.published).toBe(true);
    expect(meta.version).toBe("1.0.0-rc.1");
    expect(meta.tags).toEqual([`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`, `${IMAGE}:1.0.0-rc.1`]);
    expect(meta.tags).not.toContain(`${IMAGE}:latest`);
    expect(meta.tags).not.toContain(`${IMAGE}:1.0`);
    expect(meta.tags).not.toContain(`${IMAGE}:1`);
  });

  test("treats published=true without an openstudy package entry as non-release edge push", () => {
    const meta = computeReleaseMetadata({
      image: IMAGE,
      sha: SHA,
      published: true,
      publishedPackagesJson: JSON.stringify([{ name: "@openstudy/other", version: "0.1.0" }]),
    });

    expect(meta.published).toBe(false);
    expect(meta.version).toBe("edge-abcdef1");
    expect(meta.tags).toEqual([`${IMAGE}:edge`, `${IMAGE}:sha-abcdef1`]);
  });

  test("rejects invalid git SHAs and invalid semver versions", () => {
    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: "not-a-sha!",
        published: false,
        publishedPackagesJson: "[]",
      }),
    ).toThrow(/SHA/i);

    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: SHA,
        published: true,
        publishedPackagesJson: JSON.stringify([{ name: "openstudy", version: "0.0.0" }]),
      }),
    ).toThrow(/0\.0\.0/);

    expect(() =>
      computeReleaseMetadata({
        image: IMAGE,
        sha: SHA,
        published: true,
        publishedPackagesJson: JSON.stringify([{ name: "openstudy", version: "v1.2" }]),
      }),
    ).toThrow(/semver/i);
  });
});

describe("Changesets configuration & release tagging", () => {
  test("validates repo .changeset/config.json anchors solely on openstudy with privatePackages version & tag", async () => {
    const violations = await validateChangesetsConfig(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  test("versions openstudy, writes apps/web/CHANGELOG.md, skips 0.0.0 placeholder, and emits openstudy@x.y.z tag without npm publish", async () => {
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

    // 1. Placeholder 0.0.0 must not create a git tag.
    const placeholderOutput = join(repoDir, "output-000.ndjson");
    const placeholderResult = await runReleaseTag({
      repoRoot: repoDir,
      changesetBin,
      outputFile: placeholderOutput,
      env: process.env,
    });
    expect(placeholderResult.skippedPlaceholder).toBe(true);
    expect(placeholderResult.exitCode).toBe(0);
    expect(runGit(["tag", "-l"])).toBe("");
    expect(await readFile(placeholderOutput, "utf8")).toBe("");

    // 2. Add a minor changeset for openstudy and run `changeset version`.
    await Bun.write(
      join(repoDir, ".changeset", "initial-release.md"),
      `---\n"openstudy": minor\n---\n\nAdd deployable multi-arch container image.\n`,
    );

    const versionProc = Bun.spawnSync([process.execPath, changesetBin, "version"], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(versionProc.exitCode).toBe(0);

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

    runGit(["add", "."]);
    runGit(["commit", "-m", "chore(release): version packages"]);

    // 3. Run release tag -> creates openstudy@0.1.0 tag and writes CHANGESETS_OUTPUT NDJSON.
    const releaseOutput = join(repoDir, "output-010.ndjson");
    const tagResult = await runReleaseTag({
      repoRoot: repoDir,
      changesetBin,
      outputFile: releaseOutput,
      env: process.env,
    });
    expect(tagResult.skippedPlaceholder).toBe(false);
    expect(tagResult.exitCode).toBe(0);
    expect(runGit(["tag", "-l"]).split("\n")).toEqual(["openstudy@0.1.0"]);

    const events = (await readFile(releaseOutput, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; tag: string; packageName: string });
    expect(events).toEqual([{ type: "git-tag", tag: "openstudy@0.1.0", packageName: "openstudy" }]);

    // 4. Re-running release tag is idempotent and emits no duplicate events.
    const repeatOutput = join(repoDir, "output-repeat.ndjson");
    const repeatResult = await runReleaseTag({
      repoRoot: repoDir,
      changesetBin,
      outputFile: repeatOutput,
      env: process.env,
    });
    expect(repeatResult.exitCode).toBe(0);
    expect(await Bun.file(repeatOutput).exists()).toBe(true);
    expect((await readFile(repeatOutput, "utf8")).trim()).toBe("");
  });
});

describe("GHCR release workflow validation", () => {
  test("validates .github/workflows/release.yml parses cleanly and enforces native multi-arch + Changesets v2 + manifest merge rules", async () => {
    const violations = await validateReleaseWorkflow(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});

describe("Dockerfile & container contract validation", () => {
  test("validates root Dockerfile and .dockerignore enforce turbo prune, oven/bun:1-slim, non-root numeric UID/GID, /data volume, and thin Bun entrypoint", async () => {
    const violations = await validateDockerfile(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});
