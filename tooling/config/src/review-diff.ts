import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_REVIEW_DIFF_EXCLUDES = [
  "bun.lock",
  "LICENSE",
  "**/routeTree.gen.ts",
  "packages/db/drizzle/meta/*_snapshot.json",
] as const;

export interface GitCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type RunGit = (args: readonly string[], cwd: string) => Promise<GitCommandResult>;

export interface MaterializeReviewDiffOptions {
  readonly repoRoot: string;
  readonly fixedPoint: string;
  readonly extraExcludes?: readonly string[];
  readonly tempRoot?: string;
  readonly runGit?: RunGit;
}

export type MaterializeReviewDiffResult =
  | {
      readonly ok: true;
      readonly diffFile: string;
      readonly excludedPaths: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

async function defaultRunGit(args: readonly string[], cwd: string): Promise<GitCommandResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export function buildExcludedPaths(extraExcludes: readonly string[] = []): readonly string[] {
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const raw of [...DEFAULT_REVIEW_DIFF_EXCLUDES, ...extraExcludes]) {
    const trimmed = raw.trim().replace(/^:!/, "");
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    combined.push(trimmed);
  }
  return combined;
}

export function buildReviewDiffArgs(
  fixedPoint: string,
  excludedPaths: readonly string[],
): readonly string[] {
  return ["diff", `${fixedPoint}...HEAD`, "--", ".", ...excludedPaths.map((path) => `:!${path}`)];
}

export async function materializeReviewDiff(
  options: MaterializeReviewDiffOptions,
): Promise<MaterializeReviewDiffResult> {
  const fixedPoint = options.fixedPoint.trim();
  if (!fixedPoint) {
    return {
      ok: false,
      error: "Usage: bun run review:diff <fixed-point> [extra-exclude-pathspec...]",
    };
  }

  const runGit = options.runGit ?? defaultRunGit;

  const revParse = await runGit(
    ["rev-parse", "--verify", "--quiet", `${fixedPoint}^{commit}`],
    options.repoRoot,
  );
  if (revParse.exitCode !== 0) {
    return {
      ok: false,
      error: `Fixed point "${fixedPoint}" does not resolve to a valid commit.`,
    };
  }

  const stat = await runGit(["diff", "--stat", `${fixedPoint}...HEAD`], options.repoRoot);
  if (stat.exitCode !== 0) {
    return {
      ok: false,
      error: stat.stderr.trim() || `git diff --stat ${fixedPoint}...HEAD failed.`,
    };
  }
  if (!stat.stdout.trim()) {
    return {
      ok: false,
      error: `No diff between ${fixedPoint} and HEAD.`,
    };
  }

  const excludedPaths = buildExcludedPaths(options.extraExcludes);
  const diff = await runGit(buildReviewDiffArgs(fixedPoint, excludedPaths), options.repoRoot);
  if (diff.exitCode !== 0) {
    return {
      ok: false,
      error: diff.stderr.trim() || `git diff ${fixedPoint}...HEAD failed.`,
    };
  }

  const tempDir = await mkdtemp(join(options.tempRoot ?? tmpdir(), "openstudy-review-"));
  const diffFile = join(tempDir, "review.diff");
  const content = [
    `Excluded paths: ${excludedPaths.join(", ")}`,
    "",
    stat.stdout.trimEnd(),
    "",
    diff.stdout,
  ].join("\n");

  await writeFile(diffFile, content, "utf8");

  return {
    ok: true,
    diffFile,
    excludedPaths,
  };
}
