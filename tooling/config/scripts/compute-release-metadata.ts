import { appendFileSync } from "node:fs";
import { computeReleaseMetadata } from "../src/release-pipeline";

const image = process.env.IMAGE_NAME ?? "ghcr.io/soodoh/openstudy";
const sha = process.env.GITHUB_SHA ?? "";
const published = process.env.CHANGESETS_PUBLISHED === "true";
const publishedPackagesJson = process.env.CHANGESETS_PUBLISHED_PACKAGES ?? "[]";

const metadata = computeReleaseMetadata({
  image,
  sha,
  published,
  publishedPackagesJson,
});

const outputLines = [
  `published=${String(metadata.published)}`,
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
