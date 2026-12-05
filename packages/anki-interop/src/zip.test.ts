import { describe, expect, test } from "bun:test";
import { AnkiArchiveError } from "./types";
import { createZipArchive, extractZipEntry, parseZipArchive } from "./zip";

const DEFAULT_ZIP_LIMITS = {
  maxArchiveBytes: 1024 * 1024,
  maxEntryCount: 100,
  maxTotalExpandedBytes: 1024 * 1024,
};

function expectArchiveError(fn: () => unknown, code: AnkiArchiveError["code"]): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AnkiArchiveError);
  expect((caught as AnkiArchiveError).code).toBe(code);
}

describe("hardened ZIP archive reader & writer", () => {
  test("round-trips stored and deflated entries with CRC-32 verification", () => {
    const storedData = new TextEncoder().encode("hello stored anki payload");
    const deflatedData = new TextEncoder().encode("repeating-anki-data-".repeat(200));

    const zipBytes = createZipArchive([
      { name: "meta", data: storedData, compression: "stored" },
      { name: "collection.anki21", data: deflatedData, compression: "deflate" },
    ]);

    const parsed = parseZipArchive(zipBytes, DEFAULT_ZIP_LIMITS);
    expect([...parsed.entries.keys()]).toEqual(["meta", "collection.anki21"]);

    const outMeta = extractZipEntry(parsed, "meta", { maxOutputLength: 1024 });
    const outDb = extractZipEntry(parsed, "collection.anki21", { maxOutputLength: 10_000 });
    expect(outMeta).toEqual(storedData);
    expect(outDb).toEqual(deflatedData);
  });

  test("rejects path traversal and directory/slash entry names", () => {
    for (const badName of [
      "../evil.txt",
      "a/../b",
      "/etc/passwd",
      "\\windows\\system32",
      "C:evil.db",
      "sub/collection.anki2",
      "bad\0name",
      "",
    ]) {
      const zipBytes = createZipArchive([{ name: badName, data: new Uint8Array([1, 2, 3]) }]);
      expectArchiveError(() => parseZipArchive(zipBytes, DEFAULT_ZIP_LIMITS), "PATH_TRAVERSAL");
    }
  });

  test("rejects exact duplicate entries", () => {
    const zipBytes = createZipArchive([
      { name: "collection.anki2", data: new Uint8Array([1]) },
      { name: "collection.anki2", data: new Uint8Array([2]) },
    ]);
    expectArchiveError(() => parseZipArchive(zipBytes, DEFAULT_ZIP_LIMITS), "DUPLICATE_ENTRY");
  });

  test("rejects ambiguous NFC-colliding and case-colliding entries", () => {
    const nfc = "caf\u00e9.png";
    const nfd = "cafe\u0301.png";
    const nfcZip = createZipArchive([
      { name: nfc, data: new Uint8Array([1]) },
      { name: nfd, data: new Uint8Array([2]) },
    ]);
    expectArchiveError(() => parseZipArchive(nfcZip, DEFAULT_ZIP_LIMITS), "AMBIGUOUS_ENTRY");

    const caseZip = createZipArchive([
      { name: "Meta", data: new Uint8Array([1]) },
      { name: "meta", data: new Uint8Array([2]) },
    ]);
    expectArchiveError(() => parseZipArchive(caseZip, DEFAULT_ZIP_LIMITS), "AMBIGUOUS_ENTRY");
  });

  test("enforces entry count limit and archive byte size limit", () => {
    const manyEntries = Array.from({ length: 12 }, (_, idx) => ({
      name: String(idx),
      data: new Uint8Array([idx]),
    }));
    const zipBytes = createZipArchive(manyEntries);

    expectArchiveError(
      () => parseZipArchive(zipBytes, { ...DEFAULT_ZIP_LIMITS, maxEntryCount: 10 }),
      "ENTRY_COUNT_LIMIT_EXCEEDED",
    );
    expectArchiveError(
      () => parseZipArchive(zipBytes, { ...DEFAULT_ZIP_LIMITS, maxArchiveBytes: 10 }),
      "ARCHIVE_SIZE_LIMIT_EXCEEDED",
    );
  });

  test("blocks deflated zip bombs via maxOutputLength even when header lies about uncompressed size", () => {
    // 256 KiB of zeros compresses to ~300 bytes with deflate
    const hugeZeros = new Uint8Array(256 * 1024);
    const zipBytes = createZipArchive([{ name: "bomb", data: hugeZeros, compression: "deflate" }]);

    // First verify declared-size enforcement in parseZipArchive
    expectArchiveError(
      () => parseZipArchive(zipBytes, { ...DEFAULT_ZIP_LIMITS, maxTotalExpandedBytes: 4096 }),
      "EXPANSION_LIMIT_EXCEEDED",
    );

    // Now forge the uncompressed size fields in local + central headers to lie and claim 64 bytes
    const forged = new Uint8Array(zipBytes);
    const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength);
    // Local file header uncompressed size is at offset 22
    view.setUint32(22, 64, true);
    // Locate central directory header (0x02014b50) and forge its uncompressed size at +24
    let cdOffset = -1;
    for (let i = 0; i <= forged.length - 4; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        cdOffset = i;
        break;
      }
    }
    expect(cdOffset).toBeGreaterThan(0);
    view.setUint32(cdOffset + 24, 64, true);

    const parsed = parseZipArchive(forged, {
      ...DEFAULT_ZIP_LIMITS,
      maxTotalExpandedBytes: 1024,
    });
    expectArchiveError(
      () => extractZipEntry(parsed, "bomb", { maxOutputLength: 1024 }),
      "EXPANSION_LIMIT_EXCEEDED",
    );
  });

  test("rejects corrupted payload failing CRC-32 check", () => {
    const zipBytes = createZipArchive([
      { name: "meta", data: new Uint8Array([0x08, 0x03]), compression: "stored" },
    ]);
    // Corrupt the last byte of the stored payload (after 30-byte header + 4-byte "meta")
    const corrupted = new Uint8Array(zipBytes);
    corrupted[34] = (corrupted[34] ?? 0) ^ 0xff;

    const parsed = parseZipArchive(corrupted, DEFAULT_ZIP_LIMITS);
    expectArchiveError(
      () => extractZipEntry(parsed, "meta", { maxOutputLength: 1024 }),
      "INVALID_ZIP",
    );
  });

  test("rejects non-ZIP input", () => {
    expectArchiveError(
      () => parseZipArchive(new TextEncoder().encode("not a zip archive"), DEFAULT_ZIP_LIMITS),
      "INVALID_ZIP",
    );
  });
});
