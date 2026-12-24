import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runAdminCli } from "./admin-cli";
import {
  RUNBOOK_TEST_FILES,
  RUNBOOK_TEST_REPO_FILES,
  type RunbookTestRepoFile,
} from "./self-hosting-runbook-files";

// The operator runbook must name only commands and flags the shipped admin CLI accepts.
const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const ALLOWED_REPO_FILES: ReadonlySet<string> = new Set(RUNBOOK_TEST_REPO_FILES);

function readRepoFile(path: RunbookTestRepoFile): string {
  if (!ALLOWED_REPO_FILES.has(path)) {
    throw new Error(`Add "${path}" to RUNBOOK_TEST_FILES in self-hosting-runbook-files.ts`);
  }
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

function readRunbook(): string {
  return readRepoFile(RUNBOOK_TEST_FILES.runbook);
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
    const sources = RUNBOOK_TEST_FILES.settingSources.map(readRepoFile).join("\n");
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
  const RUNBOOK_URL = `https://github.com/soodoh/openstudy/blob/main/${RUNBOOK_TEST_FILES.runbook}`;

  test("README quickstart commands appear verbatim in the runbook", () => {
    // Compare trimmed lines: the README nests its code blocks in a numbered list.
    const runbookLines = new Set(
      readRunbook()
        .split("\n")
        .map((line) => line.trim()),
    );
    const quickstartLines = [
      ...readRepoFile(RUNBOOK_TEST_FILES.readme).matchAll(/```sh\n([\s\S]*?)```/g),
    ]
      .flatMap((match) => (match[1] as string).split("\n"))
      .map((line) => line.trim())
      .filter((line) => line !== "");
    expect(quickstartLines.length).toBeGreaterThan(0);
    expect(quickstartLines.filter((line) => !runbookLines.has(line))).toEqual([]);
  });

  test("README links the runbook, the license, and the changelog by repository path", () => {
    const readme = readRepoFile(RUNBOOK_TEST_FILES.readme);
    for (const path of [
      RUNBOOK_TEST_FILES.runbook,
      RUNBOOK_TEST_FILES.license,
      "apps/web/CHANGELOG.md",
    ]) {
      expect(readme).toContain(`](${path})`);
    }
    // The canonical text indents its title.
    expect(readRepoFile(RUNBOOK_TEST_FILES.license).trimStart()).toStartWith(
      "GNU AFFERO GENERAL PUBLIC LICENSE",
    );
  });

  test("the landing documentation link targets the runbook on GitHub", () => {
    expect(readRepoFile(RUNBOOK_TEST_FILES.landingApp)).toContain(`href="${RUNBOOK_URL}"`);
    expect(existsSync(resolve(REPO_ROOT, RUNBOOK_URL.split("/blob/main/")[1] as string))).toBe(
      true,
    );
  });
});
