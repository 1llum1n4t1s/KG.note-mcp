import { type LogRecord, setLogSink } from "../../src/logger.ts";
import { afterTest } from "./after_test.ts";

/** The log records since `captureLogs`. */
export interface CapturedLogs {
  readonly records: readonly LogRecord[];
  /** All of them as they are written, with the errors. */
  readonly text: string;
}

/** Keeps the log records instead of writing them, until the test ends. */
export function captureLogs(): CapturedLogs {
  const records: LogRecord[] = [];
  afterTest(setLogSink((record) => records.push(record)));
  return {
    records,
    get text(): string {
      return records.map((record) => record.text).join("\n");
    },
  };
}
