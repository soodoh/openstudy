import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCollectionDatabase, validateCollectionHeader } from "./collection-reader";
import { decodePackageMetadata, ProtobufDecodeError, readProtoMediaEntries } from "./protobuf";
import { MalformedRecord, object, parseRecord, text } from "./read-records";
import { normalizeStagedWalHeader } from "./staged-sqlite";
import {
  AnkiArchiveError,
  type AnkiArchiveErrorCode,
  type AnkiDatabaseEntryName,
  type AnkiDatabaseSchemaVersion,
  type AnkiMediaManifestEntry,
  type AnkiMediaPayloadMetadata,
  type AnkiPackageVersion,
  type AnkiReadDiagnostic,
  DEFAULT_ANKI_READER_LIMITS,
  type ReadAnkiArchiveOptions,
  type StagedAnkiArchive,
} from "./types";
import { extractZipEntry, parseZipArchive } from "./zip";
import { expandZstd } from "./zstd";

const PACKAGE_DATABASES = {
  1: { name: "collection.anki2", schema: 11 },
  2: { name: "collection.anki21", schema: 11 },
  3: { name: "collection.anki21b", schema: 18 },
} as const satisfies Record<
  AnkiPackageVersion,
  { name: AnkiDatabaseEntryName; schema: AnkiDatabaseSchemaVersion }
>;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function packageVersion(zip: ReturnType<typeof parseZipArchive>): AnkiPackageVersion {
  if (!zip.entries.has("meta")) {
    if (zip.entries.has(PACKAGE_DATABASES[3].name)) {
      throw new AnkiArchiveError("CORRUPT_METADATA", "Anki package V3 requires metadata");
    }
    return zip.entries.has(PACKAGE_DATABASES[2].name) ? 2 : 1;
  }
  let version: number;
  try {
    version = decodePackageMetadata(
      extractZipEntry(zip, "meta", { maxOutputLength: 1024 }),
    ).version;
  } catch (error) {
    if (error instanceof AnkiArchiveError) throw error;
    throw new AnkiArchiveError("CORRUPT_METADATA", "Invalid Anki package metadata");
  }
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new AnkiArchiveError(
      "UNSUPPORTED_PACKAGE_VERSION",
      `Unsupported Anki package version ${version}`,
    );
  }
  return version;
}

const MEDIA_DIAGNOSTIC = { code: "MALFORMED_MEDIA_ENTRY", entityKind: "media" } as const;

function readMediaManifest(
  bytes: Uint8Array,
  modern: boolean,
  maxEntries: number,
  diagnostics: AnkiReadDiagnostic[],
): AnkiMediaManifestEntry[] {
  const checkCount = (count: number) => {
    if (count > maxEntries)
      throw new AnkiArchiveError(
        "ENTRY_COUNT_LIMIT_EXCEEDED",
        "Anki media manifest exceeds the entry count limit",
      );
  };
  const entries: AnkiMediaManifestEntry[] = [];
  if (modern) {
    let index = 0;
    for (const entry of readProtoMediaEntries(bytes)) {
      const zipEntryName = String(index++);
      checkCount(index);
      const parsed = parseRecord(diagnostics, MEDIA_DIAGNOSTIC, zipEntryName, () => {
        if (entry instanceof ProtobufDecodeError) throw entry;
        if (entry.sha1.length !== 20) throw new MalformedRecord("Expected a 20-byte SHA-1 digest");
        return {
          zipEntryName,
          filename: entry.name,
          expectedSize: entry.size,
          expectedSha1Hex: Buffer.from(entry.sha1).toString("hex"),
          compressed: true,
        };
      });
      if (parsed) entries.push(parsed);
    }
  } else {
    const manifest = Object.entries(object(JSON.parse(UTF8.decode(bytes)), "media manifest"));
    checkCount(manifest.length);
    for (const [zipEntryName, value] of manifest) {
      const parsed = parseRecord(diagnostics, MEDIA_DIAGNOSTIC, zipEntryName, () => {
        if (!/^(0|[1-9]\d*)$/.test(zipEntryName))
          throw new MalformedRecord("Expected a numbered ZIP entry");
        return {
          zipEntryName,
          filename: text(value, "filename"),
          expectedSize: null,
          expectedSha1Hex: null,
          compressed: false,
        };
      });
      if (parsed) entries.push(parsed);
    }
  }
  return entries.flatMap((entry) => {
    const { filename, zipEntryName } = entry;
    if (!filename || filename === "." || filename === ".." || /[/\\:\0]/.test(filename)) {
      diagnostics.push({
        code: "UNSAFE_MEDIA_FILENAME",
        entityKind: "media",
        severity: "error",
        entityId: zipEntryName,
        message: "Expected a media filename, not a path",
      });
      return [];
    }
    const nfc = filename.normalize("NFC");
    if (nfc !== filename) {
      diagnostics.push({
        code: "UNNORMALIZED_MEDIA_FILENAME",
        entityKind: "media",
        severity: "warning",
        entityId: zipEntryName,
        message: "Media filename was normalized to NFC",
      });
    }
    return [{ ...entry, filename: nfc }];
  });
}

export function readAnkiArchive(
  bytes: Uint8Array,
  options: ReadAnkiArchiveOptions = {},
): StagedAnkiArchive {
  const limits = { ...DEFAULT_ANKI_READER_LIMITS, ...options.limits };
  for (const [key, limit] of Object.entries(limits)) {
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 0x7fff_ffff)
      throw new RangeError(`Invalid Anki reader limit ${key}`);
  }
  const zip = parseZipArchive(bytes, limits);
  const version = packageVersion(zip);
  const modern = version === 3;
  const { name: databaseEntryName, schema: databaseSchemaVersion } = PACKAGE_DATABASES[version];
  if (!zip.entries.has(databaseEntryName)) {
    throw new AnkiArchiveError(
      "MISSING_COLLECTION_DATABASE",
      `Anki package V${version} requires ${databaseEntryName}`,
    );
  }
  // Charge each nested entry for the larger of its ZIP-expanded and zstd-expanded sizes.
  let remaining = limits.maxTotalExpandedBytes - zip.declaredTotalExpandedBytes;
  function payload(name: string, maxBytes: number, corruptCode: AnkiArchiveErrorCode): Uint8Array {
    const zipSize = zip.entries.get(name)?.uncompressedSize ?? 0;
    const extracted = extractZipEntry(zip, name, { maxOutputLength: modern ? zipSize : maxBytes });
    if (!modern) return extracted;
    const expanded = expandZstd(
      extracted,
      Math.min(maxBytes, zipSize + remaining),
      name,
      corruptCode,
    );
    remaining -= Math.max(0, expanded.length - zipSize);
    return expanded;
  }

  const stagingDir = mkdtempSync(join(options.stagingRootDir ?? tmpdir(), "openstudy-anki-"));
  let cleaned = false;
  function cleanup(): void {
    if (cleaned) return;
    rmSync(stagingDir, { recursive: true, force: true });
    cleaned = true;
  }
  try {
    const database = payload(
      databaseEntryName,
      limits.maxDatabaseExpandedBytes,
      "CORRUPT_COLLECTION_DATABASE",
    );
    validateCollectionHeader(database);
    const databasePath = join(stagingDir, "collection.sqlite");
    writeFileSync(databasePath, normalizeStagedWalHeader(database), { mode: 0o600 });
    const records = readCollectionDatabase(databasePath, databaseSchemaVersion);
    const { diagnostics } = records;
    let mediaManifest: AnkiMediaManifestEntry[] = [];
    const mediaPaths = new Map<string, string>();
    const mediaPayloads = new Map<string, AnkiMediaPayloadMetadata>();
    const digestByFilename = new Map<string, string>();
    if (zip.entries.has("media")) {
      const manifest = payload(
        "media",
        limits.maxMediaManifestExpandedBytes,
        "CORRUPT_MEDIA_MANIFEST",
      );
      try {
        mediaManifest = readMediaManifest(manifest, modern, limits.maxEntryCount, diagnostics);
      } catch (error) {
        if (
          !(
            error instanceof SyntaxError ||
            error instanceof TypeError ||
            error instanceof MalformedRecord ||
            error instanceof ProtobufDecodeError
          )
        )
          throw error;
        throw new AnkiArchiveError("CORRUPT_MEDIA_MANIFEST", "Invalid Anki media manifest");
      }
      for (const entry of mediaManifest) {
        const { zipEntryName, expectedSize, expectedSha1Hex } = entry;
        if (!zip.entries.has(zipEntryName)) {
          diagnostics.push({
            code: "MISSING_MEDIA_PAYLOAD",
            entityKind: "media",
            severity: "error",
            entityId: zipEntryName,
            message: "Manifest entry has no matching numbered ZIP payload",
          });
          continue;
        }
        const content = payload(
          zipEntryName,
          limits.maxSingleMediaExpandedBytes,
          "MEDIA_INTEGRITY_MISMATCH",
        );
        if (
          (expectedSize !== null && content.length !== expectedSize) ||
          (expectedSha1Hex !== null &&
            createHash("sha1").update(content).digest("hex") !== expectedSha1Hex)
        ) {
          throw new AnkiArchiveError(
            "MEDIA_INTEGRITY_MISMATCH",
            `Invalid size or digest for Anki media ${zipEntryName}`,
          );
        }
        const sha256 = createHash("sha256").update(content).digest("hex");
        const previousDigest = digestByFilename.get(entry.filename);
        if (previousDigest !== undefined && previousDigest !== sha256) {
          throw new AnkiArchiveError(
            "MEDIA_FILENAME_COLLISION",
            `Different payloads share the Anki media filename ${entry.filename}`,
            { filename: entry.filename },
          );
        }
        digestByFilename.set(entry.filename, sha256);
        const path = join(stagingDir, `media-${mediaPaths.size}`);
        writeFileSync(path, content, { mode: 0o600 });
        mediaPaths.set(zipEntryName, path);
        mediaPayloads.set(zipEntryName, { byteSize: content.length, sha256 });
      }
    }
    return {
      decoded: {
        packageVersion: version,
        databaseEntryName,
        databaseSchemaVersion,
        ...records,
        mediaManifest,
      },
      databaseSha256: createHash("sha256").update(database).digest("hex"),
      stagingDir,
      mediaPayloads,
      cleanup,
      [Symbol.dispose]: cleanup,
      readMediaPayload(name) {
        const path = mediaPaths.get(name);
        if (cleaned || !path)
          throw new AnkiArchiveError("MISSING_MEDIA_ENTRY", `No staged Anki media payload ${name}`);
        return readFileSync(path);
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
