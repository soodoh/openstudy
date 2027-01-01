import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  isArrayPattern,
  isAssignmentPattern,
  isExportNamedDeclaration,
  isExportNamespaceSpecifier,
  isExportSpecifier,
  isIdentifier,
  isObjectPattern,
  isObjectProperty,
  isRestElement,
  isStringLiteral,
  isVariableDeclaration,
  type Node,
} from "@babel/types";
import { parseTsSource } from "./ts-source-analysis";

export type SharedSeamViolationKind = "not-exported" | "unresolved-module" | "no-module";

export interface SharedSeamViolation {
  /** Repo-relative path of the document that holds the bullet. */
  file: string;
  /** 1-based line of the backticked token. */
  line: number;
  kind: SharedSeamViolationKind;
  /** The helper name (`not-exported`, `no-module`); absent for `unresolved-module`. */
  identifier?: string;
  /** The module as written (`unresolved-module`) or as resolved (`not-exported`). */
  module?: string;
}

const STANDARDS_FILE = "CODING_STANDARDS.md";
const SECTION_HEADING = "Shared-seam reuse";

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const PACKAGE_MODULE = /^@openstudy\/([\w-]+)(?:\/(.+))?$/;
const PATH_SEGMENTS = /^[\w@.-]+(?:\/[\w@.-]+)*$/;
const SOURCE_FILE = /\.tsx?$/;
const TEST_OR_DECLARATION_FILE = /(?:\.test|\.d)\.tsx?$/;

type ModuleToken =
  | { type: "package"; name: string; subpath: string | undefined; text: string }
  | { type: "path"; path: string; text: string };

function classifyModule(text: string): ModuleToken | undefined {
  const pkg = PACKAGE_MODULE.exec(text);
  if (pkg) {
    return { type: "package", name: pkg[1] ?? "", subpath: pkg[2], text };
  }
  const endsWithSlash = text.endsWith("/");
  const hasSourceExtension = SOURCE_FILE.test(text);
  if (
    !(endsWithSlash || hasSourceExtension) ||
    !PATH_SEGMENTS.test(endsWithSlash ? text.slice(0, -1) : text)
  ) {
    return undefined;
  }
  return { type: "path", path: text, text };
}

/** Where a bare file name or relative path resolves from: a repo-relative directory. */
type Base = string | undefined;

interface Resolved {
  /** How the module is named in a message. */
  label: string;
  /** Repo-relative source files whose exports count. */
  files: string[];
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** `.ts`/`.tsx` files directly inside `dir` (repo-relative), minus tests and declaration files. */
function sourceFilesIn(root: string, dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .filter((entry) => !TEST_OR_DECLARATION_FILE.test(entry.name))
    .map((entry) => `${dir.replace(/\/$/, "")}/${entry.name}`)
    .sort();
}

function resolvePath(root: string, path: string, label: string): Resolved | undefined {
  const normalized = path.replace(/\/$/, "");
  if (path.endsWith("/")) {
    return isDirectory(join(root, normalized))
      ? { label: path, files: sourceFilesIn(root, normalized) }
      : undefined;
  }
  return isFile(join(root, normalized)) ? { label, files: [normalized] } : undefined;
}

interface WorkspacePackage {
  /** Repo-relative directory. */
  dir: string;
  exports: unknown;
}

function findPackage(root: string, name: string): WorkspacePackage | undefined {
  for (const parent of ["packages", "tooling", "apps"]) {
    if (!isDirectory(join(root, parent))) {
      continue;
    }
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const manifest = join(root, parent, entry.name, "package.json");
      if (entry.isDirectory() && isFile(manifest)) {
        const json = JSON.parse(readFileSync(manifest, "utf8")) as {
          name?: string;
          exports?: unknown;
        };
        if (json.name === `@openstudy/${name}`) {
          return { dir: `${parent}/${entry.name}`, exports: json.exports };
        }
      }
    }
  }
  return undefined;
}

/** First string in an `exports` target, which is a path or a nest of conditions. */
function exportTarget(target: unknown): string | undefined {
  if (typeof target === "string") {
    return target;
  }
  if (typeof target === "object" && target !== null) {
    for (const value of Object.values(target)) {
      const found = exportTarget(value);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/** The file `package.json` `exports` maps `subpath` (`.` or `./x`) to, with `*` patterns expanded. */
function exportedFile(exports: unknown, subpath: string): string | undefined {
  if (typeof exports === "string" || Array.isArray(exports)) {
    return subpath === "." ? exportTarget(exports) : undefined;
  }
  if (typeof exports !== "object" || exports === null) {
    return undefined;
  }
  const map = exports as Record<string, unknown>;
  if (subpath in map) {
    return exportTarget(map[subpath]);
  }
  for (const [pattern, target] of Object.entries(map)) {
    const star = pattern.indexOf("*");
    if (star === -1) {
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix) &&
      subpath.length >= pattern.length - 1
    ) {
      const match = subpath.slice(prefix.length, subpath.length - suffix.length);
      return exportTarget(target)?.replaceAll("*", match);
    }
  }
  return undefined;
}

function resolveModule(root: string, token: ModuleToken, base: Base): Resolved | undefined {
  if (token.type === "path") {
    // A path with a directory part is tried as a repo path first, then against the base.
    const hasDirectory = token.path.replace(/\/$/, "").includes("/");
    const repoPath = hasDirectory ? resolvePath(root, token.path, token.path) : undefined;
    if (repoPath || base === undefined) {
      return repoPath;
    }
    const path = `${base}/${token.path}`;
    return resolvePath(root, path, path);
  }
  const pkg = findPackage(root, token.name);
  if (!pkg) {
    return undefined;
  }
  const target = exportedFile(
    pkg.exports,
    token.subpath === undefined ? "." : `./${token.subpath}`,
  );
  if (target === undefined) {
    return undefined;
  }
  const file = join(pkg.dir, target).split("\\").join("/");
  return isFile(join(root, file)) ? { label: `${token.text} (${file})`, files: [file] } : undefined;
}

/** The directory later bare file names in the bullet resolve against. */
function baseAfter(root: string, token: ModuleToken, resolved: Resolved): Base {
  if (token.type === "package") {
    const pkg = findPackage(root, token.name);
    return pkg ? `${pkg.dir}/src` : undefined;
  }
  const path = resolved.label.replace(/\/$/, "");
  return token.path.endsWith("/") ? path : dirname(path);
}

function collectBoundNames(pattern: Node, names: Set<string>): void {
  if (isIdentifier(pattern)) {
    names.add(pattern.name);
  } else if (isObjectPattern(pattern)) {
    for (const property of pattern.properties) {
      if (isRestElement(property)) {
        collectBoundNames(property.argument, names);
      } else if (isObjectProperty(property)) {
        collectBoundNames(property.value, names);
      }
    }
  } else if (isArrayPattern(pattern)) {
    for (const element of pattern.elements) {
      if (element) {
        collectBoundNames(element, names);
      }
    }
  } else if (isRestElement(pattern)) {
    collectBoundNames(pattern.argument, names);
  } else if (isAssignmentPattern(pattern)) {
    collectBoundNames(pattern.left, names);
  }
}

/**
 * Names a module exports itself: top-level declarations, `export { a, b as c }` lists (the name
 * consumers import is the last one), and `export * as ns`. A bare `export * from` is not followed.
 */
export function exportedNames(source: string, filePath = "module.ts"): Set<string> {
  const ast = parseTsSource(source, filePath);
  const names = new Set<string>();
  for (const statement of ast.program.body) {
    if (!isExportNamedDeclaration(statement)) {
      continue;
    }
    const { declaration } = statement;
    if (declaration) {
      if (isVariableDeclaration(declaration)) {
        for (const declarator of declaration.declarations) {
          collectBoundNames(declarator.id, names);
        }
      } else if (
        (declaration.type === "FunctionDeclaration" ||
          declaration.type === "TSDeclareFunction" ||
          declaration.type === "ClassDeclaration" ||
          declaration.type === "TSInterfaceDeclaration" ||
          declaration.type === "TSTypeAliasDeclaration" ||
          declaration.type === "TSEnumDeclaration" ||
          declaration.type === "TSModuleDeclaration") &&
        declaration.id &&
        isIdentifier(declaration.id)
      ) {
        names.add(declaration.id.name);
      }
    }
    for (const specifier of statement.specifiers) {
      if (isExportSpecifier(specifier) || isExportNamespaceSpecifier(specifier)) {
        const exported = specifier.exported;
        if (isIdentifier(exported)) {
          names.add(exported.name);
        } else if (isStringLiteral(exported)) {
          names.add(exported.value);
        }
      }
    }
  }
  return names;
}

interface Token {
  line: number;
  text: string;
}

/** Backticked spans of each bullet in a section, in reading order. */
function* sectionBullets(markdown: string, heading: string, file: string): Generator<Token[]> {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(
    (line) => /^##[ \t]+/.test(line) && line.replace(/^##[ \t]+/, "").trim() === heading,
  );
  if (start === -1) {
    throw new Error(`${file} has no "## ${heading}" section`);
  }
  let bullet: Token[] | undefined;
  for (let index = start + 1; index < lines.length; index += 1) {
    const text = lines[index] ?? "";
    if (/^##?[ \t]/.test(text)) {
      break;
    }
    if (/^[-*][ \t]/.test(text)) {
      if (bullet) {
        yield bullet;
      }
      bullet = [];
    } else if (text.trim() === "") {
      if (bullet) {
        yield bullet;
      }
      bullet = undefined;
    }
    if (bullet) {
      for (const [, span = ""] of text.matchAll(/`([^`]+)`/g)) {
        bullet.push({ line: index + 1, text: span.trim() });
      }
    }
  }
  if (bullet) {
    yield bullet;
  }
}

/**
 * Checks the backticked helper names in a standards document's shared-seam section.
 *
 * In each bullet, a backticked identifier belongs to the nearest module cited before it: a repo
 * path to a file (used as written) or directory (its `.ts`/`.tsx` files), an `@openstudy/<pkg>`
 * or `@openstudy/<pkg>/<subpath>` (resolved through the package's `exports`, so only what a
 * consumer can import counts), or a bare file name (resolved against the directory of the
 * bullet's most recent full path, or the `src/` of its most recent package). Tokens that aren't
 * a module or a plain identifier (dotted access, wildcards, call shapes, routes, header names)
 * are skipped.
 *
 * An export is a top-level named declaration (including multi-declarator and destructured variable
 * bindings) or export-list/namespace specifier parsed via `@babel/parser`; `export *` chains are
 * not followed.
 */
export function checkSharedSeams(root: string): SharedSeamViolation[] {
  const file = STANDARDS_FILE;
  const heading = SECTION_HEADING;
  const exportsOf = new Map<string, Set<string>>();
  const namesIn = (path: string): Set<string> => {
    let names = exportsOf.get(path);
    if (!names) {
      names = exportedNames(readFileSync(join(root, path), "utf8"), path);
      exportsOf.set(path, names);
    }
    return names;
  };

  const violations: SharedSeamViolation[] = [];
  for (const bullet of sectionBullets(readFileSync(join(root, file), "utf8"), heading, file)) {
    // `"unresolved"`: the nearest module was reported, so its names have nothing to check against.
    let current: Resolved | "unresolved" | undefined;
    let base: Base;
    for (const { line, text } of bullet) {
      const module = classifyModule(text);
      if (module) {
        const resolved = resolveModule(root, module, base);
        if (resolved) {
          current = resolved;
          base = baseAfter(root, module, resolved);
        } else {
          current = "unresolved";
          violations.push({ file, line, kind: "unresolved-module", module: text });
        }
      } else if (IDENTIFIER.test(text) && current !== "unresolved") {
        if (current === undefined) {
          violations.push({ file, line, kind: "no-module", identifier: text });
        } else if (!current.files.some((path) => namesIn(path).has(text))) {
          violations.push({
            file,
            line,
            kind: "not-exported",
            identifier: text,
            module: current.label,
          });
        }
      }
    }
  }
  return violations;
}

export function formatSharedSeamViolation(violation: SharedSeamViolation): string {
  const where = `${violation.file}:${violation.line}`;
  switch (violation.kind) {
    case "not-exported":
      return `${where}: ${violation.identifier} is not exported from ${violation.module}`;
    case "unresolved-module":
      return `${where}: module ${violation.module} does not resolve to a source file`;
    case "no-module":
      return `${where}: ${violation.identifier} follows no module in its bullet`;
  }
}
