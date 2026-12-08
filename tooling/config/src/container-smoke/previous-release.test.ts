import { describe, expect, test } from "bun:test";
import { relative, resolve } from "node:path";
import { imageReference, PREVIOUS_RELEASE } from "./previous-release";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

describe("the upgrade test's previous release", () => {
  test("is a stable release tag pinned by its image index digest", () => {
    expect(PREVIOUS_RELEASE.tag).toMatch(/^\d+\.\d+\.\d+$/);
    expect(PREVIOUS_RELEASE.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(imageReference(PREVIOUS_RELEASE)).toBe(
      `ghcr.io/soodoh/openstudy:${PREVIOUS_RELEASE.tag}@${PREVIOUS_RELEASE.digest}`,
    );
  });

  // The 0.1.0 baseline published by #126 (`v0.1.0`). Update this together with the pin after
  // each stable release.
  test("is the 0.1.0 baseline image", () => {
    expect(PREVIOUS_RELEASE).toEqual({
      repository: "ghcr.io/soodoh/openstudy",
      tag: "0.1.0",
      digest: "sha256:88f105c3f5a34eeb86a53550bf6f9804a1a223daba950ac0f61feeb3d86e930a",
    });
  });

  test("is pinned in exactly one file besides this test", () => {
    const tracked = Bun.spawnSync(
      ["git", "grep", "--untracked", "-l", "-F", PREVIOUS_RELEASE.digest],
      {
        cwd: REPO_ROOT,
        stdout: "pipe",
      },
    );
    const thisTest = relative(REPO_ROOT, import.meta.path);
    expect(
      tracked.stdout
        .toString()
        .trim()
        .split("\n")
        .filter((path) => path !== thisTest),
    ).toEqual([relative(REPO_ROOT, resolve(import.meta.dir, "previous-release.ts"))]);
  });
});
