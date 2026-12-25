import { describe, expect, test } from "bun:test";
import { migrationsApplied } from "./deployment";

const ready = (count: number) =>
  `[openstudy] Instance ready (origin=https://openstudy.smoke.invalid, auth=local, auto_migrate=true, migrations_applied=${count}).\nListening on: http://localhost:3000/\n`;

describe("migrationsApplied", () => {
  test("is 0 for a start that left the schema alone", () => {
    expect(migrationsApplied(ready(0))).toBe(0);
  });

  test("counts the migrations a start applied", () => {
    expect(migrationsApplied(ready(12))).toBe(12);
  });

  test("fails when the logs show no ready Instance, rather than reading that as 0", () => {
    expect(() => migrationsApplied("[openstudy] Startup aborted (fail-closed):\n")).toThrow(
      "Startup aborted",
    );
  });
});
