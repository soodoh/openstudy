import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export type DocLinkViolationKind = "missing-file" | "missing-anchor";

export interface DocLinkViolation {
  /** Repo-relative path of the file that holds the citation. */
  file: string;
  /** Path part of the citation, as written. Empty for a same-file `#anchor` link. */
  target: string;
  anchor?: string;
  kind: DocLinkViolationKind;
}

const SCANNED_EXTENSIONS = /\.(?:ts|tsx|md)$/;
const SKIPPED_PREFIXES = [".agents/skills/"];

function isScanned(file: string): boolean {
  return (
    SCANNED_EXTENSIONS.test(file) &&
    !file.split("/").includes("node_modules") &&
    !SKIPPED_PREFIXES.some((prefix) => file.startsWith(prefix))
  );
}

/**
 * Tracked and non-ignored untracked `.ts`, `.tsx` and `.md` files (repo-relative, `/`-separated),
 * skipping working-tree deletions, vendored skills, and installed code.
 */
export function listScannableFiles(root: string): string[] {
  const result = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git ls-files failed in ${root}: ${result.stderr.toString()}`);
  }
  return [...new Set(result.stdout.toString().split("\0"))].filter(
    (file) => isScanned(file) && existsSync(join(root, file)),
  );
}

/**
 * Anchor for a heading under GitHub's rules: lowercase, drop punctuation other than `-` and `_`,
 * spaces become `-`. Inline-code backticks and link syntax are removed first. Duplicate suffixes
 * (`-1`, `-2`) depend on the whole document; see {@link headingAnchors}.
 *
 * Known gap: emphasis markers are not stripped, so `## _Avoid_ terms` gives `_avoid_-terms` here
 * but `avoid-terms` on GitHub. No heading in the repo is affected.
 */
export function slugifyHeading(text: string): string {
  return text
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/<[^>]+>/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replaceAll(/\s/g, "-");
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// CommonMark: a closing fence is the bare marker, so "```ts" inside an open fence is content.
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

/** Lines of `markdown` outside fenced code blocks, with their text. */
function* proseLines(markdown: string): Generator<string> {
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence === undefined) {
      fence = FENCE.exec(line)?.[1];
      if (fence === undefined) {
        yield line;
      }
    } else {
      const marker = FENCE_CLOSE.exec(line)?.[1];
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
        fence = undefined;
      }
    }
  }
}

/** Every anchor a Markdown document's headings define, with duplicate-heading suffixes. */
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of proseLines(markdown)) {
    const heading = ATX_HEADING.exec(line)?.[1];
    if (heading === undefined) {
      continue;
    }
    const base = slugifyHeading(heading);
    let slug = base;
    for (let n = seen.get(base) ?? 0; anchors.has(slug); ) {
      n += 1;
      slug = `${base}-${n}`;
      seen.set(base, n);
    }
    anchors.add(slug);
  }
  return anchors;
}

interface Citation {
  /** Path as written; empty for a same-file anchor. */
  target: string;
  anchor?: string;
  /** Directory the target path resolves from. */
  base: "root" | "file";
}

const BARE_DOC_PATH =
  /(?<![\w/.-])((?:\.\.\/)*docs\/[\w./-]+?\.md)(?![\w-]|\.\w)(?:#([\p{L}\p{N}_-]+))?/gu;
const INLINE_LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitLink(href: string): Citation | undefined {
  if (EXTERNAL.test(href)) {
    return undefined;
  }
  const withoutQuery = href.replace(/\?[^#]*/, "");
  const hash = withoutQuery.indexOf("#");
  const path = decode(hash === -1 ? withoutQuery : withoutQuery.slice(0, hash));
  const anchor = hash === -1 ? undefined : decode(withoutQuery.slice(hash + 1));
  if (path === "" && anchor === undefined) {
    return undefined;
  }
  return {
    target: path,
    ...(anchor ? { anchor } : {}),
    base: path.startsWith("/") ? "root" : "file",
  };
}

function bareCitations(source: string): Citation[] {
  return [...source.matchAll(BARE_DOC_PATH)].map(([, path = "", anchor]) => ({
    target: path,
    ...(anchor ? { anchor } : {}),
    // A path starting with `docs/` is repo-root relative; a `../`-prefixed one starts at the citing file.
    base: path.startsWith("docs/") ? "root" : "file",
  }));
}

function linkCitations(markdown: string): Citation[] {
  const citations: Citation[] = [];
  for (const line of proseLines(markdown)) {
    const text = line.replaceAll(/`[^`]*`/g, "");
    const hrefs = [...text.matchAll(INLINE_LINK)].map((match) => match[1] ?? "");
    const definition = REFERENCE_DEFINITION.exec(text)?.[1];
    if (definition !== undefined) {
      hrefs.push(definition);
    }
    for (const href of hrefs) {
      const citation = splitLink(href);
      if (citation) {
        citations.push(citation);
      }
    }
  }
  return citations;
}

interface ResolvedCitation extends Citation {
  /** Repo-relative path of the citing file. */
  file: string;
  /** Absolute path the citation points at; may be missing or outside `root`. */
  resolved: string;
}

function* resolveCitations(root: string, files: readonly string[]): Generator<ResolvedCitation> {
  for (const file of files.filter(isScanned)) {
    const source = readFileSync(join(root, file), "utf8");
    const isMarkdown = file.endsWith(".md");
    const citations = [...bareCitations(source), ...(isMarkdown ? linkCitations(source) : [])];

    for (const citation of citations) {
      const { target, base } = citation;
      const resolved =
        target === ""
          ? join(root, file)
          : base === "root"
            ? resolve(root, target.replace(/^\//, ""))
            : resolve(root, dirname(file), target);
      yield { ...citation, file, resolved };
    }
  }
}

/**
 * Checks every `docs/….md` mention (`.ts`, `.tsx`, `.md`), relative Markdown link and same-file
 * `#anchor` link (`.md`) in `files` against the tree under `root`.
 *
 * @param files Repo-relative paths to scan, e.g. from {@link listScannableFiles}. `node_modules`
 *   and `.agents/skills/` are skipped even when listed.
 */
export function checkDocLinks(root: string, files: readonly string[]): DocLinkViolation[] {
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (path: string): Set<string> => {
    let anchors = anchorCache.get(path);
    if (!anchors) {
      anchors = headingAnchors(readFileSync(path, "utf8"));
      anchorCache.set(path, anchors);
    }
    return anchors;
  };

  const violations: DocLinkViolation[] = [];
  const reported = new Set<string>();
  const report = (violation: DocLinkViolation): void => {
    const key = JSON.stringify(violation);
    if (!reported.has(key)) {
      reported.add(key);
      violations.push(violation);
    }
  };

  for (const { file, target, anchor, resolved } of resolveCitations(root, files)) {
    const violation = { file, target, ...(anchor ? { anchor } : {}) };
    if (relative(root, resolved).startsWith("..") || !existsSync(resolved)) {
      report({ ...violation, kind: "missing-file" });
    } else if (
      anchor !== undefined &&
      resolved.endsWith(".md") &&
      statSync(resolved).isFile() &&
      !anchorsOf(resolved).has(anchor)
    ) {
      report({ ...violation, kind: "missing-anchor" });
    }
  }
  return violations;
}

/**
 * Repo-relative paths of the existing files that `files` cite (the targets
 * {@link checkDocLinks} resolves), other than the citing file itself. Deleting or renaming one of
 * these can break a citation, so each must be a test input; see the Turbo inputs guard test.
 */
export function citedFiles(root: string, files: readonly string[]): string[] {
  const cited = new Set<string>();
  for (const { file, resolved } of resolveCitations(root, files)) {
    const path = relative(root, resolved).split(sep).join("/");
    if (
      path !== file &&
      !path.startsWith("..") &&
      existsSync(resolved) &&
      statSync(resolved).isFile()
    ) {
      cited.add(path);
    }
  }
  return [...cited].sort();
}

export function formatDocLinkViolation(violation: DocLinkViolation): string {
  const cited = violation.target + (violation.anchor === undefined ? "" : `#${violation.anchor}`);
  const problem =
    violation.kind === "missing-file"
      ? "file does not exist"
      : "no heading in the file has this anchor";
  return `${violation.file} -> ${cited} (${problem})`;
}
