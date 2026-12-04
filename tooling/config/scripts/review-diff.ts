import { resolve } from "node:path";
import { materializeReviewDiff } from "../src/review-diff";

const repoRoot = resolve(import.meta.dir, "../../..");
const rawArgs = process.argv.slice(2);
const [fixedPoint = "", ...rest] = rawArgs;
const extraExcludes = rest[0] === "--" ? rest.slice(1) : rest;

const result = await materializeReviewDiff({
  repoRoot,
  fixedPoint,
  extraExcludes,
});

if (!result.ok) {
  process.stderr.write(`${result.error}\n`);
  process.exit(1);
}

process.stdout.write(`${result.diffFile}\n`);
