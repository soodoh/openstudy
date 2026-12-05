import { constants, zstdDecompressSync } from "node:zlib";
import { AnkiArchiveError, type AnkiArchiveErrorCode } from "./types";

const FRAME_MAGIC = 0xfd2fb528;
const SKIPPABLE_FRAME_MAGIC = 0x184d2a50;
const MAX_WINDOW_BYTES = 256 * 1024 * 1024;

function expansionLimit(name: string, maxBytes: number): AnkiArchiveError {
  return new AnkiArchiveError(
    "EXPANSION_LIMIT_EXCEEDED",
    `Expanded ${name} exceeds ${maxBytes} bytes`,
    { entryName: name },
  );
}

/** Bun's sync decoder can return partial bytes on a truncated frame. Validate frame boundaries first. */
function validateFrames(
  bytes: Uint8Array,
  name: string,
  maximum: number,
  corrupt: () => never,
): void {
  let cursor = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function read(length: number): number {
    if (cursor + length > bytes.length) return corrupt();
    let value = 0;
    for (let i = 0; i < length; i++) value += view.getUint8(cursor++) * 256 ** i;
    return value;
  }
  function skip(length: number): void {
    if (cursor + length > bytes.length) corrupt();
    cursor += length;
  }
  let declaredSize = 0;
  let frames = 0;
  while (cursor < bytes.length) {
    const magic = read(4);
    if (magic >= SKIPPABLE_FRAME_MAGIC && magic <= SKIPPABLE_FRAME_MAGIC + 15) {
      skip(read(4));
      continue;
    }
    if (magic !== FRAME_MAGIC) corrupt();
    frames++;
    const header = read(1);
    if (header & 0x08) corrupt();
    const singleSegment = (header & 0x20) !== 0;
    if (!singleSegment) {
      const window = read(1);
      const base = 2 ** (10 + (window >> 3));
      if (base + (base / 8) * (window & 7) > MAX_WINDOW_BYTES)
        throw expansionLimit(name, MAX_WINDOW_BYTES);
    }
    const dictionarySize = [0, 1, 2, 4][header & 3] ?? 0;
    if (read(dictionarySize) !== 0) corrupt();
    const contentSize = [singleSegment ? 1 : 0, 2, 4, 8][header >> 6] ?? 0;
    if (contentSize) {
      const size = read(contentSize) + (contentSize === 2 ? 256 : 0);
      declaredSize += size;
      if (declaredSize > maximum) throw expansionLimit(name, maximum);
      if (singleSegment && size > MAX_WINDOW_BYTES) throw expansionLimit(name, MAX_WINDOW_BYTES);
    }
    let block: number;
    do {
      block = read(3);
      const type = (block >> 1) & 3;
      const size = block >> 3;
      if (type === 3 || size > 128 * 1024) corrupt();
      skip(type === 1 ? 1 : size);
    } while ((block & 1) === 0);
    if (header & 0x04) skip(4);
  }
  if (frames === 0) corrupt();
}

export function expandZstd(
  bytes: Uint8Array,
  maxBytes: number,
  name: string,
  corruptCode: AnkiArchiveErrorCode,
): Uint8Array {
  const corrupt = (): never => {
    throw new AnkiArchiveError(corruptCode, `Invalid or incomplete zstd entry ${name}`);
  };
  validateFrames(bytes, name, maxBytes, corrupt);
  try {
    const result = zstdDecompressSync(bytes, {
      maxOutputLength: Math.max(1, maxBytes),
      params: { [constants.ZSTD_d_windowLogMax]: 28 },
    });
    if (result.length > maxBytes) throw expansionLimit(name, maxBytes);
    return result;
  } catch (error) {
    if (error instanceof AnkiArchiveError) throw error;
    if (
      typeof error === "object" &&
      error &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE"
    ) {
      throw expansionLimit(name, maxBytes);
    }
    return corrupt();
  }
}
