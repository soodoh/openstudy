import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTempTree, removeTempTrees } from "./temp-tree";
import {
  checkTestInputScope,
  formatTestInputScopeViolation,
  parseCiGateArray,
} from "./test-input-scope";

afterEach(removeTempTrees);

const BASE_RUNBOOK_FILES = [
  "LICENSE",
  "README.md",
  "apps/web/src/server/config.ts",
  "deploy/compose.yaml",
  "docs/self-hosting.md",
] as const;

const BASE_OPENSTUDY_INPUTS = [
  "$TURBO_DEFAULT$",
  "$TURBO_ROOT$/LICENSE",
  "$TURBO_ROOT$/README.md",
  "$TURBO_ROOT$/deploy/**",
  "$TURBO_ROOT$/docs/self-hosting.md",
] as const;

const BASE_CONFIG_INPUTS = [
  "$TURBO_DEFAULT$",
  "$TURBO_ROOT$/turbo.json",
  "$TURBO_ROOT$/apps/*/src/**",
  "$TURBO_ROOT$/**/*.md",
  "!$TURBO_ROOT$/.agents/skills/**",
  "!$TURBO_ROOT$/.claude/skills/**",
] as const;

interface FixtureOptions {
  readonly runbookFiles?: readonly string[];
  readonly openstudyInputs?: readonly string[];
  readonly configInputs?: readonly string[];
  readonly appPaths?: string;
  readonly checksOnlyPaths?: string;
  readonly extraFiles?: Record<string, string>;
  readonly deleteFiles?: readonly string[];
}

async function checkFixture(options: FixtureOptions = {}): Promise<string[]> {
  const runbookFiles = options.runbookFiles ?? BASE_RUNBOOK_FILES;
  const openstudyInputs = options.openstudyInputs ?? BASE_OPENSTUDY_INPUTS;
  const configInputs = options.configInputs ?? BASE_CONFIG_INPUTS;
  const appPaths = options.appPaths ?? "apps/ deploy/ tooling/";
  const checksOnlyPaths = options.checksOnlyPaths ?? "docs/ ':(glob)*.md' LICENSE";

  const root = await createTempTree("openstudy-test-input-scope-", {
    LICENSE: "AGPL-3.0-only\n",
    "README.md": "# OpenStudy\n\nSee [license](LICENSE) and [runbook](docs/self-hosting.md).\n",
    "apps/web/src/server/config.ts": "export const port = 3000;\n",
    "apps/web/src/server/self-hosting-runbook-files.ts": `export const RUNBOOK_TEST_REPO_FILES = ${JSON.stringify(runbookFiles)} as const;\n`,
    "deploy/compose.yaml": "services: {}\n",
    "docs/self-hosting.md": "# Self-hosting\n\nSee [compose](../deploy/compose.yaml).\n",
    "tooling/config/scripts/ci-gate.sh": [
      "#!/usr/bin/env bash",
      `APP_PATHS=(${appPaths})`,
      `CHECKS_ONLY_PATHS=(${checksOnlyPaths})`,
      "",
    ].join("\n"),
    "turbo.json": JSON.stringify({
      tasks: {
        "openstudy#test": {
          inputs: openstudyInputs,
        },
        "@openstudy/config#test": {
          inputs: configInputs,
        },
      },
    }),
    ...options.extraFiles,
  });

  for (const args of [
    ["init", "-q"],
    ["add", "."],
  ]) {
    const res = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
    if (res.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
    }
  }

  for (const relPath of options.deleteFiles ?? []) {
    rmSync(join(root, relPath));
  }

  return (await checkTestInputScope(root)).map(formatTestInputScopeViolation);
}

describe("parseCiGateArray", () => {
  test("parses quoted pathspecs containing parentheses, multiline entries, and comments", () => {
    const script = [
      "#!/usr/bin/env bash",
      "APP_PATHS=(",
      "\tapps/ packages/ # workspace dirs",
      "\tDockerfile",
      ")",
      "CHECKS_ONLY_PATHS=(docs/ ':(glob)*.md' \":(attr:!binary)LICENSE\")",
      "",
    ].join("\n");

    expect(parseCiGateArray(script, "APP_PATHS")).toEqual(["apps/", "packages/", "Dockerfile"]);
    expect(parseCiGateArray(script, "CHECKS_ONLY_PATHS")).toEqual([
      "docs/",
      ":(glob)*.md",
      ":(attr:!binary)LICENSE",
    ]);
    expect(() => parseCiGateArray(script, "MISSING_PATHS")).toThrow(
      'Missing bash array "MISSING_PATHS"',
    );
  });
});

describe("checkTestInputScope", () => {
  test("passes when runbook files, turbo.json, and non-vendored Markdown are covered", async () => {
    expect(await checkFixture()).toEqual([]);
  });

  test("reports a runbook file removed from openstudy#test Turbo inputs", async () => {
    expect(
      await checkFixture({
        openstudyInputs: BASE_OPENSTUDY_INPUTS.filter((input) => input !== "$TURBO_ROOT$/LICENSE"),
      }),
    ).toEqual(["LICENSE is missing from openstudy#test inputs in turbo.json"]);
  });

  test("requires $TURBO_DEFAULT$ before treating apps/web files as covered by openstudy#test", async () => {
    expect(
      await checkFixture({
        openstudyInputs: BASE_OPENSTUDY_INPUTS.filter((input) => input !== "$TURBO_DEFAULT$"),
      }),
    ).toEqual([
      "apps/web/src/server/config.ts is missing from openstudy#test inputs in turbo.json",
    ]);
  });

  test("reports a runbook file excluded by a negated glob in openstudy#test Turbo inputs", async () => {
    expect(
      await checkFixture({
        openstudyInputs: [
          ...BASE_OPENSTUDY_INPUTS,
          "!$TURBO_ROOT$/LICENSE",
          "!src/server/config.ts",
        ],
      }),
    ).toEqual([
      "LICENSE is missing from openstudy#test inputs in turbo.json",
      "apps/web/src/server/config.ts is missing from openstudy#test inputs in turbo.json",
    ]);
  });

  test("reports when @openstudy/config#test inputs omit turbo.json or non-vendored Markdown depths", async () => {
    expect(
      await checkFixture({
        configInputs: BASE_CONFIG_INPUTS.filter((input) => input !== "$TURBO_ROOT$/turbo.json"),
      }),
    ).toEqual(["turbo.json is missing from @openstudy/config#test inputs in turbo.json"]);

    expect(
      await checkFixture({
        configInputs: [
          "$TURBO_DEFAULT$",
          "$TURBO_ROOT$/turbo.json",
          "$TURBO_ROOT$/apps/*/src/**",
          "$TURBO_ROOT$/*.md",
          "$TURBO_ROOT$/apps/*/*.md",
        ],
      }),
    ).toEqual([
      ".github/PULL_REQUEST_TEMPLATE.md is missing from @openstudy/config#test inputs in turbo.json",
      "apps/web/notes/guide.md is missing from @openstudy/config#test inputs in turbo.json",
      "notes/todo.md is missing from @openstudy/config#test inputs in turbo.json",
    ]);
  });

  test("reports a runbook file removed from CHECKS_ONLY_PATHS", async () => {
    expect(
      await checkFixture({
        checksOnlyPaths: "docs/ ':(glob)*.md'",
      }),
    ).toEqual([
      "LICENSE is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
    ]);
  });

  test("reports a newly added runbook file missing from either or both lists", async () => {
    expect(
      await checkFixture({
        runbookFiles: [...BASE_RUNBOOK_FILES, "SECURITY.txt"],
        extraFiles: { "SECURITY.txt": "Report security issues.\n" },
      }),
    ).toEqual([
      "SECURITY.txt is missing from openstudy#test inputs in turbo.json",
      "SECURITY.txt is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
    ]);

    expect(
      await checkFixture({
        runbookFiles: [...BASE_RUNBOOK_FILES, "SECURITY.txt"],
        openstudyInputs: [...BASE_OPENSTUDY_INPUTS, "$TURBO_ROOT$/SECURITY.txt"],
        extraFiles: { "SECURITY.txt": "Report security issues.\n" },
      }),
    ).toEqual([
      "SECURITY.txt is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
    ]);
  });

  test("reports a docs-links scanned or cited file outside APP_PATHS + CHECKS_ONLY_PATHS", async () => {
    expect(
      await checkFixture({
        extraFiles: {
          "notes/todo.md": "# Notes\n\nSee [policy](../ops/policy.txt).\n",
          "ops/policy.txt": "Policy\n",
        },
      }),
    ).toEqual([
      "notes/todo.md is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
      "ops/policy.txt is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
    ]);
  });

  test("excludes tracked files deleted from the working tree without staging", async () => {
    expect(
      await checkFixture({
        extraFiles: {
          "apps/web/src/removed.ts": "// See docs/self-hosting.md\n",
        },
        deleteFiles: ["apps/web/src/removed.ts", "LICENSE"],
      }),
    ).toEqual([
      "LICENSE is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)",
    ]);
  });
});

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("the repository", () => {
  test("keeps runbook and docs-links test inputs inside Turbo inputs and CI Checks scope", async () => {
    const violations = await checkTestInputScope(REPO_ROOT);
    expect(violations.map(formatTestInputScopeViolation)).toEqual([]);
  });
});
