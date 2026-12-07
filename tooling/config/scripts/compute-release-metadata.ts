import { appendFileSync } from "node:fs";
import { computeReleaseMetadata } from "../src/release-pipeline";

const image = process.env.IMAGE_NAME ?? "ghcr.io/soodoh/openstudy";
const sha = process.env.RELEASE_SHA ?? process.env.GITHUB_SHA ?? "";
const releaseVersion = process.env.RELEASE_VERSION ?? "";

const metadata = computeReleaseMetadata({ image, sha, releaseVersion });

const outputLines = [
  `published=${String(metadata.published)}`,
  `sha=${metadata.sha}`,
  `short_sha=${metadata.shortSha}`,
  `version=${metadata.version}`,
  `created=${metadata.created}`,
  `tags_json=${JSON.stringify(metadata.tags)}`,
];

const githubOutputPath = process.env.GITHUB_OUTPUT;
if (githubOutputPath) {
  appendFileSync(githubOutputPath, `${outputLines.join("\n")}\n`, "utf8");
} else {
  console.info(outputLines.join("\n"));
}
