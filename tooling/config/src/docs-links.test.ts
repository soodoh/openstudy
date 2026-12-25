import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkDocLinks,
  citedFiles,
  formatDocLinkViolation,
  headingAnchors,
  listScannableFiles,
  slugifyHeading,
} from "./docs-links";
import { createTempTree, removeTempTrees } from "./temp-tree";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

// This file is excluded from the repo-wide scan (see SELF below): its fixtures cite docs that
// deliberately don't exist.
const SELF = "tooling/config/src/docs-links.test.ts";

// Citations that are deliberate fixtures, not real links. Each entry must still match a citation,
// so the list can't rot. Don't skip whole test files: others cite real docs that must stay checked.
const ALLOWED_CITATIONS: ReadonlyArray<{ file: string; target: string }> = [
  { file: "tooling/config/src/ci-gate.test.ts", target: "docs/adr/0099-example.md" },
];

async function check(files: Record<string, string>) {
  return checkDocLinks(await createTempTree("openstudy-docs-links-", files), Object.keys(files));
}

function runGit(cwd: string, ...args: string[]): void {
  const res = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  }
}

async function createTempGitRepo(files: Record<string, string>): Promise<string> {
  const root = await createTempTree("openstudy-docs-links-git-", files);
  runGit(root, "init", "-q");
  runGit(root, "add", ".");
  return root;
}

afterEach(removeTempTrees);

describe("slugifyHeading", () => {
  test.each([
    ["Plain heading", "plain-heading"],
    ["Offline sync: what's pending?", "offline-sync-whats-pending"],
    ["Keep `code` and (parens) / slashes", "keep-code-and-parens--slashes"],
    ["snake_case and kebab-case stay", "snake_case-and-kebab-case-stay"],
    ["A [linked](../x.md) heading", "a-linked-heading"],
    ["Ünïcode Ñames", "ünïcode-ñames"],
  ])("slugs %p as %p", (heading, slug) => {
    expect(slugifyHeading(heading)).toBe(slug);
  });
});

describe("headingAnchors", () => {
  test("suffixes duplicate headings with -1, -2", () => {
    const anchors = headingAnchors("# Setup\n\n## Setup\n\n### Setup\n\n## Setup 1\n");
    expect([...anchors]).toEqual(["setup", "setup-1", "setup-2", "setup-1-1"]);
  });

  test("ignores headings inside fenced code blocks and strips closing hashes", () => {
    const anchors = headingAnchors(
      "# Real ##\n\n```sh\n# comment, not a heading\n```\n\n~~~\n# also not\n~~~\n\n## After\n",
    );
    expect([...anchors]).toEqual(["real", "after"]);
  });

  test("does not close a fence with a shorter or different marker", () => {
    const anchors = headingAnchors("````\n```\n# inside\n~~~\n````\n# outside\n");
    expect([...anchors]).toEqual(["outside"]);
  });
});

describe("headingAnchors fence closing", () => {
  test("does not close a fence with a line that has an info string", () => {
    const anchors = headingAnchors("```\n```ts\n# inside\n```\n## After\n");
    expect([...anchors]).toEqual(["after"]);
  });

  test("closes a fence with trailing spaces after the marker", () => {
    const anchors = headingAnchors("```\n# inside\n```  \n## After\n");
    expect([...anchors]).toEqual(["after"]);
  });
});

describe("checkDocLinks", () => {
  test("passes citations, links and anchors that resolve", async () => {
    expect(
      await check({
        "docs/a.md": "# Alpha\n\n## Beta section\n\nSee [top](#alpha) and [b](b/c.md#deep-dive).\n",
        "docs/b/c.md": "# C\n\n## Deep dive\n\nBack to [a](../a.md#beta-section).\n",
        "docs/b/d.md":
          "[src](../../src/x.ts) and [dir](../b/) and [web](https://example.com/x.md)\n",
        "src/x.ts": "// See docs/a.md#beta-section and docs/b/c.md.\n",
        "src/deep/y.ts": "// See ../../docs/a.md\n",
      }),
    ).toEqual([]);
  });

  test("reports a cited doc that was renamed", async () => {
    const violations = await check({
      "docs/web-runtime/new-name.md": "# New\n",
      "src/x.ts": "// See docs/web-runtime/old-name.md\n",
      "AGENTS.md": "Read `docs/web-runtime/old-name.md` first.\n",
    });
    expect(violations).toEqual([
      { file: "src/x.ts", target: "docs/web-runtime/old-name.md", kind: "missing-file" },
      { file: "AGENTS.md", target: "docs/web-runtime/old-name.md", kind: "missing-file" },
    ]);
    expect(violations.map(formatDocLinkViolation)).toEqual([
      "src/x.ts -> docs/web-runtime/old-name.md (file does not exist)",
      "AGENTS.md -> docs/web-runtime/old-name.md (file does not exist)",
    ]);
  });

  test("reports a removed section of an existing doc as a missing anchor", async () => {
    expect(
      await check({
        "docs/web-runtime.md": "# Web runtime\n\n## Kept\n",
        "src/x.ts": "// docs/web-runtime.md#kept and docs/web-runtime.md#some-removed-section\n",
      }),
    ).toEqual([
      {
        file: "src/x.ts",
        target: "docs/web-runtime.md",
        anchor: "some-removed-section",
        kind: "missing-anchor",
      },
    ]);
  });

  test("reports broken relative and same-file links in Markdown", async () => {
    expect(
      await check({
        "docs/agents/workflow.md": [
          "# Workflow",
          "[adr](../adr/0999-nope.md) [same](#nope) [ok](#workflow) [ref][r]",
          "[r]: ../adr/0998-ref.md",
          "",
        ].join("\n"),
      }),
    ).toEqual([
      { file: "docs/agents/workflow.md", target: "../adr/0999-nope.md", kind: "missing-file" },
      { file: "docs/agents/workflow.md", target: "", anchor: "nope", kind: "missing-anchor" },
      { file: "docs/agents/workflow.md", target: "../adr/0998-ref.md", kind: "missing-file" },
    ]);
  });

  test("resolves a ../-prefixed citation from the citing file, not the root", async () => {
    expect(
      await check({
        "docs/adr/0001-x.md": "# X\n",
        "packages/p/src/deep/z.ts":
          "// ../../../../docs/adr/0001-x.md and ../../docs/adr/0001-x.md\n",
      }),
    ).toEqual([
      {
        file: "packages/p/src/deep/z.ts",
        target: "../../docs/adr/0001-x.md",
        kind: "missing-file",
      },
    ]);
  });

  test("only needs a non-Markdown link target to exist, whatever its anchor", async () => {
    expect(
      await check({
        "docs/w.md": "[ok](../src/x.ts#L10) [bad](../src/gone.ts)\n",
        "src/x.ts": "export {};\n",
      }),
    ).toEqual([{ file: "docs/w.md", target: "../src/gone.ts", kind: "missing-file" }]);
  });

  test("ignores external URLs, links in code, and mentions inside longer paths", async () => {
    expect(
      await check({
        "README.md": [
          "[site](https://example.com/docs/x.md#y) [mail](mailto:a@b.c) [more](//cdn/x.md)",
          "Inline `[code](missing.md)` stays code.",
          "```md",
          "[fenced](also-missing.md)",
          "```",
          "See https://example.com/docs/real.md and apps/web/docs/other.md and docs/*.md globs.",
          "",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  test("skips .agents/skills and node_modules even when listed", async () => {
    expect(
      await check({
        ".agents/skills/x/SKILL.md": "See docs/missing.md and [x](nope.md)\n",
        "node_modules/pkg/README.md": "See docs/missing.md\n",
        "apps/a/node_modules/pkg/index.ts": "// docs/missing.md\n",
      }),
    ).toEqual([]);
  });

  test("does not read a longer file name as a doc path", async () => {
    expect(await check({ "AGENTS.md": "docs/a.md.bak docs/b.mdx docs/c.md-old\n" })).toEqual([]);
  });

  test("does not report links inside a fence that an info-string line cannot close", async () => {
    expect(
      await check({
        "README.md": "```\n```ts\n[x](missing.md)\n```\n## After\n\n[ok](#after) [bad](nope.md)\n",
      }),
    ).toEqual([{ file: "README.md", target: "nope.md", kind: "missing-file" }]);
  });

  test("lists the existing files cited, not the citing file or missing targets", async () => {
    const root = await createTempTree("openstudy-docs-links-", {
      "README.md":
        "[l](LICENSE) [d](deploy/compose.yaml) [self](#x) [gone](nope.md) [dir](docs/)\n",
      LICENSE: "MIT\n",
      "deploy/compose.yaml": "services: {}\n",
      "docs/a.md": "# A\n",
      "src/x.ts": "// docs/a.md\n",
    });
    expect(citedFiles(root, ["README.md", "src/x.ts"])).toEqual([
      "LICENSE",
      "deploy/compose.yaml",
      "docs/a.md",
    ]);
  });

  test("reports each stale citation once", async () => {
    expect(
      await check({
        "AGENTS.md": "docs/gone.md and docs/gone.md and [again](docs/gone.md)\n",
      }),
    ).toEqual([{ file: "AGENTS.md", target: "docs/gone.md", kind: "missing-file" }]);
  });
});

describe("listScannableFiles", () => {
  test("skips tracked files deleted from the working tree without staging", async () => {
    const root = await createTempGitRepo({
      "docs/a.md": "# A\n",
      "docs/removed.md": "# Removed\n",
      "src/a.ts": "// See docs/a.md and docs/removed.md\n",
      "src/removed.ts": "// See docs/a.md\n",
    });
    rmSync(join(root, "docs/removed.md"));
    rmSync(join(root, "src/removed.ts"));

    const files = listScannableFiles(root);
    expect(files).toEqual(["docs/a.md", "src/a.ts"]);
    expect(checkDocLinks(root, files)).toEqual([
      { file: "src/a.ts", target: "docs/removed.md", kind: "missing-file" },
    ]);
  });

  test("includes non-ignored untracked files and skips ignored ones", async () => {
    const root = await createTempGitRepo({
      ".gitignore": "ignored/\n",
      "docs/a.md": "# A\n",
    });
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "ignored"), { recursive: true });
    writeFileSync(join(root, "src/new.ts"), "// See docs/missing.md\n");
    writeFileSync(join(root, "src/new.tsx"), "// See docs/a.md\n");
    writeFileSync(join(root, "docs/new.md"), "See [gone](missing.md)\n");
    writeFileSync(join(root, "ignored/skip.ts"), "// See docs/missing.md\n");

    const files = listScannableFiles(root);
    expect(files.sort()).toEqual(["docs/a.md", "docs/new.md", "src/new.ts", "src/new.tsx"]);
    expect(checkDocLinks(root, files)).toEqual([
      { file: "docs/new.md", target: "missing.md", kind: "missing-file" },
      { file: "src/new.ts", target: "docs/missing.md", kind: "missing-file" },
    ]);
  });
});

describe("the repository", () => {
  test("cites only docs, links and anchors that exist", () => {
    const violations = checkDocLinks(
      REPO_ROOT,
      listScannableFiles(REPO_ROOT).filter((file) => file !== SELF),
    );

    const allowed = (violation: { file: string; target: string }) =>
      ALLOWED_CITATIONS.some(
        (entry) => entry.file === violation.file && entry.target === violation.target,
      );
    const stale = ALLOWED_CITATIONS.filter(
      (entry) => !violations.some((v) => v.file === entry.file && v.target === entry.target),
    ).map((entry) => `${entry.file} -> ${entry.target} (allowlist entry matches no citation)`);

    expect([
      ...violations.filter((violation) => !allowed(violation)).map(formatDocLinkViolation),
      ...stale,
    ]).toEqual([]);
  });

  // A doc-only edit must miss Turbo's cache for this package's test task; otherwise a stale link
  // lands green. That holds for the files scanned and for the files they link to: deleting a
  // linked `LICENSE` or `deploy/` file breaks a link just as renaming a doc does. Package-local
  // files (tooling/config) are covered by $TURBO_DEFAULT$.
  test("is covered by the @openstudy/config#test Turbo inputs", async () => {
    const turbo = (await Bun.file(join(REPO_ROOT, "turbo.json")).json()) as {
      tasks: Record<string, { inputs?: string[] }>;
    };
    const inputs = turbo.tasks["@openstudy/config#test"]?.inputs ?? [];
    const globs = inputs
      .filter((input) => input.startsWith("$TURBO_ROOT$/"))
      .map((input) => new Bun.Glob(input.replace("$TURBO_ROOT$/", "")));

    const scanned = listScannableFiles(REPO_ROOT);
    const uncovered = [...new Set([...scanned, ...citedFiles(REPO_ROOT, scanned)])].filter(
      (file) => !file.startsWith("tooling/config/") && !globs.some((glob) => glob.match(file)),
    );
    expect(inputs).toContain("$TURBO_DEFAULT$");
    expect(uncovered).toEqual([]);
  });
});
