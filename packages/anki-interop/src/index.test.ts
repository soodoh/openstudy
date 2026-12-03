import { describe, expect, test } from "bun:test";
import { ANKI_ARCHIVE_EXTENSIONS, isAnkiArchiveFilename } from "./index";

describe("@openstudy/anki-interop", () => {
  test("recognizes .apkg and .colpkg archive filenames case-insensitively", () => {
    expect(ANKI_ARCHIVE_EXTENSIONS).toEqual([".apkg", ".colpkg"]);
    expect(isAnkiArchiveFilename("japanese-core.apkg")).toBe(true);
    expect(isAnkiArchiveFilename("backup.COLPKG")).toBe(true);
    expect(isAnkiArchiveFilename("notes.zip")).toBe(false);
  });
});
