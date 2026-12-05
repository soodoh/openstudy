import { deflateRawSync, inflateRawSync } from "node:zlib";
import { AnkiArchiveError } from "./types";

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIR_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const ZIP_METHOD_STORED = 0;
const ZIP_METHOD_DEFLATE = 8;

const ZIP_FLAG_ENCRYPTED = 0x0001;
const ZIP_FLAG_DATA_DESCRIPTOR = 0x0008;
const ZIP_FLAG_UTF8 = 0x0800;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;

const MAX_EOCD_COMMENT_LENGTH = 65_535;
const EOCD_MIN_SIZE = 22;

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const UTF8_ENCODER = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipLimits {
  readonly maxArchiveBytes: number;
  readonly maxEntryCount: number;
  readonly maxTotalExpandedBytes: number;
}

export interface ZipCentralDirectoryEntry {
  readonly name: string;
  readonly compressionMethod: number;
  readonly flags: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly dataStart: number;
}

export interface ParsedZipArchive {
  readonly bytes: Uint8Array;
  readonly entries: ReadonlyMap<string, ZipCentralDirectoryEntry>;
  readonly declaredTotalExpandedBytes: number;
}

export interface ExtractZipEntryOptions {
  readonly maxOutputLength: number;
}

export interface ZipWriteEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly compression?: "stored" | "deflate";
}

function validateZipEntryName(name: string): void {
  if (name.length === 0) {
    throw new AnkiArchiveError("PATH_TRAVERSAL", "ZIP archive contains an empty entry name");
  }
  if (name.includes("\0")) {
    throw new AnkiArchiveError("PATH_TRAVERSAL", "ZIP entry name contains a NUL byte", {
      entryName: name,
    });
  }
  if (name.includes("/") || name.includes("\\")) {
    throw new AnkiArchiveError(
      "PATH_TRAVERSAL",
      `ZIP entry name contains a forbidden path separator: "${name}"`,
      { entryName: name },
    );
  }
  if (name === "." || name === ".." || name.includes("..")) {
    throw new AnkiArchiveError(
      "PATH_TRAVERSAL",
      `ZIP entry name contains path traversal segment: "${name}"`,
      { entryName: name },
    );
  }
  if (name.includes(":")) {
    throw new AnkiArchiveError(
      "PATH_TRAVERSAL",
      `ZIP entry name contains a forbidden colon: "${name}"`,
      { entryName: name },
    );
  }
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.length < EOCD_MIN_SIZE) {
    throw new AnkiArchiveError("INVALID_ZIP", "Archive is smaller than minimum ZIP EOCD size");
  }
  const minOffset = Math.max(0, bytes.length - EOCD_MIN_SIZE - MAX_EOCD_COMMENT_LENGTH);
  for (let offset = bytes.length - EOCD_MIN_SIZE; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + EOCD_MIN_SIZE + commentLen === bytes.length) {
        return offset;
      }
    }
  }
  throw new AnkiArchiveError("INVALID_ZIP", "ZIP End of Central Directory record not found");
}

function decodeZipEntryName(rawBytes: Uint8Array): string {
  try {
    return UTF8_DECODER.decode(rawBytes);
  } catch {
    throw new AnkiArchiveError("INVALID_ZIP", "ZIP entry name is not valid UTF-8");
  }
}

export function parseZipArchive(bytes: Uint8Array, limits: ZipLimits): ParsedZipArchive {
  if (bytes.length > limits.maxArchiveBytes) {
    throw new AnkiArchiveError(
      "ARCHIVE_SIZE_LIMIT_EXCEEDED",
      `Archive byte size (${bytes.length}) exceeds limit (${limits.maxArchiveBytes})`,
      { archiveBytes: bytes.length, maxArchiveBytes: limits.maxArchiveBytes },
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new AnkiArchiveError(
      "UNSUPPORTED_ZIP_FEATURE",
      "Multi-disk ZIP archives are unsupported",
    );
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new AnkiArchiveError("UNSUPPORTED_ZIP_FEATURE", "ZIP64 archives are unsupported");
  }
  if (totalEntries > limits.maxEntryCount) {
    throw new AnkiArchiveError(
      "ENTRY_COUNT_LIMIT_EXCEEDED",
      `Archive entry count (${totalEntries}) exceeds limit (${limits.maxEntryCount})`,
      { entryCount: totalEntries, maxEntryCount: limits.maxEntryCount },
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new AnkiArchiveError("INVALID_ZIP", "ZIP Central Directory extends beyond EOCD record");
  }

  const entries = new Map<string, ZipCentralDirectoryEntry>();
  const normalizedKeys = new Map<string, string>();
  const localRanges: { start: number; end: number }[] = [];
  let cursor = cdOffset;
  let declaredTotalExpandedBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new AnkiArchiveError("INVALID_ZIP", "Truncated ZIP Central Directory entry");
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIGNATURE) {
      throw new AnkiArchiveError("INVALID_ZIP", "Invalid ZIP Central Directory header signature");
    }

    const flags = view.getUint16(cursor + 8, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const entryCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if ((flags & ZIP_FLAG_ENCRYPTED) !== 0) {
      throw new AnkiArchiveError(
        "UNSUPPORTED_ZIP_FEATURE",
        "Encrypted ZIP entries are unsupported",
      );
    }
    if (compressionMethod !== ZIP_METHOD_STORED && compressionMethod !== ZIP_METHOD_DEFLATE) {
      throw new AnkiArchiveError(
        "UNSUPPORTED_ZIP_FEATURE",
        `Unsupported ZIP compression method: ${compressionMethod}`,
        { compressionMethod },
      );
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new AnkiArchiveError(
        "UNSUPPORTED_ZIP_FEATURE",
        "ZIP64 entry sizes or offsets are unsupported",
      );
    }

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLength;
    const nextCursor = nameEnd + extraLength + commentLength;
    if (nextCursor > cdOffset + cdSize) {
      throw new AnkiArchiveError(
        "INVALID_ZIP",
        "ZIP Central Directory entry extends beyond directory bounds",
      );
    }

    const name = decodeZipEntryName(bytes.subarray(nameStart, nameEnd));
    validateZipEntryName(name);

    if (entries.has(name)) {
      throw new AnkiArchiveError("DUPLICATE_ENTRY", `Duplicate ZIP entry: "${name}"`, {
        entryName: name,
      });
    }

    const canonicalKey = name.normalize("NFC").toLowerCase();
    const existingCanonical = normalizedKeys.get(canonicalKey);
    if (existingCanonical !== undefined) {
      throw new AnkiArchiveError(
        "AMBIGUOUS_ENTRY",
        `Ambiguous colliding ZIP entries: "${existingCanonical}" and "${name}"`,
        { entryName: name, existingEntryName: existingCanonical },
      );
    }
    normalizedKeys.set(canonicalKey, name);

    declaredTotalExpandedBytes += uncompressedSize;
    if (declaredTotalExpandedBytes > limits.maxTotalExpandedBytes) {
      throw new AnkiArchiveError(
        "EXPANSION_LIMIT_EXCEEDED",
        `Declared expanded size (${declaredTotalExpandedBytes}) exceeds limit (${limits.maxTotalExpandedBytes})`,
        {
          declaredTotalExpandedBytes,
          maxTotalExpandedBytes: limits.maxTotalExpandedBytes,
        },
      );
    }

    const header = {
      name,
      compressionMethod,
      flags,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
    };
    const { dataStart, end } = validateLocalHeader(
      bytes,
      view,
      header,
      localHeaderOffset,
      cdOffset,
    );
    localRanges.push({ start: localHeaderOffset, end });
    entries.set(name, { ...header, dataStart });
    cursor = nextCursor;
  }

  if (cursor !== cdOffset + cdSize)
    throw new AnkiArchiveError("INVALID_ZIP", "Unexpected ZIP central directory bytes");
  let previousEnd = 0;
  for (const { start, end } of localRanges.sort((a, b) => a.start - b.start)) {
    if (start < previousEnd) throw new AnkiArchiveError("AMBIGUOUS_ENTRY", "ZIP entries overlap");
    previousEnd = end;
  }
  return {
    bytes,
    entries,
    declaredTotalExpandedBytes,
  };
}

function validateLocalHeader(
  bytes: Uint8Array,
  view: DataView,
  entry: Omit<ZipCentralDirectoryEntry, "dataStart">,
  offset: number,
  centralDirectoryStart: number,
): { dataStart: number; end: number } {
  const entryName = entry.name;
  if (offset + 30 > centralDirectoryStart) {
    throw new AnkiArchiveError("INVALID_ZIP", `Truncated local file header for "${entryName}"`);
  }
  if (view.getUint32(offset, true) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw new AnkiArchiveError(
      "INVALID_ZIP",
      `Invalid local file header signature for "${entryName}"`,
    );
  }

  const localFlags = view.getUint16(offset + 6, true);
  const localMethod = view.getUint16(offset + 8, true);
  const localCrc = view.getUint32(offset + 14, true);
  const localCompressedSize = view.getUint32(offset + 18, true);
  const localUncompressedSize = view.getUint32(offset + 22, true);
  const localNameLength = view.getUint16(offset + 26, true);
  const localExtraLength = view.getUint16(offset + 28, true);

  if (localMethod !== entry.compressionMethod || localFlags !== entry.flags) {
    throw new AnkiArchiveError(
      "INVALID_ZIP",
      `Local header flags or compression method mismatch for "${entryName}"`,
    );
  }

  const localNameStart = offset + 30;
  const localNameEnd = localNameStart + localNameLength;
  const dataStart = localNameEnd + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > centralDirectoryStart) {
    throw new AnkiArchiveError("INVALID_ZIP", `Truncated entry payload for "${entryName}"`);
  }

  const localName = decodeZipEntryName(bytes.subarray(localNameStart, localNameEnd));
  if (localName !== entry.name) {
    throw new AnkiArchiveError(
      "AMBIGUOUS_ENTRY",
      `Local file header name "${localName}" does not match Central Directory name "${entry.name}"`,
    );
  }

  const hasDataDescriptor = (localFlags & ZIP_FLAG_DATA_DESCRIPTOR) !== 0;
  if (!hasDataDescriptor) {
    if (
      localCrc !== entry.crc32 ||
      localCompressedSize !== entry.compressedSize ||
      localUncompressedSize !== entry.uncompressedSize
    ) {
      throw new AnkiArchiveError(
        "INVALID_ZIP",
        `Local file header metadata mismatch for "${entryName}"`,
      );
    }
  }

  let end = dataEnd;
  if (hasDataDescriptor) {
    const matchesDescriptor = (start: number) =>
      start + 12 <= centralDirectoryStart &&
      view.getUint32(start, true) === entry.crc32 &&
      view.getUint32(start + 4, true) === entry.compressedSize &&
      view.getUint32(start + 8, true) === entry.uncompressedSize;
    const noSignature = matchesDescriptor(dataEnd);
    const withSignature =
      dataEnd + 16 <= centralDirectoryStart &&
      view.getUint32(dataEnd, true) === DATA_DESCRIPTOR_SIGNATURE &&
      matchesDescriptor(dataEnd + 4);
    if (noSignature === withSignature) {
      throw new AnkiArchiveError(
        "INVALID_ZIP",
        `Missing or ambiguous ZIP data descriptor for "${entryName}"`,
      );
    }
    end += withSignature ? 16 : 12;
  }
  return { dataStart, end };
}

export function extractZipEntry(
  archive: ParsedZipArchive,
  entryName: string,
  options: ExtractZipEntryOptions,
): Uint8Array {
  const entry = archive.entries.get(entryName);
  if (!entry) {
    throw new AnkiArchiveError("INVALID_ZIP", `ZIP entry not found: "${entryName}"`, {
      entryName,
    });
  }

  const maxOutputLength = Math.max(0, Math.floor(options.maxOutputLength));
  if (entry.uncompressedSize > maxOutputLength) {
    throw new AnkiArchiveError(
      "EXPANSION_LIMIT_EXCEEDED",
      `ZIP entry "${entryName}" declared size (${entry.uncompressedSize}) exceeds limit (${maxOutputLength})`,
      { entryName, uncompressedSize: entry.uncompressedSize, maxOutputLength },
    );
  }

  const { bytes } = archive;
  const { dataStart } = entry;
  const dataEnd = dataStart + entry.compressedSize;
  const compressedSlice = bytes.subarray(dataStart, dataEnd);
  let output: Uint8Array;

  if (entry.compressionMethod === ZIP_METHOD_STORED) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new AnkiArchiveError(
        "INVALID_ZIP",
        `Stored entry "${entryName}" has mismatched compressed/uncompressed sizes`,
      );
    }
    output = bytes.slice(dataStart, dataEnd);
  } else {
    try {
      const inflated = inflateRawSync(compressedSlice, {
        maxOutputLength: Math.max(1, maxOutputLength),
      });
      output = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } catch (error: unknown) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        throw new AnkiArchiveError(
          "EXPANSION_LIMIT_EXCEEDED",
          `Inflated payload for "${entryName}" exceeded maxOutputLength (${maxOutputLength})`,
          { entryName, maxOutputLength },
        );
      }
      throw new AnkiArchiveError(
        "INVALID_ZIP",
        `Failed to inflate ZIP entry "${entryName}": ${error instanceof Error ? error.message : String(error)}`,
        { entryName },
      );
    }
  }

  if (output.length > maxOutputLength) {
    throw new AnkiArchiveError(
      "EXPANSION_LIMIT_EXCEEDED",
      `Expanded payload for "${entryName}" (${output.length}) exceeds limit (${maxOutputLength})`,
      { entryName, expandedBytes: output.length, maxOutputLength },
    );
  }
  if (output.length !== entry.uncompressedSize) {
    throw new AnkiArchiveError(
      "INVALID_ZIP",
      `Uncompressed size mismatch for "${entryName}": expected ${entry.uncompressedSize}, got ${output.length}`,
      { entryName, expected: entry.uncompressedSize, actual: output.length },
    );
  }

  const computedCrc = crc32(output);
  if (computedCrc !== entry.crc32) {
    throw new AnkiArchiveError(
      "INVALID_ZIP",
      `CRC-32 mismatch for "${entryName}": expected 0x${entry.crc32.toString(16)}, got 0x${computedCrc.toString(16)}`,
      { entryName, expectedCrc: entry.crc32, actualCrc: computedCrc },
    );
  }

  return output;
}

export function createZipArchive(entries: readonly ZipWriteEntry[]): Uint8Array {
  interface PreparedEntry {
    nameBytes: Uint8Array;
    method: number;
    entryCrc: number;
    compressedData: Uint8Array;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const entryCrc = crc32(entry.data);
    const useDeflate = entry.compression === "deflate";
    const method = useDeflate ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORED;
    const compressedBuf = useDeflate ? deflateRawSync(entry.data) : entry.data;
    const compressedData = new Uint8Array(
      compressedBuf.buffer,
      compressedBuf.byteOffset,
      compressedBuf.byteLength,
    );

    prepared.push({
      nameBytes,
      method,
      entryCrc,
      compressedData,
      uncompressedSize: entry.data.length,
      localHeaderOffset: offset,
    });
    offset += 30 + nameBytes.length + compressedData.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const item of prepared) {
    cdSize += 46 + item.nameBytes.length;
  }

  const totalSize = cdOffset + cdSize + EOCD_MIN_SIZE;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // Write local file headers + data
  for (const item of prepared) {
    let cur = item.localHeaderOffset;
    view.setUint32(cur, LOCAL_FILE_HEADER_SIGNATURE, true);
    view.setUint16(cur + 4, 20, true); // version needed: 2.0
    view.setUint16(cur + 6, ZIP_FLAG_UTF8, true);
    view.setUint16(cur + 8, item.method, true);
    view.setUint16(cur + 10, 0, true); // mod time
    view.setUint16(cur + 12, 0, true); // mod date
    view.setUint32(cur + 14, item.entryCrc, true);
    view.setUint32(cur + 18, item.compressedData.length, true);
    view.setUint32(cur + 22, item.uncompressedSize, true);
    view.setUint16(cur + 26, item.nameBytes.length, true);
    view.setUint16(cur + 28, 0, true); // extra length
    cur += 30;
    out.set(item.nameBytes, cur);
    cur += item.nameBytes.length;
    out.set(item.compressedData, cur);
  }

  // Write central directory headers
  let cdCursor = cdOffset;
  for (const item of prepared) {
    view.setUint32(cdCursor, CENTRAL_DIR_HEADER_SIGNATURE, true);
    view.setUint16(cdCursor + 4, 20, true); // version made by
    view.setUint16(cdCursor + 6, 20, true); // version needed
    view.setUint16(cdCursor + 8, ZIP_FLAG_UTF8, true);
    view.setUint16(cdCursor + 10, item.method, true);
    view.setUint16(cdCursor + 12, 0, true);
    view.setUint16(cdCursor + 14, 0, true);
    view.setUint32(cdCursor + 16, item.entryCrc, true);
    view.setUint32(cdCursor + 20, item.compressedData.length, true);
    view.setUint32(cdCursor + 24, item.uncompressedSize, true);
    view.setUint16(cdCursor + 28, item.nameBytes.length, true);
    view.setUint16(cdCursor + 30, 0, true); // extra length
    view.setUint16(cdCursor + 32, 0, true); // comment length
    view.setUint16(cdCursor + 34, 0, true); // disk start
    view.setUint16(cdCursor + 36, 0, true); // internal attrs
    view.setUint32(cdCursor + 38, 0, true); // external attrs
    view.setUint32(cdCursor + 42, item.localHeaderOffset, true);
    out.set(item.nameBytes, cdCursor + 46);
    cdCursor += 46 + item.nameBytes.length;
  }

  // Write EOCD
  view.setUint32(cdCursor, EOCD_SIGNATURE, true);
  view.setUint16(cdCursor + 4, 0, true);
  view.setUint16(cdCursor + 6, 0, true);
  view.setUint16(cdCursor + 8, prepared.length, true);
  view.setUint16(cdCursor + 10, prepared.length, true);
  view.setUint32(cdCursor + 12, cdSize, true);
  view.setUint32(cdCursor + 16, cdOffset, true);
  view.setUint16(cdCursor + 20, 0, true);

  return out;
}
