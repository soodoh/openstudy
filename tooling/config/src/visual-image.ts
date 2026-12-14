import { join } from "node:path";

/**
 * Single source of truth for the digest-pinned Linux/amd64 Playwright container image
 * used for visual regression testing (`bun run test:visual`).
 *
 * When upgrading `@playwright/test`, update `playwrightVersion`, `tag`, and the
 * `linux/amd64` manifest `digest` from:
 *   `docker manifest inspect mcr.microsoft.com/playwright:v<version>-noble`
 */
export interface PinnedVisualPlaywrightImage {
  readonly repository: string;
  /** Official Playwright Noble image tag, `v<playwrightVersion>-noble`. */
  readonly tag: string;
  /** Immutable `linux/amd64` OCI manifest digest. */
  readonly digest: `sha256:${string}`;
  readonly platform: "linux/amd64";
  readonly playwrightVersion: string;
}

export const VISUAL_PLAYWRIGHT_IMAGE: PinnedVisualPlaywrightImage = {
  repository: "mcr.microsoft.com/playwright",
  tag: "v1.65.2-noble",
  digest: "sha256:3f936b2fe433744e8e63bb238a2659b9eb1fdd201d7aa65e4c43f2a84726f97c",
  platform: "linux/amd64",
  playwrightVersion: "1.65.2",
};

/** `repository:tag@digest`: Docker pulls the immutable Linux/amd64 manifest digest. */
export function visualImageReference({
  repository,
  tag,
  digest,
}: PinnedVisualPlaywrightImage): string {
  return `${repository}:${tag}@${digest}`;
}

interface PackageJsonWithPlaywright {
  readonly name?: string;
  readonly workspaces?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

function readPlaywrightVersion(pkg: PackageJsonWithPlaywright): string | undefined {
  return pkg.devDependencies?.["@playwright/test"] ?? pkg.dependencies?.["@playwright/test"];
}

/**
 * Verifies that `VISUAL_PLAYWRIGHT_IMAGE` stays aligned with the pinned `@playwright/test`
 * version in the root `package.json`, every workspace package that depends on it, and
 * `.github/workflows/ci.yml` (`jobs.visual.container.image`) when present.
 */
export async function validateVisualImagePin(
  repoRoot: string,
  image: PinnedVisualPlaywrightImage = VISUAL_PLAYWRIGHT_IMAGE,
): Promise<string[]> {
  const violations: string[] = [];
  const rootPkgPath = join(repoRoot, "package.json");
  const rootPkgFile = Bun.file(rootPkgPath);
  if (!(await rootPkgFile.exists())) {
    return [`Missing root package.json at ${rootPkgPath}`];
  }

  const rootPkg = (await rootPkgFile.json()) as PackageJsonWithPlaywright;
  const rootVersion = readPlaywrightVersion(rootPkg);
  if (!rootVersion || !/^\d+\.\d+\.\d+$/.test(rootVersion)) {
    violations.push(
      `Root package.json must pin an exact @playwright/test version (found "${String(rootVersion)}")`,
    );
    return violations;
  }

  const expectedTag = `v${rootVersion}-noble`;
  if (image.playwrightVersion !== rootVersion || image.tag !== expectedTag) {
    violations.push(
      `Visual Playwright container image tag "${image.tag}" (playwrightVersion "${image.playwrightVersion}") diverges from root @playwright/test "${rootVersion}" (expected tag "${expectedTag}")`,
    );
  }

  if (!/^sha256:[0-9a-f]{64}$/.test(image.digest)) {
    violations.push(`Visual Playwright container image digest must be a 64-hex sha256 digest`);
  }

  for (const pattern of rootPkg.workspaces ?? []) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for await (const match of glob.scan({ cwd: repoRoot })) {
      const pkg = (await Bun.file(join(repoRoot, match)).json()) as PackageJsonWithPlaywright;
      const version = readPlaywrightVersion(pkg);
      if (version !== undefined && version !== rootVersion) {
        violations.push(
          `${match} pins @playwright/test "${version}" instead of root "${rootVersion}"`,
        );
      }
    }
  }

  const ciWorkflowPath = join(repoRoot, ".github", "workflows", "ci.yml");
  const ciWorkflowFile = Bun.file(ciWorkflowPath);
  if (await ciWorkflowFile.exists()) {
    let doc: {
      readonly jobs?: {
        readonly visual?: {
          readonly container?: string | { readonly image?: string };
        };
      };
    };
    try {
      doc = Bun.YAML.parse(await ciWorkflowFile.text()) as typeof doc;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      violations.push(`Invalid YAML in .github/workflows/ci.yml: ${detail}`);
      return violations;
    }
    const visualContainer = doc.jobs?.visual?.container;
    const ciVisualImage =
      typeof visualContainer === "string" ? visualContainer : visualContainer?.image;
    const expectedReference = visualImageReference(image);
    if (ciVisualImage !== expectedReference) {
      violations.push(
        `.github/workflows/ci.yml jobs.visual.container.image "${String(ciVisualImage)}" diverges from "${expectedReference}"`,
      );
    }
  }

  return violations;
}
