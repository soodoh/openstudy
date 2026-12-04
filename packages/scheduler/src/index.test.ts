import { describe, expect, test } from "bun:test";
import { isMatureInterval, MATURE_INTERVAL_DAYS } from "./index";

describe("@openstudy/scheduler", () => {
  test("classifies Young vs Mature Card intervals at the 21-day glossary threshold", () => {
    expect(MATURE_INTERVAL_DAYS).toBe(21);
    expect(isMatureInterval(0)).toBe(false);
    expect(isMatureInterval(20)).toBe(false);
    expect(isMatureInterval(21)).toBe(true);
    expect(isMatureInterval(90)).toBe(true);
  });

  test("maintains pure-isomorphic runtime purity (zero Date.now, Math.random, or zero-arg new Date)", async () => {
    const glob = new Bun.Glob("*.ts");
    for await (const file of glob.scan({ cwd: import.meta.dir })) {
      if (file.endsWith(".test.ts")) {
        continue;
      }
      const source = await Bun.file(`${import.meta.dir}/${file}`).text();
      expect(source).not.toMatch(/\bDate\.now\s*\(/);
      expect(source).not.toMatch(/\bMath\.random\s*\(/);
      expect(source).not.toMatch(/\bnew\s+Date\s*\(\s*\)/);
    }
  });
});
