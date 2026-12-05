import { resolve } from "node:path";
import {
  LARGE_REVIEW_DIFF_LINE_THRESHOLD,
  materializeReviewDiff,
  parseReviewDiffCliArgs,
} from "../src/review-diff";

const repoRoot = resolve(import.meta.dir, "../../..");
const { fixedPoint, prodOnly, extraExcludes } = parseReviewDiffCliArgs(process.argv.slice(2));

const result = await materializeReviewDiff({
  repoRoot,
  fixedPoint,
  prodOnly,
  extraExcludes,
});

if (!result.ok) {
  process.stderr.write(`${result.error}\n`);
  process.exit(1);
}

if (!prodOnly && result.lineCount > LARGE_REVIEW_DIFF_LINE_THRESHOLD) {
  process.stderr.write(
    `Note: materialized diff has ${result.lineCount} lines; consider re-running with --prod-only so reviewer subagents focus on production code.\n`,
  );
}

process.stdout.write(`${result.diffFile}\n`);
