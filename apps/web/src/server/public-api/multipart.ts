/**
 * A small `multipart/form-data` (RFC 7578) parser for bodies already read with a byte
 * cap (`readBoundedBody`). It keeps each part's declared `Content-Type`, which Bun's
 * `Request.formData()` replaces with a guess from the filename extension, and returns
 * part bodies as views into the request bytes instead of copies.
 */

export interface MultipartPart {
  /** The `Content-Disposition` `name`. */
  readonly name: string;
  /** The `Content-Disposition` filename, or null for a plain field. */
  readonly filename: string | null;
  /** The part's own `Content-Type`, or null when it sent none. */
  readonly contentType: string | null;
  readonly body: Uint8Array;
}

const MAX_PART_HEADER_BYTES = 16 * 1024;
const CRLF = Buffer.from("\r\n");
const HEADER_END = Buffer.from("\r\n\r\n");
const DASH_DASH = Buffer.from("--");
const BOUNDARY_CHARS = /^[0-9A-Za-z'()+_,\-./:=? ]{0,69}[0-9A-Za-z'()+_,\-./:=?]$/;

/** Parameters after the first `;` of a header value; quoted strings may contain `;`. */
function headerParameters(value: string): Map<string, string> {
  const parameters = new Map<string, string>();
  const pattern = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;
  for (const match of value.matchAll(pattern)) {
    const name = (match[1] ?? "").toLowerCase();
    const raw = (match[2] ?? "").trim();
    const unquoted = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
    if (!parameters.has(name)) parameters.set(name, unquoted);
  }
  return parameters;
}

/** The boundary of a `multipart/form-data` `Content-Type`, or null for any other type. */
export function multipartBoundary(contentType: string | null): string | null {
  if (!contentType) return null;
  const mediaType = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (mediaType !== "multipart/form-data") return null;
  const boundary = headerParameters(contentType).get("boundary");
  return boundary !== undefined && BOUNDARY_CHARS.test(boundary) ? boundary : null;
}

/**
 * The filename from `Content-Disposition` parameters. An RFC 8187 `filename*` wins over
 * `filename`, whose `%22`, `%0D`, and `%0A` escapes (as browsers send them) are decoded.
 */
function dispositionFilename(parameters: Map<string, string>): string | null | undefined {
  const extended = parameters.get("filename*");
  if (extended !== undefined) {
    const match = /^utf-8'[^']*'(.*)$/i.exec(extended);
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1] ?? "");
    } catch {
      return undefined;
    }
  }
  const filename = parameters.get("filename");
  if (filename === undefined) return null;
  return filename.replace(/%(22|0D|0A)/gi, (encoded) =>
    String.fromCharCode(Number.parseInt(encoded.slice(1), 16)),
  );
}

function parsePartHeaders(text: string): Omit<MultipartPart, "body"> | null {
  let disposition: string | undefined;
  let contentType: string | null = null;
  for (const line of text.split("\r\n")) {
    if (line === "") continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return null;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === "content-disposition") disposition = value;
    else if (name === "content-type") contentType = value;
  }
  if (!disposition || (disposition.split(";")[0] ?? "").trim().toLowerCase() !== "form-data") {
    return null;
  }
  const parameters = headerParameters(disposition);
  const name = parameters.get("name");
  const filename = dispositionFilename(parameters);
  if (name === undefined || filename === undefined) return null;
  return { name, filename, contentType };
}

function startsWithAt(bytes: Buffer, prefix: Buffer, offset: number): boolean {
  return bytes.subarray(offset, offset + prefix.byteLength).equals(prefix);
}

/**
 * Splits a complete `multipart/form-data` body into its parts, in order. Returns null when
 * the body is not well-formed (no opening or closing delimiter, a part without a
 * `form-data` `Content-Disposition` naming it, or oversized part headers).
 */
export function parseMultipartFormData(body: Uint8Array, boundary: string): MultipartPart[] | null {
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const dashBoundary = Buffer.from(`--${boundary}`);
  const delimiter = Buffer.concat([CRLF, dashBoundary]);
  const decoder = new TextDecoder();

  let position: number;
  if (startsWithAt(bytes, dashBoundary, 0)) {
    position = dashBoundary.byteLength;
  } else {
    // Anything before the first delimiter is a preamble and is ignored.
    const first = bytes.indexOf(delimiter);
    if (first === -1) return null;
    position = first + delimiter.byteLength;
  }

  const parts: MultipartPart[] = [];
  for (;;) {
    if (startsWithAt(bytes, DASH_DASH, position)) return parts;
    while (bytes[position] === 0x20 || bytes[position] === 0x09) position += 1;
    if (!startsWithAt(bytes, CRLF, position)) return null;
    position += CRLF.byteLength;

    let headerText = "";
    let bodyStart: number;
    if (startsWithAt(bytes, CRLF, position)) {
      bodyStart = position + CRLF.byteLength;
    } else {
      const headerEnd = bytes.indexOf(HEADER_END, position);
      if (headerEnd === -1 || headerEnd - position > MAX_PART_HEADER_BYTES) return null;
      headerText = decoder.decode(bytes.subarray(position, headerEnd));
      bodyStart = headerEnd + HEADER_END.byteLength;
    }

    const next = bytes.indexOf(delimiter, bodyStart);
    if (next === -1) return null;
    const headers = parsePartHeaders(headerText);
    if (!headers) return null;
    parts.push({ ...headers, body: bytes.subarray(bodyStart, next) });
    position = next + delimiter.byteLength;
  }
}
