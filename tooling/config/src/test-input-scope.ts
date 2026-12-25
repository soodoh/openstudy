import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { citedFiles, listScannableFiles } from "./docs-links";

export type MissingTestInputList =
  | "openstudy-turbo-inputs"
  | "config-turbo-inputs"
  | "ci-checks-scope";

export interface TestInputScopeViolation {
  readonly file: string;
  readonly missingFrom: MissingTestInputList;
}

const RUNBOOK_FILES_MODULE = "apps/web/src/server/self-hosting-runbook-files.ts";
const CI_GATE_SCRIPT = "tooling/config/scripts/ci-gate.sh";
const TURBO_ROOT_PREFIX = "$TURBO_ROOT$/";
const NEGATED_TURBO_ROOT_PREFIX = "!$TURBO_ROOT$/";

/**
 * Paths `@openstudy/config#test` must include in `turbo.json` so edits to `turbo.json`, the
 * runbook file list, `ci-gate.sh`, or newly added non-vendored Markdown at any depth miss Turbo's
 * cache during `bun run test`.
 */
const CONFIG_GUARD_REQUIRED_INPUTS = [
  ".github/PULL_REQUEST_TEMPLATE.md",
  "README.md",
  RUNBOOK_FILES_MODULE,
  "apps/web/notes/guide.md",
  "notes/todo.md",
  CI_GATE_SCRIPT,
  "turbo.json",
] as const;

export function formatTestInputScopeViolation(violation: TestInputScopeViolation): string {
  switch (violation.missingFrom) {
    case "openstudy-turbo-inputs":
      return `${violation.file} is missing from openstudy#test inputs in turbo.json`;
    case "config-turbo-inputs":
      return `${violation.file} is missing from @openstudy/config#test inputs in turbo.json`;
    case "ci-checks-scope":
      return `${violation.file} is missing from CI Checks scope (APP_PATHS + CHECKS_ONLY_PATHS in tooling/config/scripts/ci-gate.sh)`;
    default: {
      const unreachable: never = violation.missingFrom;
      return unreachable;
    }
  }
}

function matchesTurboPattern(packageDir: string, pattern: string, file: string): boolean {
  if (pattern === "$TURBO_DEFAULT$") {
    return file.startsWith(`${packageDir}/`);
  }
  if (pattern.startsWith(TURBO_ROOT_PREFIX)) {
    return new Bun.Glob(pattern.slice(TURBO_ROOT_PREFIX.length)).match(file);
  }
  if (!file.startsWith(`${packageDir}/`)) {
    return false;
  }
  return new Bun.Glob(pattern).match(file.slice(packageDir.length + 1));
}

export function isCoveredByTurboInputs(
  packageDir: string,
  inputs: readonly string[],
  file: string,
): boolean {
  let included = false;
  for (const input of inputs) {
    if (input.startsWith("!")) {
      const excludedPattern = input.startsWith(NEGATED_TURBO_ROOT_PREFIX)
        ? `${TURBO_ROOT_PREFIX}${input.slice(NEGATED_TURBO_ROOT_PREFIX.length)}`
        : input.slice(1);
      if (matchesTurboPattern(packageDir, excludedPattern, file)) {
        return false;
      }
    } else if (!included && matchesTurboPattern(packageDir, input, file)) {
      included = true;
    }
  }
  return included;
}

async function loadRunbookTestRepoFiles(root: string): Promise<readonly string[]> {
  const mod = (await import(pathToFileURL(join(root, RUNBOOK_FILES_MODULE)).href)) as {
    RUNBOOK_TEST_REPO_FILES?: unknown;
  };
  const files = mod.RUNBOOK_TEST_REPO_FILES;
  if (
    !Array.isArray(files) ||
    files.length === 0 ||
    !files.every((item): item is string => typeof item === "string" && item.length > 0)
  ) {
    throw new Error(`${RUNBOOK_FILES_MODULE} must export a non-empty RUNBOOK_TEST_REPO_FILES list`);
  }
  return files;
}

function listFilesInChecksScope(root: string, pathspecs: readonly string[]): Set<string> {
  if (pathspecs.length === 0) {
    return new Set();
  }
  const result = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...pathspecs],
    { cwd: root },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git ls-files failed in ${root}: ${result.stderr.toString()}`);
  }
  return new Set(
    result.stdout
      .toString()
      .split("\0")
      .filter((file) => Boolean(file) && existsSync(join(root, file))),
  );
}

export async function checkTestInputScope(root: string): Promise<TestInputScopeViolation[]> {
  const runbookFiles = await loadRunbookTestRepoFiles(root);
  const turbo = (await Bun.file(join(root, "turbo.json")).json()) as {
    tasks?: Record<string, { inputs?: string[] }>;
  };
  const openstudyInputs = turbo.tasks?.["openstudy#test"]?.inputs ?? [];
  const configInputs = turbo.tasks?.["@openstudy/config#test"]?.inputs ?? [];

  const ciGate = await Bun.file(join(root, CI_GATE_SCRIPT)).text();
  const checksPathspecs = [
    ...parseCiGateArray(ciGate, "APP_PATHS"),
    ...parseCiGateArray(ciGate, "CHECKS_ONLY_PATHS"),
  ];
  const inChecksScope = listFilesInChecksScope(root, checksPathspecs);

  const scanned = listScannableFiles(root);
  const runbookFileSet = new Set(runbookFiles);
  const checksCandidates = [
    ...new Set([...runbookFileSet, ...scanned, ...citedFiles(root, scanned)]),
  ].sort();

  const violations: TestInputScopeViolation[] = [];
  for (const required of CONFIG_GUARD_REQUIRED_INPUTS) {
    if (!isCoveredByTurboInputs("tooling/config", configInputs, required)) {
      violations.push({ file: required, missingFrom: "config-turbo-inputs" });
    }
  }
  for (const file of checksCandidates) {
    if (runbookFileSet.has(file) && !isCoveredByTurboInputs("apps/web", openstudyInputs, file)) {
      violations.push({ file, missingFrom: "openstudy-turbo-inputs" });
    }
    if (!inChecksScope.has(file)) {
      violations.push({ file, missingFrom: "ci-checks-scope" });
    }
  }
  return violations;
}

export function parseCiGateArray(script: string, name: string): string[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = new RegExp(`^\\s*${escaped}=\\(`, "m").exec(script);
  if (!header) {
    throw new Error(`Missing bash array "${name}"`);
  }

  const items: string[] = [];
  let token = "";
  let inToken = false;

  for (let i = header.index + header[0].length; i < script.length; i++) {
    const ch = script[i] as string;
    if (ch === ")") {
      if (inToken) items.push(token);
      return items;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        items.push(token);
        token = "";
        inToken = false;
      }
      continue;
    }
    if (ch === "#" && !inToken) {
      const newline = script.indexOf("\n", i + 1);
      if (newline === -1) break;
      i = newline;
      continue;
    }
    if (ch === "'") {
      inToken = true;
      const close = script.indexOf("'", i + 1);
      if (close === -1) {
        throw new Error(`Unterminated single quote in bash array "${name}"`);
      }
      token += script.slice(i + 1, close);
      i = close;
      continue;
    }
    if (ch === '"') {
      inToken = true;
      i++;
      while (i < script.length && script[i] !== '"') {
        if (script[i] === "\\" && i + 1 < script.length) {
          i++;
        }
        token += script[i] as string;
        i++;
      }
      if (i >= script.length) {
        throw new Error(`Unterminated double quote in bash array "${name}"`);
      }
      continue;
    }
    if (ch === "\\" && i + 1 < script.length) {
      inToken = true;
      i++;
      token += script[i] as string;
      continue;
    }
    inToken = true;
    token += ch;
  }

  throw new Error(`Unterminated bash array "${name}"`);
}
