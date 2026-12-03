import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkWorkspaceBoundaries } from "./workspace-boundaries";

const tempDirs: string[] = [];

async function createFixtureWorkspace(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "openstudy-boundaries-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await Bun.write(fullPath, content);
  }
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("checkWorkspaceBoundaries", () => {
  test("passes a compliant workspace with pure isomorphic modules and isolated landing app", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*", "packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/base.json",
      }),
      "packages/domain/src/index.ts": `export const DECK_SEPARATOR = "::";\n`,
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/ui": "workspace:*",
          react: "^19.0.0",
        },
        devDependencies: {
          "@openstudy/config": "workspace:*",
        },
      }),
      "apps/landing/src/main.tsx": `import { Button } from "@openstudy/ui";\nexport const x = Button;\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations).toEqual([]);
  });

  test("rejects @openstudy/db or Bun/Node/DOM imports inside pure isomorphic packages", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["packages/*"],
      }),
      "packages/domain/package.json": JSON.stringify({
        name: "@openstudy/domain",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/db": "workspace:*",
        },
      }),
      "packages/domain/tsconfig.json": JSON.stringify({
        extends: "@openstudy/config/tsconfig/bun.json",
      }),
      "packages/domain/src/index.ts": `import { Database } from "bun:sqlite";\nimport { readFile } from "node:fs";\nexport { Database, readFile };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("@openstudy/db"),
        expect.stringContaining("base.json"),
        expect.stringContaining("bun:sqlite"),
        expect.stringContaining("node:fs"),
      ]),
    );
  });

  test("rejects apps/landing depending on workspace packages other than @openstudy/ui", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "AGPL-3.0-only",
        workspaces: ["apps/*"],
      }),
      "apps/landing/package.json": JSON.stringify({
        name: "@openstudy/landing",
        private: true,
        license: "AGPL-3.0-only",
        dependencies: {
          "@openstudy/ui": "workspace:*",
          "@openstudy/domain": "workspace:*",
        },
      }),
      "apps/landing/src/app.tsx": `import { x } from "@openstudy/domain";\nexport { x };\n`,
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining("@openstudy/domain")]),
    );
  });

  test("rejects @types/node and non-AGPL-3.0-only licenses", async () => {
    const root = await createFixtureWorkspace({
      "package.json": JSON.stringify({
        name: "openstudy-workspace",
        private: true,
        license: "MIT",
        devDependencies: {
          "@types/node": "^22.0.0",
        },
        workspaces: ["packages/*"],
      }),
      "packages/db/package.json": JSON.stringify({
        name: "@openstudy/db",
        private: true,
        license: "AGPL-3.0-only",
      }),
    });

    const violations = await checkWorkspaceBoundaries(root);
    expect(violations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("AGPL-3.0-only"),
        expect.stringContaining("@types/node"),
      ]),
    );
  });

  test("enforces all workspace dependency-direction and license invariants on the OpenStudy repo", async () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const violations = await checkWorkspaceBoundaries(repoRoot);
    expect(violations).toEqual([]);
  });
});
