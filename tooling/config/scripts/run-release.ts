// Run from the repository root. Orchestrates Changesets versioning, pre-push release-notes
// validation, direct release push, interrupted-release recovery, GitHub Release creation, and
// container tag/metadata computation for the Release workflow job.
import { appendFileSync } from "node:fs";
import { formatReleaseOutputs, runRelease } from "../src/release-pipeline";

// Intentionally never reads or forwards any registry URL override from env so GH_TOKEN is
// only ever sent to the image's registry host (https://ghcr.io in production).
const result = await runRelease({
  repoRoot: process.cwd(),
  env: process.env,
  image: process.env.IMAGE_NAME,
  githubRepo: process.env.GH_REPO,
  githubToken: process.env.GH_TOKEN,
  githubActor: process.env.GITHUB_ACTOR,
});

const outputLines = formatReleaseOutputs(result.metadata);
const githubOutputPath = process.env.GITHUB_OUTPUT;
if (githubOutputPath) {
  appendFileSync(githubOutputPath, `${outputLines.join("\n")}\n`, "utf8");
  console.info(
    `Release ${result.outcome}: version=${result.metadata.version} sha=${result.metadata.sha} published=${String(result.metadata.published)} created_release=${String(result.createdRelease)}`,
  );
} else {
  process.stdout.write(`${outputLines.join("\n")}\n`);
}
