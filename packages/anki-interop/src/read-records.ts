import type { Database } from "bun:sqlite";
import { ProtobufDecodeError } from "./protobuf";
import type { AnkiReadDiagnostic } from "./types";

export type RecordFields = Record<string, unknown>;
type DiagnosticSource = Pick<AnkiReadDiagnostic, "code" | "entityKind">;

export class MalformedRecord extends Error {}

export function object(value: unknown, name: string): RecordFields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MalformedRecord(`${name} must be an object`);
  }
  return value as RecordFields;
}

export function json(text: string): unknown {
  try {
    return JSON.parse(text, (_key, value, context?: { source?: string }) => {
      const source = context?.source;
      return typeof value === "number" &&
        !Number.isSafeInteger(value) &&
        source &&
        /^-?\d+$/.test(source)
        ? BigInt(source)
        : value;
    });
  } catch {
    throw new MalformedRecord("Invalid JSON");
  }
}

export function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new MalformedRecord(`${name} must be an array`);
  return value;
}

export function integer(value: unknown, name: string): number {
  const number = typeof value === "bigint" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number)) {
    throw new MalformedRecord(`${name} must be a safe integer`);
  }
  return number;
}

export function legacyInteger(value: unknown, name: string): number {
  return integer(typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value, name);
}

export function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new MalformedRecord(`${name} must be a finite number`);
  }
  return value;
}

export function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw new MalformedRecord(`${name} must be text`);
  return value;
}

export function nonemptyText(value: unknown, name: string): string {
  const string = text(value, name);
  if (!string.trim()) throw new MalformedRecord(`${name} must not be empty`);
  return string;
}

export function bytes(value: unknown, name: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new MalformedRecord(`${name} must be a blob`);
  return value;
}

export function boolean(value: unknown, name: string): boolean {
  if (value !== true && value !== false && value !== 1 && value !== 0) {
    throw new MalformedRecord(`${name} must be a boolean`);
  }
  return value === true || value === 1;
}

export function oneOf<const T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  const item = allowed.find((item) => item === value);
  if (item === undefined) throw new MalformedRecord(`Unknown ${name}`);
  return item;
}

export function parseRecord<T>(
  diagnostics: AnkiReadDiagnostic[],
  source: DiagnosticSource,
  entityId: unknown,
  parse: () => T,
): T | undefined {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof MalformedRecord) && !(error instanceof ProtobufDecodeError)) throw error;
    diagnostics.push({
      ...source,
      ...(typeof entityId === "number" ||
      typeof entityId === "bigint" ||
      typeof entityId === "string"
        ? { entityId: String(entityId) }
        : {}),
      severity: "error",
      message: error.message,
    });
    return undefined;
  }
}

export function readRows<T>(
  db: Database,
  query: string,
  diagnostics: AnkiReadDiagnostic[],
  source: DiagnosticSource,
  parse: (row: RecordFields) => T,
  key = "id",
): T[] {
  const records: T[] = [];
  for (const row of db.query<RecordFields, []>(query).iterate()) {
    const record = parseRecord(diagnostics, source, row[key], () => parse(row));
    if (record !== undefined) records.push(record);
  }
  return records;
}
