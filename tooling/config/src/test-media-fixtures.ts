import { deflateSync } from "node:zlib";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] ?? 0;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return chunk;
}

/**
 * Generates a valid opaque RGBA PNG image buffer for real-browser Media Asset tests.
 */
export function createTestPngBytes(width = 4, height = 4): Buffer {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const stride = 1 + width * 4;
  const rawScanlines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    rawScanlines[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      rawScanlines[px] = 0x10;
      rawScanlines[px + 1] = 0xb9;
      rawScanlines[px + 2] = 0x81;
      rawScanlines[px + 3] = 0xff;
    }
  }

  const compressed = new Uint8Array(deflateSync(rawScanlines));
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ];

  const totalLen = chunks.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of chunks) {
    output.set(part, offset);
    offset += part.length;
  }
  return Buffer.from(output);
}

function pad4(bytes: Uint8Array): Uint8Array {
  const rem = bytes.length % 4;
  if (rem === 0) return bytes;
  const padded = new Uint8Array(bytes.length + (4 - rem));
  padded.set(bytes);
  return padded;
}

function sfntChecksum(bytes: Uint8Array): number {
  const padded = pad4(bytes);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  let sum = 0;
  for (let i = 0; i < padded.byteLength; i += 4) {
    sum = (sum + view.getUint32(i, false)) >>> 0;
  }
  return sum;
}

function buildNameTable(family: string): Uint8Array {
  const entries: Array<{ nameId: number; value: string }> = [
    { nameId: 1, value: family },
    { nameId: 2, value: "Regular" },
    { nameId: 3, value: `${family}-Regular` },
    { nameId: 4, value: family },
    { nameId: 5, value: "Version 1.0" },
    { nameId: 6, value: family.replace(/\s+/g, "") },
  ];

  const encoded = entries.map((e) => {
    const buf = new Uint8Array(e.value.length * 2);
    const dv = new DataView(buf.buffer);
    for (let i = 0; i < e.value.length; i += 1) {
      dv.setUint16(i * 2, e.value.charCodeAt(i), false);
    }
    return { nameId: e.nameId, bytes: buf };
  });

  const headerSize = 6;
  const recordSize = 12;
  const stringOffset = headerSize + encoded.length * recordSize;
  const totalStringLen = encoded.reduce((sum, item) => sum + item.bytes.length, 0);
  const table = new Uint8Array(stringOffset + totalStringLen);
  const view = new DataView(table.buffer);

  view.setUint16(0, 0, false);
  view.setUint16(2, encoded.length, false);
  view.setUint16(4, stringOffset, false);

  let strPos = 0;
  for (let i = 0; i < encoded.length; i += 1) {
    const item = encoded[i];
    if (!item) continue;
    const recOff = headerSize + i * recordSize;
    view.setUint16(recOff, 3, false);
    view.setUint16(recOff + 2, 1, false);
    view.setUint16(recOff + 4, 0x0409, false);
    view.setUint16(recOff + 6, item.nameId, false);
    view.setUint16(recOff + 8, item.bytes.length, false);
    view.setUint16(recOff + 10, strPos, false);
    table.set(item.bytes, stringOffset + strPos);
    strPos += item.bytes.length;
  }

  return table;
}

/**
 * Builds a minimal, OTS-compliant TrueType font (`.ttf`) containing a visible square glyph
 * for ASCII `'A'` (U+0041) so real Chromium loads and renders it via `@font-face`.
 */
export function createTestTrueTypeFontBytes(family = "OpenStudyTestFont"): Buffer {
  const glyf = new Uint8Array(36);
  const gv = new DataView(glyf.buffer);
  gv.setInt16(0, 1, false);
  gv.setInt16(2, 50, false);
  gv.setInt16(4, 0, false);
  gv.setInt16(6, 550, false);
  gv.setInt16(8, 700, false);
  gv.setUint16(10, 3, false);
  gv.setUint16(12, 0, false);
  glyf[14] = 0x01;
  glyf[15] = 0x01;
  glyf[16] = 0x01;
  glyf[17] = 0x01;
  gv.setInt16(18, 50, false);
  gv.setInt16(20, 500, false);
  gv.setInt16(22, 0, false);
  gv.setInt16(24, -500, false);
  gv.setInt16(26, 0, false);
  gv.setInt16(28, 0, false);
  gv.setInt16(30, 700, false);
  gv.setInt16(32, 0, false);

  const loca = new Uint8Array(6);
  const lv = new DataView(loca.buffer);
  lv.setUint16(0, 0, false);
  lv.setUint16(2, 0, false);
  lv.setUint16(4, glyf.length / 2, false);

  const head = new Uint8Array(54);
  const headV = new DataView(head.buffer);
  headV.setUint32(0, 0x00010000, false);
  headV.setUint32(4, 0x00010000, false);
  headV.setUint32(12, 0x5f0f3cf5, false);
  headV.setUint16(16, 0x000b, false);
  headV.setUint16(18, 1000, false);
  headV.setInt16(36, 50, false);
  headV.setInt16(38, 0, false);
  headV.setInt16(40, 550, false);
  headV.setInt16(42, 700, false);
  headV.setUint16(46, 8, false);
  headV.setInt16(48, 2, false);

  const hhea = new Uint8Array(36);
  const hheaV = new DataView(hhea.buffer);
  hheaV.setUint32(0, 0x00010000, false);
  hheaV.setInt16(4, 800, false);
  hheaV.setInt16(6, -200, false);
  hheaV.setUint16(10, 600, false);
  hheaV.setInt16(14, 50, false);
  hheaV.setInt16(16, 550, false);
  hheaV.setInt16(18, 1, false);
  hheaV.setUint16(34, 2, false);

  const hmtx = new Uint8Array(8);
  const hmtxV = new DataView(hmtx.buffer);
  hmtxV.setUint16(0, 500, false);
  hmtxV.setUint16(4, 600, false);
  hmtxV.setInt16(6, 50, false);

  const maxp = new Uint8Array(32);
  const maxpV = new DataView(maxp.buffer);
  maxpV.setUint32(0, 0x00010000, false);
  maxpV.setUint16(4, 2, false);
  maxpV.setUint16(6, 4, false);
  maxpV.setUint16(8, 1, false);
  maxpV.setUint16(14, 2, false);

  const cmap = new Uint8Array(44);
  const cmapV = new DataView(cmap.buffer);
  cmapV.setUint16(2, 1, false);
  cmapV.setUint16(4, 3, false);
  cmapV.setUint16(6, 1, false);
  cmapV.setUint32(8, 12, false);
  cmapV.setUint16(12, 4, false);
  cmapV.setUint16(14, 32, false);
  cmapV.setUint16(18, 4, false);
  cmapV.setUint16(20, 4, false);
  cmapV.setUint16(22, 1, false);
  cmapV.setUint16(26, 0x0041, false);
  cmapV.setUint16(28, 0xffff, false);
  cmapV.setUint16(32, 0x0041, false);
  cmapV.setUint16(34, 0xffff, false);
  cmapV.setInt16(36, -64, false);
  cmapV.setInt16(38, 1, false);

  const os2 = new Uint8Array(96);
  const os2V = new DataView(os2.buffer);
  os2V.setUint16(0, 4, false);
  os2V.setInt16(2, 550, false);
  os2V.setUint16(4, 400, false);
  os2V.setUint16(6, 5, false);
  os2V.setUint16(62, 0x0040, false);
  os2V.setUint16(64, 0x0041, false);
  os2V.setUint16(66, 0x0041, false);
  os2V.setInt16(68, 800, false);
  os2V.setInt16(70, -200, false);
  os2V.setUint16(74, 800, false);
  os2V.setUint16(76, 200, false);
  os2V.setUint32(78, 1, false);
  os2V.setInt16(86, 500, false);
  os2V.setInt16(88, 700, false);
  os2V.setUint16(92, 0x0020, false);
  os2V.setUint16(94, 1, false);

  const post = new Uint8Array(32);
  const postV = new DataView(post.buffer);
  postV.setUint32(0, 0x00030000, false);
  postV.setInt16(8, -100, false);
  postV.setInt16(10, 50, false);

  const name = buildNameTable(family);

  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: "OS/2", data: os2 },
    { tag: "cmap", data: cmap },
    { tag: "glyf", data: glyf },
    { tag: "head", data: head },
    { tag: "hhea", data: hhea },
    { tag: "hmtx", data: hmtx },
    { tag: "loca", data: loca },
    { tag: "maxp", data: maxp },
    { tag: "name", data: name },
    { tag: "post", data: post },
  ];

  const numTables = tables.length;
  const searchRange = 128;
  const entrySelector = 3;
  const rangeShift = numTables * 16 - searchRange;
  const headerAndDirSize = 12 + numTables * 16;

  const paddedTables = tables.map((t) => ({
    tag: t.tag,
    rawLength: t.data.length,
    padded: pad4(t.data),
    checksum: sfntChecksum(t.data),
  }));

  const totalSize = headerAndDirSize + paddedTables.reduce((sum, t) => sum + t.padded.length, 0);
  const font = new Uint8Array(totalSize);
  const fv = new DataView(font.buffer);

  fv.setUint32(0, 0x00010000, false);
  fv.setUint16(4, numTables, false);
  fv.setUint16(6, searchRange, false);
  fv.setUint16(8, entrySelector, false);
  fv.setUint16(10, rangeShift, false);

  let dataOffset = headerAndDirSize;
  let headOffset = 0;

  for (let i = 0; i < paddedTables.length; i += 1) {
    const t = paddedTables[i];
    if (!t) continue;
    const recOff = 12 + i * 16;
    for (let c = 0; c < 4; c += 1) {
      font[recOff + c] = t.tag.charCodeAt(c);
    }
    fv.setUint32(recOff + 4, t.checksum, false);
    fv.setUint32(recOff + 8, dataOffset, false);
    fv.setUint32(recOff + 12, t.rawLength, false);

    if (t.tag === "head") {
      headOffset = dataOffset;
    }

    font.set(t.padded, dataOffset);
    dataOffset += t.padded.length;
  }

  const wholeChecksum = sfntChecksum(font);
  const checkSumAdjustment = (0xb1b0afba - wholeChecksum) >>> 0;
  fv.setUint32(headOffset + 8, checkSumAdjustment, false);

  return Buffer.from(font);
}

/**
 * Generates a valid 16-bit PCM mono WAV (`audio/wav`) buffer with a sine wave tone
 * so real Chromium decodes duration, plays audio, fires `ended`, and supports seeking.
 */
export function createTestWavBytes(durationMs = 300, frequencyHz = 440): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
  view.setUint16(32, numChannels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  const amplitude = 0.25 * 32767;
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate));
    view.setInt16(44 + i * 2, sample, true);
  }

  return Buffer.from(buffer);
}

const TEST_WEBM_VP8_16X16_BASE64 =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAFbEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAUnsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYQ/gAAATYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh9bM3fnSEzaDgQFV7oEBhoVWX1ZQOOCdsIEQuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAGnngQCg5KG5gQAAAHACAJ0BKhAAEAAABwiFhYiZhIgBJBATrVAQZe5w/vFyD/gN18W0y//wnX/+E6//wnX/8IwAdaGmpqTugQGlnxACAJ0BKhAAEAAABwiFhYiZhIgBJBAAYGsA/v+6gwAcU7trjbuLs4EAt4b3gQHxgdQ=";

/**
 * Generates a minimal valid 16×16 VP8 WebM (`video/webm`) video buffer that decodes
 * cleanly in Chromium `<video>` elements with `videoWidth === 16` and `videoHeight === 16`.
 */
export function createTestWebmVideoBytes(): Buffer {
  return Buffer.from(TEST_WEBM_VP8_16X16_BASE64, "base64");
}
