import { closeSync, constants, openSync, readFileSync, writeSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { errorMessage, errorTypeName } from "../errors.ts";
import { replaceWithPrivateFile } from "../utils/private_file.ts";
import { CaptureError } from "./capture_error.ts";

const FORMAT = "note-mcp-capture";
const VERSION = 1;
const NEWLINE = 0x0a;

const formatSchema = z.object({ format: z.literal(FORMAT), version: z.int() });

/** A body, whole unless `body_missing` tells why it may not be. Without one, there is always a reason. */
const bodySchema = z.union([
  z.object({ body: z.string(), body_encoding: z.enum(["text", "base64"]), body_missing: z.string().optional() }),
  z.object({ body: z.null(), body_encoding: z.null(), body_missing: z.string() }),
]);

const headersSchema = z.object({
  headers: z.array(z.tuple([z.string(), z.string()])),
  headers_missing: z.string().optional(),
});

const messagesSchema = z.object({
  messages: z.array(z.object({ from_client: z.boolean(), at: z.string() }).and(bodySchema)),
  messages_missing: z.string().optional(),
});

const entrySchema = z.object({
  id: z.int(),
  kind: z.enum(["http", "websocket"]),
  started_at: z.string(),
  finished_at: z.string().optional(),
  redirected_from: z.object({ id: z.int().optional(), url: z.string() }).optional(),
  served_from: z.enum(["network", "cache", "service_worker"]).optional(),
  request: headersSchema.extend({ method: z.string(), url: z.string() }).and(bodySchema),
  response: headersSchema.extend({ status_code: z.int(), reason: z.string() }).and(bodySchema).optional(),
  failure: z.string().optional(),
  ...messagesSchema.partial().shape,
});

export type BodyFields = z.infer<typeof bodySchema>;
export type HeaderFields = z.infer<typeof headersSchema>;
export type MessageFields = z.infer<typeof messagesSchema>;

/**
 * One request with what came back, or one WebSocket with its messages.
 *
 * `response` is absent if none came, and `failure` is there if the request failed, which may be after the response
 * began. `redirected_from` names the request whose redirect caused this one, whose entry may be filtered out.
 */
export type CaptureEntry = z.infer<typeof entrySchema>;

/** Where a response came from. Only `network` ones were sent by the server for this request. */
export type ServedFrom = NonNullable<CaptureEntry["served_from"]>;

/** The entries of a capture file, and whether its last line is cut, as after a crash while it was written. */
export interface CaptureFileContent {
  readonly entries: readonly CaptureEntry[];
  readonly truncated: boolean;
}

class CaptureFormatError extends Error {
  override readonly name = "CaptureFormatError";
}

/** Writes a capture file: a line that names the format, then one line of JSON per entry. */
export class CaptureFileWriter {
  #descriptor: number | null;

  private constructor(
    readonly path: string,
    descriptor: number,
  ) {
    this.#descriptor = descriptor;
  }

  /**
   * Creates the file, replacing an existing one. Only its owner may use it: the traffic holds login cookies and passwords.
   *
   * @throws CaptureError if it cannot be created; an existing file is then left as it was
   */
  static async create(path: string): Promise<CaptureFileWriter> {
    try {
      await mkdir(dirname(path), { recursive: true });
      await replaceWithPrivateFile(path, async (file) => {
        await file.writeFile(`${JSON.stringify({ format: FORMAT, version: VERSION })}\n`);
      });
      return new CaptureFileWriter(path, openSync(path, constants.O_WRONLY | constants.O_APPEND));
    } catch (error) {
      throw new CaptureError(`Could not create the capture file ${path}: ${errorMessage(error)}`, { cause: error });
    }
  }

  /** Writes an entry before it returns, so that a crash loses none that was appended. */
  append(entry: CaptureEntry): void {
    if (this.#descriptor === null) throw new Error("The capture file is closed");
    const line = Buffer.from(`${JSON.stringify(entry)}\n`);
    for (let written = 0; written < line.length; ) written += writeSync(this.#descriptor, line, written);
  }

  close(): void {
    const descriptor = this.#descriptor;
    this.#descriptor = null;
    if (descriptor !== null) closeSync(descriptor);
  }
}

function parseJson(line: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
}

function requireFormat(line: Uint8Array): void {
  let value: unknown;
  try {
    value = parseJson(line);
  } catch {
    value = undefined;
  }
  const format = formatSchema.safeParse(value);
  if (!format.success) {
    throw new CaptureFormatError("It is not a capture of this version (.flow files of mitmproxy cannot be read)");
  }
  if (format.data.version !== VERSION) {
    throw new CaptureFormatError(`Version ${format.data.version} of the format is not supported`);
  }
}

function parseEntry(line: Uint8Array, number: number): CaptureEntry {
  let value: unknown;
  try {
    value = parseJson(line);
  } catch (error) {
    throw new CaptureFormatError(`Line ${number} is not JSON`, { cause: error });
  }
  const entry = entrySchema.safeParse(value);
  if (entry.success) return entry.data;
  const problems = entry.error.issues.map((issue) => `${issue.path.join(".")} (${issue.code})`);
  throw new CaptureFormatError(`Line ${number} is not an entry: ${problems.join(", ")}`);
}

function isJson(line: Uint8Array): boolean {
  try {
    parseJson(line);
    return true;
  } catch {
    return false;
  }
}

function parseCapture(content: Buffer): CaptureFileContent {
  const lines: Uint8Array[] = [];
  let start = 0;
  for (let end = content.indexOf(NEWLINE); end !== -1; end = content.indexOf(NEWLINE, start)) {
    lines.push(content.subarray(start, end));
    start = end + 1;
  }
  const rest = content.subarray(start);
  const truncated = rest.length > 0 && lines.length > 0 && !isJson(rest);
  if (rest.length > 0 && !truncated) lines.push(rest);

  const [format, ...entries] = lines;
  requireFormat(format ?? new Uint8Array());
  return { entries: entries.map((line, index) => parseEntry(line, index + 2)), truncated };
}

/**
 * Reads a capture file.
 *
 * @throws CaptureError if the file cannot be opened, or a line other than a cut last one is not as written
 */
export function readCaptureFile(path: string): CaptureFileContent {
  try {
    return parseCapture(readFileSync(path));
  } catch (error) {
    throw new CaptureError(`Failed reading ${path}: ${errorTypeName(error)}: ${errorMessage(error)}`, { cause: error });
  }
}
