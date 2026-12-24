// Run from the repository root. Prints the current openstudy version's changelog entry, and
// exits non-zero when there is none.
import { extractReleaseNotes } from "../src/release-pipeline";

const { version } = (await Bun.file("apps/web/package.json").json()) as { version: string };
const changelog = await Bun.file("apps/web/CHANGELOG.md").text();

process.stdout.write(extractReleaseNotes(changelog, version));
