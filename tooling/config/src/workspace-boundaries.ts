import { stat } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface BoundaryViolation {
  packageName: string;
  file: string;
  reason: string;
}

interface PackageJson {
  name?: string;
  license?: string;
  workspaces?: string[];
  scripts?: Record<string, string>;
  exports?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface TsConfigJson {
  extends?: string | string[];
  compilerOptions?: {
    lib?: string[];
    types?: string[];
    paths?: Record<string, string[]>;
  };
}

interface ShadcnComponentsJson {
  tailwind?: {
    css?: string;
  };
  aliases?: Record<string, string>;
}

const PURE_ISOMORPHIC_PACKAGES = new Set([
  "@openstudy/domain",
  "@openstudy/scheduler",
  "@openstudy/card-runtime",
]);

const GLOSSARY_CHECKED_PACKAGES = new Set([
  "@openstudy/domain",
  "@openstudy/db",
  "@openstudy/card-runtime",
  "@openstudy/scheduler",
  "@openstudy/ui",
  "openstudy",
]);

const FORBIDDEN_GLOSSARY_PATTERNS: ReadonlyArray<{ pattern: RegExp; preferred: string }> = [
  { pattern: /\b\w*workspace\w*\b/i, preferred: "Collection (or Overview for page data)" },
  { pattern: /\b\w*empty_?card\w*\b/i, preferred: "Orphaned Card" },
  { pattern: /\b\w*recycle_?bin\w*\b/i, preferred: "Trash" },
  { pattern: /\b\w*(?:cram|virtual|smart)_?deck\w*\b/i, preferred: "Filtered Deck" },
  { pattern: /\b\w*options_?group\w*\b/i, preferred: "Deck Preset" },
  { pattern: /\b\w*revlog\w*\b/i, preferred: "Review" },
  { pattern: /\b\w*card_?type\w*\b/i, preferred: "Note Type or Card Template" },
  { pattern: /\b\w*(?:mask_?set|shape_?group)\w*\b/i, preferred: "Occlusion Group" },
  { pattern: /\b\w*base_?deck\w*\b/i, preferred: "Home Deck" },
  { pattern: /\b\w*(?:problem|stuck)_?card\w*\b/i, preferred: "Leech" },
];

const UI_COMPONENT_MAX_LINES = 1_000;
/**
 * Ratcheted ceilings for pre-existing M3/M4 UI components already over 1,000 lines.
 * Lower or remove entries as each file is split into focused subcomponents.
 */
const LEGACY_UI_COMPONENT_LINE_CEILINGS: Readonly<Record<string, number>> = {
  "src/components/note-type-editor.tsx": 1_860,
  "src/components/image-occlusion-field-editor.tsx": 1_760,
  "src/components/note-editor.tsx": 1_260,
  "src/components/deck-tree.tsx": 1_170,
};

const FORBIDDEN_PURE_ALL_DEPS = new Set([
  "@openstudy/db",
  "@openstudy/ui",
  "@types/node",
  "bun",
  "react",
  "react-dom",
]);

const FORBIDDEN_PURE_RUNTIME_DEPS = new Set(["@types/bun"]);

const FORBIDDEN_PURE_IMPORT_PREFIXES = ["bun:", "node:"];
const NODE_BUILTINS = new Set(builtinModules.map((mod) => mod.replace(/^node:/, "")));
const FORBIDDEN_PURE_IMPORTS = new Set([
  "@openstudy/db",
  "@openstudy/ui",
  "bun",
  "react",
  "react-dom",
]);

const FORBIDDEN_PURE_TS_LIB_PREFIXES = ["dom", "webworker", "scripthost"];
const FORBIDDEN_PURE_TS_TYPES = new Set(["bun", "node", "@types/bun", "@types/node"]);
const SCHEDULER_FORBIDDEN_RUNTIME_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\bDate\.now\s*\(/,
    reason: 'calls "Date.now()" (pass explicit `now` timestamp for deterministic scheduling)',
  },
  {
    pattern: /\bMath\.random\s*\(/,
    reason: 'calls "Math.random()" (use deterministic (cardId, reps) fuzz seeding per ADR-0007)',
  },
  {
    pattern: /\bnew\s+Date\s*\(\s*\)/,
    reason:
      'calls zero-arg "new Date()" (pass explicit `now` timestamp for deterministic scheduling)',
  },
];

const REQUIRED_LICENSE = "AGPL-3.0-only";
const FORBIDDEN_WORKSPACE_TOOLS = new Set(["@types/node", "vitest", "tsx", "ts-node", "nodemon"]);
const FORBIDDEN_WORKSPACE_TOOL_PREFIXES = ["@vitest/"];
const FORBIDDEN_SCRIPT_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\bnpx\b/,
    reason: 'uses forbidden Node runner "npx" (use "bunx --bun" instead)',
  },
  {
    pattern: /\bbun\s+--cwd\b/,
    reason: 'uses invalid Bun flag order "bun --cwd" (use "bun run --cwd <dir> <script>" instead)',
  },
];

const FORBIDDEN_WEB_ROUTE_IMPORTS = new Set([
  "@openstudy/db",
  "bun:sqlite",
  "better-auth",
  "nodemailer",
]);
const ALLOWED_WEB_ROUTE_SERVER_TARGETS = new Set([
  "src/server/app-api",
  "src/server/app-api/index",
  "src/server/app-api/index.ts",
  "src/server/runtime-registry",
  "src/server/runtime-registry.ts",
  "src/server/health",
  "src/server/health.ts",
  "src/server/auth-fns",
  "src/server/auth-fns.ts",
  "src/server/collection-fns",
  "src/server/collection-fns.ts",
  "src/server/stats-fns",
  "src/server/stats-fns.ts",
]);
/** One name per allowed module, without the `/index`, `/index.ts` and `.ts` spellings of it. */
const ALLOWED_WEB_ROUTE_SERVER_BRIDGE_NAMES = [
  ...new Set(
    [...ALLOWED_WEB_ROUTE_SERVER_TARGETS].map((target) =>
      target.replace(/\.ts$/, "").replace(/\/index$/, ""),
    ),
  ),
]
  .join(", ")
  .replace(/, ([^,]+)$/, ", or $1");

/** App API route files bind `appApiHandlers(<route ID>)` and import nothing else from src/server. */
const APP_API_ROUTE_SERVER_TARGETS = new Set([
  "src/server/app-api",
  "src/server/app-api/index",
  "src/server/app-api/index.ts",
]);
/** The two splat routes forward whole requests to the runtime instead of the app API table. */
const FORWARDER_ROUTE_SERVER_TARGETS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "src/routes/api/auth/$.ts",
    new Set(["src/server/runtime-registry", "src/server/runtime-registry.ts"]),
  ],
  [
    "src/routes/api/v1/$.ts",
    new Set(["src/server/runtime-registry", "src/server/runtime-registry.ts"]),
  ],
]);

const FORBIDDEN_CLIENT_BUNDLE_MARKERS = [
  "bun:sqlite",
  "@openstudy/db",
  "nodemailer",
  "OPENSTUDY_BETTER_AUTH_SECRET",
  "OPENSTUDY_APP_SIGNING_KEY",
  "OPENSTUDY_OIDC_CLIENT_SECRET",
  "OPENSTUDY_SMTP_PASSWORD",
];

const FORBIDDEN_SERVER_BUNDLE_MARKERS = [
  "DEFAULT_MIGRATIONS_FOLDER",
  "__drizzle_migrations",
  "drizzle-orm/bun-sqlite/migrator",
  "better-auth",
  "nodemailer",
];

async function readJson<T>(filePath: string): Promise<T | null> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return null;
  }
  return (await file.json()) as T;
}

function collectDepNames(pkg: PackageJson, includeDev: boolean): string[] {
  const sections = [
    pkg.dependencies,
    pkg.peerDependencies,
    pkg.optionalDependencies,
    ...(includeDev ? [pkg.devDependencies] : []),
  ];
  return sections.flatMap((section) => (section ? Object.keys(section) : []));
}

function scanSourceImports(filePath: string, source: string): string[] {
  const loader = filePath.endsWith(".tsx") ? "tsx" : "ts";
  const transpiler = new Bun.Transpiler({ loader });
  return transpiler.scanImports(source).map((imp) => imp.path);
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

interface ServerFnBlock {
  readonly name: string;
  readonly text: string;
}

/** Each `export const x = createServerFn...` block, up to the next one, with comments removed. */
function listServerFnBlocks(source: string): ServerFnBlock[] {
  const stripped = stripComments(source);
  const matches = [...stripped.matchAll(/export\s+const\s+(\w+)\s*=\s*createServerFn\b/g)];
  const blocks: ServerFnBlock[] = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const name = match?.[1];
    const start = match?.index;
    if (!name || start === undefined) {
      continue;
    }
    const end = matches[i + 1]?.index ?? stripped.length;
    blocks.push({ name, text: stripped.slice(start, end) });
  }
  return blocks;
}

/**
 * A loader sets an HTTP status >= 400 through the helpers in `src/server/server-fn-session.ts`:
 * `withSessionCollection` (403/404 from a Collection result) and `refuse` (an explicit 403/404).
 * `withAdmittedSession` alone never sets one: a request that is not admitted answers
 * `unauthenticated` with a 200 on purpose. Calling `setResponseStatus` directly is rejected
 * separately (`findDirectStatusCalls`).
 */
function setsHttpErrorStatus(block: ServerFnBlock): boolean {
  return /\b(?:withSessionCollection\s*[(<]|refuse\s*\(\s*[45]\d\d)/.test(block.text);
}

function findStatusSettingServerFns(source: string): Set<string> {
  return new Set(
    listServerFnBlocks(source)
      .filter(setsHttpErrorStatus)
      .map(({ name }) => name),
  );
}

/** A `*-fns.ts` file calls `setResponseStatus` itself instead of going through `refuse`. */
function findDirectStatusCalls(source: string): boolean {
  return /\bsetResponseStatus\s*\(/.test(stripComments(source));
}

type RefusalKind = "unauthenticated" | "forbidden" | "not_found";

/** What each refusal body needs: the `refuse(...)` status it belongs in, and how to fix a stray one. */
const REFUSAL_RULES: Record<
  RefusalKind,
  {
    /** The literal status of the `refuse(...)` call that may hold the body; `null` when none may. */
    readonly status: "403" | "404" | null;
    /** Whether the `notFound` option of `withSessionCollection` may also hold the body. */
    readonly notFoundOption: boolean;
    readonly fix: string;
  }
> = {
  unauthenticated: {
    status: null,
    notFoundOption: false,
    fix: "use withAdmittedSession or withSessionCollection, which answer it for a request that is not admitted",
  },
  forbidden: { status: "403", notFoundOption: false, fix: "wrap the body in refuse(403, body)" },
  not_found: {
    status: "404",
    notFoundOption: true,
    fix: "wrap the body in refuse(404, body), or use the notFound option of withSessionCollection",
  },
};

type SilentRefusal = {
  readonly name: string;
  readonly kind: RefusalKind;
} & (
  | { readonly problem: "never-written" | "unwrapped" | "non-literal-status" }
  | {
      /** The body sits inside a `refuse(...)` call whose literal status is not the body's own. */
      readonly problem: "mismatch";
      readonly status: string;
    }
);

type Range = readonly [number, number];

function within(ranges: readonly Range[], index: number): boolean {
  return ranges.some(([from, to]) => index >= from && index < to);
}

/**
 * The end of the expression that starts at `start`: the first unmatched closing bracket, or (with
 * `stopAtComma`) a comma outside any bracket. String literals are skipped.
 */
function expressionEnd(text: string, start: number, stopAtComma: boolean): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i] as string;
    if (char === '"' || char === "'" || char === "`") {
      i = text.indexOf(char, i + 1);
      if (i === -1) return text.length;
    } else if ("([{".includes(char)) {
      depth++;
    } else if (")]}".includes(char)) {
      if (depth === 0) return i;
      depth--;
    } else if (stopAtComma && char === "," && depth === 0) {
      return i;
    }
  }
  return text.length;
}

function rangesAfter(text: string, opener: RegExp, stopAtComma: boolean): readonly Range[] {
  return [...text.matchAll(opener)].map((match) => {
    const start = match.index + match[0].length;
    return [start, expressionEnd(text, start, stopAtComma)] as const;
  });
}

/**
 * Refusal bodies (`status: "unauthenticated" | "forbidden" | "not_found"`) a loader writes where
 * they would reach the client as a 200. A `forbidden` body belongs inside `refuse(403, ...)`, a
 * `not_found` body inside `refuse(404, ...)` or the `notFound` option of `withSessionCollection`,
 * and a loader never writes `unauthenticated`: `withAdmittedSession` and `withSessionCollection`
 * answer it. Type declarations (`readonly status: "..."`) are not bodies.
 */
function findSilentRefusalServerFns(source: string): SilentRefusal[] {
  const found = new Map<string, SilentRefusal>();
  for (const { name, text } of listServerFnBlocks(source)) {
    const refuseCalls = rangesAfter(text, /\brefuse\s*\(/g, false).map(([from, to]) => ({
      range: [from, to] as const,
      // The literal status code the call passes; `null` for anything else (a constant, a spread).
      status: /^\s*(\d{3})\s*,/.exec(text.slice(from, to))?.[1] ?? null,
    }));
    const notFoundOption = rangesAfter(text, /\bnotFound\s*:\s*/g, true);
    for (const match of text.matchAll(
      /(?<!\breadonly\s+)\bstatus:\s*"(unauthenticated|forbidden|not_found)"/g,
    )) {
      const kind = match[1] as RefusalKind;
      const rule = REFUSAL_RULES[kind];
      const index = match.index;
      // `refuse` sets the status before it returns its body, so the outermost call runs last and
      // wins. Every enclosing call must therefore carry the body's own status; the first that
      // doesn't (outermost first) is the one reported.
      const enclosing = refuseCalls.filter(({ range }) => within([range], index));
      const badCall = enclosing.find((call) => call.status !== rule.status);
      let refusal: SilentRefusal | null;
      if (rule.status === null) {
        refusal = { name, kind, problem: "never-written" };
      } else if (rule.notFoundOption && within(notFoundOption, index)) {
        refusal = null;
      } else if (enclosing.length === 0) {
        refusal = { name, kind, problem: "unwrapped" };
      } else if (!badCall) {
        refusal = null;
      } else if (badCall.status === null) {
        refusal = { name, kind, problem: "non-literal-status" };
      } else {
        refusal = { name, kind, problem: "mismatch", status: badCall.status };
      }
      if (refusal) {
        found.set(
          `${name}:${kind}:${refusal.problem}:${refusal.problem === "mismatch" ? refusal.status : ""}`,
          refusal,
        );
      }
    }
  }
  return [...found.values()];
}

function silentRefusalProblem(refusal: SilentRefusal): string {
  const subject = `Server function "${refusal.name}" writes a "${refusal.kind}" body`;
  switch (refusal.problem) {
    case "never-written":
      return `${subject}, which a loader never writes, inside or outside refuse(...)`;
    case "unwrapped":
      return `${subject} outside the session helpers, so the refusal reaches the client as a 200`;
    case "non-literal-status":
      return `${subject} inside a refuse(...) whose status is not a literal 403 or 404, so the guardrail cannot check that the status and body match`;
    case "mismatch":
      return `${subject} inside refuse(${refusal.status}, ...), so the status and body don't match`;
    default: {
      const unreachable: never = refusal;
      return unreachable;
    }
  }
}

function silentRefusalReason(refusal: SilentRefusal): string {
  return `${silentRefusalProblem(refusal)}: ${REFUSAL_RULES[refusal.kind].fix} (src/server/server-fn-session; docs/web-runtime/startup.md)`;
}

function extractNamedImports(source: string, moduleSpecifier: string): string[] {
  const escaped = moduleSpecifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${escaped}["']`, "g");
  const names: string[] = [];
  for (const match of source.matchAll(pattern)) {
    const body = match[1] ?? "";
    for (const part of body.split(",")) {
      const cleaned = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (cleaned) {
        names.push(cleaned);
      }
    }
  }
  return names;
}

function isDisallowedLandingWorkspaceRef(specifier: string, allowConfig: boolean): boolean {
  if (specifier === "openstudy" || specifier.startsWith("openstudy/")) {
    return true;
  }
  if (!specifier.startsWith("@openstudy/")) {
    return false;
  }
  if (specifier === "@openstudy/ui" || specifier.startsWith("@openstudy/ui/")) {
    return false;
  }
  if (
    allowConfig &&
    (specifier === "@openstudy/config" || specifier.startsWith("@openstudy/config/"))
  ) {
    return false;
  }
  return true;
}

function matchesWildcardPattern(pattern: string, value: string): boolean {
  if (pattern === value) {
    return true;
  }
  const starIndex = pattern.indexOf("*");
  if (starIndex === -1) {
    return false;
  }
  const prefix = pattern.slice(0, starIndex);
  const suffix = pattern.slice(starIndex + 1);
  return (
    value.length >= prefix.length + suffix.length &&
    value.startsWith(prefix) &&
    value.endsWith(suffix)
  );
}

function checkPackageMetadata(
  pkg: PackageJson,
  relPkgPath: string,
  violations: BoundaryViolation[],
): void {
  const packageName = pkg.name ?? relPkgPath;

  if (pkg.license !== REQUIRED_LICENSE) {
    violations.push({
      packageName,
      file: relPkgPath,
      reason: `Expected license "${REQUIRED_LICENSE}", found "${pkg.license ?? "(missing)"}"`,
    });
  }

  for (const dep of collectDepNames(pkg, true)) {
    const forbidden =
      FORBIDDEN_WORKSPACE_TOOLS.has(dep) ||
      FORBIDDEN_WORKSPACE_TOOL_PREFIXES.some((prefix) => dep.startsWith(prefix));
    if (forbidden) {
      violations.push({
        packageName,
        file: relPkgPath,
        reason: `Forbidden Node.js tool dependency "${dep}" (pure-Bun policy, ADR-0002)`,
      });
    }
  }

  for (const [scriptName, scriptCmd] of Object.entries(pkg.scripts ?? {})) {
    for (const rule of FORBIDDEN_SCRIPT_PATTERNS) {
      if (rule.pattern.test(scriptCmd)) {
        violations.push({
          packageName,
          file: relPkgPath,
          reason: `Script "${scriptName}" ${rule.reason}`,
        });
      }
    }
  }
}

const BUN_TEST_COMMAND = /(?:^|[\s;&|(])bun test(?:[\s;&|)]|$)/;

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A `bun test` script must have a `bunfig.toml` next to its `package.json` whose `[test] root`
 * names a directory in the workspace. The root keeps discovery away from Playwright `*.spec.ts`
 * suites and lets a file argument narrow the run (see docs/agents/workflow.md, Focused unit tests).
 */
async function checkBunTestRoot(
  pkgDir: string,
  relPkgPath: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const testScript = pkg.scripts?.test;
  if (!testScript || !BUN_TEST_COMMAND.test(testScript)) {
    return;
  }

  const packageName = pkg.name ?? relPkgPath;
  const relBunfigPath = join(dirname(relPkgPath), "bunfig.toml");
  const prefix = 'Script "test" runs bun test but';
  const hint = "add [test] root so discovery skips Playwright *.spec.ts suites";

  const bunfigFile = Bun.file(join(pkgDir, "bunfig.toml"));
  if (!(await bunfigFile.exists())) {
    violations.push({
      packageName,
      file: relPkgPath,
      reason: `${prefix} bunfig.toml is missing; ${hint}`,
    });
    return;
  }

  let bunfig: { test?: { root?: unknown } };
  try {
    bunfig = Bun.TOML.parse(await bunfigFile.text()) as typeof bunfig;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    violations.push({
      packageName,
      file: relBunfigPath,
      reason: `bunfig.toml does not parse as TOML: ${detail}`,
    });
    return;
  }

  const root = bunfig.test?.root;
  if (typeof root !== "string") {
    violations.push({
      packageName,
      file: relBunfigPath,
      reason: `${prefix} bunfig.toml has no [test] root string; ${hint}`,
    });
    return;
  }

  const rootDir = resolve(pkgDir, root);
  const relToPkg = relative(pkgDir, rootDir);
  const insideWorkspace =
    relToPkg !== ".." && !relToPkg.startsWith(`..${sep}`) && !isAbsolute(relToPkg);
  if (!insideWorkspace || !(await isDirectory(rootDir))) {
    violations.push({
      packageName,
      file: relBunfigPath,
      reason: `bunfig.toml [test] root "${root}" is not a directory inside the workspace`,
    });
  }
}

async function checkShadcnConfig(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const componentsPath = join(pkgDir, "components.json");
  const config = await readJson<ShadcnComponentsJson>(componentsPath);
  if (!config) {
    return;
  }

  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const relComponentsPath = relative(repoRoot, componentsPath);

  if (config.tailwind?.css) {
    const cssPath = join(pkgDir, config.tailwind.css);
    if (!(await Bun.file(cssPath).exists())) {
      violations.push({
        packageName,
        file: relComponentsPath,
        reason: `components.json tailwind.css "${config.tailwind.css}" does not exist`,
      });
    }
  }

  const tsconfig = await readJson<TsConfigJson>(join(pkgDir, "tsconfig.json"));
  const tsPaths = tsconfig?.compilerOptions?.paths ?? {};
  const tsPathKeys = Object.keys(tsPaths).filter((key) => (tsPaths[key]?.length ?? 0) > 0);
  const exportKeys = Object.keys(pkg.exports ?? {});

  for (const [aliasName, aliasTarget] of Object.entries(config.aliases ?? {})) {
    if (aliasTarget.startsWith("./") || aliasTarget.startsWith("../")) {
      continue;
    }

    const mappedInTsconfig = tsPathKeys.some((pattern) =>
      matchesWildcardPattern(pattern, aliasTarget),
    );
    if (!mappedInTsconfig) {
      violations.push({
        packageName,
        file: relComponentsPath,
        reason: `components.json alias "${aliasName}" ("${aliasTarget}") is not mapped in tsconfig.json compilerOptions.paths`,
      });
    }

    if (pkg.name && aliasTarget.startsWith(`${pkg.name}/`)) {
      const subpath = `./${aliasTarget.slice(pkg.name.length + 1)}`;
      const mappedInExports = exportKeys.some(
        (key) => key === subpath || key === `${subpath}/*` || matchesWildcardPattern(key, subpath),
      );
      if (!mappedInExports) {
        violations.push({
          packageName,
          file: relComponentsPath,
          reason: `components.json alias "${aliasName}" ("${aliasTarget}") has no matching package.json exports entry`,
        });
      }
    }
  }
}

async function checkPurePackage(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  relPkgPath: string,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relPkgPath;

  for (const dep of collectDepNames(pkg, true)) {
    if (FORBIDDEN_PURE_ALL_DEPS.has(dep) || dep.startsWith("@openstudy/db")) {
      violations.push({
        packageName,
        file: relPkgPath,
        reason: `Pure isomorphic package must not depend on "${dep}"`,
      });
    }
  }

  for (const dep of collectDepNames(pkg, false)) {
    if (FORBIDDEN_PURE_RUNTIME_DEPS.has(dep)) {
      violations.push({
        packageName,
        file: relPkgPath,
        reason: `Pure isomorphic package must not have runtime dependency "${dep}"`,
      });
    }
  }

  const tsconfigPath = join(pkgDir, "tsconfig.json");
  const relTsconfigPath = relative(repoRoot, tsconfigPath);
  const tsconfig = await readJson<TsConfigJson>(tsconfigPath);
  const extendsList = Array.isArray(tsconfig?.extends)
    ? tsconfig.extends
    : tsconfig?.extends
      ? [tsconfig.extends]
      : [];
  if (!extendsList.some((ext) => ext.endsWith("tsconfig/base.json"))) {
    violations.push({
      packageName,
      file: relTsconfigPath,
      reason: `Pure isomorphic package tsconfig must extend "@openstudy/config/tsconfig/base.json"`,
    });
  }

  for (const lib of tsconfig?.compilerOptions?.lib ?? []) {
    const normalized = lib.toLowerCase();
    if (FORBIDDEN_PURE_TS_LIB_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
      violations.push({
        packageName,
        file: relTsconfigPath,
        reason: `Pure isomorphic package tsconfig must not enable browser/DOM lib "${lib}"`,
      });
    }
  }

  for (const typePkg of tsconfig?.compilerOptions?.types ?? []) {
    if (FORBIDDEN_PURE_TS_TYPES.has(typePkg.toLowerCase())) {
      violations.push({
        packageName,
        file: relTsconfigPath,
        reason: `Pure isomorphic package tsconfig must not enable runtime types "${typePkg}"`,
      });
    }
  }

  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");
  for await (const match of sourceGlob.scan({ cwd: pkgDir })) {
    if (match.endsWith(".test.ts") || match.endsWith(".test.tsx")) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const specifier of scanSourceImports(fullPath, source)) {
      const rootModule = specifier.split("/")[0] ?? specifier;
      const forbiddenPrefix = FORBIDDEN_PURE_IMPORT_PREFIXES.some((prefix) =>
        specifier.startsWith(prefix),
      );
      const forbiddenExact =
        FORBIDDEN_PURE_IMPORTS.has(specifier) ||
        NODE_BUILTINS.has(specifier) ||
        NODE_BUILTINS.has(rootModule) ||
        specifier.startsWith("@openstudy/db/") ||
        specifier.startsWith("@openstudy/ui/");
      if (forbiddenPrefix || forbiddenExact) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Pure isomorphic package must not import "${specifier}"`,
        });
      }
    }

    if (packageName === "@openstudy/scheduler") {
      const codeOnly = stripComments(source);
      for (const rule of SCHEDULER_FORBIDDEN_RUNTIME_PATTERNS) {
        if (rule.pattern.test(codeOnly)) {
          violations.push({
            packageName,
            file: relative(repoRoot, fullPath),
            reason: `Scheduler must stay deterministic: ${rule.reason}`,
          });
        }
      }
    }
  }
}

async function checkGlossaryAvoidTerms(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");

  for await (const match of sourceGlob.scan({ cwd: pkgDir })) {
    if (
      match.endsWith(".test.ts") ||
      match.endsWith(".test.tsx") ||
      match.endsWith(".spec.ts") ||
      match.endsWith(".spec.tsx") ||
      match.endsWith(".story.tsx") ||
      match.endsWith("routeTree.gen.ts")
    ) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const codeOnly = stripComments(await Bun.file(fullPath).text());
    for (const rule of FORBIDDEN_GLOSSARY_PATTERNS) {
      const hit = codeOnly.match(rule.pattern);
      if (hit) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Uses banned GLOSSARY.md Avoid term "${hit[0]}" (use ${rule.preferred} instead)`,
        });
      }
    }
  }
}

async function checkUiComponentLineLimits(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const componentGlob = new Bun.Glob("src/components/**/*.tsx");

  for await (const match of componentGlob.scan({ cwd: pkgDir })) {
    if (
      match.endsWith(".story.tsx") ||
      match.endsWith(".test.tsx") ||
      match.endsWith(".spec.tsx")
    ) {
      continue;
    }
    const normalizedRel = match.replaceAll("\\", "/");
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    const lineCount = source === "" ? 0 : source.split(/\r?\n/).length;
    const ceiling = LEGACY_UI_COMPONENT_LINE_CEILINGS[normalizedRel] ?? UI_COMPONENT_MAX_LINES;
    if (lineCount > ceiling) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `UI component has ${lineCount} lines, exceeding the ${ceiling}-line cohesion ceiling (CODING_STANDARDS.md — extract focused subcomponents or pure helpers under src/lib/)`,
      });
    }
  }
}

const MODAL_COMPONENT_PATH = "packages/ui/src/components/modal.tsx";
const FOCUS_TRAP_MODULE_PATH = "packages/ui/src/lib/focus-trap.ts";
const RAW_ARIA_MODAL = /(?<![[-\w])aria-modal(?![-\w])/g;
const USE_MODAL_FOCUS_TRAP_REF = /\buseModalFocusTrap\b/g;
const EXPRESSION_DIALOG_ROLE =
  /^(?:"(dialog|alertdialog)"|'(dialog|alertdialog)'|`(dialog|alertdialog)`)$/;

function extractDialogRoleFromExpression(raw: string): string | null {
  let expr = raw.trim();
  while (expr.startsWith("(") && expr.endsWith(")")) {
    expr = expr.slice(1, -1).trim();
  }
  expr = expr.replace(/\s+as\s+const$/, "").trim();
  while (expr.startsWith("(") && expr.endsWith(")")) {
    expr = expr.slice(1, -1).trim();
  }
  const match = EXPRESSION_DIALOG_ROLE.exec(expr);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

function isSkippedModalSeamFile(relInPkg: string): boolean {
  return (
    relInPkg.endsWith(".test.ts") ||
    relInPkg.endsWith(".test.tsx") ||
    relInPkg.endsWith(".spec.ts") ||
    relInPkg.endsWith(".spec.tsx") ||
    relInPkg.endsWith(".story.ts") ||
    relInPkg.endsWith(".story.tsx") ||
    relInPkg === "src/routeTree.gen.ts" ||
    relInPkg.endsWith("/routeTree.gen.ts")
  );
}

/**
 * Scans non-comment JS/TS code segments in `.ts` files without invoking `scanTsxRange` or
 * `skipTemplateLiteral` (which delegates `${...}` back into `scanTsxRange` and would treat TS
 * generics as JSX).
 */
function scanTsRange(
  source: string,
  start: number,
  onSegment: (from: number, to: number) => void,
  stopAtClosingBrace: boolean,
): number {
  let i = start;
  let segStart = start;
  let braceDepth = 0;
  let jsTail = "";

  const flush = (end: number) => {
    if (end > segStart) {
      onSegment(segStart, end);
    }
  };

  while (i < source.length) {
    const char = source[i] as string;
    const skipped = skipJsLiteralOrComment(source, i);
    if (skipped) {
      if (skipped.isComment) {
        flush(i);
        i = skipped.next;
        segStart = i;
        jsTail = appendJsTail(jsTail, " ");
      } else {
        i = skipped.next;
        jsTail = '"';
      }
      continue;
    }
    const regexEnd = trySkipRegexLiteral(source, i, jsTail);
    if (regexEnd !== null) {
      i = regexEnd;
      jsTail = '"';
      continue;
    }
    if (char === "`") {
      i++;
      while (i < source.length) {
        const tc = source[i] as string;
        if (tc === "\\") {
          i += source[i + 1] === "\r" && source[i + 2] === "\n" ? 3 : 2;
          continue;
        }
        if (tc === "`") {
          i++;
          break;
        }
        if (tc === "$" && source[i + 1] === "{") {
          flush(i);
          i = scanTsRange(source, i + 2, onSegment, true);
          segStart = i;
          continue;
        }
        i++;
      }
      jsTail = '"';
      continue;
    }
    if (stopAtClosingBrace) {
      if (char === "{") {
        braceDepth++;
      } else if (char === "}") {
        if (braceDepth === 0) {
          flush(i);
          return i + 1;
        }
        braceDepth--;
      }
    }
    jsTail = appendJsTail(jsTail, char);
    i++;
  }
  flush(i);
  return i;
}

/**
 * Enforces `Modal` (`packages/ui/src/components/modal.tsx`) as the sole modal overlay seam across
 * `@openstudy/ui` and every workspace under `apps/*`. Rejects raw `aria-modal`, JSX
 * `role="dialog"` / `role="alertdialog"` on non-`<Modal>` tags, and `useModalFocusTrap`
 * calls/references outside `modal.tsx` (plus its own definition in `focus-trap.ts`), while
 * ignoring comments, CSS attribute selectors, JSX prose, and test/spec/story/generated files.
 */
async function checkModalSeam(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");

  for await (const match of sourceGlob.scan({ cwd: pkgDir })) {
    const normalizedMatch = match.replaceAll("\\", "/");
    if (isSkippedModalSeamFile(normalizedMatch)) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const repoRel = relative(repoRoot, fullPath).replaceAll("\\", "/");
    if (repoRel === MODAL_COMPONENT_PATH) {
      continue;
    }
    const allowFocusTrapRef = repoRel === FOCUS_TRAP_MODULE_PATH;
    const source = await Bun.file(fullPath).text();

    const record = (reason: string) => {
      violations.push({ packageName, file: repoRel, reason });
    };
    const recordRawAriaModal = (line: number) => {
      record(
        `Line ${line}: Uses raw aria-modal outside ${MODAL_COMPONENT_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
      );
    };

    const onCodeSegment = (start: number, end: number) => {
      const slice = source.slice(start, end);
      for (const hit of slice.matchAll(RAW_ARIA_MODAL)) {
        recordRawAriaModal(lineNumberAt(source, start + hit.index));
      }
      if (!allowFocusTrapRef) {
        for (const hit of slice.matchAll(USE_MODAL_FOCUS_TRAP_REF)) {
          const line = lineNumberAt(source, start + hit.index);
          record(
            `Line ${line}: References useModalFocusTrap outside ${MODAL_COMPONENT_PATH} and ${FOCUS_TRAP_MODULE_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
          );
        }
      }
    };

    if (normalizedMatch.endsWith(".tsx")) {
      const onOpeningTag = (tag: JsxOpeningTag, tagStart: number) => {
        const line = lineNumberAt(source, tagStart);
        for (const attr of tag.attrs) {
          if (attr.name === "aria-modal") {
            recordRawAriaModal(line);
          } else if (attr.name === "role" && tag.name !== "Modal") {
            let dialogRole: string | null = null;
            if (
              attr.value.kind === "string" &&
              (attr.value.value === "dialog" || attr.value.value === "alertdialog")
            ) {
              dialogRole = attr.value.value;
            } else if (attr.value.kind === "expression") {
              dialogRole = extractDialogRoleFromExpression(attr.value.raw);
            }
            if (dialogRole !== null) {
              record(
                `Line ${line}: Renders JSX role="${dialogRole}" on <${tag.name}> outside ${MODAL_COMPONENT_PATH}; render Modal from @openstudy/ui instead (CODING_STANDARDS.md)`,
              );
            }
          }
        }
      };

      const stack: FormScanContext[] = [];
      scanTsxRange(source, 0, source.length, stack, {
        kind: "modal-seam",
        scanner: { onOpeningTag, onCodeSegment },
      });
    } else {
      scanTsRange(source, 0, onCodeSegment, false);
    }
  }
}

type JsxAttributeValue =
  | { readonly kind: "boolean" }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "expression"; readonly raw: string };

interface JsxAttribute {
  readonly name: string;
  readonly value: JsxAttributeValue;
}

interface JsxOpeningTag {
  readonly name: string;
  readonly attrs: readonly JsxAttribute[];
  readonly exprRanges: readonly Range[];
  readonly selfClosing: boolean;
  readonly hasTypeArgs: boolean;
  readonly end: number;
}

const JSX_TAG_NAME = /^[A-Za-z_][\w.:-]*/;
const JSX_ATTR_NAME = /^[A-Za-z_:][\w.:-]*/;
const JSX_FRAGMENT_OPEN = /^<\s*>/;
const CLOSING_JSX_TAG = /^<\/([A-Za-z_][\w.:-]*)?\s*>/;
const EXPRESSION_POST_METHOD = /^(?:"post"|'post'|`post`)$/i;

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}

function skipLineComment(source: string, start: number): number {
  const newline = source.indexOf("\n", start + 2);
  return newline === -1 ? source.length : newline;
}

function skipBlockComment(source: string, start: number): number {
  const close = source.indexOf("*/", start + 2);
  return close === -1 ? source.length : close + 2;
}

const REGEX_PRECEDING_CHAR = new Set("([,{;:?=&|^~+-*%}");
const REGEX_PRECEDING_KEYWORD =
  /(?<![\w$#])(?:return|typeof|void|delete|in|instanceof|case|throw|new|yield|await|of|else)$/;
const JSX_PRECEDING_CHAR = new Set("([,{;:?=&|^~+-*%}");
const JSX_PRECEDING_KEYWORD =
  /(?<![\w$#])(?:return|yield|await|throw|else|default|case|void|typeof)$/;
const JS_TAIL_LIMIT = 24;

function appendJsTail(tail: string, chunk: string): string {
  const normalized = /^\s+$/.test(chunk) ? (/\s$/.test(tail) ? tail : `${tail} `) : tail + chunk;
  return normalized.length > JS_TAIL_LIMIT ? normalized.slice(-JS_TAIL_LIMIT) : normalized;
}

function canStartWithPrecedingToken(
  tail: string,
  chars: ReadonlySet<string>,
  keywords: RegExp,
): boolean {
  const trimmed = tail.trimEnd();
  if (trimmed === "") {
    return true;
  }
  if (trimmed.endsWith("++") || trimmed.endsWith("--")) {
    return false;
  }
  const lastChar = trimmed[trimmed.length - 1] as string;
  if (lastChar === "!") {
    return canStartWithPrecedingToken(trimmed.slice(0, -1), chars, keywords);
  }
  if (lastChar === ">") {
    return trimmed[trimmed.length - 2] === "=";
  }
  if (chars.has(lastChar)) {
    return true;
  }
  const keywordMatch = keywords.exec(trimmed);
  if (!keywordMatch) {
    return false;
  }
  const beforeKeyword = trimmed.slice(0, keywordMatch.index).trimEnd();
  return !(beforeKeyword.endsWith(".") && !beforeKeyword.endsWith("..."));
}

function canStartRegexLiteral(tail: string): boolean {
  return canStartWithPrecedingToken(tail, REGEX_PRECEDING_CHAR, REGEX_PRECEDING_KEYWORD);
}

function canStartJsx(tail: string): boolean {
  return canStartWithPrecedingToken(tail, JSX_PRECEDING_CHAR, JSX_PRECEDING_KEYWORD);
}

function skipBalancedParens(source: string, start: number): number | null {
  let i = skipTagWhitespaceAndComments(source, start);
  if (source[i] !== "(") {
    return null;
  }
  let depth = 1;
  let jsTail = "(";
  i++;

  while (i < source.length) {
    const char = source[i] as string;
    if (char === "`") {
      const end = skipTemplateLiteral(source, i);
      if (end <= i + 1 || source[end - 1] !== "`") {
        return null;
      }
      jsTail = '"';
      i = end;
      continue;
    }
    const skipped = skipJsLiteralOrComment(source, i);
    if (skipped) {
      if (!skipped.isComment && (skipped.next <= i + 1 || source[skipped.next - 1] !== char)) {
        return null;
      }
      jsTail = skipped.isComment ? appendJsTail(jsTail, " ") : '"';
      i = skipped.next;
      continue;
    }
    const regexEnd = trySkipRegexLiteral(source, i, jsTail);
    if (regexEnd !== null) {
      jsTail = '"';
      i = regexEnd;
      continue;
    }
    if (char === "(") {
      depth++;
    } else if (char === ")") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
    jsTail = appendJsTail(jsTail, char);
    i++;
  }
  return null;
}

function isTypeScriptGenericTag(tag: JsxOpeningTag, source: string, tail: string): boolean {
  if (tag.selfClosing || tag.hasTypeArgs || tag.name === "") {
    return false;
  }
  const isConstPrefixed = tag.name === "const";
  if (isConstPrefixed && tag.attrs[0]?.value.kind !== "boolean") {
    return false;
  }
  const attrs = isConstPrefixed ? tag.attrs.slice(1) : tag.attrs;
  const hasExtendsConstraint =
    attrs.length >= 2 &&
    attrs[0]?.name === "extends" &&
    attrs.slice(0, -1).every((attr) => attr.value.kind === "boolean");
  const isBareTypeParam = attrs.length === 0;
  if (!hasExtendsConstraint && !isBareTypeParam) {
    return false;
  }

  const parenEnd = skipBalancedParens(source, tag.end);
  if (parenEnd === null) {
    return false;
  }
  const afterParens = skipTagWhitespaceAndComments(source, parenEnd);
  if (source[afterParens] === "=" && source[afterParens + 1] === ">") {
    return true;
  }
  if (source[afterParens] === ":") {
    if (hasExtendsConstraint) {
      return true;
    }
    const trimmedTail = tail.trimEnd();
    const lastChar = trimmedTail[trimmedTail.length - 1];
    return (
      (isConstPrefixed || /^[A-Z]/.test(tag.name)) &&
      (lastChar === "{" || lastChar === ";" || lastChar === "}")
    );
  }
  return false;
}

function hasClosingTagAhead(source: string, fromIndex: number, tagName: string): boolean {
  const needle = tagName === "" ? "</" : `</${tagName}`;
  if (source.indexOf(needle, fromIndex) === -1) {
    return false;
  }
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`</${escaped}\\s*>`).test(source.slice(fromIndex));
}

function skipRegexLiteral(source: string, start: number): number {
  let inCharClass = false;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i] as string;
    if (char === "\\") {
      if (source[i + 1] === "\n" || source[i + 1] === "\r") {
        return start + 1;
      }
      i++;
      continue;
    }
    if (char === "\n" || char === "\r") {
      return start + 1;
    }
    if (char === "[") {
      inCharClass = true;
    } else if (char === "]") {
      inCharClass = false;
    } else if (char === "/" && !inCharClass) {
      let end = i + 1;
      while (end < source.length && /[a-z]/i.test(source[end] as string)) {
        end++;
      }
      return end;
    }
  }
  return start + 1;
}

function trySkipRegexLiteral(source: string, slashIndex: number, tail: string): number | null {
  if (
    source[slashIndex] !== "/" ||
    source[slashIndex + 1] === "/" ||
    source[slashIndex + 1] === "*" ||
    !canStartRegexLiteral(tail)
  ) {
    return null;
  }
  const end = skipRegexLiteral(source, slashIndex);
  return end > slashIndex + 1 ? end : null;
}

function skipQuotedString(source: string, start: number): number {
  const quote = source[start] as string;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i] as string;
    if (char === "\\") {
      i += source[i + 1] === "\r" && source[i + 2] === "\n" ? 2 : 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      return i;
    }
    if (char === quote) {
      return i + 1;
    }
  }
  return source.length;
}

function skipTemplateLiteral(
  source: string,
  start: number,
  onExpression?: (raw: string) => void,
  exprRanges?: Range[],
): number {
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i] as string;
    if (char === "\\") {
      i += source[i + 1] === "\r" && source[i + 2] === "\n" ? 2 : 1;
      continue;
    }
    if (char === "`") {
      return i + 1;
    }
    if (char === "$" && source[i + 1] === "{") {
      const expr = readBracedExpression(source, i + 2);
      if (!expr) {
        return source.length;
      }
      exprRanges?.push([i + 2, expr.end - 1]);
      onExpression?.(expr.raw);
      i = expr.end - 1;
    }
  }
  return source.length;
}

function skipJsLiteralOrComment(
  source: string,
  index: number,
): { readonly next: number; readonly isComment: boolean } | null {
  const char = source[index];
  const nextChar = source[index + 1];
  if (char === "/" && nextChar === "/") {
    return { next: skipLineComment(source, index), isComment: true };
  }
  if (char === "/" && nextChar === "*") {
    return { next: skipBlockComment(source, index), isComment: true };
  }
  if (char === '"' || char === "'") {
    return { next: skipQuotedString(source, index), isComment: false };
  }
  return null;
}

/**
 * Reads a `{...}` JSX expression starting immediately after `{`, returning its end offset
 * (just after the matching `}`) and its text with JS comments replaced by spaces. Uses the
 * shared TSX scanner so JSX children inside the expression (contractions, URLs, `//`, `/*`)
 * are never lexed as JS strings or comments.
 */
function readBracedExpression(
  source: string,
  start: number,
): { readonly end: number; readonly raw: string } | null {
  const stack: FormScanContext[] = [{ kind: "expr", braceDepth: 1, jsTail: "" }];
  const result = scanTsxRange(source, start, source.length, stack, { kind: "braced-expr" });
  if (!result.closed) {
    return null;
  }
  return { end: result.end, raw: result.raw };
}

function skipTagWhitespaceAndComments(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    const char = source[i] as string;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === "/" && source[i + 1] === "/") {
      i = skipLineComment(source, i);
      continue;
    }
    if (char === "/" && source[i + 1] === "*") {
      i = skipBlockComment(source, i);
      continue;
    }
    break;
  }
  return i;
}

function skipTypeArguments(source: string, start: number): number | null {
  if (source[start] !== "<") {
    return null;
  }
  let angleDepth = 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let hasContent = false;

  for (let i = start + 1; i < source.length; i++) {
    const char = source[i] as string;
    if (char === "/" && source[i + 1] === "/") {
      i = skipLineComment(source, i) - 1;
      continue;
    }
    if (char === "/" && source[i + 1] === "*") {
      i = skipBlockComment(source, i) - 1;
      continue;
    }
    if (char === '"' || char === "'") {
      hasContent = true;
      const end = skipQuotedString(source, i);
      if (end <= i + 1 || source[end - 1] !== char) {
        return null;
      }
      i = end - 1;
      continue;
    }
    if (char === "`") {
      hasContent = true;
      const end = skipTemplateLiteral(source, i);
      if (end <= i + 1 || source[end - 1] !== "`") {
        return null;
      }
      i = end - 1;
      continue;
    }
    if (char === "=" && source[i + 1] === ">") {
      hasContent = true;
      i++;
      continue;
    }
    if (char === "(") {
      hasContent = true;
      parenDepth++;
      continue;
    }
    if (char === ")") {
      if (parenDepth === 0) {
        return null;
      }
      parenDepth--;
      continue;
    }
    if (char === "[") {
      hasContent = true;
      bracketDepth++;
      continue;
    }
    if (char === "]") {
      if (bracketDepth === 0) {
        return null;
      }
      bracketDepth--;
      continue;
    }
    if (char === "{") {
      hasContent = true;
      braceDepth++;
      continue;
    }
    if (char === "}") {
      if (braceDepth === 0) {
        return null;
      }
      braceDepth--;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (char === ";") {
        return null;
      }
      if (char === "<") {
        hasContent = true;
        angleDepth++;
        continue;
      }
      if (char === ">") {
        angleDepth--;
        if (angleDepth === 0) {
          return hasContent ? i + 1 : null;
        }
        continue;
      }
    }
    if (!/\s/.test(char)) {
      hasContent = true;
    }
  }
  return null;
}

function readJsxOpeningOrFragment(source: string, start: number): JsxOpeningTag | null {
  if (source[start] !== "<") {
    return null;
  }
  const fragmentMatch = JSX_FRAGMENT_OPEN.exec(source.slice(start));
  if (fragmentMatch) {
    return {
      name: "",
      attrs: [],
      exprRanges: [],
      selfClosing: false,
      hasTypeArgs: false,
      end: start + fragmentMatch[0].length,
    };
  }
  return readJsxOpeningTag(source, start);
}

function readJsxOpeningTag(source: string, start: number): JsxOpeningTag | null {
  if (source[start] !== "<") {
    return null;
  }
  const nameMatch = JSX_TAG_NAME.exec(source.slice(start + 1));
  if (!nameMatch) {
    return null;
  }
  const name = nameMatch[0];
  let i = start + 1 + name.length;
  let hasTypeArgs = false;
  if (source[i] === "<") {
    const typeArgsEnd = skipTypeArguments(source, i);
    if (typeArgsEnd === null) {
      return null;
    }
    hasTypeArgs = true;
    i = typeArgsEnd;
  }
  const boundary = source[i];
  if (boundary !== undefined && !/[\s/>]/.test(boundary)) {
    return null;
  }

  const attrs: JsxAttribute[] = [];
  const exprRanges: Range[] = [];
  while (i < source.length) {
    i = skipTagWhitespaceAndComments(source, i);
    if (i >= source.length) {
      return null;
    }
    if (source[i] === ">") {
      return { name, attrs, exprRanges, selfClosing: false, hasTypeArgs, end: i + 1 };
    }
    if (source[i] === "/" && source[i + 1] === ">") {
      return { name, attrs, exprRanges, selfClosing: true, hasTypeArgs, end: i + 2 };
    }
    if (source[i] === "{") {
      const spread = readBracedExpression(source, i + 1);
      if (!spread?.raw.trimStart().startsWith("...")) {
        return null;
      }
      exprRanges.push([i + 1, spread.end - 1]);
      i = spread.end;
      continue;
    }
    const attrMatch = JSX_ATTR_NAME.exec(source.slice(i));
    if (!attrMatch) {
      return null;
    }
    const attrName = attrMatch[0];
    i = skipTagWhitespaceAndComments(source, i + attrName.length);
    if (source[i] !== "=") {
      attrs.push({ name: attrName, value: { kind: "boolean" } });
      continue;
    }
    i = skipTagWhitespaceAndComments(source, i + 1);
    const valueStart = source[i];
    if (valueStart === '"' || valueStart === "'") {
      const close = source.indexOf(valueStart, i + 1);
      if (close === -1) {
        return null;
      }
      attrs.push({
        name: attrName,
        value: { kind: "string", value: source.slice(i + 1, close) },
      });
      i = close + 1;
    } else if (valueStart === "{") {
      const expr = readBracedExpression(source, i + 1);
      if (!expr) {
        return null;
      }
      attrs.push({ name: attrName, value: { kind: "expression", raw: expr.raw } });
      exprRanges.push([i + 1, expr.end - 1]);
      i = expr.end;
    } else {
      return null;
    }
  }
  return null;
}

function findLastAttrValue(attrs: readonly JsxAttribute[], name: string): JsxAttributeValue | null {
  let found: JsxAttributeValue | null = null;
  for (const attr of attrs) {
    if (attr.name === name) {
      found = attr.value;
    }
  }
  return found;
}

function hasPostMethod(attrs: readonly JsxAttribute[]): boolean {
  const value = findLastAttrValue(attrs, "method");
  if (!value || value.kind === "boolean") {
    return false;
  }
  return value.kind === "string"
    ? value.value.toLowerCase() === "post"
    : EXPRESSION_POST_METHOD.test(value.raw.trim());
}

function expressionContainsPasswordLiteral(raw: string): boolean {
  let jsTail = "";
  for (let i = 0; i < raw.length; i++) {
    const regexEnd = trySkipRegexLiteral(raw, i, jsTail);
    if (regexEnd !== null) {
      jsTail = '"';
      i = regexEnd - 1;
      continue;
    }
    const char = raw[i] as string;
    if (char === '"' || char === "'") {
      const end = skipQuotedString(raw, i);
      if (raw[end - 1] === char && raw.slice(i + 1, end - 1).toLowerCase() === "password") {
        return true;
      }
      jsTail = '"';
      i = end - 1;
      continue;
    }
    if (char === "`") {
      let interpolated = false;
      let matched = false;
      const end = skipTemplateLiteral(raw, i, (nestedRaw) => {
        interpolated = true;
        if (expressionContainsPasswordLiteral(nestedRaw)) {
          matched = true;
        }
      });
      if (
        matched ||
        (!interpolated &&
          raw[end - 1] === "`" &&
          raw.slice(i + 1, end - 1).toLowerCase() === "password")
      ) {
        return true;
      }
      jsTail = '"';
      i = end - 1;
      continue;
    }
    jsTail = appendJsTail(jsTail, char);
  }
  return false;
}

function isPasswordInputType(attrs: readonly JsxAttribute[]): boolean {
  const value = findLastAttrValue(attrs, "type");
  if (!value || value.kind === "boolean") {
    return false;
  }
  return value.kind === "string"
    ? value.value.toLowerCase() === "password"
    : expressionContainsPasswordLiteral(value.raw);
}

type FormScanContext =
  | {
      readonly kind: "form";
      readonly tagName: "form";
      readonly line: number;
      readonly hasPostMethod: boolean;
      hasPasswordInput: boolean;
    }
  | { readonly kind: "jsx"; readonly tagName: string }
  | { readonly kind: "expr"; braceDepth: number; jsTail: string };

function findInnermostForm(
  stack: readonly FormScanContext[],
): Extract<FormScanContext, { kind: "form" }> | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (entry?.kind === "form") {
      return entry;
    }
  }
  return undefined;
}

function recordFormViolationIfNeeded(
  entry: FormScanContext | undefined,
  violationLines: number[] | null,
): void {
  if (violationLines && entry?.kind === "form" && entry.hasPasswordInput && !entry.hasPostMethod) {
    violationLines.push(entry.line);
  }
}

function flushStackToDepth(
  stack: FormScanContext[],
  targetDepth: number,
  violationLines: number[] | null,
): void {
  while (stack.length > targetDepth) {
    recordFormViolationIfNeeded(stack.pop(), violationLines);
  }
}

function handleClosingJsxTag(
  source: string,
  index: number,
  stack: FormScanContext[],
  violationLines: number[] | null,
): number | null {
  const match = CLOSING_JSX_TAG.exec(source.slice(index));
  if (!match) {
    return null;
  }
  const closingName = match[1] ?? "";
  let matchIndex = -1;
  for (let j = stack.length - 1; j >= 0; j--) {
    const entry = stack[j];
    if (!entry || entry.kind === "expr") {
      break;
    }
    if (entry.tagName === closingName) {
      matchIndex = j;
      break;
    }
  }
  if (matchIndex !== -1) {
    flushStackToDepth(stack, matchIndex, violationLines);
  }
  return index + match[0].length;
}

interface ModalSeamScanner {
  readonly onOpeningTag: (tag: JsxOpeningTag, tagStart: number) => void;
  readonly onCodeSegment: (start: number, end: number) => void;
}

type TsxScanMode =
  | { readonly kind: "violations"; readonly violationLines: number[] }
  | { readonly kind: "modal-seam"; readonly scanner: ModalSeamScanner }
  | { readonly kind: "braced-expr" };

function handleOpeningTag(
  tag: JsxOpeningTag,
  source: string,
  tagStart: number,
  stack: FormScanContext[],
  mode: TsxScanMode,
): void {
  if (mode.kind === "modal-seam") {
    mode.scanner.onOpeningTag(tag, tagStart);
    scanExprRanges(tag.exprRanges, source, stack, mode);
    if (!tag.selfClosing && hasClosingTagAhead(source, tag.end, tag.name)) {
      stack.push({ kind: "jsx", tagName: tag.name });
    }
    return;
  }

  const violationLines = mode.kind === "violations" ? mode.violationLines : null;
  if (tag.name === "form") {
    const formEntry: FormScanContext = {
      kind: "form",
      tagName: "form",
      line: lineNumberAt(source, tagStart),
      hasPostMethod: hasPostMethod(tag.attrs),
      hasPasswordInput: false,
    };
    stack.push(formEntry);
    if (violationLines !== null) {
      scanExprRanges(tag.exprRanges, source, stack, mode);
    }
    if (tag.selfClosing) {
      recordFormViolationIfNeeded(stack.pop(), violationLines);
    }
    return;
  }

  if (tag.name === "input" && violationLines !== null && isPasswordInputType(tag.attrs)) {
    const form = findInnermostForm(stack);
    if (form) {
      form.hasPasswordInput = true;
    }
  }

  if (violationLines !== null) {
    scanExprRanges(tag.exprRanges, source, stack, mode);
  }

  if (!tag.selfClosing && hasClosingTagAhead(source, tag.end, tag.name)) {
    stack.push({ kind: "jsx", tagName: tag.name });
  }
}

function scanExprRanges(
  exprRanges: readonly Range[],
  source: string,
  stack: FormScanContext[],
  mode: TsxScanMode,
): void {
  const violationLines = mode.kind === "violations" ? mode.violationLines : null;
  for (const [exprStart, exprEnd] of exprRanges) {
    const savedDepth = stack.length;
    stack.push({ kind: "expr", braceDepth: 1, jsTail: "" });
    scanTsxRange(source, exprStart, exprEnd, stack, mode);
    flushStackToDepth(stack, savedDepth, violationLines);
  }
}

function scanTsxRange(
  source: string,
  start: number,
  limit: number,
  stack: FormScanContext[],
  mode: TsxScanMode,
): { readonly end: number; readonly raw: string; readonly closed: boolean } {
  const collectRaw = mode.kind === "braced-expr";
  const violationLines = mode.kind === "violations" ? mode.violationLines : null;
  const modalSeam = mode.kind === "modal-seam" ? mode.scanner : null;
  let raw = "";
  let topLevelTail = "";
  let segStart: number | null = modalSeam ? start : null;
  let i = start;

  const appendRaw = (chunk: string) => {
    if (collectRaw) {
      raw += chunk;
    }
  };

  const flushSegment = (end: number) => {
    if (modalSeam && segStart !== null && end > segStart) {
      modalSeam.onCodeSegment(segStart, end);
    }
    segStart = null;
  };

  const ensureSegment = (pos: number) => {
    if (modalSeam && segStart === null) {
      segStart = pos;
    }
  };

  while (i < limit) {
    const top = stack[stack.length - 1];
    if (!top || top.kind === "expr") {
      const currentTail = top ? top.jsTail : topLevelTail;
      const setTail = (nextTail: string) => {
        if (top) {
          top.jsTail = nextTail;
        } else {
          topLevelTail = nextTail;
        }
      };

      if (source[i] === "`") {
        flushSegment(i);
        const exprRanges: Range[] = [];
        const end = skipTemplateLiteral(source, i, undefined, exprRanges);
        if (modalSeam) {
          let cursor = i;
          for (const [exprStart, exprEnd] of exprRanges) {
            if (exprStart - 2 > cursor) {
              modalSeam.onCodeSegment(cursor, exprStart - 2);
            }
            cursor = exprEnd + 1;
          }
          if (end > cursor) {
            modalSeam.onCodeSegment(cursor, end);
          }
        }
        if ((violationLines !== null || modalSeam !== null) && exprRanges.length > 0) {
          scanExprRanges(exprRanges, source, stack, mode);
        }
        appendRaw(source.slice(i, end));
        setTail('"');
        i = end;
        continue;
      }

      const skipped = skipJsLiteralOrComment(source, i);
      if (skipped) {
        if (skipped.isComment) {
          flushSegment(i);
        } else {
          ensureSegment(i);
        }
        appendRaw(skipped.isComment ? " " : source.slice(i, skipped.next));
        setTail(skipped.isComment ? appendJsTail(currentTail, " ") : '"');
        i = skipped.next;
        continue;
      }

      const regexEnd = trySkipRegexLiteral(source, i, currentTail);
      if (regexEnd !== null) {
        ensureSegment(i);
        appendRaw(source.slice(i, regexEnd));
        setTail('"');
        i = regexEnd;
        continue;
      }

      const char = source[i] as string;
      if (top && char === "{") {
        ensureSegment(i);
        top.braceDepth++;
        appendRaw(char);
        setTail(appendJsTail(currentTail, char));
        i++;
        continue;
      }
      if (top && char === "}") {
        top.braceDepth--;
        if (top.braceDepth === 0) {
          flushSegment(i);
          stack.pop();
          if (collectRaw && stack.length === 0) {
            return { end: i + 1, raw, closed: true };
          }
        } else {
          ensureSegment(i);
          setTail(appendJsTail(currentTail, char));
        }
        appendRaw(char);
        i++;
        continue;
      }
      if (char === "<" && canStartJsx(currentTail)) {
        const tag = readJsxOpeningOrFragment(source, i);
        if (tag && !isTypeScriptGenericTag(tag, source, currentTail)) {
          flushSegment(i);
          appendRaw(source.slice(i, tag.end));
          handleOpeningTag(tag, source, i, stack, mode);
          setTail(")");
          i = tag.end;
          continue;
        }
      }

      ensureSegment(i);
      appendRaw(char);
      setTail(appendJsTail(currentTail, char));
      i++;
      continue;
    }

    flushSegment(i);
    const char = source[i] as string;
    if (char === "{") {
      stack.push({ kind: "expr", braceDepth: 1, jsTail: "" });
      appendRaw(char);
      i++;
      continue;
    }
    if (char === "<") {
      const closingEnd = handleClosingJsxTag(source, i, stack, violationLines);
      if (closingEnd !== null) {
        appendRaw(source.slice(i, closingEnd));
        const nextTop = stack[stack.length - 1];
        if (nextTop?.kind === "expr") {
          nextTop.jsTail = ")";
        }
        i = closingEnd;
        continue;
      }
      const tag = readJsxOpeningOrFragment(source, i);
      if (tag) {
        appendRaw(source.slice(i, tag.end));
        handleOpeningTag(tag, source, i, stack, mode);
        i = tag.end;
        continue;
      }
    }
    appendRaw(char);
    i++;
  }

  flushSegment(limit);
  return { end: i, raw, closed: false };
}

function scanPasswordFormViolationLines(source: string): number[] {
  const violationLines: number[] = [];
  const stack: FormScanContext[] = [];
  scanTsxRange(source, 0, source.length, stack, { kind: "violations", violationLines });
  flushStackToDepth(stack, 0, violationLines);
  return violationLines;
}

/**
 * Every HTML `<form>` containing a password `<input>` in `@openstudy/ui` or `openstudy` must
 * declare `method="post"`. HTML forms default to `method="get"`, so submitting an SSR form with
 * named password inputs before hydration leaks plaintext passwords into the GET query string.
 */
async function checkPasswordFormMethods(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const tsxGlob = new Bun.Glob("src/**/*.tsx");

  for await (const match of tsxGlob.scan({ cwd: pkgDir })) {
    if (
      match.endsWith(".story.tsx") ||
      match.endsWith(".test.tsx") ||
      match.endsWith(".spec.tsx")
    ) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const line of scanPasswordFormViolationLines(source)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Line ${line}: <form> contains a password <input> without method="post"; omitting method="post" leaks plaintext passwords into GET query strings on pre-hydration submit`,
      });
    }
  }
}

async function checkLandingApp(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  relPkgPath: string,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relPkgPath;

  for (const dep of collectDepNames(pkg, false)) {
    if (isDisallowedLandingWorkspaceRef(dep, false)) {
      violations.push({
        packageName,
        file: relPkgPath,
        reason: `@openstudy/landing may only depend on "@openstudy/ui" among workspace packages, found "${dep}"`,
      });
    }
  }

  for (const dep of Object.keys(pkg.devDependencies ?? {})) {
    if (isDisallowedLandingWorkspaceRef(dep, true)) {
      violations.push({
        packageName,
        file: relPkgPath,
        reason: `@openstudy/landing devDependencies may only reference "@openstudy/config" or "@openstudy/ui", found "${dep}"`,
      });
    }
  }

  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");
  for await (const match of sourceGlob.scan({ cwd: pkgDir })) {
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const specifier of scanSourceImports(fullPath, source)) {
      if (isDisallowedLandingWorkspaceRef(specifier, false)) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `@openstudy/landing must not import "${specifier}" (only "@openstudy/ui" is allowed)`,
        });
      }
    }
  }
}

async function checkCrossWorkspaceRelativeImports(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const glob = new Bun.Glob("{src,tests,scripts}/**/*.{ts,tsx}");

  for await (const match of glob.scan({ cwd: pkgDir })) {
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const specifier of scanSourceImports(fullPath, source)) {
      if (!specifier.startsWith(".")) {
        continue;
      }
      const resolvedRel = relative(pkgDir, resolve(dirname(fullPath), specifier)).replaceAll(
        "\\",
        "/",
      );
      if (resolvedRel === ".." || resolvedRel.startsWith("../")) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Must not import across workspace boundaries via relative path "${specifier}" (export a workspace subpath in package.json instead)`,
        });
      }
    }
  }
}

/**
 * The bare `text-destructive` Tailwind class, with or without a variant or opacity modifier
 * (`text-destructive-*` tokens pass). It fails WCAG AA contrast in dark mode (#137, #138).
 */
const BARE_TEXT_DESTRUCTIVE = /(?<![\w-])text-destructive(?![\w-])/g;

async function checkTextDestructiveContrast(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const glob = new Bun.Glob("**/*.{ts,tsx}");

  for await (const match of glob.scan({ cwd: pkgDir })) {
    if (match.split(/[\\/]/).includes("node_modules")) continue;
    const fullPath = join(pkgDir, match);
    const lines = (await Bun.file(fullPath).text()).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const _ of line.matchAll(BARE_TEXT_DESTRUCTIVE)) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Line ${index + 1}: Uses the bare Tailwind class text-destructive, which fails WCAG AA contrast in dark mode (use text-destructive-text instead; #137, #138)`,
        });
      }
    }
  }
}

/**
 * Device behaviour of each Pending Change version is one `PendingKind` entry in
 * `apps/web/src/offline/pending-kinds.ts` (with its module under `pending-kinds/`). Elsewhere in
 * `src/offline`, code calls the ledger operations instead of dispatching over every version;
 * dependency inference reads each kind's declared footprint (`pending-dependencies.ts`).
 * Narrowing to one version (`edit.version === OFFLINE_RATING_VERSION`) stays allowed.
 */
const PENDING_KIND_DISPATCH =
  /\bswitch\s*\([^)]*\.version\s*\)|\bcase\s+OFFLINE_[A-Z_]+_VERSION\b/g;

function isPendingKindModule(match: string): boolean {
  return (
    match === "src/offline/pending-kinds.ts" ||
    match.startsWith("src/offline/pending-kinds/") ||
    match === "src/offline/pending-fixtures.ts" ||
    /\.test\.tsx?$/.test(match)
  );
}

async function checkPendingKindDispatch(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const glob = new Bun.Glob("src/offline/**/*.{ts,tsx}");
  for await (const match of glob.scan({ cwd: pkgDir })) {
    const path = match.replaceAll("\\", "/");
    if (isPendingKindModule(path)) continue;
    const fullPath = join(pkgDir, match);
    const lines = (await Bun.file(fullPath).text()).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      for (const [found] of line.matchAll(PENDING_KIND_DISPATCH)) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Line ${index + 1}: Dispatches over Pending Change versions ("${found}"); add the behaviour to the version's PendingKind entry in src/offline/pending-kinds.ts and call a ledger operation (pending-overlay, pending-upload, pending-resolution, sync-ledger) instead (CODING_STANDARDS.md)`,
        });
      }
    }
  }
}

/**
 * The replica reaches IndexedDB only through its storage adapter, `src/offline/replica-store.ts`
 * (`ReplicaDatabase`). Everything else in `src/offline` takes a `ReplicaStore` or `ReplicaAccess`,
 * so tests can run it on the in-memory adapter (`memory-replica.ts`).
 */
const INDEXED_DB_REFERENCE = /\bindexedDB\b|\bIDB[A-Z]\w*/g;
const REPLICA_STORAGE_ADAPTER = "src/offline/replica-store.ts";

async function checkReplicaStorageSeam(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const glob = new Bun.Glob("src/offline/**/*.{ts,tsx}");
  for await (const match of glob.scan({ cwd: pkgDir })) {
    const path = match.replaceAll("\\", "/");
    if (path === REPLICA_STORAGE_ADAPTER || /\.test\.tsx?$/.test(path)) continue;
    const fullPath = join(pkgDir, match);
    const lines = (await Bun.file(fullPath).text()).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      for (const [found] of line.matchAll(INDEXED_DB_REFERENCE)) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Line ${index + 1}: Reaches IndexedDB ("${found}") outside the replica storage adapter; go through ReplicaDatabase / ReplicaStore in ${REPLICA_STORAGE_ADAPTER} (CODING_STANDARDS.md)`,
        });
      }
    }
  }
}

/**
 * The `src/server` modules a route can reach: the bridges routes may import, and every module
 * those reach through their own imports, type-only ones included. `runtime.ts` and
 * `session-user-handle.ts` stay outside, so `InstanceRuntime.actAs`, the one binder that skips
 * session resolution, cannot be named from route code (Collection isolation). User-scoped work
 * reaches routes only through the handles `InstanceRuntimeHandle.admit` binds to the session User.
 */
const ROUTE_REACHABLE_SERVER_MODULES = new Set([
  "src/server/app-api/index",
  "src/server/runtime-registry",
  "src/server/route-helpers",
  "src/server/health",
  "src/server/auth-fns",
  "src/server/collection-fns",
  "src/server/stats-fns",
  "src/server/server-fn-session",
  "src/server/not-ready",
  "src/server/public-api/problem",
  "src/server/public-api/openapi-types",
]);

/** Every module under these directories is route-reachable too. */
const ROUTE_REACHABLE_SERVER_DIRECTORIES = ["src/server/runtime-types/", "src/server/app-api/"];

/** The check's allowlist as the leak message names it, built from the two lists above. */
const ROUTE_REACHABLE_SERVER_MODULE_NAMES = [
  ...[...ROUTE_REACHABLE_SERVER_MODULES].map((module) => module.replace("src/server/", "")),
  ...ROUTE_REACHABLE_SERVER_DIRECTORIES.map(
    (directory) => `${directory.replace("src/server/", "")}*`,
  ),
].join(", ");

function isRouteReachableServerModule(module: string): boolean {
  return (
    ROUTE_REACHABLE_SERVER_MODULES.has(module) ||
    ROUTE_REACHABLE_SERVER_DIRECTORIES.some((directory) => module.startsWith(directory))
  );
}

/** Every module specifier a source names, including type-only imports and re-exports. */
function scanImportSpecifiers(source: string): string[] {
  const code = stripComments(source);
  const specifiers: string[] = [];
  for (const [, specifier] of code.matchAll(
    /(?:^|[;\s])(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/g,
  )) {
    if (specifier) specifiers.push(specifier);
  }
  for (const [, specifier] of code.matchAll(/\bimport\s*(?:\(\s*)?["']([^"']+)["']/g)) {
    if (specifier) specifiers.push(specifier);
  }
  return specifiers;
}

/** Imports from route-reachable server modules that leave the route-reachable set. */
async function findRouteReachableServerLeaks(
  pkgDir: string,
): Promise<{ readonly file: string; readonly specifier: string }[]> {
  const leaks: { file: string; specifier: string }[] = [];
  const pending = [...ROUTE_REACHABLE_SERVER_MODULES];
  const seen = new Set(pending);
  while (pending.length > 0) {
    const module = pending.pop() as string;
    const file = Bun.file(join(pkgDir, `${module}.ts`));
    if (!(await file.exists())) continue;
    for (const specifier of scanImportSpecifiers(await file.text())) {
      if (!specifier.startsWith(".")) continue;
      const target = relative(pkgDir, resolve(dirname(join(pkgDir, module)), specifier))
        .replaceAll("\\", "/")
        .replace(/\.tsx?$/, "");
      if (!target.startsWith("src/server/")) continue;
      if (!isRouteReachableServerModule(target)) {
        leaks.push({ file: `${module}.ts`, specifier });
      } else if (!seen.has(target)) {
        seen.add(target);
        pending.push(target);
      }
    }
  }
  return leaks;
}

async function checkWebApp(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  await checkPendingKindDispatch(repoRoot, pkgDir, pkg, violations);
  await checkReplicaStorageSeam(repoRoot, pkgDir, pkg, violations);
  for (const { file, specifier } of await findRouteReachableServerLeaks(pkgDir)) {
    violations.push({
      packageName,
      file: relative(repoRoot, join(pkgDir, file)),
      reason: `Route-reachable server module must not import "${specifier}", even for types: routes reach only ${ROUTE_REACHABLE_SERVER_MODULE_NAMES}, so they cannot name InstanceRuntime.actAs or bind a User without a session (Collection isolation; docs/web-runtime/collection-isolation.md)`,
    });
  }

  const statusServerFnsByTarget = new Map<string, Set<string>>();
  const serverFnsGlob = new Bun.Glob("src/server/*-fns.ts");
  for await (const match of serverFnsGlob.scan({ cwd: pkgDir })) {
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const refusal of findSilentRefusalServerFns(source)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: silentRefusalReason(refusal),
      });
    }
    if (findDirectStatusCalls(source)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Server functions must not call setResponseStatus: set a 403/404 through refuse(status, body) or withSessionCollection from src/server/server-fn-session (docs/web-runtime/startup.md)`,
      });
    }
    const statusFns = findStatusSettingServerFns(source);
    if (statusFns.size > 0) {
      const withoutExt = match.replace(/\.ts$/, "");
      statusServerFnsByTarget.set(match, statusFns);
      statusServerFnsByTarget.set(withoutExt, statusFns);
    }
  }

  const routeGlob = new Bun.Glob("src/routes/**/*.{ts,tsx}");

  for await (const match of routeGlob.scan({ cwd: pkgDir })) {
    if (match.endsWith(".test.ts") || match.endsWith(".test.tsx")) {
      continue;
    }
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    const importedStatusFns: string[] = [];
    let importsHttpErrorStatusHelper = false;

    for (const specifier of scanSourceImports(fullPath, source)) {
      if (
        FORBIDDEN_WEB_ROUTE_IMPORTS.has(specifier) ||
        specifier.startsWith("@openstudy/db/") ||
        specifier.startsWith("better-auth/")
      ) {
        violations.push({
          packageName,
          file: relative(repoRoot, fullPath),
          reason: `Web route must not import "${specifier}" directly (access bootstrapped server handles via src/server/runtime-registry instead)`,
        });
        continue;
      }

      if (specifier.startsWith(".")) {
        const resolvedRel = relative(pkgDir, resolve(dirname(fullPath), specifier)).replaceAll(
          "\\",
          "/",
        );
        if (resolvedRel === "src/lib/http-error" || resolvedRel === "src/lib/http-error.ts") {
          if (extractNamedImports(source, specifier).includes("getHttpErrorStatus")) {
            importsHttpErrorStatusHelper = true;
          }
        }
        const routeFile = match.replaceAll("\\", "/");
        const apiRouteTargets = routeFile.startsWith("src/routes/api/")
          ? (FORWARDER_ROUTE_SERVER_TARGETS.get(routeFile) ?? APP_API_ROUTE_SERVER_TARGETS)
          : null;
        if (
          apiRouteTargets &&
          resolvedRel.startsWith("src/server/") &&
          !apiRouteTargets.has(resolvedRel)
        ) {
          violations.push({
            packageName,
            file: relative(repoRoot, fullPath),
            reason: FORWARDER_ROUTE_SERVER_TARGETS.has(routeFile)
              ? `Forwarder route must not import "${specifier}" (it forwards to src/server/runtime-registry only)`
              : `App API route must not import "${specifier}" (it binds appApiHandlers from src/server/app-api only; declare the operation in src/server/app-api, see docs/web-runtime/app-api.md)`,
          });
        } else if (
          resolvedRel.startsWith("src/server/") &&
          !ALLOWED_WEB_ROUTE_SERVER_TARGETS.has(resolvedRel)
        ) {
          violations.push({
            packageName,
            file: relative(repoRoot, fullPath),
            reason: `Web route must not import "${specifier}" directly (only allowlisted server bridge modules like ${ALLOWED_WEB_ROUTE_SERVER_BRIDGE_NAMES} may be imported from routes so Nitro stays isolated from DB/auth internals)`,
          });
        }

        const statusFns = statusServerFnsByTarget.get(resolvedRel);
        if (statusFns) {
          for (const imported of extractNamedImports(source, specifier)) {
            if (statusFns.has(imported)) {
              importedStatusFns.push(imported);
            }
          }
        }
      }
    }

    if (importedStatusFns.length > 0 && !importsHttpErrorStatusHelper) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Web route imports status-setting server function(s) (${importedStatusFns.join(", ")}) without narrowing HTTP >= 400 rejections via getHttpErrorStatus from src/lib/http-error (docs/web-runtime/startup.md)`,
      });
    }
  }
}

export async function checkWebBuildOutput(webDir: string): Promise<BoundaryViolation[]> {
  const violations: BoundaryViolation[] = [];
  const packageName = "openstudy";
  const outputDir = join(webDir, ".output");
  const serverEntry = join(outputDir, "server", "index.mjs");

  if (!(await Bun.file(serverEntry).exists())) {
    return [
      {
        packageName,
        file: relative(webDir, serverEntry),
        reason: "Missing built Nitro server entrypoint (.output/server/index.mjs)",
      },
    ];
  }

  const publicDir = join(outputDir, "public");
  const publicGlob = new Bun.Glob("**/*.{js,mjs,cjs,css,html}");
  let foundPublicFiles = false;
  try {
    for await (const match of publicGlob.scan({ cwd: publicDir })) {
      foundPublicFiles = true;
      const fullPath = join(publicDir, match);
      const content = await Bun.file(fullPath).text();
      for (const marker of FORBIDDEN_CLIENT_BUNDLE_MARKERS) {
        if (content.includes(marker)) {
          violations.push({
            packageName,
            file: relative(webDir, fullPath),
            reason: `Client bundle contains forbidden server/secret marker "${marker}"`,
          });
        }
      }
    }
  } catch {
    // Handled below via foundPublicFiles check.
  }

  if (!foundPublicFiles) {
    violations.push({
      packageName,
      file: ".output/public",
      reason: "Expected built client assets under .output/public",
    });
  }

  const serverDir = join(outputDir, "server");
  const serverGlob = new Bun.Glob("**/*.{js,mjs,cjs}");
  for await (const match of serverGlob.scan({ cwd: serverDir })) {
    const fullPath = join(serverDir, match);
    const content = await Bun.file(fullPath).text();
    for (const marker of FORBIDDEN_SERVER_BUNDLE_MARKERS) {
      if (content.includes(marker)) {
        violations.push({
          packageName,
          file: relative(webDir, fullPath),
          reason: `Nitro server bundle contains forbidden DB migration bootstrap marker "${marker}" (isolate via runtime-registry)`,
        });
      }
    }
  }

  return violations;
}

export async function checkWorkspaceBoundaries(repoRoot: string): Promise<BoundaryViolation[]> {
  const violations: BoundaryViolation[] = [];
  const rootPkgPath = join(repoRoot, "package.json");
  const rootPkg = await readJson<PackageJson>(rootPkgPath);
  if (!rootPkg) {
    return [
      {
        packageName: "(root)",
        file: "package.json",
        reason: "Missing root package.json",
      },
    ];
  }

  checkPackageMetadata(rootPkg, "package.json", violations);

  const workspaceGlobs = rootPkg.workspaces ?? [];
  for (const pattern of workspaceGlobs) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for await (const match of glob.scan({ cwd: repoRoot })) {
      const fullPkgPath = join(repoRoot, match);
      const pkg = await readJson<PackageJson>(fullPkgPath);
      if (!pkg) {
        continue;
      }

      checkPackageMetadata(pkg, match, violations);
      const pkgDir = join(fullPkgPath, "..");
      await checkBunTestRoot(pkgDir, match, pkg, violations);
      await checkShadcnConfig(repoRoot, pkgDir, pkg, violations);
      await checkCrossWorkspaceRelativeImports(repoRoot, pkgDir, pkg, violations);
      if (match.startsWith("apps/") || match.startsWith("packages/")) {
        await checkTextDestructiveContrast(repoRoot, pkgDir, pkg, violations);
      }

      if (pkg.name && PURE_ISOMORPHIC_PACKAGES.has(pkg.name)) {
        await checkPurePackage(repoRoot, pkgDir, pkg, match, violations);
      }

      if (pkg.name && GLOSSARY_CHECKED_PACKAGES.has(pkg.name)) {
        await checkGlossaryAvoidTerms(repoRoot, pkgDir, pkg, violations);
      }

      if (pkg.name === "@openstudy/ui" || match.replaceAll("\\", "/").startsWith("apps/")) {
        await checkModalSeam(repoRoot, pkgDir, pkg, violations);
      }

      if (pkg.name === "@openstudy/ui") {
        await checkUiComponentLineLimits(repoRoot, pkgDir, pkg, violations);
        await checkPasswordFormMethods(repoRoot, pkgDir, pkg, violations);
      }

      if (pkg.name === "@openstudy/landing") {
        await checkLandingApp(repoRoot, pkgDir, pkg, match, violations);
      }

      if (pkg.name === "openstudy") {
        await checkWebApp(repoRoot, pkgDir, pkg, violations);
        await checkPasswordFormMethods(repoRoot, pkgDir, pkg, violations);
      }
    }
  }

  return violations;
}
