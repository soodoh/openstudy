// The previous published release that the adjacent-release upgrade test (`upgrade.smoke.ts`)
// starts from. This is the only place it is defined. After each stable release, move it to that
// release's version tag and the digest of its multi-arch image index (`docker buildx imagetools
// inspect ghcr.io/soodoh/openstudy:<version>`), and update the expected pin in
// `previous-release.test.ts`.

export interface PublishedRelease {
  readonly repository: string;
  /** The stable image tag, `x.y.z`; the git tag is `v<tag>`. */
  readonly tag: string;
  /** Digest of the OCI image index (linux/amd64 + linux/arm64). */
  readonly digest: `sha256:${string}`;
}

export const PREVIOUS_RELEASE: PublishedRelease = {
  repository: "ghcr.io/soodoh/openstudy",
  tag: "0.1.0",
  digest: "sha256:88f105c3f5a34eeb86a53550bf6f9804a1a223daba950ac0f61feeb3d86e930a",
};

/** `repository:tag@digest`: Docker resolves the digest, so a moved tag cannot change the image. */
export function imageReference({ repository, tag, digest }: PublishedRelease): string {
  return `${repository}:${tag}@${digest}`;
}
