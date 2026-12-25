import { join } from "node:path";

interface ChangesetsConfigFile {
  readonly baseBranch?: string;
  readonly access?: string;
  readonly commit?: unknown;
  readonly privatePackages?: boolean | { readonly version?: boolean; readonly tag?: boolean };
  readonly ignore?: readonly string[];
}

interface WorkflowStep {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
  readonly "continue-on-error"?: unknown;
}

interface WorkflowJob {
  readonly if?: string;
  readonly environment?: { readonly name?: string };
  readonly "continue-on-error"?: unknown;
  readonly needs?: string | readonly string[];
  readonly "runs-on"?: string;
  readonly permissions?: Record<string, string>;
  readonly outputs?: Record<string, string>;
  readonly strategy?: {
    readonly "fail-fast"?: boolean;
    readonly matrix?: {
      readonly include?: ReadonlyArray<Record<string, string>>;
    };
  };
  readonly steps?: readonly WorkflowStep[];
}

interface WorkflowDocument {
  readonly name?: string;
  readonly on?: {
    readonly push?: unknown;
    readonly workflow_run?: {
      readonly workflows?: readonly string[];
      readonly types?: readonly string[];
      readonly branches?: readonly string[];
    };
    readonly workflow_dispatch?: unknown;
  };
  readonly concurrency?: {
    readonly group?: string;
    readonly "cancel-in-progress"?: boolean;
  };
  readonly env?: Record<string, string>;
  readonly jobs?: Record<string, WorkflowJob>;
}

const EXPECTED_IMAGE = "ghcr.io/soodoh/openstudy";
const REQUIRED_OCI_LABELS = [
  "org.opencontainers.image.title=",
  "org.opencontainers.image.source=",
  "org.opencontainers.image.licenses=",
  "org.opencontainers.image.version=",
  "org.opencontainers.image.revision=",
  "org.opencontainers.image.created=",
];

const EXTRACT_RELEASE_NOTES =
  'bun tooling/config/scripts/extract-release-notes.ts > "$RUNNER_TEMP/release-notes.md"';
const DETECT_RELEASE = "bun tooling/config/scripts/detect-release.ts";
const PIN_PREVIOUS_RELEASE = "bun tooling/config/scripts/pin-previous-release.ts";
const MERGE_DIGEST_EXPR = /^\$\{\{\s*needs\.merge-manifest\.outputs\.digest\s*\}\}$/;
const RELEASE_VERSION_EXPR = /^\$\{\{\s*needs\.release\.outputs\.version\s*\}\}$/;
const INCLUDE_EDGE_EXPR = /^\$\{\{\s*steps\.version\.outputs\.include_edge\s*\}\}$/;
const CREATE_RELEASE_GUARD = "steps.version.outputs.create_release == 'true'";
const CREATE_GITHUB_RELEASE =
  /gh release create "v\$\{?VERSION\}?".* --notes-file "\$RUNNER_TEMP\/release-notes\.md" --generate-notes/;

function matchesGlobPattern(pattern: string, value: string): boolean {
  if (pattern === value) {
    return true;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

function normalizeNeeds(needs: string | readonly string[] | undefined): string[] {
  if (!needs) {
    return [];
  }
  return typeof needs === "string" ? [needs] : [...needs];
}

export async function validateChangesetsConfig(repoRoot: string): Promise<string[]> {
  const violations: string[] = [];
  const configPath = join(repoRoot, ".changeset", "config.json");
  const configFile = Bun.file(configPath);
  if (!(await configFile.exists())) {
    return ["Missing .changeset/config.json"];
  }

  const config = (await configFile.json()) as ChangesetsConfigFile;

  if (config.baseBranch !== "main") {
    violations.push(`Expected baseBranch "main", found "${String(config.baseBranch)}"`);
  }

  if (config.access !== "restricted") {
    violations.push(`Expected access "restricted", found "${String(config.access)}"`);
  }

  const privatePackages =
    typeof config.privatePackages === "boolean"
      ? { version: config.privatePackages, tag: config.privatePackages }
      : {
          version: config.privatePackages?.version === true,
          tag: config.privatePackages?.tag === true,
        };

  if (!privatePackages.version || !privatePackages.tag) {
    violations.push('Expected privatePackages to enable both "version": true and "tag": true');
  }

  const ignorePatterns = config.ignore ?? [];
  const rootPkg = (await Bun.file(join(repoRoot, "package.json")).json()) as {
    workspaces?: string[];
  };
  const workspaceNames: string[] = [];

  for (const pattern of rootPkg.workspaces ?? []) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for await (const match of glob.scan({ cwd: repoRoot })) {
      const pkg = (await Bun.file(join(repoRoot, match)).json()) as {
        name?: string;
        private?: boolean;
      };
      if (pkg.name) {
        workspaceNames.push(pkg.name);
        if (pkg.name === "openstudy" && pkg.private !== true) {
          violations.push('Anchor package "openstudy" (apps/web) must remain "private": true');
        }
      }
    }
  }

  if (!workspaceNames.includes("openstudy")) {
    violations.push('Workspace is missing anchor package "openstudy" (apps/web)');
  }

  if (ignorePatterns.some((pattern) => matchesGlobPattern(pattern, "openstudy"))) {
    violations.push('Anchor package "openstudy" must not be ignored in .changeset/config.json');
  }

  for (const name of workspaceNames) {
    if (name === "openstudy") {
      continue;
    }
    const ignored = ignorePatterns.some((pattern) => matchesGlobPattern(pattern, name));
    if (!ignored) {
      violations.push(
        `Non-anchor workspace package "${name}" must be ignored in .changeset/config.json`,
      );
    }
  }

  return violations;
}

export async function validateReleaseWorkflow(repoRoot: string): Promise<string[]> {
  const violations: string[] = [];
  const workflowPath = join(repoRoot, ".github", "workflows", "release.yml");
  const workflowFile = Bun.file(workflowPath);
  if (!(await workflowFile.exists())) {
    return ["Missing .github/workflows/release.yml"];
  }

  let doc: WorkflowDocument;
  try {
    doc = Bun.YAML.parse(await workflowFile.text()) as WorkflowDocument;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`Invalid YAML in .github/workflows/release.yml: ${detail}`];
  }

  const workflowRun = doc.on?.workflow_run;
  if (
    !workflowRun?.workflows?.includes("CI") ||
    !workflowRun.types?.includes("completed") ||
    !workflowRun.branches?.includes("main")
  ) {
    violations.push('release.yml must trigger on workflow_run of "CI" completed on "main"');
  }
  if (doc.on?.push !== undefined) {
    violations.push("release.yml must not trigger on push; it runs after CI passes on main");
  }

  if (doc.concurrency?.["cancel-in-progress"] !== false) {
    violations.push("release.yml concurrency must set cancel-in-progress: false");
  }

  if (doc.env?.IMAGE_NAME !== EXPECTED_IMAGE) {
    violations.push(`release.yml top-level env.IMAGE_NAME must be "${EXPECTED_IMAGE}"`);
  }

  if (doc.env?.IMAGE_LICENSES !== "AGPL-3.0-only") {
    violations.push('release.yml top-level env.IMAGE_LICENSES must be "AGPL-3.0-only"');
  }

  const jobs = doc.jobs ?? {};

  // 1. Validate release job (direct-push Changesets versioning + GitHub Release)
  const releaseJob = jobs.release;
  if (!releaseJob) {
    violations.push('release.yml must define a "release" job');
  } else {
    const guard = releaseJob.if ?? "";
    if (
      !guard.includes("github.event.workflow_run.conclusion == 'success'") ||
      !guard.includes("github.event.workflow_run.event == 'push'")
    ) {
      violations.push("release job must only run after CI concluded success for a push");
    }
    if (
      doc.on?.workflow_dispatch !== undefined &&
      !guard.includes("github.ref == 'refs/heads/main'")
    ) {
      violations.push(
        "release job must guard workflow_dispatch with if: github.ref == 'refs/heads/main'",
      );
    }
    if (releaseJob.permissions?.contents !== "write") {
      violations.push('release job must request "contents: write"');
    }
    if (releaseJob.permissions?.packages !== "read") {
      violations.push('release job must request "packages: read" to check published image tags');
    }

    const steps = releaseJob.steps ?? [];
    if (steps.some((step) => step.uses?.startsWith("changesets/action@"))) {
      violations.push("release job must push versions directly instead of opening a release PR");
    }

    const checkoutStep = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    if (!String(checkoutStep?.with?.["ssh-key"] ?? "").includes("secrets.RELEASE_DEPLOY_KEY")) {
      violations.push(
        "release job checkout must use ssh-key: secrets.RELEASE_DEPLOY_KEY so its push bypasses the ruleset",
      );
    }
    if (checkoutStep?.with?.["fetch-depth"] !== 0) {
      violations.push(
        "release job checkout must set fetch-depth: 0 to locate the release commit during recovery",
      );
    }

    const runs = steps.map((step) => step.run ?? "").join("\n");
    if (!runs.includes("changeset status")) {
      violations.push('release job must check pending changesets with "changeset status"');
    }
    if (!runs.includes("bun run version-packages")) {
      violations.push('release job must version with "bun run version-packages"');
    }
    if (!runs.includes('git commit -m "chore: release"')) {
      violations.push('release job must commit versions as "chore: release"');
    }
    if (!runs.includes("git push")) {
      violations.push("release job must push the release commit");
    }
    // Matching the whole line, and refusing continue-on-error, keeps a missing changelog entry
    // from being swallowed.
    const lines = runs.split("\n");
    const extraction = lines.indexOf(EXTRACT_RELEASE_NOTES);
    const versioning = lines.findIndex((line) => line.includes("bun run version-packages"));
    const push = lines.findIndex((line) => line.includes("git push"));
    const extractSteps = steps.filter((step) => step.run?.includes(EXTRACT_RELEASE_NOTES));
    if (extraction === -1 || extractSteps.some((step) => step["continue-on-error"])) {
      violations.push(
        `release job must fail unless this line succeeds: ${EXTRACT_RELEASE_NOTES} (extract-release-notes.ts)`,
      );
    } else if (extraction < versioning || extraction > push) {
      violations.push(
        "release job must run extract-release-notes.ts after versioning and before pushing the release",
      );
    }
    const detectIndex = steps.findIndex((step) => step.run?.includes(DETECT_RELEASE));
    const detectStep = detectIndex === -1 ? undefined : steps[detectIndex];
    if (!detectStep || detectStep["continue-on-error"]) {
      violations.push(`release job must fail unless ${DETECT_RELEASE} succeeds`);
    }
    const createReleaseIndex = steps.findIndex((step) =>
      CREATE_GITHUB_RELEASE.test(step.run ?? ""),
    );
    if (!CREATE_GITHUB_RELEASE.test(runs)) {
      violations.push(
        'release job must create the GitHub Release v<version> with gh release create --notes-file "$RUNNER_TEMP/release-notes.md" --generate-notes',
      );
    } else {
      const createReleaseStep = steps[createReleaseIndex];
      if (!String(createReleaseStep?.if ?? "").includes(CREATE_RELEASE_GUARD)) {
        violations.push(
          `release job Create GitHub Release step must guard with "${CREATE_RELEASE_GUARD}" so image-only recovery skips release creation`,
        );
      }
      if (detectIndex !== -1) {
        const hasRecoveryExtract = steps.some(
          (step, index) =>
            index > detectIndex &&
            index < createReleaseIndex &&
            step.run?.includes(EXTRACT_RELEASE_NOTES) &&
            String(step.if ?? "").includes(CREATE_RELEASE_GUARD),
        );
        if (!hasRecoveryExtract) {
          violations.push(
            `release job must extract release notes for recovery between ${DETECT_RELEASE} and Create GitHub Release`,
          );
        }
      }
    }
    const metaStep = steps.find((step) =>
      step.run?.includes("bun tooling/config/scripts/compute-release-metadata.ts"),
    );
    if (!metaStep || !INCLUDE_EDGE_EXPR.test(String(metaStep.env?.INCLUDE_EDGE ?? ""))) {
      violations.push(
        "release job must run compute-release-metadata.ts with steps.version.outputs.include_edge as INCLUDE_EDGE",
      );
    }

    for (const requiredOutput of [
      "published",
      "version",
      "tags_json",
      "sha",
      "short_sha",
      "created",
    ]) {
      if (!releaseJob.outputs?.[requiredOutput]) {
        violations.push(`release job must expose output "${requiredOutput}"`);
      }
    }
  }

  // 2. Validate build job (native parallel linux/amd64 + linux/arm64 push-by-digest)
  const buildJob = jobs.build;
  if (!buildJob) {
    violations.push('release.yml must define a "build" job');
  } else {
    if (!normalizeNeeds(buildJob.needs).includes("release")) {
      violations.push('build job must depend on "release"');
    }
    if (buildJob.permissions?.packages !== "write") {
      violations.push('build job must request "packages: write"');
    }

    const matrixInclude = buildJob.strategy?.matrix?.include ?? [];
    const hasAmd64 = matrixInclude.some(
      (entry) => entry.platform === "linux/amd64" && entry.runner === "ubuntu-latest",
    );
    const hasArm64 = matrixInclude.some(
      (entry) => entry.platform === "linux/arm64" && entry.runner === "ubuntu-24.04-arm",
    );
    if (!hasAmd64) {
      violations.push(
        'build matrix must include { platform: "linux/amd64", runner: "ubuntu-latest" }',
      );
    }
    if (!hasArm64) {
      violations.push(
        'build matrix must include { platform: "linux/arm64", runner: "ubuntu-24.04-arm" }',
      );
    }

    const steps = buildJob.steps ?? [];
    const buildCheckout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    if (!String(buildCheckout?.with?.ref ?? "").includes("needs.release.outputs.sha")) {
      violations.push("build job must check out needs.release.outputs.sha, the commit it tags");
    }
    const buildPushStep = steps.find((step) => step.uses?.startsWith("docker/build-push-action@"));
    if (!buildPushStep) {
      violations.push("build job must run docker/build-push-action");
    } else {
      const inputs = buildPushStep.with ?? {};
      const outputsSpec = String(inputs.outputs ?? "");
      const targetsExpectedImage =
        outputsSpec.includes(EXPECTED_IMAGE) || outputsSpec.includes("env.IMAGE_NAME");
      if (
        !targetsExpectedImage ||
        !outputsSpec.includes("push-by-digest=true") ||
        !outputsSpec.includes("name-canonical=true") ||
        !outputsSpec.includes("push=true")
      ) {
        violations.push(
          `docker/build-push-action outputs must push per-arch digests to "${EXPECTED_IMAGE}" with push-by-digest=true,name-canonical=true,push=true`,
        );
      }
      if (inputs.provenance !== "mode=max") {
        violations.push('docker/build-push-action must set provenance: "mode=max"');
      }
      if (inputs.sbom !== true) {
        violations.push("docker/build-push-action must set sbom: true");
      }
      const labels = String(inputs.labels ?? "");
      for (const requiredLabel of REQUIRED_OCI_LABELS) {
        if (!labels.includes(requiredLabel)) {
          violations.push(`docker/build-push-action labels missing "${requiredLabel}"`);
        }
      }
    }
  }

  // 3. Validate merge-manifest job
  const mergeJob = jobs["merge-manifest"];
  if (!mergeJob) {
    violations.push('release.yml must define a "merge-manifest" job');
  } else {
    const needs = normalizeNeeds(mergeJob.needs);
    if (!needs.includes("release") || !needs.includes("build")) {
      violations.push('merge-manifest job must depend on both "release" and "build"');
    }
    if (mergeJob.permissions?.packages !== "write") {
      violations.push('merge-manifest job must request "packages: write"');
    }
    const mergeRuns = (mergeJob.steps ?? []).map((step) => step.run ?? "").join("\n");
    if (!mergeRuns.includes("docker buildx imagetools create")) {
      violations.push('merge-manifest job must run "docker buildx imagetools create"');
    }
    const mergeAll = JSON.stringify(mergeJob);
    if (!mergeAll.includes(EXPECTED_IMAGE) && !mergeAll.includes("env.IMAGE_NAME")) {
      violations.push(`merge-manifest job must target "${EXPECTED_IMAGE}"`);
    }
    if (!mergeJob.outputs?.digest) {
      violations.push('merge-manifest job must expose output "digest"');
    } else if (!mergeRuns.includes('echo "digest=$digest" >> "$GITHUB_OUTPUT"')) {
      violations.push('merge-manifest job must write the image index digest to "$GITHUB_OUTPUT"');
    }
  }

  // 4. The upgrade test starts from the latest release, so publishing one moves its pin.
  const pinJob = jobs["pin-upgrade-test"];
  if (!pinJob) {
    violations.push('release.yml must define a "pin-upgrade-test" job');
  } else {
    const needs = normalizeNeeds(pinJob.needs);
    if (!needs.includes("release") || !needs.includes("merge-manifest")) {
      violations.push('pin-upgrade-test job must depend on both "release" and "merge-manifest"');
    }
    if (!String(pinJob.if).includes("needs.release.outputs.published == 'true'")) {
      violations.push("pin-upgrade-test job must only run when the run published a release");
    }
    const steps = pinJob.steps ?? [];
    const pinCheckout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    if (
      pinJob.environment?.name !== "release" ||
      !String(pinCheckout?.with?.["ssh-key"] ?? "").includes("secrets.RELEASE_DEPLOY_KEY")
    ) {
      violations.push(
        "pin-upgrade-test job must run in environment release and check out with secrets.RELEASE_DEPLOY_KEY",
      );
    }
    const pinStep = steps.find(
      (step) => typeof step.run === "string" && step.run.includes(PIN_PREVIOUS_RELEASE),
    );
    const runs = steps.map((step) => (typeof step.run === "string" ? step.run : "")).join("\n");
    const pinIndex = runs.indexOf(PIN_PREVIOUS_RELEASE);
    const pushIndex = runs.indexOf("git push", pinIndex === -1 ? 0 : pinIndex);
    if (!pinStep || pinIndex === -1 || pushIndex === -1) {
      violations.push(
        `pin-upgrade-test job must run "${PIN_PREVIOUS_RELEASE}" and push the moved pin`,
      );
    } else if (!RELEASE_VERSION_EXPR.test(String(pinStep.env?.RELEASE_VERSION ?? ""))) {
      violations.push(
        "pin-upgrade-test job must pass needs.release.outputs.version as RELEASE_VERSION",
      );
    } else if (!MERGE_DIGEST_EXPR.test(String(pinStep.env?.RELEASE_DIGEST ?? ""))) {
      violations.push(
        "pin-upgrade-test job must pass needs.merge-manifest.outputs.digest as RELEASE_DIGEST",
      );
    }
    if (pinJob["continue-on-error"] || steps.some((step) => step["continue-on-error"])) {
      violations.push("pin-upgrade-test job must fail when the pin does not move");
    }
  }

  return violations;
}

export async function validateDockerfile(repoRoot: string): Promise<string[]> {
  const violations: string[] = [];
  const dockerfilePath = join(repoRoot, "Dockerfile");
  const dockerignorePath = join(repoRoot, ".dockerignore");

  const dockerfile = Bun.file(dockerfilePath);
  if (!(await dockerfile.exists())) {
    return ["Missing root Dockerfile"];
  }
  if (!(await Bun.file(dockerignorePath).exists())) {
    violations.push("Missing root .dockerignore");
  }

  const content = await dockerfile.text();
  const lines = content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  if (!content.includes("turbo prune openstudy --docker")) {
    violations.push('Dockerfile must prune the monorepo with "turbo prune openstudy --docker"');
  }

  const fromLines = lines.filter((line) => /^FROM\s+/i.test(line));
  const finalFrom = fromLines.at(-1);
  if (!finalFrom || !/^FROM\s+oven\/bun:1-slim(\s|$)/i.test(finalFrom)) {
    violations.push('Final Dockerfile stage must use base image "oven/bun:1-slim"');
  }

  if (!content.includes("--production") || !content.includes("--frozen-lockfile")) {
    violations.push(
      "Dockerfile must install production dependencies with --frozen-lockfile --production",
    );
  }

  // Inspect only the final stage instructions for runtime invariants.
  const lastFromIndex = lines.findLastIndex((line) => /^FROM\s+/i.test(line));
  const finalStageLines = lastFromIndex >= 0 ? lines.slice(lastFromIndex + 1) : [];

  const userLines = finalStageLines.filter((line) => /^USER\s+/i.test(line));
  const finalUser = userLines.at(-1);
  if (!finalUser || !/^USER\s+[1-9]\d*:[1-9]\d*$/i.test(finalUser)) {
    violations.push(
      `Final stage must run under a non-root numeric UID:GID (e.g. "USER 1000:1000"), found "${finalUser ?? "(missing)"}"`,
    );
  }

  if (!finalStageLines.some((line) => /^VOLUME\s+\["\/data"\]$/i.test(line))) {
    violations.push('Final stage must declare VOLUME ["/data"]');
  }

  const finalStageText = finalStageLines.join("\n");
  if (!finalStageText.includes("OPENSTUDY_DATA_DIR=/data")) {
    violations.push("Final stage must default OPENSTUDY_DATA_DIR=/data");
  }
  if (!finalStageText.includes("AUTO_MIGRATE=true")) {
    violations.push("Final stage must default AUTO_MIGRATE=true");
  }

  const entrypointOrCmd = finalStageLines.filter((line) => /^(CMD|ENTRYPOINT)\s+/i.test(line));
  const startCmd = entrypointOrCmd.at(-1) ?? "";
  if (!startCmd.includes("apps/web/scripts/start.ts")) {
    violations.push(
      'Final stage must launch via "apps/web/scripts/start.ts" (not Nitro server directly or a root entrypoint script)',
    );
  }
  if (/\bchown\b/.test(startCmd) || /\.sh\b/.test(startCmd)) {
    violations.push("Final stage must not use a shell/chown entrypoint");
  }

  return violations;
}
