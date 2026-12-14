import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  VISUAL_PLAYWRIGHT_IMAGE,
  validateVisualImagePin,
  visualImageReference,
} from "./visual-image";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("pinned visual Playwright container image", () => {
  test("pins the official Linux/amd64 Playwright image by immutable sha256 digest", () => {
    expect(VISUAL_PLAYWRIGHT_IMAGE.repository).toBe("mcr.microsoft.com/playwright");
    expect(VISUAL_PLAYWRIGHT_IMAGE.platform).toBe("linux/amd64");
    expect(VISUAL_PLAYWRIGHT_IMAGE.playwrightVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(VISUAL_PLAYWRIGHT_IMAGE.tag).toBe(`v${VISUAL_PLAYWRIGHT_IMAGE.playwrightVersion}-noble`);
    expect(VISUAL_PLAYWRIGHT_IMAGE.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(visualImageReference(VISUAL_PLAYWRIGHT_IMAGE)).toBe(
      `mcr.microsoft.com/playwright:${VISUAL_PLAYWRIGHT_IMAGE.tag}@${VISUAL_PLAYWRIGHT_IMAGE.digest}`,
    );
  });

  test("matches the pinned @playwright/test version in root and workspace package.json files", async () => {
    const violations = await validateVisualImagePin(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  test("fails validation when root @playwright/test version diverges from the container image tag", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "openstudy-visual-pin-"));
    try {
      writeFileSync(
        join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { "@playwright/test": "9.99.0" },
        }),
      );
      const violations = await validateVisualImagePin(tempDir, VISUAL_PLAYWRIGHT_IMAGE);
      expect(violations.length).toBeGreaterThan(0);
      expect(violations[0]).toContain("9.99.0");
      expect(violations[0]).toContain(VISUAL_PLAYWRIGHT_IMAGE.tag);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("fails validation when .github/workflows/ci.yml visual container image diverges from the pinned digest", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "openstudy-visual-ci-pin-"));
    try {
      writeFileSync(
        join(tempDir, "package.json"),
        JSON.stringify({
          devDependencies: { "@playwright/test": VISUAL_PLAYWRIGHT_IMAGE.playwrightVersion },
        }),
      );
      const workflowsDir = join(tempDir, ".github", "workflows");
      mkdirSync(workflowsDir, { recursive: true });
      writeFileSync(
        join(workflowsDir, "ci.yml"),
        [
          "name: CI",
          "jobs:",
          "  visual:",
          "    runs-on: ubuntu-latest",
          "    container:",
          `      image: mcr.microsoft.com/playwright:${VISUAL_PLAYWRIGHT_IMAGE.tag}`,
          "",
        ].join("\n"),
      );

      const violations = await validateVisualImagePin(tempDir, VISUAL_PLAYWRIGHT_IMAGE);
      expect(violations).toEqual([
        `.github/workflows/ci.yml jobs.visual.container.image "mcr.microsoft.com/playwright:${VISUAL_PLAYWRIGHT_IMAGE.tag}" diverges from "${visualImageReference(VISUAL_PLAYWRIGHT_IMAGE)}"`,
      ]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("is pinned by digest only in visual-image.ts and .github/workflows/ci.yml", () => {
    const tracked = Bun.spawnSync(
      ["git", "grep", "--untracked", "-l", "-F", VISUAL_PLAYWRIGHT_IMAGE.digest],
      {
        cwd: REPO_ROOT,
        stdout: "pipe",
      },
    );
    expect(tracked.stdout.toString().trim().split("\n").sort()).toEqual([
      ".github/workflows/ci.yml",
      relative(REPO_ROOT, resolve(import.meta.dir, "visual-image.ts")),
    ]);
  });
});
