import { resolve } from "node:path";
import { runReleaseTag } from "../src/release-pipeline";

const repoRoot = resolve(import.meta.dir, "../../..");
const result = await runReleaseTag({
  repoRoot,
  env: process.env,
  outputFile: process.env.CHANGESETS_OUTPUT,
});

if (result.stdout) {
  process.stdout.write(result.stdout);
}
if (result.stderr) {
  process.stderr.write(result.stderr);
}

process.exit(result.exitCode);
