import { resolve } from "node:path";
import {
  discoverVisualSpecs,
  executeVisualSuitesInContainer,
  parseVisualRunnerArgs,
  runVisualTestsInDocker,
  VISUAL_RUNNER_HELP,
  VISUAL_SNAPSHOT_STAGE_DIR_ENV,
} from "../src/visual-runner";

const repoRoot = resolve(import.meta.dir, "../../..");

try {
  const availableSpecs = await discoverVisualSpecs(repoRoot);
  const parsed = parseVisualRunnerArgs(process.argv.slice(2), process.env, { availableSpecs });

  if (parsed.help) {
    console.log(VISUAL_RUNNER_HELP);
    process.exit(0);
  }

  const exitCode = parsed.inContainer
    ? await executeVisualSuitesInContainer(parsed, {
        repoRoot,
        snapshotStageDir: process.env[VISUAL_SNAPSHOT_STAGE_DIR_ENV],
      })
    : await runVisualTestsInDocker(parsed, {
        repoRoot,
        env: process.env,
      });

  process.exit(exitCode);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
