import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VISUAL_PLAYWRIGHT_IMAGE, visualImageReference } from "./visual-image";
import {
  applyStagedSnapshots,
  buildDockerCreateArgs,
  buildTarArchiveArgs,
  executeVisualSuitesInContainer,
  interpretPlaywrightListResult,
  parseVisualRunnerArgs,
  snapshotManifest,
  stageUpdatedSnapshots,
  VISUAL_IN_CONTAINER_ENV,
} from "./visual-runner";

describe("visual regression runner CLI and gating", () => {
  test("defaults to running both ui and e2e suites in compare-only mode", () => {
    const parsed = parseVisualRunnerArgs([], {});
    expect(parsed).toEqual({
      help: false,
      suites: ["ui", "e2e"],
      update: false,
      playwrightArgs: [],
      inContainer: false,
      needsWebBuild: true,
    });
  });

  test("supports explicit ui, e2e, and all suite selection and skips web build for ui-only", () => {
    const uiOnly = parseVisualRunnerArgs(["ui", "smoke.visual.spec.ts"], {});
    expect(uiOnly.suites).toEqual(["ui"]);
    expect(uiOnly.needsWebBuild).toBe(false);
    expect(uiOnly.playwrightArgs).toEqual(["smoke.visual.spec.ts"]);

    const e2eOnly = parseVisualRunnerArgs(["--suite=e2e", "-g", "home"], {});
    expect(e2eOnly.suites).toEqual(["e2e"]);
    expect(e2eOnly.needsWebBuild).toBe(true);
    expect(e2eOnly.playwrightArgs).toEqual(["-g", "home"]);

    const all = parseVisualRunnerArgs(["all"], {});
    expect(all.suites).toEqual(["ui", "e2e"]);
    expect(all.needsWebBuild).toBe(true);
  });

  test("narrows suite and strips workspace prefix when filtering by path or unique spec name", () => {
    const byUiPath = parseVisualRunnerArgs(
      ["--update", "packages/ui/tests/smoke.visual.spec.ts"],
      {},
    );
    expect(byUiPath.suites).toEqual(["ui"]);
    expect(byUiPath.needsWebBuild).toBe(false);
    expect(byUiPath.update).toBe(true);
    expect(byUiPath.playwrightArgs).toEqual(["tests/smoke.visual.spec.ts"]);

    const byE2ePath = parseVisualRunnerArgs(["apps/e2e/tests/home.visual.spec.ts"], {});
    expect(byE2ePath.suites).toEqual(["e2e"]);
    expect(byE2ePath.needsWebBuild).toBe(true);
    expect(byE2ePath.playwrightArgs).toEqual(["tests/home.visual.spec.ts"]);

    const byUniqueSpec = parseVisualRunnerArgs(
      ["--update", "button"],
      {},
      {
        availableSpecs: {
          ui: ["tests/button.visual.spec.ts"],
          e2e: ["tests/home.visual.spec.ts"],
        },
      },
    );
    expect(byUniqueSpec.suites).toEqual(["ui"]);
    expect(byUniqueSpec.needsWebBuild).toBe(false);
    expect(byUniqueSpec.playwrightArgs).toEqual(["button"]);

    const byLineTargetedSpec = parseVisualRunnerArgs(
      ["--update", "button.visual.spec.ts:12:3"],
      {},
      {
        availableSpecs: {
          ui: ["tests/button.visual.spec.ts"],
          e2e: ["tests/home.visual.spec.ts"],
        },
      },
    );
    expect(byLineTargetedSpec.suites).toEqual(["ui"]);
    expect(byLineTargetedSpec.needsWebBuild).toBe(false);
    expect(byLineTargetedSpec.playwrightArgs).toEqual(["button.visual.spec.ts:12:3"]);
  });

  test("refuses --update strictly when GITHUB_ACTIONS=true but allows it when CI=true", () => {
    expect(() => parseVisualRunnerArgs(["--update", "smoke"], { GITHUB_ACTIONS: "true" })).toThrow(
      "GITHUB_ACTIONS=true",
    );
    expect(() =>
      parseVisualRunnerArgs(["ui", "-u"], { GITHUB_ACTIONS: "true", CI: "true" }),
    ).toThrow("GITHUB_ACTIONS=true");
    expect(() => parseVisualRunnerArgs(["--update-snapshots"], { GITHUB_ACTIONS: "true" })).toThrow(
      "GITHUB_ACTIONS=true",
    );
    expect(() =>
      parseVisualRunnerArgs(["--update-snapshots=all"], { GITHUB_ACTIONS: "true" }),
    ).toThrow("GITHUB_ACTIONS=true");
    expect(() => parseVisualRunnerArgs(["ui", "--", "-u"], { GITHUB_ACTIONS: "true" })).toThrow(
      "GITHUB_ACTIONS=true",
    );
    expect(() =>
      parseVisualRunnerArgs(["--", "--update-snapshots=all"], { GITHUB_ACTIONS: "true" }),
    ).toThrow("GITHUB_ACTIONS=true");
    expect(() =>
      parseVisualRunnerArgs(["--", "--update-snapshots", "changed"], { GITHUB_ACTIONS: "true" }),
    ).toThrow("GITHUB_ACTIONS=true");

    const passthroughUpdate = parseVisualRunnerArgs(["ui", "--", "-u", "smoke.visual.spec.ts"], {});
    expect(passthroughUpdate.update).toBe(true);
    expect(passthroughUpdate.updateMode).toBe("all");
    expect(passthroughUpdate.playwrightArgs).toEqual(["smoke.visual.spec.ts"]);

    const spaceSeparatedAll = parseVisualRunnerArgs(
      ["ui", "--update-snapshots", "changed", "smoke.visual.spec.ts"],
      {},
    );
    expect(spaceSeparatedAll.update).toBe(true);
    expect(spaceSeparatedAll.updateMode).toBe("changed");
    expect(spaceSeparatedAll.playwrightArgs).toEqual(["smoke.visual.spec.ts"]);

    const spaceSeparatedNone = parseVisualRunnerArgs(
      ["ui", "--update-snapshots", "none", "smoke.visual.spec.ts"],
      { GITHUB_ACTIONS: "true" },
    );
    expect(spaceSeparatedNone.update).toBe(false);
    expect(spaceSeparatedNone.updateMode).toBeUndefined();
    expect(spaceSeparatedNone.playwrightArgs).toEqual(["smoke.visual.spec.ts"]);

    const flagXWithPath = parseVisualRunnerArgs(
      ["-x", "packages/ui/tests/smoke.visual.spec.ts"],
      {},
    );
    expect(flagXWithPath.suites).toEqual(["ui"]);
    expect(flagXWithPath.needsWebBuild).toBe(false);
    expect(flagXWithPath.playwrightArgs).toEqual(["-x", "tests/smoke.visual.spec.ts"]);

    // Option values that look like update flags stay values of their option.
    const grepValueDashU = parseVisualRunnerArgs(["ui", "-g", "-u"], { GITHUB_ACTIONS: "true" });
    expect(grepValueDashU.update).toBe(false);
    expect(grepValueDashU.playwrightArgs).toEqual(["-g", "-u"]);

    const passthroughGrepUpdate = parseVisualRunnerArgs(["ui", "--", "-g", "--update"], {
      GITHUB_ACTIONS: "true",
    });
    expect(passthroughGrepUpdate.update).toBe(false);
    expect(passthroughGrepUpdate.playwrightArgs).toEqual(["-g", "--update"]);

    // Playwright's "default" mode exits non-zero when creating snapshots and is rejected explicitly.
    expect(() => parseVisualRunnerArgs(["ui", "--update-snapshots=default"], {})).toThrow(
      'Snapshot update mode "default" is not supported',
    );
    expect(() => parseVisualRunnerArgs(["ui", "--update-snapshots", "default"], {})).toThrow(
      'Snapshot update mode "default" is not supported',
    );

    const t3CiUpdate = parseVisualRunnerArgs(["--update", "ui"], { CI: "true" });
    expect(t3CiUpdate.update).toBe(true);
    expect(t3CiUpdate.suites).toEqual(["ui"]);

    const ghaCompareOnly = parseVisualRunnerArgs(["ui"], {
      GITHUB_ACTIONS: "true",
      CI: "true",
      [VISUAL_IN_CONTAINER_ENV]: "1",
    });
    expect(ghaCompareOnly.update).toBe(false);
    expect(ghaCompareOnly.inContainer).toBe(true);
  });

  test("builds docker create args with digest-pinned linux/amd64 image and zero host bind mounts", () => {
    const args = buildDockerCreateArgs({
      containerName: "openstudy-visual-test",
      forwardArgs: ["ui", "--update", "smoke.visual.spec.ts"],
      env: { CI: "true", PLAYWRIGHT_WORKERS: "2" },
    });

    expect(args[0]).toBe("create");
    expect(args).toContain("--platform");
    expect(args).toContain("linux/amd64");
    expect(args).toContain(visualImageReference(VISUAL_PLAYWRIGHT_IMAGE));
    expect(args).toContain(`${VISUAL_IN_CONTAINER_ENV}=1`);
    expect(args).toContain("CI=true");
    expect(args).toContain("PLAYWRIGHT_WORKERS=2");
    expect(args).not.toContain("-v");
    expect(args).not.toContain("--volume");
    expect(args).not.toContain("--mount");
    expect(args.slice(-3)).toEqual(["ui", "--update", "smoke.visual.spec.ts"]);
  });

  test("stages and applies ONLY newly created or byte-changed reference PNGs and rejects unsafe paths", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "openstudy-visual-repo-"));
    const stageDir = mkdtempSync(join(tmpdir(), "openstudy-visual-stage-"));
    const hostDir = mkdtempSync(join(tmpdir(), "openstudy-visual-host-"));
    try {
      const uiSnapDir = join(repoDir, "packages/ui/tests/smoke.visual.spec.ts-snapshots");
      const e2eSnapDir = join(repoDir, "apps/e2e/tests/home.visual.spec.ts-snapshots");
      mkdirSync(uiSnapDir, { recursive: true });
      mkdirSync(e2eSnapDir, { recursive: true });

      writeFileSync(join(uiSnapDir, "unchanged.png"), "old-unchanged-bytes");
      writeFileSync(join(uiSnapDir, "updated.png"), "old-updated-bytes");
      writeFileSync(join(e2eSnapDir, "untouched.png"), "e2e-original-bytes");

      const before = await snapshotManifest(repoDir);

      // Simulate Playwright --update modifying one PNG and creating one new PNG.
      writeFileSync(join(uiSnapDir, "updated.png"), "new-updated-bytes");
      writeFileSync(join(uiSnapDir, "created.png"), "brand-new-bytes");

      const staged = await stageUpdatedSnapshots(repoDir, before, stageDir);
      expect(staged).toEqual([
        "packages/ui/tests/smoke.visual.spec.ts-snapshots/created.png",
        "packages/ui/tests/smoke.visual.spec.ts-snapshots/updated.png",
      ]);

      // Apply staged PNGs into a host working tree containing an untouched file.
      const hostE2eSnapDir = join(hostDir, "apps/e2e/tests/home.visual.spec.ts-snapshots");
      mkdirSync(hostE2eSnapDir, { recursive: true });
      writeFileSync(join(hostE2eSnapDir, "untouched.png"), "host-untouched-bytes");

      const applied = await applyStagedSnapshots(stageDir, hostDir);
      expect(applied).toEqual(staged);
      expect(
        readFileSync(
          join(hostDir, "packages/ui/tests/smoke.visual.spec.ts-snapshots/updated.png"),
          "utf8",
        ),
      ).toBe("new-updated-bytes");
      expect(
        readFileSync(
          join(hostDir, "packages/ui/tests/smoke.visual.spec.ts-snapshots/created.png"),
          "utf8",
        ),
      ).toBe("brand-new-bytes");
      expect(readFileSync(join(hostE2eSnapDir, "untouched.png"), "utf8")).toBe(
        "host-untouched-bytes",
      );

      // Reject non-snapshot paths staged unexpectedly.
      const badStage = mkdtempSync(join(tmpdir(), "openstudy-visual-bad-stage-"));
      try {
        mkdirSync(join(badStage, "packages/ui/src"), { recursive: true });
        writeFileSync(join(badStage, "packages/ui/src/evil.ts"), "malicious");
        await expect(applyStagedSnapshots(badStage, hostDir)).rejects.toThrow(
          "Unexpected staged snapshot path",
        );
      } finally {
        rmSync(badStage, { recursive: true, force: true });
      }
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(hostDir, { recursive: true, force: true });
    }
  });

  test("direct in-container execution builds apps/web only when e2e suite is selected", async () => {
    const uiCommands: string[][] = [];
    const uiExit = await executeVisualSuitesInContainer(
      parseVisualRunnerArgs(["ui", "smoke.visual.spec.ts"], { [VISUAL_IN_CONTAINER_ENV]: "1" }),
      {
        repoRoot: "/workspace",
        runCommand: async (cmd) => {
          uiCommands.push(cmd);
          return 0;
        },
      },
    );
    expect(uiExit).toBe(0);
    expect(uiCommands).toEqual([
      [
        "bun",
        "run",
        "--cwd",
        "packages/ui",
        "test:visual",
        "--update-snapshots=none",
        "smoke.visual.spec.ts",
      ],
    ]);

    // Multi-suite runs with workspace-prefixed paths route and strip prefixes per suite.
    const allWithUiPathCommands: string[][] = [];
    const allWithUiPathExit = await executeVisualSuitesInContainer(
      parseVisualRunnerArgs(["all", "packages/ui/tests/smoke.visual.spec.ts"], {
        [VISUAL_IN_CONTAINER_ENV]: "1",
      }),
      {
        repoRoot: "/workspace",
        runCommand: async (cmd) => {
          allWithUiPathCommands.push(cmd);
          return 0;
        },
      },
    );
    expect(allWithUiPathExit).toBe(0);
    expect(allWithUiPathCommands).toEqual([
      [
        "bun",
        "run",
        "--cwd",
        "packages/ui",
        "test:visual",
        "--update-snapshots=none",
        "tests/smoke.visual.spec.ts",
      ],
    ]);

    const bothPrefixedCommands: string[][] = [];
    const bothPrefixedExit = await executeVisualSuitesInContainer(
      parseVisualRunnerArgs(
        ["packages/ui/tests/smoke.visual.spec.ts", "apps/e2e/tests/home.visual.spec.ts"],
        { [VISUAL_IN_CONTAINER_ENV]: "1" },
      ),
      {
        repoRoot: "/workspace",
        runCommand: async (cmd) => {
          bothPrefixedCommands.push(cmd);
          return 0;
        },
      },
    );
    expect(bothPrefixedExit).toBe(0);
    expect(bothPrefixedCommands).toEqual([
      ["bun", "run", "--cwd", "apps/web", "build"],
      [
        "bun",
        "run",
        "--cwd",
        "packages/ui",
        "test:visual",
        "--update-snapshots=none",
        "tests/smoke.visual.spec.ts",
      ],
      [
        "bun",
        "run",
        "--cwd",
        "apps/e2e",
        "test:visual",
        "--update-snapshots=none",
        "tests/home.visual.spec.ts",
      ],
    ]);

    const e2eCommands: string[][] = [];
    const e2eExit = await executeVisualSuitesInContainer(
      parseVisualRunnerArgs(["e2e", "--update", "smoke.visual.spec.ts"], {
        [VISUAL_IN_CONTAINER_ENV]: "1",
      }),
      {
        repoRoot: "/workspace",
        runCommand: async (cmd) => {
          e2eCommands.push(cmd);
          return 0;
        },
      },
    );
    expect(e2eExit).toBe(0);
    expect(e2eCommands).toEqual([
      ["bun", "run", "--cwd", "apps/web", "build"],
      [
        "bun",
        "run",
        "--cwd",
        "apps/e2e",
        "test:visual",
        "--update-snapshots=all",
        "smoke.visual.spec.ts",
      ],
    ]);
  });

  test("tar archive excludes gitignored secret/env files while keeping .env.example", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "openstudy-visual-tar-"));
    try {
      mkdirSync(join(repoDir, "deploy/secrets"), { recursive: true });
      mkdirSync(join(repoDir, "apps/web"), { recursive: true });
      mkdirSync(join(repoDir, "node_modules/pkg"), { recursive: true });
      writeFileSync(join(repoDir, "package.json"), "{}");
      writeFileSync(join(repoDir, ".env"), "SECRET=1");
      writeFileSync(join(repoDir, ".env.local"), "SECRET=2");
      writeFileSync(join(repoDir, ".env.example"), "EXAMPLE=1");
      writeFileSync(join(repoDir, "apps/web/.env.production"), "SECRET=3");
      writeFileSync(join(repoDir, "node_modules/pkg/.env.local"), "IGNORED=1");
      writeFileSync(join(repoDir, "deploy/secrets/app_signing_key"), "supersecret");

      const tarArgs = await buildTarArchiveArgs(repoDir);
      expect(tarArgs).not.toContain("--exclude=./node_modules/pkg/.env.local");
      const tarCreate = Bun.spawn(["tar", ...tarArgs], {
        cwd: repoDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      const tarList = Bun.spawn(["tar", "-tf", "-"], {
        stdin: tarCreate.stdout,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [createExit, listExit, listStdout] = await Promise.all([
        tarCreate.exited,
        tarList.exited,
        new Response(tarList.stdout).text(),
        new Response(tarCreate.stderr).text(),
        new Response(tarList.stderr).text(),
      ]);
      expect(createExit).toBe(0);
      expect(listExit).toBe(0);

      const entries = listStdout
        .split("\n")
        .map((line) => line.trim().replace(/^\.\//, ""))
        .filter(Boolean);
      expect(entries).toContain("package.json");
      expect(entries).toContain(".env.example");
      expect(entries).not.toContain(".env");
      expect(entries).not.toContain(".env.local");
      expect(entries).not.toContain("apps/web/.env.production");
      expect(entries.some((entry) => entry.startsWith("deploy/secrets"))).toBe(false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  test("interpretPlaywrightListResult distinguishes no-tests-found from real --list errors", () => {
    expect(
      interpretPlaywrightListResult(
        "ui",
        0,
        "Listing tests:\n  [visual] › tests/smoke.visual.spec.ts:4:1 › renders button\nTotal: 1 test in 1 file\n",
        "",
      ),
    ).toBe(true);
    expect(interpretPlaywrightListResult("e2e", 0, "Total: 0 tests in 0 files\n", "")).toBe(false);
    expect(interpretPlaywrightListResult("e2e", 1, "", "Error: No tests found.\n")).toBe(false);
    expect(() =>
      interpretPlaywrightListResult("ui", 1, "", "error: unknown option '--bogus-flag'\n"),
    ).toThrow("unknown option '--bogus-flag'");
  });
});
