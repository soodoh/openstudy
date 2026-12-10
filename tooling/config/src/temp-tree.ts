import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const tempDirs: string[] = [];

/** Writes `files` (repo-relative path -> content) under a fresh temp directory and returns it. */
export async function createTempTree(
  prefix: string,
  files: Record<string, string>,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await Bun.write(fullPath, content);
  }
  return dir;
}

/** Removes every tree {@link createTempTree} made; call from `afterEach`. */
export async function removeTempTrees(): Promise<void> {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}
