// The latest published release, which the adjacent-release upgrade test (`upgrade.smoke.ts`)
// starts from. This is the only place it is defined. After publishing a stable release, the
// Release workflow runs `scripts/pin-previous-release.ts`, which rewrites `tag` and `digest`
// (the digest of the multi-arch image index).

export interface PublishedRelease {
  readonly repository: string;
  /** The stable image tag, `x.y.z`; the git tag is `v<tag>`. */
  readonly tag: string;
  /** Digest of the OCI image index (linux/amd64 + linux/arm64). */
  readonly digest: `sha256:${string}`;
}

export const PREVIOUS_RELEASE: PublishedRelease = {
  repository: "ghcr.io/soodoh/openstudy",
  tag: "0.3.24",
  digest: "sha256:3980273be97e38685bb6048b357e4fb09bba7f904cd6f748be2344d6e101cade",
};

/** `repository:tag@digest`: Docker resolves the digest, so a moved tag cannot change the image. */
export function imageReference({ repository, tag, digest }: PublishedRelease): string {
  return `${repository}:${tag}@${digest}`;
}
