import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildExcludedPaths,
  buildReviewDiffArgs,
  DEFAULT_REVIEW_DIFF_EXCLUDES,
  type GitCommandResult,
  materializeReviewDiff,
  parseReviewDiffCliArgs,
  TEST_AND_STORY_REVIEW_DIFF_EXCLUDES,
} from "./review-diff";

describe("review-diff", () => {
  test("deduplicates and normalizes extra excluded pathspecs and supports prodOnly mode", () => {
    expect(buildExcludedPaths([":!bun.lock", "dist/**", "  ", ":!dist/**"])).toEqual([
      ...DEFAULT_REVIEW_DIFF_EXCLUDES,
      "dist/**",
    ]);

    expect(buildExcludedPaths(["dist/**"], { prodOnly: true })).toEqual([
      ...DEFAULT_REVIEW_DIFF_EXCLUDES,
      ...TEST_AND_STORY_REVIEW_DIFF_EXCLUDES,
      "dist/**",
    ]);
  });

  test("parses --prod-only flag before or after fixed point", () => {
    expect(parseReviewDiffCliArgs(["--prod-only", "main", "dist/**"])).toEqual({
      fixedPoint: "main",
      prodOnly: true,
      extraExcludes: ["dist/**"],
    });
    expect(parseReviewDiffCliArgs(["main", "--prod-only", "--", "generated/**"])).toEqual({
      fixedPoint: "main",
      prodOnly: true,
      extraExcludes: ["generated/**"],
    });
  });

  test("builds git diff args with three-dot range and negated pathspecs", () => {
    expect(buildReviewDiffArgs("main", ["bun.lock", "**/routeTree.gen.ts"])).toEqual([
      "diff",
      "main...HEAD",
      "--",
      ".",
      ":!bun.lock",
      ":!**/routeTree.gen.ts",
    ]);
  });

  test("rejects an empty or unresolvable fixed point", async () => {
    const emptyResult = await materializeReviewDiff({
      repoRoot: "/repo",
      fixedPoint: "   ",
    });
    expect(emptyResult.ok).toBe(false);

    const badRefResult = await materializeReviewDiff({
      repoRoot: "/repo",
      fixedPoint: "does-not-exist",
      runGit: async (): Promise<GitCommandResult> => ({
        exitCode: 1,
        stdout: "",
        stderr: "fatal: Needed a single revision",
      }),
    });
    expect(badRefResult).toEqual({
      ok: false,
      error: 'Fixed point "does-not-exist" does not resolve to a valid commit.',
    });
  });

  test("rejects an empty diff", async () => {
    const result = await materializeReviewDiff({
      repoRoot: "/repo",
      fixedPoint: "main",
      runGit: async (args): Promise<GitCommandResult> => {
        if (args[0] === "rev-parse") {
          return { exitCode: 0, stdout: "abc1234\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "\n", stderr: "" };
      },
    });
    expect(result).toEqual({
      ok: false,
      error: "No diff between main and HEAD.",
    });
  });

  test("materializes exclusions header, commit list, stat, and filtered diff into a temp file", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "review-diff-test-"));
    const calls: (readonly string[])[] = [];

    try {
      const result = await materializeReviewDiff({
        repoRoot: "/repo",
        fixedPoint: "main",
        extraExcludes: ["generated/**"],
        tempRoot,
        runGit: async (args): Promise<GitCommandResult> => {
          calls.push(args);
          if (args[0] === "rev-parse") {
            return { exitCode: 0, stdout: "deadbeef\n", stderr: "" };
          }
          if (args[1] === "--stat") {
            return { exitCode: 0, stdout: " src/a.ts | 2 +-\n 1 file changed\n", stderr: "" };
          }
          if (args[0] === "log") {
            return { exitCode: 0, stdout: "1111111 feat: add a\n", stderr: "" };
          }
          return { exitCode: 0, stdout: "diff --git a/src/a.ts b/src/a.ts\n+ok\n", stderr: "" };
        },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(calls[2]).toEqual(["log", "--oneline", "main..HEAD"]);
      expect(calls[3]).toEqual([
        "diff",
        "main...HEAD",
        "--",
        ".",
        ":!bun.lock",
        ":!LICENSE",
        ":!**/routeTree.gen.ts",
        ":!packages/db/drizzle/meta/*_snapshot.json",
        ":!generated/**",
      ]);

      const contents = await readFile(result.diffFile, "utf8");
      expect(result.lineCount).toBe(contents.split("\n").length);
      expect(contents).toContain(
        "Excluded paths: bun.lock, LICENSE, **/routeTree.gen.ts, packages/db/drizzle/meta/*_snapshot.json, generated/**",
      );
      expect(contents).toContain("Commits:\n1111111 feat: add a");
      expect(contents).toContain("src/a.ts | 2 +-");
      expect(contents).toContain("diff --git a/src/a.ts b/src/a.ts");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
