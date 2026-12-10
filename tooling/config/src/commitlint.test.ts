import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const COMMITLINT_BIN = join(REPO_ROOT, "node_modules/.bin/commitlint");

async function lintCommitMessage(message: string): Promise<{ exitCode: number; output: string }> {
  const proc = Bun.spawn(["bun", COMMITLINT_BIN], {
    cwd: REPO_ROOT,
    stdin: new Blob([message]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: `${stdout}${stderr}` };
}

describe("commitlint.config.ts", () => {
  test("accepts valid conventional commits, alphanumeric kebab scopes, breaking markers, and git merges/reverts", async () => {
    const validMessages = [
      "feat: add deck export",
      "fix(ui): align button padding",
      "test(e2e): verify offline study smoke flow",
      "fix(anki-interop): handle missing media reference",
      "feat(v1): expose collection sync endpoint",
      "feat!: drop legacy template format",
      "feat(card-runtime)!: change sandbox handshake",
      "Merge branch 'main' into feat/offline-sync",
      'Revert "feat: add deck export"',
    ];

    const results = await Promise.all(validMessages.map((msg) => lintCommitMessage(msg)));
    for (const [index, result] of results.entries()) {
      expect(result.exitCode, `Expected pass for "${validMessages[index]}": ${result.output}`).toBe(
        0,
      );
    }
  });

  test("accepts body and footer lines over 100 characters", async () => {
    const longLine = "a".repeat(150);
    const messages = [
      `fix: handle long body\n\n${longLine}`,
      // `BREAKING CHANGE:` is parsed as a footer note; a bare `Refs:` line is parsed as body.
      `fix: handle long footer\n\nShort body.\n\nBREAKING CHANGE: ${longLine}`,
    ];

    const results = await Promise.all(messages.map((msg) => lintCommitMessage(msg)));
    for (const [index, result] of results.entries()) {
      expect(result.exitCode, `Expected pass for "${messages[index]}": ${result.output}`).toBe(0);
    }
  });

  test("rejects non-conventional subjects, unknown types, trailing periods, overlong headers, and invalid scopes", async () => {
    const invalidMessages = [
      "Add deck export",
      "feat: Add deck export",
      "docs: add deck export.",
      "unknown: do something",
      "feat(BadScope): align button",
      "feat(bad_scope): align button",
      "feat(bad--scope): align button",
      "feat(-bad): align button",
      "feat(bad-): align button",
      `feat: ${"a".repeat(95)}`,
    ];

    const results = await Promise.all(invalidMessages.map((msg) => lintCommitMessage(msg)));
    for (const [index, result] of results.entries()) {
      expect(result.exitCode, `Expected failure for "${invalidMessages[index]}"`).not.toBe(0);
    }
  });
});
