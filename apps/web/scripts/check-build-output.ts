import { resolve } from "node:path";
import { checkWebBuildOutput } from "@openstudy/config/workspace-boundaries";

const webDir = resolve(import.meta.dir, "..");
const violations = await checkWebBuildOutput(webDir);

if (violations.length > 0) {
  console.error("[openstudy:build] Bundle boundary check failed:");
  for (const violation of violations) {
    console.error(`- ${violation.file}: ${violation.reason}`);
  }
  process.exit(1);
}
