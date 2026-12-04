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
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
}

interface WorkflowJob {
  readonly if?: string;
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
    readonly push?: {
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

  const pushBranches = doc.on?.push?.branches ?? [];
  if (!pushBranches.includes("main")) {
    violations.push('release.yml must trigger on push to "main"');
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

  // 1. Validate release job (changesets/action@v2)
  const releaseJob = jobs.release;
  if (!releaseJob) {
    violations.push('release.yml must define a "release" job');
  } else {
    if (doc.on?.workflow_dispatch !== undefined) {
      const guard = releaseJob.if ?? "";
      if (!guard.includes("github.ref == 'refs/heads/main'")) {
        violations.push(
          "release job must guard workflow_dispatch with if: github.ref == 'refs/heads/main'",
        );
      }
    }
    if (releaseJob.permissions?.contents !== "write") {
      violations.push('release job must request "contents: write"');
    }
    if (releaseJob.permissions?.["pull-requests"] !== "write") {
      violations.push('release job must request "pull-requests: write"');
    }

    const steps = releaseJob.steps ?? [];
    const checkoutStep = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    if (checkoutStep?.with?.["fetch-depth"] !== 0) {
      violations.push("release job checkout step must set fetch-depth: 0 so git tags are visible");
    }

    const changesetsStep = steps.find((step) => step.uses === "changesets/action@v2");
    if (!changesetsStep) {
      violations.push('release job must run "changesets/action@v2"');
    } else {
      const inputs = changesetsStep.with ?? {};
      for (const removed of ["publish", "version", "commit", "title"]) {
        if (removed in inputs) {
          violations.push(`changesets/action@v2 step uses removed v1 input "${removed}"`);
        }
      }
      if (!inputs["publish-script"]) {
        violations.push('changesets/action@v2 step must configure "publish-script"');
      }
      if (!inputs["version-script"]) {
        violations.push('changesets/action@v2 step must configure "version-script"');
      }
      const commitMsg = String(inputs["commit-message"] ?? "");
      const prTitle = String(inputs["pr-title"] ?? "");
      if (!/^[a-z]+(\([a-z0-9-]+\))?:\s.+/.test(commitMsg)) {
        violations.push(
          `changesets/action@v2 commit-message "${commitMsg}" must follow Conventional Commits`,
        );
      }
      if (!/^[a-z]+(\([a-z0-9-]+\))?:\s.+/.test(prTitle)) {
        violations.push(
          `changesets/action@v2 pr-title "${prTitle}" must follow Conventional Commits`,
        );
      }
    }

    for (const requiredOutput of ["published", "version", "tags_json", "short_sha", "created"]) {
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
