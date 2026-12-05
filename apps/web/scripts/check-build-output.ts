import { join, resolve } from "node:path";
import { OPENSTUDY_MATHJAX_OUTPUT_FILENAME } from "@openstudy/config/vite-mathjax";
import { checkWebBuildOutput } from "@openstudy/config/workspace-boundaries";

const webDir = resolve(import.meta.dir, "..");
const violations = await checkWebBuildOutput(webDir);

const mathjaxAssetPath = join(webDir, ".output", "public", OPENSTUDY_MATHJAX_OUTPUT_FILENAME);
const mathjaxAsset = Bun.file(mathjaxAssetPath);
if (!(await mathjaxAsset.exists())) {
  violations.push({
    packageName: "openstudy",
    file: `.output/public/${OPENSTUDY_MATHJAX_OUTPUT_FILENAME}`,
    reason: "Missing self-hosted MathJax SVG + mhchem static asset in Nitro public output",
  });
} else {
  const content = await mathjaxAsset.text();
  if (!content.includes("MathJax") || !content.includes("mhchem")) {
    violations.push({
      packageName: "openstudy",
      file: `.output/public/${OPENSTUDY_MATHJAX_OUTPUT_FILENAME}`,
      reason: "Self-hosted MathJax static asset does not contain expected MathJax + mhchem bundle",
    });
  }
}

if (violations.length > 0) {
  console.error("[openstudy:build] Bundle boundary check failed:");
  for (const violation of violations) {
    console.error(`- ${violation.file}: ${violation.reason}`);
  }
  process.exit(1);
}
