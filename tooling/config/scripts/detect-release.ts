// Run from the repository root. Decides whether the Release job publishes a version (from a
// fresh bump or by recovering an interrupted release) or emits an edge-only build for main's tip.
import { appendFileSync } from "node:fs";
import {
  containerImageExists,
  findVersionCommit,
  githubReleaseExists,
  resolveReleaseDecision,
} from "../src/release-pipeline";

const pendingRaw = process.env.PENDING ?? "";
if (pendingRaw !== "true" && pendingRaw !== "false") {
  throw new Error(`PENDING must be "true" or "false", received "${pendingRaw}".`);
}
const pending = pendingRaw === "true";

const changedRaw = process.env.CHANGED ?? "";
if (changedRaw !== "" && changedRaw !== "true" && changedRaw !== "false") {
  throw new Error(`CHANGED must be "true", "false", or empty, received "${changedRaw}".`);
}
const changed = changedRaw === "true";

const beforeVersion = process.env.BEFORE_VERSION ?? "";
const { version: afterVersion } = (await Bun.file("apps/web/package.json").json()) as {
  version: string;
};

const headProc = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
  stdout: "pipe",
  stderr: "pipe",
});
if (headProc.exitCode !== 0) {
  throw new Error(`git rev-parse HEAD failed: ${headProc.stderr.toString().trim()}`);
}
const headSha = headProc.stdout.toString().trim();
const repoRoot = process.cwd();
const image = process.env.IMAGE_NAME ?? "ghcr.io/soodoh/openstudy";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim() ?? "";
  if (!value) {
    throw new Error(`${name} must be set when checking published releases.`);
  }
  return value;
}

const decision = await resolveReleaseDecision({
  pending,
  changed,
  beforeVersion,
  afterVersion,
  headSha,
  hasGitHubRelease: async (version) => {
    requireEnv("GH_TOKEN");
    return githubReleaseExists({ repo: requireEnv("GH_REPO"), version });
  },
  hasContainerImage: async (version) => {
    const token = requireEnv("GH_TOKEN");
    return containerImageExists({
      image,
      tag: version,
      actor: process.env.GITHUB_ACTOR,
      token,
    });
  },
  findVersionCommit: async (version) => findVersionCommit(repoRoot, version),
});

if (!decision.version) {
  console.info(`openstudy version unchanged (${afterVersion}); publishing an edge image only`);
} else if (!pending) {
  console.info(
    `Recovering unpublished release ${decision.version} at ${decision.sha} (create_release=${String(decision.createRelease)}, include_edge=${String(decision.includeEdge)})`,
  );
}

const outputLines = [
  `version=${decision.version}`,
  `sha=${decision.sha}`,
  `include_edge=${String(decision.includeEdge)}`,
  `create_release=${String(decision.createRelease)}`,
];

const githubOutputPath = process.env.GITHUB_OUTPUT;
if (githubOutputPath) {
  appendFileSync(githubOutputPath, `${outputLines.join("\n")}\n`, "utf8");
} else {
  console.info(outputLines.join("\n"));
}
