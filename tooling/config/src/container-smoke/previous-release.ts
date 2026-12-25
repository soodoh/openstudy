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
  tag: "0.3.18",
  digest: "sha256:d5f156d13b726081d494da586e353ed5aff9b42769811902b0e0d48b5df35623",
};

/** `repository:tag@digest`: Docker resolves the digest, so a moved tag cannot change the image. */
export function imageReference({ repository, tag, digest }: PublishedRelease): string {
  return `${repository}:${tag}@${digest}`;
}
