import type {
  AnkiCardRequirement,
  AnkiDayLimit,
  AnkiDeckCommon,
  AnkiDeckConfig,
  AnkiFilteredSearchTerm,
  AnkiNotetypeKind,
  AnkiOriginalStockKind,
} from "./types";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const UTF8_ENCODER = new TextEncoder();

export class ProtobufDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtobufDecodeError";
  }
}

export class ProtobufReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos: number;
  private readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.end = end;
  }

  hasMore(): boolean {
    return this.pos < this.end;
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const tag = this.readVarintBigInt();
    const wireType = Number(tag & 7n);
    const fieldNumber = Number(tag >> 3n);
    if (fieldNumber <= 0 || fieldNumber > 0x1fff_ffff) {
      throw new ProtobufDecodeError(`Invalid protobuf field number: ${fieldNumber}`);
    }
    if (wireType > 5 || wireType === 3 || wireType === 4) {
      throw new ProtobufDecodeError(`Unsupported protobuf wire type: ${wireType}`);
    }
    return { fieldNumber, wireType };
  }

  readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) {
        throw new ProtobufDecodeError("Truncated protobuf varint");
      }
      const byte = this.bytes[this.pos++] ?? 0;
      if (i === 9 && byte > 1) throw new ProtobufDecodeError("Protobuf varint exceeds 64 bits");
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7n;
    }
    throw new ProtobufDecodeError("Protobuf varint exceeds 10 bytes");
  }

  readUint32(): number {
    const value = this.readVarintBigInt();
    if (value > 0xffff_ffffn) throw new ProtobufDecodeError("Protobuf uint32 is out of range");
    return Number(value);
  }

  readInt32(): number {
    const value = BigInt.asIntN(64, this.readVarintBigInt());
    if (value < -0x8000_0000n || value > 0x7fff_ffffn)
      throw new ProtobufDecodeError("Protobuf int32 is out of range");
    return Number(value);
  }

  readInt64(): bigint {
    return BigInt.asIntN(64, this.readVarintBigInt());
  }

  readInt64Number(): number {
    const value = Number(this.readInt64());
    if (!Number.isSafeInteger(value))
      throw new ProtobufDecodeError("Protobuf integer is outside the safe integer range");
    return value;
  }

  readBool(): boolean {
    return this.readVarintBigInt() !== 0n;
  }

  readFloat32(): number {
    if (this.pos + 4 > this.end) {
      throw new ProtobufDecodeError("Truncated protobuf fixed32/float");
    }
    const value = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    if (!Number.isFinite(value)) throw new ProtobufDecodeError("Protobuf float must be finite");
    return value;
  }

  readBytes(): Uint8Array {
    const lenBig = this.readVarintBigInt();
    const len = Number(lenBig);
    if (len < 0 || !Number.isSafeInteger(len) || this.pos + len > this.end) {
      throw new ProtobufDecodeError(`Invalid protobuf length-delimited field length: ${len}`);
    }
    const slice = this.bytes.slice(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readSubReader(): ProtobufReader {
    const lenBig = this.readVarintBigInt();
    const len = Number(lenBig);
    if (len < 0 || !Number.isSafeInteger(len) || this.pos + len > this.end) {
      throw new ProtobufDecodeError(`Invalid protobuf embedded message length: ${len}`);
    }
    const start = this.pos;
    this.pos += len;
    return new ProtobufReader(this.bytes, start, this.pos);
  }

  readString(): string {
    const raw = this.readBytes();
    try {
      return UTF8_DECODER.decode(raw);
    } catch {
      throw new ProtobufDecodeError("Protobuf string field is not valid UTF-8");
    }
  }

  readPackedFloats(target: number[]): void {
    const sub = this.readSubReader();
    while (sub.hasMore()) {
      target.push(sub.readFloat32());
    }
  }

  readPackedUint32s(target: number[]): void {
    const sub = this.readSubReader();
    while (sub.hasMore()) {
      target.push(sub.readUint32());
    }
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarintBigInt();
        return;
      case 1:
        if (this.pos + 8 > this.end) {
          throw new ProtobufDecodeError("Truncated protobuf fixed64");
        }
        this.pos += 8;
        return;
      case 2: {
        const len = Number(this.readVarintBigInt());
        if (len < 0 || !Number.isSafeInteger(len) || this.pos + len > this.end) {
          throw new ProtobufDecodeError("Truncated protobuf length-delimited field");
        }
        this.pos += len;
        return;
      }
      case 5:
        if (this.pos + 4 > this.end) {
          throw new ProtobufDecodeError("Truncated protobuf fixed32");
        }
        this.pos += 4;
        return;
      default:
        throw new ProtobufDecodeError(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
}

export class ProtobufWriter {
  private readonly chunks: number[] = [];

  private writeVarintBigInt(value: bigint): void {
    let v = BigInt.asUintN(64, value);
    while (v >= 0x80n) {
      this.chunks.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    this.chunks.push(Number(v));
  }

  private writeTag(fieldNumber: number, wireType: number): void {
    this.writeVarintBigInt((BigInt(fieldNumber) << 3n) | BigInt(wireType));
  }

  writeUint32(fieldNumber: number, value: number): void {
    this.writeTag(fieldNumber, 0);
    this.writeVarintBigInt(BigInt(value >>> 0));
  }

  writeInt32(fieldNumber: number, value: number): void {
    this.writeTag(fieldNumber, 0);
    this.writeVarintBigInt(BigInt.asUintN(64, BigInt(Math.trunc(value))));
  }

  writeInt64(fieldNumber: number, value: number | bigint): void {
    this.writeTag(fieldNumber, 0);
    this.writeVarintBigInt(BigInt(value));
  }

  writeBool(fieldNumber: number, value: boolean): void {
    this.writeTag(fieldNumber, 0);
    this.chunks.push(value ? 1 : 0);
  }

  writeFloat32(fieldNumber: number, value: number): void {
    this.writeTag(fieldNumber, 5);
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, value, true);
    const view = new Uint8Array(buf);
    for (const b of view) {
      this.chunks.push(b);
    }
  }

  writeBytes(fieldNumber: number, bytes: Uint8Array): void {
    this.writeTag(fieldNumber, 2);
    this.writeVarintBigInt(BigInt(bytes.length));
    for (const b of bytes) {
      this.chunks.push(b);
    }
  }

  writeString(fieldNumber: number, value: string): void {
    this.writeBytes(fieldNumber, UTF8_ENCODER.encode(value));
  }

  writePackedFloats(fieldNumber: number, values: readonly number[]): void {
    if (values.length === 0) return;
    const buf = new ArrayBuffer(values.length * 4);
    const view = new DataView(buf);
    for (let i = 0; i < values.length; i++) {
      view.setFloat32(i * 4, values[i] ?? 0, true);
    }
    this.writeBytes(fieldNumber, new Uint8Array(buf));
  }

  writePackedUint32s(fieldNumber: number, values: readonly number[]): void {
    if (values.length === 0) return;
    const sub = new ProtobufWriter();
    for (const v of values) {
      sub.writeRawVarint(BigInt(v >>> 0));
    }
    this.writeBytes(fieldNumber, sub.finish());
  }

  private writeRawVarint(value: bigint): void {
    this.writeVarintBigInt(value);
  }

  finish(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

function expectWireType(fieldNumber: number, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new ProtobufDecodeError(
      `Unexpected wire type ${actual} for field ${fieldNumber} (expected ${expected})`,
    );
  }
}

function readBinaryEnum<T extends string>(
  reader: ProtobufReader,
  values: readonly [T, T],
  name: string,
): T {
  const value = reader.readInt32();
  if (value !== 0 && value !== 1) throw new ProtobufDecodeError(`Unknown ${name}`);
  return values[value];
}

// --- PackageMetadata (proto/anki/import_export.proto) ---

export interface DecodedPackageMetadata {
  readonly version: number;
}

export function decodePackageMetadata(bytes: Uint8Array): DecodedPackageMetadata {
  const reader = new ProtobufReader(bytes);
  let version = 0;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1) {
      expectWireType(1, wireType, 0);
      version = reader.readInt32();
    } else {
      reader.skipField(wireType);
    }
  }
  return { version };
}

export function encodePackageMetadata(meta: DecodedPackageMetadata): Uint8Array {
  const writer = new ProtobufWriter();
  if (meta.version !== 0) {
    writer.writeInt32(1, meta.version);
  }
  return writer.finish();
}

// --- MediaEntries (proto/anki/import_export.proto) ---

export interface DecodedProtoMediaEntry {
  readonly name: string;
  readonly size: number;
  readonly sha1: Uint8Array;
  readonly legacyZipFilename: number | null;
}

export interface DecodedMediaEntries {
  readonly entries: readonly DecodedProtoMediaEntry[];
}

function decodeMediaEntry(reader: ProtobufReader): DecodedProtoMediaEntry {
  let name = "";
  let size = 0;
  let sha1: Uint8Array = new Uint8Array(0);
  let legacyZipFilename: number | null = null;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 2);
        name = reader.readString();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        size = reader.readUint32();
        break;
      case 3:
        expectWireType(3, wireType, 2);
        sha1 = reader.readBytes();
        break;
      case 255:
        expectWireType(255, wireType, 0);
        legacyZipFilename = reader.readUint32();
        break;
      default:
        reader.skipField(wireType);
    }
  }
  return { name, size, sha1, legacyZipFilename };
}

export function* readProtoMediaEntries(
  bytes: Uint8Array,
): IterableIterator<DecodedProtoMediaEntry | ProtobufDecodeError> {
  const reader = new ProtobufReader(bytes);
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1) {
      expectWireType(1, wireType, 2);
      const record = reader.readSubReader();
      try {
        yield decodeMediaEntry(record);
      } catch (error) {
        if (!(error instanceof ProtobufDecodeError)) throw error;
        yield error;
      }
    } else {
      reader.skipField(wireType);
    }
  }
}

export function decodeMediaEntries(bytes: Uint8Array): DecodedMediaEntries {
  return {
    entries: Array.from(readProtoMediaEntries(bytes), (entry) => {
      if (entry instanceof ProtobufDecodeError) throw entry;
      return entry;
    }),
  };
}

export function encodeMediaEntries(manifest: DecodedMediaEntries): Uint8Array {
  const writer = new ProtobufWriter();
  for (const entry of manifest.entries) {
    const sub = new ProtobufWriter();
    if (entry.name.length > 0) sub.writeString(1, entry.name);
    if (entry.size !== 0) sub.writeUint32(2, entry.size);
    if (entry.sha1.length > 0) sub.writeBytes(3, entry.sha1);
    if (entry.legacyZipFilename !== null) sub.writeUint32(255, entry.legacyZipFilename);
    writer.writeBytes(1, sub.finish());
  }
  return writer.finish();
}

// --- Notetype.Config (proto/anki/notetypes.proto) ---

export interface DecodedNotetypeConfig {
  readonly kind: AnkiNotetypeKind;
  readonly sortFieldIndex: number;
  readonly css: string;
  readonly latexPre: string;
  readonly latexPost: string;
  readonly latexSvg: boolean;
  readonly requirements: readonly AnkiCardRequirement[];
  readonly originalStockKind: AnkiOriginalStockKind;
  readonly originalId: bigint | null;
}

const STOCK_KIND_FROM_NUM: Readonly<Record<number, AnkiOriginalStockKind>> = {
  0: "unknown",
  1: "basic",
  2: "basic_and_reversed",
  3: "basic_optional_reversed",
  4: "basic_typing",
  5: "cloze",
  6: "image_occlusion",
};

const STOCK_KIND_TO_NUM: Readonly<Record<AnkiOriginalStockKind, number>> = {
  unknown: 0,
  basic: 1,
  basic_and_reversed: 2,
  basic_optional_reversed: 3,
  basic_typing: 4,
  cloze: 5,
  image_occlusion: 6,
};

function decodeCardRequirement(reader: ProtobufReader): AnkiCardRequirement {
  let cardOrdinal = 0;
  let kindNum = 0;
  const fieldOrdinals: number[] = [];
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        cardOrdinal = reader.readUint32();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        kindNum = reader.readInt32();
        break;
      case 3:
        if (wireType === 2) {
          reader.readPackedUint32s(fieldOrdinals);
        } else {
          expectWireType(3, wireType, 0);
          fieldOrdinals.push(reader.readUint32());
        }
        break;
      default:
        reader.skipField(wireType);
    }
  }
  if (kindNum < 0 || kindNum > 2) throw new ProtobufDecodeError("Unknown card requirement kind");
  const kind: AnkiCardRequirement["kind"] = kindNum === 1 ? "any" : kindNum === 2 ? "all" : "none";
  return { cardOrdinal, kind, fieldOrdinals };
}

export function decodeNotetypeConfig(bytes: Uint8Array): DecodedNotetypeConfig {
  const reader = new ProtobufReader(bytes);
  let kind: AnkiNotetypeKind = "normal";
  let sortFieldIndex = 0;
  let css = "";
  let latexPre = "";
  let latexPost = "";
  let latexSvg = false;
  const requirements: AnkiCardRequirement[] = [];
  let originalStockKind: AnkiOriginalStockKind = "unknown";
  let originalId: bigint | null = null;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        kind = readBinaryEnum(reader, ["normal", "cloze"], "note type kind");
        break;
      case 2:
        expectWireType(2, wireType, 0);
        sortFieldIndex = reader.readUint32();
        break;
      case 3:
        expectWireType(3, wireType, 2);
        css = reader.readString();
        break;
      case 5:
        expectWireType(5, wireType, 2);
        latexPre = reader.readString();
        break;
      case 6:
        expectWireType(6, wireType, 2);
        latexPost = reader.readString();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        latexSvg = reader.readBool();
        break;
      case 8:
        expectWireType(8, wireType, 2);
        requirements.push(decodeCardRequirement(reader.readSubReader()));
        break;
      case 9:
        expectWireType(9, wireType, 0);
        originalStockKind = STOCK_KIND_FROM_NUM[reader.readInt32()] ?? "unknown";
        break;
      case 10:
        expectWireType(10, wireType, 0);
        originalId = reader.readInt64();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    kind,
    sortFieldIndex,
    css,
    latexPre,
    latexPost,
    latexSvg,
    requirements,
    originalStockKind,
    originalId,
  };
}

export function encodeNotetypeConfig(config: DecodedNotetypeConfig): Uint8Array {
  const writer = new ProtobufWriter();
  if (config.kind === "cloze") writer.writeInt32(1, 1);
  if (config.sortFieldIndex !== 0) writer.writeUint32(2, config.sortFieldIndex);
  if (config.css.length > 0) writer.writeString(3, config.css);
  if (config.latexPre.length > 0) writer.writeString(5, config.latexPre);
  if (config.latexPost.length > 0) writer.writeString(6, config.latexPost);
  if (config.latexSvg) writer.writeBool(7, true);
  for (const req of config.requirements) {
    const sub = new ProtobufWriter();
    if (req.cardOrdinal !== 0) sub.writeUint32(1, req.cardOrdinal);
    const kindNum = req.kind === "any" ? 1 : req.kind === "all" ? 2 : 0;
    if (kindNum !== 0) sub.writeInt32(2, kindNum);
    if (req.fieldOrdinals.length > 0) sub.writePackedUint32s(3, req.fieldOrdinals);
    writer.writeBytes(8, sub.finish());
  }
  const stockNum = STOCK_KIND_TO_NUM[config.originalStockKind];
  if (stockNum !== 0) writer.writeInt32(9, stockNum);
  if (config.originalId !== null) writer.writeInt64(10, config.originalId);
  return writer.finish();
}

// --- Notetype.Field.Config (proto/anki/notetypes.proto) ---

export interface DecodedFieldConfig {
  readonly sticky: boolean;
  readonly rtl: boolean;
  readonly fontName: string;
  readonly fontSize: number;
  readonly description: string;
  readonly plainText: boolean;
  readonly collapsed: boolean;
  readonly excludeFromSearch: boolean;
  readonly id: bigint | null;
  readonly tag: number | null;
  readonly preventDeletion: boolean;
}

export function decodeFieldConfig(bytes: Uint8Array): DecodedFieldConfig {
  const reader = new ProtobufReader(bytes);
  let sticky = false;
  let rtl = false;
  let fontName = "";
  let fontSize = 0;
  let description = "";
  let plainText = false;
  let collapsed = false;
  let excludeFromSearch = false;
  let id: bigint | null = null;
  let tag: number | null = null;
  let preventDeletion = false;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        sticky = reader.readBool();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        rtl = reader.readBool();
        break;
      case 3:
        expectWireType(3, wireType, 2);
        fontName = reader.readString();
        break;
      case 4:
        expectWireType(4, wireType, 0);
        fontSize = reader.readUint32();
        break;
      case 5:
        expectWireType(5, wireType, 2);
        description = reader.readString();
        break;
      case 6:
        expectWireType(6, wireType, 0);
        plainText = reader.readBool();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        collapsed = reader.readBool();
        break;
      case 8:
        expectWireType(8, wireType, 0);
        excludeFromSearch = reader.readBool();
        break;
      case 9:
        expectWireType(9, wireType, 0);
        id = reader.readInt64();
        break;
      case 10:
        expectWireType(10, wireType, 0);
        tag = reader.readUint32();
        break;
      case 11:
        expectWireType(11, wireType, 0);
        preventDeletion = reader.readBool();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    sticky,
    rtl,
    fontName,
    fontSize,
    description,
    plainText,
    collapsed,
    excludeFromSearch,
    id,
    tag,
    preventDeletion,
  };
}

export function encodeFieldConfig(config: DecodedFieldConfig): Uint8Array {
  const writer = new ProtobufWriter();
  if (config.sticky) writer.writeBool(1, true);
  if (config.rtl) writer.writeBool(2, true);
  if (config.fontName.length > 0) writer.writeString(3, config.fontName);
  if (config.fontSize !== 0) writer.writeUint32(4, config.fontSize);
  if (config.description.length > 0) writer.writeString(5, config.description);
  if (config.plainText) writer.writeBool(6, true);
  if (config.collapsed) writer.writeBool(7, true);
  if (config.excludeFromSearch) writer.writeBool(8, true);
  if (config.id !== null) writer.writeInt64(9, config.id);
  if (config.tag !== null) writer.writeUint32(10, config.tag);
  if (config.preventDeletion) writer.writeBool(11, true);
  return writer.finish();
}

// --- Notetype.Template.Config (proto/anki/notetypes.proto) ---

export interface DecodedTemplateConfig {
  readonly questionFormat: string;
  readonly answerFormat: string;
  readonly browserQuestionFormat: string;
  readonly browserAnswerFormat: string;
  readonly targetDeckId: number | null;
  readonly browserFontName: string;
  readonly browserFontSize: number;
  readonly id: bigint | null;
}

export function decodeTemplateConfig(bytes: Uint8Array): DecodedTemplateConfig {
  const reader = new ProtobufReader(bytes);
  let questionFormat = "";
  let answerFormat = "";
  let browserQuestionFormat = "";
  let browserAnswerFormat = "";
  let targetDeckId: number | null = null;
  let browserFontName = "";
  let browserFontSize = 0;
  let id: bigint | null = null;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 2);
        questionFormat = reader.readString();
        break;
      case 2:
        expectWireType(2, wireType, 2);
        answerFormat = reader.readString();
        break;
      case 3:
        expectWireType(3, wireType, 2);
        browserQuestionFormat = reader.readString();
        break;
      case 4:
        expectWireType(4, wireType, 2);
        browserAnswerFormat = reader.readString();
        break;
      case 5: {
        expectWireType(5, wireType, 0);
        const did = reader.readInt64Number();
        targetDeckId = did > 0 ? did : null;
        break;
      }
      case 6:
        expectWireType(6, wireType, 2);
        browserFontName = reader.readString();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        browserFontSize = reader.readUint32();
        break;
      case 8:
        expectWireType(8, wireType, 0);
        id = reader.readInt64();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    questionFormat,
    answerFormat,
    browserQuestionFormat,
    browserAnswerFormat,
    targetDeckId,
    browserFontName,
    browserFontSize,
    id,
  };
}

export function encodeTemplateConfig(config: DecodedTemplateConfig): Uint8Array {
  const writer = new ProtobufWriter();
  if (config.questionFormat.length > 0) writer.writeString(1, config.questionFormat);
  if (config.answerFormat.length > 0) writer.writeString(2, config.answerFormat);
  if (config.browserQuestionFormat.length > 0) writer.writeString(3, config.browserQuestionFormat);
  if (config.browserAnswerFormat.length > 0) writer.writeString(4, config.browserAnswerFormat);
  if (config.targetDeckId !== null && config.targetDeckId > 0) {
    writer.writeInt64(5, config.targetDeckId);
  }
  if (config.browserFontName.length > 0) writer.writeString(6, config.browserFontName);
  if (config.browserFontSize !== 0) writer.writeUint32(7, config.browserFontSize);
  if (config.id !== null) writer.writeInt64(8, config.id);
  return writer.finish();
}

// --- Deck.Common & Deck.KindContainer (proto/anki/decks.proto) ---

export function decodeDeckCommon(bytes: Uint8Array): AnkiDeckCommon {
  const reader = new ProtobufReader(bytes);
  let studyCollapsed = false;
  let browserCollapsed = false;
  let lastDayStudied = 0;
  let newStudied = 0;
  let reviewStudied = 0;
  let learningStudied = 0;
  let millisecondsStudied = 0;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        studyCollapsed = reader.readBool();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        browserCollapsed = reader.readBool();
        break;
      case 3:
        expectWireType(3, wireType, 0);
        lastDayStudied = reader.readUint32();
        break;
      case 4:
        expectWireType(4, wireType, 0);
        newStudied = reader.readInt32();
        break;
      case 5:
        expectWireType(5, wireType, 0);
        reviewStudied = reader.readInt32();
        break;
      case 6:
        expectWireType(6, wireType, 0);
        learningStudied = reader.readInt32();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        millisecondsStudied = reader.readInt32();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    studyCollapsed,
    browserCollapsed,
    lastDayStudied,
    newStudied,
    reviewStudied,
    learningStudied,
    millisecondsStudied,
  };
}

export function encodeDeckCommon(common: AnkiDeckCommon): Uint8Array {
  const writer = new ProtobufWriter();
  if (common.studyCollapsed) writer.writeBool(1, true);
  if (common.browserCollapsed) writer.writeBool(2, true);
  if (common.lastDayStudied !== 0) writer.writeUint32(3, common.lastDayStudied);
  if (common.newStudied !== 0) writer.writeInt32(4, common.newStudied);
  if (common.reviewStudied !== 0) writer.writeInt32(5, common.reviewStudied);
  if (common.learningStudied !== 0) writer.writeInt32(6, common.learningStudied);
  if (common.millisecondsStudied !== 0) writer.writeInt32(7, common.millisecondsStudied);
  return writer.finish();
}

export type DecodedDeckKind =
  | {
      readonly kind: "normal";
      readonly configId: number;
      readonly extendNew: number;
      readonly extendReview: number;
      readonly description: string;
      readonly markdownDescription: boolean;
      readonly reviewLimit: number | null;
      readonly newLimit: number | null;
      readonly reviewLimitToday: AnkiDayLimit | null;
      readonly newLimitToday: AnkiDayLimit | null;
      readonly desiredRetention: number | null;
    }
  | {
      readonly kind: "filtered";
      readonly reschedule: boolean;
      readonly searchTerms: readonly AnkiFilteredSearchTerm[];
      readonly legacyDelays: readonly number[];
      readonly previewDelay: number;
      readonly previewHardSecs: number;
      readonly previewGoodSecs: number;
      readonly previewAgainSecs: number;
    };

function decodeDayLimit(reader: ProtobufReader): AnkiDayLimit {
  let limit = 0;
  let today = 0;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        limit = reader.readUint32();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        today = reader.readUint32();
        break;
      default:
        reader.skipField(wireType);
    }
  }
  return { limit, today };
}

function encodeDayLimit(dl: AnkiDayLimit): Uint8Array {
  const sub = new ProtobufWriter();
  if (dl.limit !== 0) sub.writeUint32(1, dl.limit);
  if (dl.today !== 0) sub.writeUint32(2, dl.today);
  return sub.finish();
}

function decodeNormalDeckKind(
  reader: ProtobufReader,
): Extract<DecodedDeckKind, { kind: "normal" }> {
  let configId = 0;
  let extendNew = 0;
  let extendReview = 0;
  let description = "";
  let markdownDescription = false;
  let reviewLimit: number | null = null;
  let newLimit: number | null = null;
  let reviewLimitToday: AnkiDayLimit | null = null;
  let newLimitToday: AnkiDayLimit | null = null;
  let desiredRetention: number | null = null;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        configId = reader.readInt64Number();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        extendNew = reader.readUint32();
        break;
      case 3:
        expectWireType(3, wireType, 0);
        extendReview = reader.readUint32();
        break;
      case 4:
        expectWireType(4, wireType, 2);
        description = reader.readString();
        break;
      case 5:
        expectWireType(5, wireType, 0);
        markdownDescription = reader.readBool();
        break;
      case 6:
        expectWireType(6, wireType, 0);
        reviewLimit = reader.readUint32();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        newLimit = reader.readUint32();
        break;
      case 8:
        expectWireType(8, wireType, 2);
        reviewLimitToday = decodeDayLimit(reader.readSubReader());
        break;
      case 9:
        expectWireType(9, wireType, 2);
        newLimitToday = decodeDayLimit(reader.readSubReader());
        break;
      case 10:
        expectWireType(10, wireType, 5);
        desiredRetention = reader.readFloat32();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    kind: "normal",
    configId,
    extendNew,
    extendReview,
    description,
    markdownDescription,
    reviewLimit,
    newLimit,
    reviewLimitToday,
    newLimitToday,
    desiredRetention,
  };
}

function decodeFilteredSearchTerm(reader: ProtobufReader): AnkiFilteredSearchTerm {
  let search = "";
  let limit = 0;
  let order = 0;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 2);
        search = reader.readString();
        break;
      case 2:
        expectWireType(2, wireType, 0);
        limit = reader.readUint32();
        break;
      case 3:
        expectWireType(3, wireType, 0);
        order = reader.readInt32();
        break;
      default:
        reader.skipField(wireType);
    }
  }
  return { search, limit, order };
}

function decodeFilteredDeckKind(
  reader: ProtobufReader,
): Extract<DecodedDeckKind, { kind: "filtered" }> {
  let reschedule = false;
  const searchTerms: AnkiFilteredSearchTerm[] = [];
  const legacyDelays: number[] = [];
  let previewDelay = 0;
  let previewHardSecs = 0;
  let previewGoodSecs = 0;
  let previewAgainSecs = 0;

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        expectWireType(1, wireType, 0);
        reschedule = reader.readBool();
        break;
      case 2:
        expectWireType(2, wireType, 2);
        searchTerms.push(decodeFilteredSearchTerm(reader.readSubReader()));
        break;
      case 3:
        if (wireType === 2) {
          reader.readPackedFloats(legacyDelays);
        } else {
          expectWireType(3, wireType, 5);
          legacyDelays.push(reader.readFloat32());
        }
        break;
      case 4:
        expectWireType(4, wireType, 0);
        previewDelay = reader.readUint32();
        break;
      case 5:
        expectWireType(5, wireType, 0);
        previewHardSecs = reader.readUint32();
        break;
      case 6:
        expectWireType(6, wireType, 0);
        previewGoodSecs = reader.readUint32();
        break;
      case 7:
        expectWireType(7, wireType, 0);
        previewAgainSecs = reader.readUint32();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    kind: "filtered",
    reschedule,
    searchTerms,
    legacyDelays,
    previewDelay,
    previewHardSecs,
    previewGoodSecs,
    previewAgainSecs,
  };
}

export function decodeDeckKindContainer(bytes: Uint8Array): DecodedDeckKind {
  const reader = new ProtobufReader(bytes);
  let result: DecodedDeckKind | null = null;
  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1) {
      expectWireType(1, wireType, 2);
      result = decodeNormalDeckKind(reader.readSubReader());
    } else if (fieldNumber === 2) {
      expectWireType(2, wireType, 2);
      result = decodeFilteredDeckKind(reader.readSubReader());
    } else {
      reader.skipField(wireType);
    }
  }
  if (result === null) throw new ProtobufDecodeError("Deck kind is missing");
  return result;
}

export function encodeDeckKindContainer(kind: DecodedDeckKind): Uint8Array {
  const outer = new ProtobufWriter();
  if (kind.kind === "normal") {
    const sub = new ProtobufWriter();
    if (kind.configId !== 0) sub.writeInt64(1, kind.configId);
    if (kind.extendNew !== 0) sub.writeUint32(2, kind.extendNew);
    if (kind.extendReview !== 0) sub.writeUint32(3, kind.extendReview);
    if (kind.description.length > 0) sub.writeString(4, kind.description);
    if (kind.markdownDescription) sub.writeBool(5, true);
    if (kind.reviewLimit !== null) sub.writeUint32(6, kind.reviewLimit);
    if (kind.newLimit !== null) sub.writeUint32(7, kind.newLimit);
    if (kind.reviewLimitToday !== null) sub.writeBytes(8, encodeDayLimit(kind.reviewLimitToday));
    if (kind.newLimitToday !== null) sub.writeBytes(9, encodeDayLimit(kind.newLimitToday));
    if (kind.desiredRetention !== null) sub.writeFloat32(10, kind.desiredRetention);
    outer.writeBytes(1, sub.finish());
  } else {
    const sub = new ProtobufWriter();
    if (kind.reschedule) sub.writeBool(1, true);
    for (const term of kind.searchTerms) {
      const termWriter = new ProtobufWriter();
      if (term.search.length > 0) termWriter.writeString(1, term.search);
      if (term.limit !== 0) termWriter.writeUint32(2, term.limit);
      if (term.order !== 0) termWriter.writeInt32(3, term.order);
      sub.writeBytes(2, termWriter.finish());
    }
    if (kind.legacyDelays.length > 0) sub.writePackedFloats(3, kind.legacyDelays);
    if (kind.previewDelay !== 0) sub.writeUint32(4, kind.previewDelay);
    if (kind.previewHardSecs !== 0) sub.writeUint32(5, kind.previewHardSecs);
    if (kind.previewGoodSecs !== 0) sub.writeUint32(6, kind.previewGoodSecs);
    if (kind.previewAgainSecs !== 0) sub.writeUint32(7, kind.previewAgainSecs);
    outer.writeBytes(2, sub.finish());
  }
  return outer.finish();
}

// --- DeckConfig.Config (proto/anki/deck_config.proto) ---

export type DecodedDeckConfigBlob = Omit<AnkiDeckConfig, "id" | "name" | "modifiedSecs">;

function readRepeatedFloatField(reader: ProtobufReader, wireType: number, target: number[]): void {
  if (wireType === 2) {
    reader.readPackedFloats(target);
  } else {
    expectWireType(0, wireType, 5);
    target.push(reader.readFloat32());
  }
}

export function decodeDeckConfig(bytes: Uint8Array): DecodedDeckConfigBlob {
  const reader = new ProtobufReader(bytes);
  const learnSteps: number[] = [];
  const relearnSteps: number[] = [];
  const fsrsParams4: number[] = [];
  const easyDaysPercentages: number[] = [];
  const fsrsParams5: number[] = [];
  const fsrsParams6: number[] = [];

  let newPerDay = 0;
  let reviewsPerDay = 0;
  let initialEase = 0;
  let easyMultiplier = 0;
  let hardMultiplier = 0;
  let lapseMultiplier = 0;
  let intervalMultiplier = 0;
  let maximumReviewInterval = 0;
  let minimumLapseInterval = 0;
  let graduatingIntervalGood = 0;
  let graduatingIntervalEasy = 0;
  let newCardInsertOrder: "due" | "random" = "due";
  let leechAction: "suspend" | "tag_only" = "suspend";
  let leechThreshold = 0;
  let disableAutoplay = false;
  let capAnswerTimeToSecs = 0;
  let showTimer = false;
  let skipQuestionWhenReplayingAnswer = false;
  let buryNew = false;
  let buryReviews = false;
  let buryInterdayLearning = false;
  let newMix = 0;
  let interdayLearningMix = 0;
  let newCardSortOrder = 0;
  let reviewOrder = 0;
  let newCardGatherPriority = 0;
  let desiredRetention = 0;
  let historicalRetention = 0;
  let stopTimerOnAnswer = false;
  let waitForAudio = false;
  let ignoreRevlogsBeforeDate = "";

  while (reader.hasMore()) {
    const { fieldNumber, wireType } = reader.readTag();
    switch (fieldNumber) {
      case 1:
        readRepeatedFloatField(reader, wireType, learnSteps);
        break;
      case 2:
        readRepeatedFloatField(reader, wireType, relearnSteps);
        break;
      case 3:
        readRepeatedFloatField(reader, wireType, fsrsParams4);
        break;
      case 4:
        readRepeatedFloatField(reader, wireType, easyDaysPercentages);
        break;
      case 5:
        readRepeatedFloatField(reader, wireType, fsrsParams5);
        break;
      case 6:
        readRepeatedFloatField(reader, wireType, fsrsParams6);
        break;
      case 9:
        expectWireType(9, wireType, 0);
        newPerDay = reader.readUint32();
        break;
      case 10:
        expectWireType(10, wireType, 0);
        reviewsPerDay = reader.readUint32();
        break;
      case 11:
        expectWireType(11, wireType, 5);
        initialEase = reader.readFloat32();
        break;
      case 12:
        expectWireType(12, wireType, 5);
        easyMultiplier = reader.readFloat32();
        break;
      case 13:
        expectWireType(13, wireType, 5);
        hardMultiplier = reader.readFloat32();
        break;
      case 14:
        expectWireType(14, wireType, 5);
        lapseMultiplier = reader.readFloat32();
        break;
      case 15:
        expectWireType(15, wireType, 5);
        intervalMultiplier = reader.readFloat32();
        break;
      case 16:
        expectWireType(16, wireType, 0);
        maximumReviewInterval = reader.readUint32();
        break;
      case 17:
        expectWireType(17, wireType, 0);
        minimumLapseInterval = reader.readUint32();
        break;
      case 18:
        expectWireType(18, wireType, 0);
        graduatingIntervalGood = reader.readUint32();
        break;
      case 19:
        expectWireType(19, wireType, 0);
        graduatingIntervalEasy = reader.readUint32();
        break;
      case 20:
        expectWireType(20, wireType, 0);
        newCardInsertOrder = readBinaryEnum(reader, ["due", "random"], "new card order");
        break;
      case 21:
        expectWireType(21, wireType, 0);
        leechAction = readBinaryEnum(reader, ["suspend", "tag_only"], "leech action");
        break;
      case 22:
        expectWireType(22, wireType, 0);
        leechThreshold = reader.readUint32();
        break;
      case 23:
        expectWireType(23, wireType, 0);
        disableAutoplay = reader.readBool();
        break;
      case 24:
        expectWireType(24, wireType, 0);
        capAnswerTimeToSecs = reader.readUint32();
        break;
      case 25:
        expectWireType(25, wireType, 0);
        showTimer = reader.readBool();
        break;
      case 26:
        expectWireType(26, wireType, 0);
        skipQuestionWhenReplayingAnswer = reader.readBool();
        break;
      case 27:
        expectWireType(27, wireType, 0);
        buryNew = reader.readBool();
        break;
      case 28:
        expectWireType(28, wireType, 0);
        buryReviews = reader.readBool();
        break;
      case 29:
        expectWireType(29, wireType, 0);
        buryInterdayLearning = reader.readBool();
        break;
      case 30:
        expectWireType(30, wireType, 0);
        newMix = reader.readInt32();
        break;
      case 31:
        expectWireType(31, wireType, 0);
        interdayLearningMix = reader.readInt32();
        break;
      case 32:
        expectWireType(32, wireType, 0);
        newCardSortOrder = reader.readInt32();
        break;
      case 33:
        expectWireType(33, wireType, 0);
        reviewOrder = reader.readInt32();
        break;
      case 34:
        expectWireType(34, wireType, 0);
        newCardGatherPriority = reader.readInt32();
        break;
      case 37:
        expectWireType(37, wireType, 5);
        desiredRetention = reader.readFloat32();
        break;
      case 38:
        expectWireType(38, wireType, 0);
        stopTimerOnAnswer = reader.readBool();
        break;
      case 40:
        expectWireType(40, wireType, 5);
        historicalRetention = reader.readFloat32();
        break;
      case 44:
        expectWireType(44, wireType, 0);
        waitForAudio = reader.readBool();
        break;
      case 46:
        expectWireType(46, wireType, 2);
        ignoreRevlogsBeforeDate = reader.readString();
        break;
      default:
        reader.skipField(wireType);
    }
  }

  return {
    learnSteps,
    relearnSteps,
    fsrsParams4,
    fsrsParams5,
    fsrsParams6,
    easyDaysPercentages,
    newPerDay,
    reviewsPerDay,
    initialEase,
    easyMultiplier,
    hardMultiplier,
    lapseMultiplier,
    intervalMultiplier,
    maximumReviewInterval,
    minimumLapseInterval,
    graduatingIntervalGood,
    graduatingIntervalEasy,
    newCardInsertOrder,
    leechAction,
    leechThreshold,
    disableAutoplay,
    capAnswerTimeToSecs,
    showTimer,
    skipQuestionWhenReplayingAnswer,
    buryNew,
    buryReviews,
    buryInterdayLearning,
    newMix,
    interdayLearningMix,
    newCardSortOrder,
    reviewOrder,
    newCardGatherPriority,
    desiredRetention,
    historicalRetention,
    stopTimerOnAnswer,
    waitForAudio,
    ignoreRevlogsBeforeDate,
  };
}

export function encodeDeckConfig(config: DecodedDeckConfigBlob): Uint8Array {
  const writer = new ProtobufWriter();
  writer.writePackedFloats(1, config.learnSteps);
  writer.writePackedFloats(2, config.relearnSteps);
  writer.writePackedFloats(3, config.fsrsParams4);
  writer.writePackedFloats(4, config.easyDaysPercentages);
  writer.writePackedFloats(5, config.fsrsParams5);
  writer.writePackedFloats(6, config.fsrsParams6);
  writer.writeUint32(9, config.newPerDay);
  writer.writeUint32(10, config.reviewsPerDay);
  writer.writeFloat32(11, config.initialEase);
  writer.writeFloat32(12, config.easyMultiplier);
  writer.writeFloat32(13, config.hardMultiplier);
  writer.writeFloat32(14, config.lapseMultiplier);
  writer.writeFloat32(15, config.intervalMultiplier);
  writer.writeUint32(16, config.maximumReviewInterval);
  writer.writeUint32(17, config.minimumLapseInterval);
  writer.writeUint32(18, config.graduatingIntervalGood);
  writer.writeUint32(19, config.graduatingIntervalEasy);
  if (config.newCardInsertOrder === "random") writer.writeInt32(20, 1);
  if (config.leechAction === "tag_only") writer.writeInt32(21, 1);
  writer.writeUint32(22, config.leechThreshold);
  if (config.disableAutoplay) writer.writeBool(23, true);
  writer.writeUint32(24, config.capAnswerTimeToSecs);
  if (config.showTimer) writer.writeBool(25, true);
  if (config.skipQuestionWhenReplayingAnswer) writer.writeBool(26, true);
  if (config.buryNew) writer.writeBool(27, true);
  if (config.buryReviews) writer.writeBool(28, true);
  if (config.buryInterdayLearning) writer.writeBool(29, true);
  if (config.newMix !== 0) writer.writeInt32(30, config.newMix);
  if (config.interdayLearningMix !== 0) writer.writeInt32(31, config.interdayLearningMix);
  if (config.newCardSortOrder !== 0) writer.writeInt32(32, config.newCardSortOrder);
  if (config.reviewOrder !== 0) writer.writeInt32(33, config.reviewOrder);
  if (config.newCardGatherPriority !== 0) writer.writeInt32(34, config.newCardGatherPriority);
  writer.writeFloat32(37, config.desiredRetention);
  if (config.stopTimerOnAnswer) writer.writeBool(38, true);
  writer.writeFloat32(40, config.historicalRetention);
  writer.writeBool(44, config.waitForAudio);
  if (config.ignoreRevlogsBeforeDate.length > 0) {
    writer.writeString(46, config.ignoreRevlogsBeforeDate);
  }
  return writer.finish();
}
