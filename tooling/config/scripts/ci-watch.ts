import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "../../..");
const args = process.argv.slice(2);

let workflow = "ci.yml";
let commitArg = "";

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i] ?? "";
  if (arg === "--workflow" && args[i + 1]) {
    workflow = args[i + 1] ?? workflow;
    i += 1;
    continue;
  }
  if (!arg.startsWith("-") && !commitArg) {
    commitArg = arg;
  }
}

async function runCapture(
  cmd: readonly string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([...cmd], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const revParse = await runCapture(["git", "rev-parse", commitArg || "HEAD"]);
if (revParse.exitCode !== 0) {
  process.stderr.write(revParse.stderr || "Could not resolve commit SHA.\n");
  process.exit(1);
}
const sha = revParse.stdout.trim();

interface WorkflowRunSummary {
  readonly databaseId: number;
  readonly url: string;
}

interface JobStatus {
  readonly databaseId: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

interface RunStatus {
  readonly status: string;
  readonly conclusion: string | null;
  readonly jobs: readonly JobStatus[];
}

interface CheckAnnotation {
  readonly annotation_level: string;
  readonly message: string;
}

let targetRun: WorkflowRunSummary | null = null;
const deadline = Date.now() + 30_000;

while (Date.now() < deadline) {
  const listRes = await runCapture([
    "gh",
    "run",
    "list",
    "--workflow",
    workflow,
    "--commit",
    sha,
    "--limit",
    "5",
    "--json",
    "databaseId,url",
  ]);
  if (listRes.exitCode !== 0) {
    process.stderr.write(listRes.stderr || `Failed to query workflow runs for ${workflow}.\n`);
    process.exit(listRes.exitCode);
  }
  const runs = JSON.parse(listRes.stdout || "[]") as WorkflowRunSummary[];
  if (runs[0]) {
    targetRun = runs[0];
    break;
  }
  await Bun.sleep(2_000);
}

if (!targetRun) {
  process.stderr.write(`No ${workflow} run appeared for commit ${sha.slice(0, 7)} within 30s.\n`);
  process.exit(1);
}

process.stdout.write(
  `Watching ${workflow} run ${targetRun.databaseId} (${sha.slice(0, 7)}): ${targetRun.url}\n`,
);

const { hostname, pathname } = new URL(targetRun.url);
const repository = /^\/([^/]+\/[^/]+)\/actions\/runs\/\d+$/.exec(pathname)?.[1];
if (!repository) {
  process.stderr.write(`Could not resolve repository from workflow run URL: ${targetRun.url}\n`);
  process.exit(1);
}

async function printFlakyTests(annRepo: string, jobs: readonly JobStatus[]) {
  // GitHub's Playwright reporter publishes a notice even when the job passes on retry.
  const summaries = await Promise.all(
    jobs.map(async (job) => {
      const result = await runCapture([
        "gh",
        "api",
        "--hostname",
        hostname,
        `repos/${annRepo}/check-runs/${job.databaseId}/annotations`,
        "--paginate",
        "--slurp",
      ]);
      if (result.exitCode !== 0) {
        process.stderr.write(
          `Could not read retry annotations for ${job.name}: ${result.stderr.trim()}\n`,
        );
        return [];
      }
      return (JSON.parse(result.stdout) as CheckAnnotation[][])
        .flat()
        .filter(
          (annotation) =>
            annotation.annotation_level === "notice" && /^\s*\d+ flaky\b/m.test(annotation.message),
        )
        .map((annotation) => annotation.message.trim());
    }),
  );
  for (const summary of summaries.flat()) process.stdout.write(`${summary}\n`);
}

let lastRunStatus: string | undefined;
const lastJobStatus = new Map<number, string>();
for (;;) {
  const result = await runCapture([
    "gh",
    "run",
    "view",
    String(targetRun.databaseId),
    "--repo",
    `${hostname}/${repository}`,
    "--json",
    "status,conclusion,jobs",
  ]);
  if (result.exitCode !== 0) {
    process.stderr.write(result.stderr || "Could not read workflow run status.\n");
    process.exit(result.exitCode);
  }
  const run = JSON.parse(result.stdout) as RunStatus;
  if (run.status !== "completed" && run.status !== lastRunStatus) {
    process.stdout.write(`Run: ${run.status}\n`);
    lastRunStatus = run.status;
  }
  for (const job of run.jobs) {
    const state = job.conclusion || job.status;
    if (lastJobStatus.get(job.databaseId) === state) continue;
    process.stdout.write(`  ${job.name}: ${state}\n`);
    lastJobStatus.set(job.databaseId, state);
  }
  if (run.status === "completed") {
    process.stdout.write(`${workflow}: ${run.conclusion ?? "unknown"} — ${targetRun.url}\n`);
    await printFlakyTests(repository, run.jobs);
    process.exit(run.conclusion === "success" ? 0 : 1);
  }
  await Bun.sleep(8_000);
}
