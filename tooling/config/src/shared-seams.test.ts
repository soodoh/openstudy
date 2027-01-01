import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  checkSharedSeams,
  exportedNames,
  formatSharedSeamViolation,
  type SharedSeamViolation,
} from "./shared-seams";
import { createTempTree, removeTempTrees } from "./temp-tree";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

// Backticked names in § Shared-seam reuse that are deliberately not exports: parameters, result
// kinds, record fields and other vocabulary the bullet explains. Each entry must still match a
// token that fails the check, so the list can't rot. Prefer fixing the doc over adding an entry.
const ALLOWED_NON_EXPORTS: ReadonlyArray<{ identifier: string; reason: string }> = [
  { identifier: "ctx", reason: "the `ctx` parameter services take first" },
  { identifier: "setResponseStatus", reason: "TanStack Start API a loader must not call" },
  { identifier: "trash_deck", reason: "a command type, not a symbol" },
  { identifier: "stale", reason: "a result kind of the pending queue" },
  { identifier: "invalid", reason: "a result kind of the pending queue" },
  { identifier: "unavailable", reason: "a result kind of the pending queue" },
  { identifier: "requires", reason: "a field of a planned change" },
  { identifier: "localRating", reason: "a side record on a ledger entry" },
  { identifier: "localUndo", reason: "a side record on a ledger entry" },
  { identifier: "localTrash", reason: "a side record on a ledger entry" },
  { identifier: "noteEdits", reason: "a table name that callers must not read" },
  { identifier: "mimeTypes", reason: "a field of the signing result" },
  { identifier: "customFieldEditors", reason: "a prop of NoteEditor" },
];

const HEADING = "## Shared-seam reuse";

/** A standards document with one `bullets` list under the checked heading. */
function standards(...bullets: string[]): string {
  return `# Standards\n\n${HEADING}\n\n${bullets.map((bullet) => `- ${bullet}`).join("\n")}\n\n## Next\n`;
}

async function check(files: Record<string, string>): Promise<string[]> {
  const root = await createTempTree("openstudy-shared-seams-", files);
  return checkSharedSeams(root).map(formatSharedSeamViolation);
}

const WEB_PACKAGE = JSON.stringify({
  name: "@openstudy/web",
  exports: { ".": "./src/index.ts", "./helpers/*": "./src/helpers/*.ts" },
});
const PKG = JSON.stringify({ name: "@openstudy/pkg", exports: { ".": "./src/index.ts" } });

afterEach(removeTempTrees);

describe("exportedNames", () => {
  test("reads declarations, export lists, renames and namespace re-exports", () => {
    const names = exportedNames(
      [
        "export function a() {}",
        "export async function b() {}",
        "export const c = 1, d = 2;",
        "export interface E {}",
        "export type F = string;",
        "export class G {}",
        "export { h, type I, j as k } from './x';",
        "type L = number;",
        "export type { L };",
        "export * as ns from './y';",
        "export * from './z';",
        "function notExported() {}",
        "// export const commented = 1;",
        "/* export const blocked = 1; */",
      ].join("\n"),
    );
    expect([...names].sort()).toEqual([
      "E",
      "F",
      "G",
      "I",
      "L",
      "a",
      "b",
      "c",
      "d",
      "h",
      "k",
      "ns",
    ]);
  });

  test("ignores /* and // inside string and regex literals before real exports", () => {
    const names = exportedNames(
      [
        'const mime = "audio/*";',
        "const pattern = /api[/*]foo/;",
        'const url = "https://example.com";',
        "export function realAfterGlob() {}",
        "export const realAfterUrl = 1;",
        "/* trailing block comment */",
        "export declare function declared(): void;",
        "export namespace Ns { export const nested = 1; }",
        "export abstract class Base {}",
        "export const enum Kind { A }",
        'export { realAfterGlob as "kebab-name" };',
      ].join("\n"),
    );
    expect([...names].sort()).toEqual([
      "Base",
      "Kind",
      "Ns",
      "declared",
      "kebab-name",
      "realAfterGlob",
      "realAfterUrl",
    ]);
  });

  test("ignores fake export syntax inside string and template literals", () => {
    const names = exportedNames(
      [
        'const s = "export const fakeString = 1; export { fakeList };";',
        "const t = `export function fakeTemplate() {} export * as fakeNs from './x';`;",
        "export const genuine = 1;",
      ].join("\n"),
    );
    expect([...names].sort()).toEqual(["genuine"]);
  });

  test("extracts bound names from destructured variable exports", () => {
    const names = exportedNames(
      [
        "const obj = { a: 1, b: 2, c: { d: 3 }, extra: 4 };",
        "const arr = [1, 2, 3];",
        "export const { a, b: alias, c: { d = 0 }, ...objRest } = obj;",
        "export const [first, , third = 3, ...rest] = arr;",
      ].join("\n"),
    );
    expect([...names].sort()).toEqual(["a", "alias", "d", "first", "objRest", "rest", "third"]);
  });

  test("parses JSX exports when given a .tsx file path", () => {
    const names = exportedNames(
      [
        "export function Card({ label }: { label: string }) {",
        "  return <div>{label}</div>;",
        "}",
        "export const badge = <span>new</span>;",
      ].join("\n"),
      "component.tsx",
    );
    expect([...names].sort()).toEqual(["Card", "badge"]);
  });
});

describe("checkSharedSeams", () => {
  test("passes names that the cited full path exports", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": standards("Thing: `src/a.ts` (`one`, `two`)"),
        "src/a.ts": "export function one() {}\nexport const two = 1;\n",
      }),
    ).toEqual([]);
  });

  test("parses JSX exports when a cited file ends in .tsx", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": standards("UI: `src/button.tsx` (`Button`)"),
        "src/button.tsx":
          "export function Button() { return <button type='button'>Go</button>; }\n",
      }),
    ).toEqual([]);
  });

  test("reports a path-owned name that is missing", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": `# Standards\n\n${HEADING}\n\n- Shared: \`packages/db/src/shared.ts\` (\`here\`, \`gone\`)\n`,
        "packages/db/src/shared.ts": "export function here() {}\nfunction gone() {}\n",
      }),
    ).toEqual(["CODING_STANDARDS.md:5: gone is not exported from packages/db/src/shared.ts"]);
  });

  test("reports the line of the bullet's token", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": `${HEADING}\n\n- First: \`packages/a.ts\` (\`ok\`)\n- Second: wrapped\n  \`packages/a.ts\` \`missing\`\n`,
        "packages/a.ts": "export const ok = 1;\n",
      }),
    ).toEqual(["CODING_STANDARDS.md:5: missing is not exported from packages/a.ts"]);
  });

  test("resolves a bare file name against the bullet's earlier full path", async () => {
    const files = {
      "apps/web/src/server/a.ts": "export const fromA = 1;\n",
      "apps/web/src/server/b.ts": "export const fromB = 1;\n",
      "apps/web/src/other/b.ts": "export const wrong = 1;\n",
    };
    expect(
      await check({
        ...files,
        "CODING_STANDARDS.md": standards(
          "`apps/web/src/server/a.ts` (`fromA`) and `b.ts` (`fromB`)",
        ),
      }),
    ).toEqual([]);
    expect(
      await check({
        ...files,
        "CODING_STANDARDS.md": standards(
          "`apps/web/src/server/a.ts` (`fromA`) and `b.ts` (`wrong`)",
        ),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: wrong is not exported from apps/web/src/server/b.ts"]);
  });

  test("resolves a bare file name after a package against the package src", async () => {
    expect(
      await check({
        "packages/pkg/package.json": PKG,
        "packages/pkg/src/index.ts": "export {};\n",
        "packages/pkg/src/scopes.ts": "export const scopeFn = 1;\n",
        "CODING_STANDARDS.md": standards("`@openstudy/pkg` `scopes.ts` (`scopeFn`, `absent`)"),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: absent is not exported from packages/pkg/src/scopes.ts"]);
  });

  test("reports a bare file name with no earlier path", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": standards("`lonely.ts` (`name`)"),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: module lonely.ts does not resolve to a source file"]);
  });

  test("counts a package name only when its exports map reaches the file", async () => {
    expect(
      await check({
        "packages/pkg/package.json": PKG,
        "packages/pkg/src/index.ts": "export { shown } from './inner';\nexport const direct = 1;\n",
        "packages/pkg/src/inner.ts": "export const shown = 1;\nexport const internal = 2;\n",
        "CODING_STANDARDS.md": standards("`@openstudy/pkg` (`direct`, `shown`, `internal`)"),
      }),
    ).toEqual([
      "CODING_STANDARDS.md:5: internal is not exported from @openstudy/pkg (packages/pkg/src/index.ts)",
    ]);
  });

  test("resolves a package subpath through exports patterns", async () => {
    expect(
      await check({
        "packages/web/package.json": WEB_PACKAGE,
        "packages/web/src/index.ts": "export {};\n",
        "packages/web/src/helpers/x.ts": "export const helperX = 1;\n",
        "CODING_STANDARDS.md": standards("`@openstudy/web/helpers/x` (`helperX`, `helperY`)"),
      }),
    ).toEqual([
      "CODING_STANDARDS.md:5: helperY is not exported from @openstudy/web/helpers/x (packages/web/src/helpers/x.ts)",
    ]);
  });

  test("reports a package or subpath its exports map does not provide", async () => {
    expect(
      await check({
        "packages/pkg/package.json": PKG,
        "packages/pkg/src/index.ts": "export const a = 1;\n",
        "CODING_STANDARDS.md": standards(
          "`@openstudy/pkg/private` (`a`)",
          "`@openstudy/missing` (`a`)",
        ),
      }),
    ).toEqual([
      "CODING_STANDARDS.md:5: module @openstudy/pkg/private does not resolve to a source file",
      "CODING_STANDARDS.md:6: module @openstudy/missing does not resolve to a source file",
    ]);
  });

  test("covers the files directly inside a directory path", async () => {
    expect(
      await check({
        "apps/web/src/app-api/index.ts": "export const queryOp = 1;\n",
        "apps/web/src/app-api/reads.ts": "export function reject() {}\n",
        "apps/web/src/app-api/reads.test.ts": "export const fromTest = 1;\n",
        "apps/web/src/app-api/nested/deep.ts": "export const nested = 1;\n",
        "CODING_STANDARDS.md": standards(
          "`apps/web/src/app-api/` (`queryOp`, `reject`, `fromTest`, `nested`)",
        ),
      }),
    ).toEqual([
      "CODING_STANDARDS.md:5: fromTest is not exported from apps/web/src/app-api/",
      "CODING_STANDARDS.md:5: nested is not exported from apps/web/src/app-api/",
    ]);
  });

  test("pairs each name with the nearest module before it, not the bullet's first", async () => {
    expect(
      await check({
        "src/a.ts": "export const inA = 1;\n",
        "src/b.ts": "export const inB = 1;\n",
        "CODING_STANDARDS.md": standards("`src/a.ts` (`inA`) then `src/b.ts` (`inA`, `inB`)"),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: inA is not exported from src/b.ts"]);
  });

  test("skips tokens that are not identifiers", async () => {
    expect(
      await check({
        "src/a.ts": "export const real = 1;\n",
        "CODING_STANDARDS.md": standards(
          "`src/a.ts` (`real`, `ctx.run`, `gate.collection`, `extract*`, `collection*`, `call(…)`, `plan…(…)`, `/api/v1`, `If-Match`, `Idempotency-Key`, `README.md`, `a / b`)",
        ),
      }),
    ).toEqual([]);
  });

  test("reports a name that follows no module", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": standards("Loose `name` before any module"),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: name follows no module in its bullet"]);
  });

  test("reports an unresolvable module once and does not pair its names with an earlier one", async () => {
    expect(
      await check({
        "src/a.ts": "export const inA = 1;\n",
        "CODING_STANDARDS.md": standards("`src/a.ts` (`inA`), `src/gone.ts` (`inA`)"),
      }),
    ).toEqual(["CODING_STANDARDS.md:5: module src/gone.ts does not resolve to a source file"]);
  });

  test("does not carry a module or base across bullets", async () => {
    expect(
      await check({
        "src/a.ts": "export const inA = 1;\n",
        "CODING_STANDARDS.md": standards("`src/a.ts` (`inA`)", "(`inA`)"),
      }),
    ).toEqual(["CODING_STANDARDS.md:6: inA follows no module in its bullet"]);
  });

  test("checks only the named section", async () => {
    expect(
      await check({
        "CODING_STANDARDS.md": `## Other\n\n- \`nowhere.ts\` (\`x\`)\n\n${HEADING}\n\n- \`src/a.ts\` (\`ok\`)\n\n## After\n\n- \`gone.ts\` (\`y\`)\n`,
        "src/a.ts": "export const ok = 1;\n",
      }),
    ).toEqual([]);
  });

  test("fails when the section is missing", async () => {
    const root = await createTempTree("openstudy-shared-seams-", {
      "CODING_STANDARDS.md": "# Standards\n",
    });
    expect(() => checkSharedSeams(root)).toThrow('no "## Shared-seam reuse" section');
  });
});

describe("the repository", () => {
  test("lists in CODING_STANDARDS.md § Shared-seam reuse only helpers its modules export", () => {
    const violations = checkSharedSeams(REPO_ROOT);

    const allowed = (violation: SharedSeamViolation) =>
      violation.identifier !== undefined &&
      ALLOWED_NON_EXPORTS.some((entry) => entry.identifier === violation.identifier);
    const stale = ALLOWED_NON_EXPORTS.filter(
      (entry) => !violations.some((violation) => violation.identifier === entry.identifier),
    ).map((entry) => `allowlist entry ${entry.identifier} matches no failing token`);

    expect([
      ...violations.filter((violation) => !allowed(violation)).map(formatSharedSeamViolation),
      ...stale,
    ]).toEqual([]);
  });
});
