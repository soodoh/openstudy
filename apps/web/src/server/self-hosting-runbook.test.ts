import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runAdminCli } from "./admin-cli";

// The operator runbook must name only commands and flags the shipped admin CLI accepts.
const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const RUNBOOK_PATH = resolve(REPO_ROOT, "docs/self-hosting.md");

function readRunbook(): string {
  return readFileSync(RUNBOOK_PATH, "utf8");
}

async function readUsage(): Promise<string> {
  const lines: string[] = [];
  await runAdminCli(["--help"], {}, { stdout: (line) => lines.push(line), stderr: () => {} });
  return lines.join("\n");
}

describe("operator self-hosting runbook", () => {
  test("uses only admin CLI commands and flags listed in the CLI usage, and documents every command", async () => {
    const usage = await readUsage();
    const usageCommands = new Set(
      [...usage.matchAll(/^ {2}([a-z][a-z-]+)/gm)].map((match) => match[1] as string),
    );
    const usageFlags = new Set([...usage.matchAll(/--[a-z][a-z-]*/g)].map((match) => match[0]));
    expect(usageCommands.has("restore-prep")).toBe(true);

    const invocations = [...readRunbook().matchAll(/bun run admin ([a-z][a-z-]*)([^\n`]*)/g)];
    expect(invocations.length).toBeGreaterThan(0);

    const unknown: string[] = [];
    const documented = new Set<string>();
    for (const [whole, command, rest] of invocations) {
      documented.add(command as string);
      if (!usageCommands.has(command as string)) unknown.push(whole);
      for (const [flag] of (rest ?? "").matchAll(/--[a-z][a-z-]*/g)) {
        if (!usageFlags.has(flag)) unknown.push(`${whole} (flag ${flag})`);
      }
    }
    expect(unknown).toEqual([]);
    expect([...usageCommands].filter((command) => !documented.has(command))).toEqual([]);
  });

  test("names only OpenStudy settings that the config, Compose files, or Caddyfile read", () => {
    const sources = [
      "apps/web/src/server/config.ts",
      "deploy/compose.yaml",
      "deploy/compose.caddy.yaml",
      "deploy/Caddyfile",
      "Dockerfile",
    ]
      .map((path) => readFileSync(resolve(REPO_ROOT, path), "utf8"))
      .join("\n");
    const named = new Set(
      [...readRunbook().matchAll(/\bOPENSTUDY_[A-Z_]*[A-Z]\b/g)].map((m) => m[0]),
    );
    expect(named.size).toBeGreaterThan(0);
    expect([...named].filter((name) => !sources.includes(name))).toEqual([]);
  });

  test("links only deploy files that exist", () => {
    const paths = new Set(
      [...readRunbook().matchAll(/\.\.\/deploy\/[A-Za-z0-9._-]+/g)].map((m) => m[0]),
    );
    expect(paths.size).toBeGreaterThan(0);
    const docsDir = resolve(REPO_ROOT, "docs");
    expect([...paths].filter((path) => !existsSync(resolve(docsDir, path)))).toEqual([]);
  });
});

// The root README quickstart and the landing page point operators at the runbook; their
// commands must not drift from it.
describe("public entry points to the runbook", () => {
  const RUNBOOK_URL = "https://github.com/soodoh/openstudy/blob/main/docs/self-hosting.md";

  function readRepoFile(path: string): string {
    return readFileSync(resolve(REPO_ROOT, path), "utf8");
  }

  test("README quickstart commands appear verbatim in the runbook", () => {
    // Compare trimmed lines: the README nests its code blocks in a numbered list.
    const runbookLines = new Set(
      readRunbook()
        .split("\n")
        .map((line) => line.trim()),
    );
    const quickstartLines = [...readRepoFile("README.md").matchAll(/```sh\n([\s\S]*?)```/g)]
      .flatMap((match) => (match[1] as string).split("\n"))
      .map((line) => line.trim())
      .filter((line) => line !== "");
    expect(quickstartLines.length).toBeGreaterThan(0);
    expect(quickstartLines.filter((line) => !runbookLines.has(line))).toEqual([]);
  });

  test("README links the runbook, the license, and the changelog by repository path", () => {
    const readme = readRepoFile("README.md");
    for (const path of ["docs/self-hosting.md", "LICENSE", "apps/web/CHANGELOG.md"]) {
      expect(readme).toContain(`](${path})`);
    }
    expect(readRepoFile("LICENSE")).toStartWith("GNU AFFERO GENERAL PUBLIC LICENSE");
  });

  test("the landing documentation link targets the runbook on GitHub", () => {
    expect(readRepoFile("apps/landing/src/app.tsx")).toContain(`href="${RUNBOOK_URL}"`);
    expect(existsSync(resolve(REPO_ROOT, RUNBOOK_URL.split("/blob/main/")[1] as string))).toBe(
      true,
    );
  });
});
