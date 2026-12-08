import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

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
  "src/components/note-editor.tsx": 1_290,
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
  "src/server/runtime-registry",
  "src/server/runtime-registry.ts",
  "src/server/route-helpers",
  "src/server/route-helpers.ts",
  "src/server/health",
  "src/server/health.ts",
  "src/server/auth-fns",
  "src/server/auth-fns.ts",
  "src/server/collection-fns",
  "src/server/collection-fns.ts",
  "src/server/stats-fns",
  "src/server/stats-fns.ts",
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

function findStatusSettingServerFns(source: string): Set<string> {
  const stripped = stripComments(source);
  const matches = [...stripped.matchAll(/export\s+const\s+(\w+)\s*=\s*createServerFn\b/g)];
  const result = new Set<string>();
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const fnName = match?.[1];
    const start = match?.index;
    if (!fnName || start === undefined) {
      continue;
    }
    const end = matches[i + 1]?.index ?? stripped.length;
    const block = stripped.slice(start, end);
    if (/\bsetResponseStatus\s*\(\s*[45]\d\d\b/.test(block)) {
      result.add(fnName);
    }
  }
  return result;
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

/** Arguments that name the User a route or server function verified from the session. */
const SESSION_USER_ARGUMENTS = new Set(["gate.session.user.id", "session.user.id"]);

/** Arguments that name the Media viewer of the session a route or server function verified. */
const SESSION_VIEWER_ARGUMENTS = new Set(["mediaViewerOf(gate.session)", "mediaViewerOf(session)"]);

/**
 * Runtime handle methods whose first parameter identifies the acting User, mapped to the
 * arguments that name that User as verified from the session: a User ID (`userId`,
 * `adminUserId`) or a Media viewer (`viewer: MediaViewer`).
 */
async function readUserScopedRuntimeMethods(
  pkgDir: string,
): Promise<Map<string, ReadonlySet<string>>> {
  const registry = Bun.file(join(pkgDir, "src/server/runtime-registry.ts"));
  if (!(await registry.exists())) return new Map();
  const source = stripComments(await registry.text());
  const methods = new Map<string, ReadonlySet<string>>();
  for (const [, method, parameter] of source.matchAll(
    /^\s+(\w+)\(\s*(userId: string|adminUserId: string|viewer: MediaViewer)\b/gm,
  )) {
    if (!method || !parameter) continue;
    methods.set(
      method,
      parameter.startsWith("viewer") ? SESSION_VIEWER_ARGUMENTS : SESSION_USER_ARGUMENTS,
    );
  }
  return methods;
}

/**
 * `InstanceRuntimeHandle` methods that take no acting User, each with why. The same-User rule
 * above finds User-scoped methods only by their first parameter, so every other method must be
 * listed here or `checkWebApp` fails: a User-scoped method with a new parameter shape cannot
 * slip past the rule unnoticed.
 */
const NON_USER_SCOPED_RUNTIME_METHODS: Readonly<Record<string, string>> = {
  isAdmittingTraffic: "Instance readiness; no User",
  admit: "resolves the session User from the request headers",
  getAuthMetadata: "Instance authentication settings; no User",
  isTrustedRequestOrigin: "checks request headers; no User",
  handleAuthRequest: "Better Auth resolves its own session from the request",
  handlePublicApiRequest: "the /api/v1 pipeline authenticates its own Bearer PAT",
  getActiveSession: "resolves the session from the request headers",
  getOfflineGrantCookieUpdate:
    "reads the request's own offline grant cookie; the optional User is the resolved session User",
  previewInvitation: "an invitation token, before any User exists",
  redeemInvitation: "an invitation token, before any User exists",
  allowsOfflineNoteEdits: "Instance setting; no User",
  serveSignedMediaRequest: "the signed URL is checked against the requesting session",
};

/**
 * The `InstanceRuntimeHandle` methods that are neither User-scoped nor listed in
 * `NON_USER_SCOPED_RUNTIME_METHODS`, or `null` when the registry no longer declares the
 * interface (so the coverage check fails closed instead of passing vacuously).
 */
function findUnclassifiedRuntimeMethods(
  registrySource: string,
  userScopedMethods: ReadonlyMap<string, ReadonlySet<string>>,
): string[] | null {
  const body = stripComments(registrySource).match(
    /\binterface InstanceRuntimeHandle\b[^{]*\{\n([\s\S]*?)\n\}/,
  )?.[1];
  if (body === undefined) return null;
  const memberIndent = body.match(/^[ \t]+/)?.[0] ?? "";
  const unclassified: string[] = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith(memberIndent) || /^\s/.test(line.slice(memberIndent.length))) continue;
    const member = line.slice(memberIndent.length).match(/^(?:readonly\s+)?(\w+)\??\s*[(:<]/)?.[1];
    if (
      member &&
      !userScopedMethods.has(member) &&
      !Object.hasOwn(NON_USER_SCOPED_RUNTIME_METHODS, member)
    ) {
      unclassified.push(member);
    }
  }
  return unclassified;
}

/** The first call argument starting at `start`, up to its top-level `,` or closing `)`. */
function readFirstArgument(source: string, start: number): string | null {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    const char = source[index];
    if (char === "(" || char === "{" || char === "[") depth++;
    else if (char === ")" || char === "}" || char === "]") {
      if (depth === 0) return char === ")" ? source.slice(start, index).trim() : null;
      depth--;
    } else if (char === "," && depth === 0) return source.slice(start, index).trim();
  }
  return null;
}

/**
 * Collection isolation: a route or server function passes the runtime only the User it
 * verified from the session, never an ID read from the request.
 */
function findForeignUserRuntimeCalls(
  source: string,
  methods: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const calls: string[] = [];
  const code = stripComments(source);
  for (const match of code.matchAll(/\.(\w+)\(/g)) {
    const [whole, method] = match;
    const allowed = method ? methods.get(method) : undefined;
    if (!allowed) continue;
    const argument = readFirstArgument(code, match.index + whole.length);
    // Fail closed: a call this scanner cannot read might name any User.
    if (argument === null) calls.push(`${method}(<unreadable argument>`);
    else if (argument !== "" && !allowed.has(argument.replace(/\s+/g, ""))) {
      calls.push(`${method}(${argument}`);
    }
  }
  return calls;
}

async function checkWebApp(
  repoRoot: string,
  pkgDir: string,
  pkg: PackageJson,
  violations: BoundaryViolation[],
): Promise<void> {
  const packageName = pkg.name ?? relative(repoRoot, pkgDir);
  const userScopedMethods = await readUserScopedRuntimeMethods(pkgDir);
  const registry = Bun.file(join(pkgDir, "src/server/runtime-registry.ts"));
  if (await registry.exists()) {
    const registryFile = relative(repoRoot, join(pkgDir, "src/server/runtime-registry.ts"));
    const unclassified = findUnclassifiedRuntimeMethods(await registry.text(), userScopedMethods);
    if (unclassified === null) {
      violations.push({
        packageName,
        file: registryFile,
        reason:
          "Runtime registry no longer declares `interface InstanceRuntimeHandle`, so the Collection isolation check cannot classify its methods",
      });
    }
    for (const method of unclassified ?? []) {
      violations.push({
        packageName,
        file: registryFile,
        reason: `Runtime handle method ${method} is neither User-scoped (first parameter \`userId: string\`, \`adminUserId: string\`, or \`viewer: MediaViewer\`) nor listed in NON_USER_SCOPED_RUNTIME_METHODS with a reason (Collection isolation)`,
      });
    }
  }

  const statusServerFnsByTarget = new Map<string, Set<string>>();
  const serverFnsGlob = new Bun.Glob("src/server/*-fns.ts");
  for await (const match of serverFnsGlob.scan({ cwd: pkgDir })) {
    const fullPath = join(pkgDir, match);
    const source = await Bun.file(fullPath).text();
    for (const call of findForeignUserRuntimeCalls(source, userScopedMethods)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Server function calls runtime ${call}...) with a User other than the signed-in session User (Collection isolation)`,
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
    for (const call of findForeignUserRuntimeCalls(source, userScopedMethods)) {
      violations.push({
        packageName,
        file: relative(repoRoot, fullPath),
        reason: `Web route calls runtime ${call}...) with a User other than the signed-in session User (Collection isolation)`,
      });
    }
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
        if (
          resolvedRel.startsWith("src/server/") &&
          !ALLOWED_WEB_ROUTE_SERVER_TARGETS.has(resolvedRel)
        ) {
          violations.push({
            packageName,
            file: relative(repoRoot, fullPath),
            reason: `Web route must not import "${specifier}" directly (only allowlisted server bridge modules like src/server/runtime-registry, src/server/route-helpers, src/server/health, src/server/auth-fns, src/server/collection-fns, or src/server/stats-fns may be imported from routes so Nitro stays isolated from DB/auth internals)`,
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
        reason: `Web route imports status-setting server function(s) (${importedStatusFns.join(", ")}) without narrowing HTTP >= 400 rejections via getHttpErrorStatus from src/lib/http-error (docs/web-runtime.md)`,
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

      if (pkg.name === "@openstudy/ui") {
        await checkUiComponentLineLimits(repoRoot, pkgDir, pkg, violations);
      }

      if (pkg.name === "@openstudy/landing") {
        await checkLandingApp(repoRoot, pkgDir, pkg, match, violations);
      }

      if (pkg.name === "openstudy") {
        await checkWebApp(repoRoot, pkgDir, pkg, violations);
      }
    }
  }

  return violations;
}
