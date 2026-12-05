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
  readonly status: string;
  readonly conclusion: string | null;
  readonly url: string;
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
    "databaseId,status,conclusion,url",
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

if (targetRun.status === "completed") {
  process.stdout.write(
    `Run ${targetRun.databaseId} already completed with conclusion: ${targetRun.conclusion ?? "unknown"}\n`,
  );
  process.exit(targetRun.conclusion === "success" ? 0 : 1);
}

const watchProc = Bun.spawn(
  ["gh", "run", "watch", String(targetRun.databaseId), "--compact", "--exit-status"],
  {
    cwd: repoRoot,
    stdout: "inherit",
    stderr: "inherit",
  },
);
const watchExit = await watchProc.exited;
process.exit(watchExit);
