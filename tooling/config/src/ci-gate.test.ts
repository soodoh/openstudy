import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const SCRIPT = join(REPO_ROOT, "tooling/config/scripts/ci-gate.sh");

function gate(args: readonly string[], cwd = REPO_ROOT) {
  const proc = Bun.spawnSync(["bash", SCRIPT, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

describe("ci-gate.sh path list", () => {
  test("matches the push paths that trigger CI, and so Release, on main", async () => {
    const workflow = Bun.YAML.parse(
      await Bun.file(join(REPO_ROOT, ".github/workflows/ci.yml")).text(),
    ) as { on: { push: { paths: string[] } } };
    const pushPaths = workflow.on.push.paths.map((path) => path.replace(/\/\*\*$/, "/"));

    const script = await Bun.file(SCRIPT).text();
    const appPaths = /APP_PATHS=\(([^)]*)\)/.exec(script)?.[1]?.trim().split(/\s+/) ?? [];

    expect(appPaths.toSorted()).toEqual(pushPaths.toSorted());
  });

  test("names only existing container paths, each of which also needs the app jobs", async () => {
    const script = await Bun.file(SCRIPT).text();
    const listed = (name: string) =>
      new RegExp(`${name}=\\(([^)]*)\\)`).exec(script)?.[1]?.trim().split(/\s+/) ?? [];
    const appPaths = listed("APP_PATHS");
    const containerPaths = listed("CONTAINER_PATHS");

    expect(containerPaths.length).toBeGreaterThan(0);
    for (const path of containerPaths) {
      expect(existsSync(join(REPO_ROOT, path))).toBe(true);
      expect(appPaths.some((appPath) => path === appPath || path.startsWith(appPath))).toBe(true);
    }
  });
});

describe("ci-gate.sh pr-scope", () => {
  let repoDir = "";
  let base = "";

  const git = (...args: string[]) => {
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

  const commitOnBranch = async (branch: string, files: readonly string[]) => {
    git("checkout", "-q", "-b", branch, base);
    for (const file of files) {
      await mkdir(dirname(join(repoDir, file)), { recursive: true });
      await Bun.write(join(repoDir, file), `${branch}\n`);
    }
    git("add", ".");
    git("commit", "-q", "-m", `test: ${branch}`);
    return git("rev-parse", "HEAD");
  };

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "openstudy-ci-gate-"));
    git("init", "-q", "-b", "main");
    git("config", "user.name", "OpenStudy Test");
    git("config", "user.email", "test@openstudy.invalid");
    git("commit", "-q", "--allow-empty", "-m", "chore: base");
    base = git("rev-parse", "HEAD");
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test.each([
    [
      "server code",
      ["apps/web/src/server/auth.ts"],
      "app=true\nlint=true\ncontainer=true\nchecks=true\n",
    ],
    [
      "E2E tests",
      ["apps/e2e/tests/study.spec.ts"],
      "app=true\nlint=true\ncontainer=false\nchecks=true\n",
    ],
    [
      "a changeset",
      [".changeset/brave-owls.md"],
      "app=true\nlint=true\ncontainer=false\nchecks=true\n",
    ],
    [
      "the release workflow",
      [".github/workflows/release.yml"],
      "app=true\nlint=true\ncontainer=false\nchecks=true\n",
    ],
    ["the Dockerfile", ["Dockerfile"], "app=true\nlint=true\ncontainer=true\nchecks=true\n"],
    [
      "the reference Compose file",
      ["deploy/compose.yaml"],
      "app=true\nlint=true\ncontainer=true\nchecks=true\n",
    ],
    [
      "a migration",
      ["packages/db/drizzle/0099_example.sql"],
      "app=true\nlint=true\ncontainer=true\nchecks=true\n",
    ],
    [
      "docs only",
      ["docs/adr/0099-example.md", "AGENTS.md"],
      "app=false\nlint=true\ncontainer=false\nchecks=true\n",
    ],
    ["a root Markdown file", ["README.md"], "app=false\nlint=true\ncontainer=false\nchecks=true\n"],
    ["the LICENSE", ["LICENSE"], "app=false\nlint=false\ncontainer=false\nchecks=true\n"],
    [
      "a nested Markdown file outside docs",
      ["apps/web/CHANGELOG.md"],
      "app=true\nlint=true\ncontainer=true\nchecks=true\n",
    ],
    [
      "Markdown under a non-app directory",
      ["notes/todo.md"],
      "app=false\nlint=true\ncontainer=false\nchecks=false\n",
    ],
    [
      "the PR title workflow",
      [".github/workflows/pr-title.yml"],
      "app=false\nlint=true\ncontainer=false\nchecks=false\n",
    ],
    [
      "vendored skills only",
      [".agents/skills/x/SKILL.md", "skills-lock.json"],
      "app=false\nlint=false\ncontainer=false\nchecks=false\n",
    ],
  ])("scopes a PR that changes %s", async (_label, files, expected) => {
    const head = await commitOnBranch(`case-${files[0]?.replaceAll(/\W/g, "-")}`, files);
    const result = gate(["pr-scope", base, head], repoDir);
    expect(result).toMatchObject({ exitCode: 0, stdout: expected });
  });

  test("fails when the diff cannot be computed", () => {
    const result = gate(["pr-scope", base, "0000000000000000000000000000000000000000"], repoDir);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe("");
  });
});

describe("ci-gate.sh verify", () => {
  const verify = (scope: string, ...jobs: string[]) => gate(["verify", scope, ...jobs]);

  test("passes when needed jobs succeed and unneeded jobs are skipped", () => {
    expect(verify("success", "Lint=true:success", "Checks=false:skipped").exitCode).toBe(0);
  });

  test("passes when every job was skipped as unneeded", () => {
    expect(verify("success", "Lint=false:skipped", "Checks=false:skipped").exitCode).toBe(0);
  });

  test.each([
    [
      "a needed job failed",
      "success",
      "Checks=true:failure",
      "Checks must be success (got failure)",
    ],
    ["a needed job was cancelled", "success", "Checks=true:cancelled", "(got cancelled)"],
    ["a needed job was skipped", "success", "Checks=true:skipped", "(got skipped)"],
    ["an unneeded job ran", "success", "Checks=false:success", "Checks must be skipped"],
    ["the scope job failed", "failure", "Checks=:skipped", "scope job did not succeed"],
    ["the scope job reported nothing", "success", "Checks=:skipped", "whether Checks is needed"],
    ["a job result is missing", "success", "Checks=true:", "(got missing)"],
  ])("fails when %s", (_label, scope, job, message) => {
    const result = verify(scope, "Lint=true:success", job);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(message);
  });
});
