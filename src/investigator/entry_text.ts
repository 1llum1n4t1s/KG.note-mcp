import { headerValue } from "./capture_body.ts";
import type { BodyFields, CaptureEntry, HeaderFields } from "./capture_file.ts";

const INDENT = "    ";
/** Those of a recorded body could change what the terminal shows. */
const CONTROL_CHARACTERS = /(?![\t\n])\p{Cc}/gu;

function indented(text: string): string[] {
  return text.split(/\r?\n/).map((line) => `${INDENT}${line}`.trimEnd());
}

function bodySize({ body, body_encoding, body_missing }: BodyFields): string {
  if (body === null) return "body not recorded";
  const size = Buffer.byteLength(body, body_encoding === "base64" ? "base64" : "utf8");
  return `${size}b${body_missing === undefined ? "" : ", may be incomplete"}`;
}

function bodyLines(message: BodyFields, contentType: string | null): string[] {
  const { body, body_encoding, body_missing } = message;
  const lines: string[] = [];
  if (body_missing !== undefined) {
    lines.push(`${INDENT}(${body === null ? "body not recorded" : "body may be incomplete"}: ${body_missing})`);
  }
  if (!body) return lines;
  if (body_encoding === "text") return [...lines, ...indented(body)];
  // The text fields of an upload are shown, and the bytes of its files as replacement characters
  if (contentType?.toLowerCase().startsWith("multipart/")) {
    return [...lines, `${INDENT}(not all text)`, ...indented(Buffer.from(body, "base64").toString("utf8"))];
  }
  return [...lines, `${INDENT}(base64)`, `${INDENT}${body}`];
}

function messageLines(message: BodyFields & HeaderFields): string[] {
  const headers = message.headers.map(([name, value]) => `${INDENT}${name}: ${value}`);
  if (message.headers_missing !== undefined) {
    headers.push(`${INDENT}(some headers not recorded: ${message.headers_missing})`);
  }
  const body = bodyLines(message, headerValue(message.headers, "content-type"));
  return body.length === 0 ? headers : [...headers, "", ...body];
}

function responseLine(entry: CaptureEntry, response: NonNullable<CaptureEntry["response"]>): string {
  const status = [response.status_code, response.reason, bodySize(response)].filter((part) => part !== "").join(" ");
  const sent = entry.served_from === undefined || entry.served_from === "network";
  return ` << ${status}${sent ? "" : ` (from ${entry.served_from?.replace("_", " ")})`}`;
}

/** Returns what analyze shows of an entry, and searches with --pattern. */
export function entryText(entry: CaptureEntry, showBody: boolean): string {
  const { request, response, failure, messages, messages_missing } = entry;
  const lines = [`${request.method} ${request.url}`];
  if (showBody) lines.push(...messageLines(request));
  if (response !== undefined) {
    lines.push(responseLine(entry, response));
    if (showBody) lines.push(...messageLines(response));
  }
  if (failure !== undefined) lines.push(` << ${failure}`);
  if (entry.finished_at === undefined) lines.push(" << not finished when the capture stopped");
  for (const message of messages ?? []) {
    const kind = { base64: " binary", text: " text", unknown: "" }[message.body_encoding ?? "unknown"];
    lines.push(` ${message.from_client ? "->" : "<-"} WebSocket${kind} message ${bodySize(message)}`);
    if (showBody) lines.push(...bodyLines(message, null));
  }
  if (messages_missing !== undefined) lines.push(` (some messages may be missing: ${messages_missing})`);
  return `${lines.join("\n")}\n`.replace(CONTROL_CHARACTERS, "\ufffd");
}
