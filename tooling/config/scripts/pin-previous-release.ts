// Run from the repository root. Moves the upgrade test's previous release to the release named by
// RELEASE_VERSION and RELEASE_DIGEST (its image index digest). A prerelease, or a release older
// than the pinned one, leaves the file unchanged.
import { pinPreviousRelease } from "../src/release-pipeline";

const PIN_PATH = "tooling/config/src/container-smoke/previous-release.ts";

const source = await Bun.file(PIN_PATH).text();
const pinned = pinPreviousRelease(
  source,
  process.env.RELEASE_VERSION ?? "",
  process.env.RELEASE_DIGEST ?? "",
);
await Bun.write(PIN_PATH, pinned);
