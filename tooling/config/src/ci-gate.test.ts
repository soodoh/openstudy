import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseCiGateArray } from "./test-input-scope";
import { VISUAL_PLAYWRIGHT_IMAGE, visualImageReference } from "./visual-image";
import { VISUAL_IN_CONTAINER_ENV } from "./visual-runner";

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
    const appPaths = parseCiGateArray(script, "APP_PATHS");

    expect(appPaths.toSorted()).toEqual(pushPaths.toSorted());
  });

  test("names only existing container paths, each of which also needs the app jobs", async () => {
    const script = await Bun.file(SCRIPT).text();
    const appPaths = parseCiGateArray(script, "APP_PATHS");
    const containerPaths = parseCiGateArray(script, "CONTAINER_PATHS");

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

interface CiWorkflowStep {
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface CiWorkflowJob {
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly "runs-on"?: string;
  readonly container?: {
    readonly image?: string;
    readonly options?: string;
  };
  readonly steps?: readonly CiWorkflowStep[];
}

interface CiWorkflowDoc {
  readonly jobs: Readonly<Record<string, CiWorkflowJob>>;
}

async function readCiWorkflow(): Promise<CiWorkflowDoc> {
  return Bun.YAML.parse(
    await Bun.file(join(REPO_ROOT, ".github/workflows/ci.yml")).text(),
  ) as CiWorkflowDoc;
}

describe("ci.yml visual job and gate wiring", () => {
  test("runs visual compare-only in the digest-pinned Playwright container when app=true and uploads diff artifacts on failure", async () => {
    expect(existsSync(join(REPO_ROOT, ".github/workflows/visual-update.yml"))).toBe(false);

    const workflow = await readCiWorkflow();
    const visual = workflow.jobs.visual;
    expect(visual).toBeDefined();

    const needs = typeof visual?.needs === "string" ? [visual.needs] : [...(visual?.needs ?? [])];
    expect(needs).toEqual(["scope"]);
    expect(visual?.if).toBe("needs.scope.outputs.app == 'true'");
    expect(visual?.["runs-on"]).toBe("ubuntu-latest");
    expect(visual?.container?.image).toBe(visualImageReference(VISUAL_PLAYWRIGHT_IMAGE));
    expect(visual?.container?.options).toContain("--user 1001");
    expect(visual?.container?.options).toContain("--shm-size=1g");

    const steps = visual?.steps ?? [];
    const parityStep = steps.find((step) => step.run?.includes("validateVisualImagePin"));
    expect(parityStep).toBeDefined();

    const visualRunStep = steps.find((step) => step.run?.includes("bun run test:visual"));
    expect(visualRunStep).toBeDefined();
    expect(visualRunStep?.env?.[VISUAL_IN_CONTAINER_ENV]).toBe("1");
    expect(visualRunStep?.run).not.toMatch(/\s(-u|--update|--update-snapshots)\b/);

    const uploadStep = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploadStep).toBeDefined();
    expect(uploadStep?.if).toContain("failure()");
    const artifactPaths = String(uploadStep?.with?.path ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    for (const suiteDir of ["packages/ui", "apps/e2e"]) {
      for (const pattern of [
        "*-expected.png",
        "*-actual.png",
        "*-diff.png",
        "error-context.md",
        "trace.zip",
      ]) {
        expect(artifactPaths).toContain(`${suiteDir}/test-results/**/${pattern}`);
      }
    }
  });

  test("requires visual in the CI gate when app=true and requires it skipped when app=false", async () => {
    const workflow = await readCiWorkflow();
    const gateJob = workflow.jobs.gate;
    expect(gateJob).toBeDefined();

    const allNonGateJobs = Object.keys(workflow.jobs).filter((jobId) => jobId !== "gate");
    const gateNeeds =
      typeof gateJob?.needs === "string" ? [gateJob.needs] : [...(gateJob?.needs ?? [])];
    expect(gateNeeds).toContain("visual");
    expect(gateNeeds.toSorted()).toEqual(allNonGateJobs.toSorted());

    const verifyStep = gateJob?.steps?.find((step) =>
      step.run?.includes("tooling/config/scripts/ci-gate.sh verify"),
    );
    expect(verifyStep?.run).toBeDefined();
    expect(verifyStep?.env).toBeDefined();

    const runGateJob = (options: {
      scopeResult?: string;
      outputs: Readonly<Record<"app" | "lint" | "checks" | "container", "true" | "false">>;
      results: Readonly<Record<string, string>>;
    }) => {
      const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
      for (const [envName, expr] of Object.entries(verifyStep?.env ?? {})) {
        const outputMatch = /^\$\{\{\s*needs\.scope\.outputs\.([a-z_]+)\s*\}\}$/.exec(expr);
        const resultMatch = /^\$\{\{\s*needs\.([a-z-]+)\.result\s*\}\}$/.exec(expr);
        if (outputMatch) {
          const key = outputMatch[1] as keyof typeof options.outputs;
          env[envName] = options.outputs[key] ?? "";
        } else if (resultMatch) {
          const jobId = resultMatch[1] ?? "";
          env[envName] =
            jobId === "scope" ? (options.scopeResult ?? "success") : (options.results[jobId] ?? "");
        } else {
          throw new Error(`Unexpected env expression in gate job: ${envName}=${expr}`);
        }
      }

      const proc = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", verifyStep?.run ?? ""], {
        cwd: REPO_ROOT,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      return {
        exitCode: proc.exitCode,
        stdout: proc.stdout.toString(),
        stderr: proc.stderr.toString(),
      };
    };

    const appOutputs = {
      app: "true",
      lint: "true",
      checks: "true",
      container: "false",
    } as const;
    const passingAppResults = {
      lint: "success",
      check: "success",
      browser: "success",
      "cross-browser": "success",
      visual: "success",
      container: "skipped",
      upgrade: "skipped",
    };

    expect(runGateJob({ outputs: appOutputs, results: passingAppResults }).exitCode).toBe(0);

    for (const [badVisualResult, expectedStderr] of [
      ["failure", "Visual must be success (got failure)"],
      ["cancelled", "Visual must be success (got cancelled)"],
      ["skipped", "Visual must be success (got skipped)"],
      ["", "Visual must be success (got missing)"],
    ] as const) {
      const res = runGateJob({
        outputs: appOutputs,
        results: { ...passingAppResults, visual: badVisualResult },
      });
      expect(res.exitCode).not.toBe(0);
      expect(res.stderr).toContain(expectedStderr);
    }

    const docsOnlyOutputs = {
      app: "false",
      lint: "true",
      checks: "true",
      container: "false",
    } as const;
    const passingDocsResults = {
      lint: "success",
      check: "success",
      browser: "skipped",
      "cross-browser": "skipped",
      visual: "skipped",
      container: "skipped",
      upgrade: "skipped",
    };

    expect(runGateJob({ outputs: docsOnlyOutputs, results: passingDocsResults }).exitCode).toBe(0);

    const unexpectedVisualRun = runGateJob({
      outputs: docsOnlyOutputs,
      results: { ...passingDocsResults, visual: "success" },
    });
    expect(unexpectedVisualRun.exitCode).not.toBe(0);
    expect(unexpectedVisualRun.stderr).toContain("Visual must be skipped (got success)");
  });
});
