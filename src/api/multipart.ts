import { randomBytes } from "node:crypto";

/** A file to upload. */
export interface UploadFile {
  readonly name: string;
  readonly content: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
}

/** The body of a multipart request and its Content-Type header. */
export interface MultipartBody {
  readonly contentType: string;
  readonly content: Uint8Array<ArrayBuffer>;
}

const ESCAPE = String.fromCharCode(0x1b);

function escapeParameter(text: string): string {
  return Array.from(text, (char) => {
    if (char === "\\") return "\\\\";
    if (char !== '"' && (char >= " " || char === ESCAPE)) return char;
    return `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");
}

/**
 * Builds the body of a multipart request, with the fields and the files in the order given.
 *
 * `FormData` is not used: Bun adds a charset to the content type of a text file, lowercases the type and changes the
 * line breaks in a value.
 */
export function multipartBody(
  data: Readonly<Record<string, string>>,
  files: Readonly<Record<string, UploadFile>>,
): MultipartBody {
  const boundary = randomBytes(16).toString("hex");
  const head = (name: string, rest: string): string =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${escapeParameter(name)}"${rest}\r\n\r\n`;
  const parts = Object.entries(data).map(([name, value]) => Buffer.from(`${head(name, "")}${value}\r\n`));
  for (const [name, { name: fileName, content, contentType }] of Object.entries(files)) {
    const rest = `; filename="${escapeParameter(fileName)}"\r\nContent-Type: ${contentType}`;
    parts.push(Buffer.from(head(name, rest)), Buffer.from(content.buffer, content.byteOffset, content.byteLength));
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, content: Buffer.concat(parts) };
}
