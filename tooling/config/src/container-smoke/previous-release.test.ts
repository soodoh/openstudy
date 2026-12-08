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

  // #142 pins the upgrade test to 0.1.0. When the next release ships and the pin moves to it,
  // update this expected tag (and the test name) with the pin.
  test("is the 0.1.0 baseline", () => {
    expect(PREVIOUS_RELEASE.repository).toBe("ghcr.io/soodoh/openstudy");
    expect(PREVIOUS_RELEASE.tag).toBe("0.1.0");
  });

  test("is pinned in exactly one file", () => {
    const tracked = Bun.spawnSync(
      ["git", "grep", "--untracked", "-l", "-F", PREVIOUS_RELEASE.digest],
      {
        cwd: REPO_ROOT,
        stdout: "pipe",
      },
    );
    expect(tracked.stdout.toString().trim().split("\n")).toEqual([
      relative(REPO_ROOT, resolve(import.meta.dir, "previous-release.ts")),
    ]);
  });
});
