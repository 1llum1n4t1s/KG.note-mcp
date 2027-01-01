import { notesOf } from "./errors.ts";
import { withoutUrlQueries } from "./utils/urls.ts";

export type LogLevel = "debug" | "info" | "warning" | "error";

export interface LogRecord {
  readonly level: LogLevel;
  readonly logger: string;
  readonly message: string;
  /** The message followed by the error with its notes, stack and causes. */
  readonly text: string;
}

export type LogSink = (record: LogRecord) => void;

/** Logs of one module. The error, if given, is logged with its notes, stack and causes. */
export interface Logger {
  debug(message: string, error?: unknown): void;
  info(message: string, error?: unknown): void;
  warning(message: string, error?: unknown): void;
  error(message: string, error?: unknown): void;
}

function writeToStderr(record: LogRecord): void {
  if (record.level === "warning" || record.level === "error") process.stderr.write(`${record.text}\n`);
}

let sink: LogSink = writeToStderr;

/**
 * Sends the log records to another sink than stderr, which shows warnings and errors only.
 *
 * @returns A function that puts the previous sink back
 */
export function setLogSink(next: LogSink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

function formatError(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  for (let current = error; current !== undefined && !seen.has(current); ) {
    seen.add(current);
    if (!(current instanceof Error)) {
      parts.push(String(current));
      break;
    }
    const frames = (current.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
    parts.push([`${current.name}: ${current.message}`, ...notesOf(current), ...frames].join("\n"));
    current = current.cause;
  }
  return parts.join("\nCaused by: ");
}

/**
 * Returns the logger of a module, which never writes to stdout because that carries the MCP messages.
 *
 * The queries of the URLs in the message and in the error are left out: they may hold a token.
 */
export function getLogger(name: string): Logger {
  function log(level: LogLevel, message: string, error?: unknown): void {
    const text = error === undefined ? message : `${message}\n${formatError(error)}`;
    sink({ level, logger: name, message: withoutUrlQueries(message), text: withoutUrlQueries(text) });
  }
  return {
    debug: (message, error) => log("debug", message, error),
    info: (message, error) => log("info", message, error),
    warning: (message, error) => log("warning", message, error),
    error: (message, error) => log("error", message, error),
  };
}
