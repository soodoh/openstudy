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
  tag: "0.3.38",
  digest: "sha256:724cec55d8fa222649c8ac9a4c2c382100d4bfbcd3cc5fd5c0b0cbc0403d29b2",
};

/** `repository:tag@digest`: Docker resolves the digest, so a moved tag cannot change the image. */
export function imageReference({ repository, tag, digest }: PublishedRelease): string {
  return `${repository}:${tag}@${digest}`;
}
