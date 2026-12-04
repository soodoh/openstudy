import { resolve } from "node:path";
import { materializeReviewDiff, parseReviewDiffCliArgs } from "../src/review-diff";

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

process.stdout.write(`${result.diffFile}\n`);
