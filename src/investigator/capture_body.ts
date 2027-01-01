/** A header line: its name and its value. */
export type HeaderLine = [name: string, value: string];

/** A body, or a part of it, as text or as its bytes in base64. */
export interface EncodedBody {
  readonly body: string;
  readonly body_encoding: "text" | "base64";
}

const CHARSET_PATTERN = /;\s*charset\s*=\s*["']?([^"';\s]+)/i;
const BOUNDARY_PATTERN = /^multipart\/.*;\s*boundary\s*=\s*"?([^";]+)/i;
export const METHODS_WITHOUT_BODY: ReadonlySet<string> = new Set(["GET", "HEAD"]);

function decode(bytes: Uint8Array, charset: string): string | null {
  try {
    return new TextDecoder(charset, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Returns a body as text if it can be read as text, and as base64 otherwise.
 *
 * UTF-8 is tried before the charset of the content type: Chrome gives a text response in UTF-8 whatever its charset.
 */
export function encodeBody(bytes: Uint8Array, contentType: string | null): EncodedBody {
  const charset = CHARSET_PATTERN.exec(contentType ?? "")?.[1];
  const text = decode(bytes, "utf-8") ?? (charset === undefined ? null : decode(bytes, charset));
  if (text !== null) return { body: text, body_encoding: "text" };
  return { body: Buffer.from(bytes).toString("base64"), body_encoding: "base64" };
}

/** Returns the value of the first header with a name, ignoring case, or null. */
export function headerValue(headers: readonly HeaderLine[], name: string): string | null {
  return headers.find(([header]) => header.toLowerCase() === name)?.[1] ?? null;
}

/** Returns the text that separates the parts of a multipart body, which is another one for each form, or null. */
export function multipartBoundary(contentType: string | null): string | null {
  return BOUNDARY_PATTERN.exec(contentType ?? "")?.[1] ?? null;
}

/** Returns the length a message declares for its body, or null if it declares none. */
export function contentLength(headers: readonly HeaderLine[]): number | null {
  const value = headerValue(headers, "content-length");
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}
