import { constants } from "node:os";
import { parseArgs } from "node:util";
import { endingSignals } from "../ending_signals.ts";
import { errorMessage } from "../errors.ts";
import { isMissing } from "../utils/files.ts";
import { replaceWithPrivateFile } from "../utils/private_file.ts";
import { CaptureError } from "./capture_error.ts";
import { type CaptureFileContent, readCaptureFile } from "./capture_file.ts";
import { type CaptureRunOptions, runCaptureSession, truncatedMessage } from "./core.ts";
import { entryText } from "./entry_text.ts";
import { matchesDomain } from "./filters.ts";

const SIGNAL_EXIT_CODE_BASE = 128;
const USAGE_EXIT_CODE = 2;

const USAGE = `note.com API investigation tool - capture and analyze HTTP traffic

Usage: bun --no-env-file src/investigator/main.ts <command> [options]

Commands:
  capture             Open a browser and record its HTTP traffic until every tab is closed
    -o, --output      Capture file, replaced if it exists (default: traffic.jsonl)
    -u, --url         URL to open first (default: https://note.com)
    -d, --domain      Record only the hosts that contain this text (e.g. note.com)
        --no-session  Do not restore the saved session
  analyze <file>      Show the requests of a capture file
    -p, --pattern     Only those whose shown text matches this regular expression, ignoring case
                      (headers and bodies are shown only with --body)
    -d, --domain      Only the hosts that contain this text
    -m, --method      Only this HTTP method, ignoring case
    -b, --body        Show headers and bodies too
  export <file>       Write the requests of a capture file to a JSON file
    -o, --output      JSON file, replaced if it exists (default: traffic.json)
    -d, --domain      Only the hosts that contain this text
`;

class UsageError extends Error {
  override readonly name = "UsageError";
}

/** What the commands call, replaced in the tests. */
export interface CliDependencies {
  readonly runCaptureSession: (options: CaptureRunOptions) => Promise<void>;
}

function print(line = ""): void {
  process.stdout.write(`${line}\n`);
}

function printError(line: string): void {
  process.stderr.write(`${line}\n`);
}

function requireFileArgument(positionals: readonly string[]): string {
  const [file, ...rest] = positionals;
  if (file === undefined) throw new UsageError("Missing argument 'FILE'");
  if (rest.length > 0) throw new UsageError(`Unexpected argument: ${rest.join(" ")}`);
  return file;
}

/** Runs work until a signal that ends the process aborts it; a second one ends the process, even if the work hangs. */
async function untilInterrupted(work: (signal: AbortSignal) => Promise<void>): Promise<NodeJS.Signals | null> {
  const controller = new AbortController();
  const interrupts = endingSignals();
  let received: NodeJS.Signals | null = null;
  const removeHandlers = (): void => {
    for (const name of interrupts) process.off(name, interrupt);
  };
  const interrupt = (name: NodeJS.Signals): void => {
    received = name;
    removeHandlers();
    controller.abort();
  };
  for (const name of interrupts) process.on(name, interrupt);
  try {
    await work(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
  } finally {
    removeHandlers();
  }
  return received;
}

async function capture(args: string[], dependencies: CliDependencies): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      output: { type: "string", short: "o", default: "traffic.jsonl" },
      url: { type: "string", short: "u", default: "https://note.com" },
      domain: { type: "string", short: "d" },
      "no-session": { type: "boolean", default: false },
    },
  });
  const { output, url, domain, "no-session": noSession } = values;

  print("🔍 Starting traffic capture...");
  print(`   Output: ${output}`);
  if (domain) print(`   Domain filter: ${domain}`);
  print(`   Session restore: ${noSession ? "disabled" : "enabled"}`);
  print();
  print("📋 Instructions:");
  const instructions = [
    "Chrome will open, and its traffic is recorded",
    ...(noSession ? [] : ["If logged in, session will be restored automatically"]),
    "If auto-navigation fails, manually enter the URL",
    "Perform the actions you want to investigate",
    "Wait until the last responses have come, then close the browser",
  ];
  for (const [index, instruction] of instructions.entries()) print(`   ${index + 1}. ${instruction}`);
  print();

  let interruptedBy: NodeJS.Signals | null;
  try {
    interruptedBy = await untilInterrupted((signal) =>
      dependencies.runCaptureSession({ output, initialUrl: url, domain, restoreSession: !noSession, signal }),
    );
  } catch (error) {
    if (!(error instanceof CaptureError)) throw error;
    printError(`❌ Error: ${error.message}`);
    return 1;
  }
  if (interruptedBy !== null) {
    print("\n⚠️  Capture interrupted");
    return SIGNAL_EXIT_CODE_BASE + constants.signals[interruptedBy];
  }
  print(`✅ Capture saved to: ${output}`);
  print();
  print("Next steps:");
  print(`  bun --no-env-file src/investigator/main.ts analyze ${output}`);
  return 0;
}

function readOrReport(file: string): CaptureFileContent | null {
  try {
    return readCaptureFile(file);
  } catch (error) {
    if (!(error instanceof CaptureError)) throw error;
    printError(`❌ ${error.message}`);
    return null;
  }
}

function reportTruncation(file: string, { entries, truncated }: CaptureFileContent): number {
  if (!truncated) return 0;
  printError(`⚠️  ${truncatedMessage(file, entries.length)}`);
  return 1;
}

function analyze(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      pattern: { type: "string", short: "p" },
      domain: { type: "string", short: "d" },
      method: { type: "string", short: "m" },
      body: { type: "boolean", short: "b", default: false },
    },
  });
  const file = requireFileArgument(positionals);
  if (isMissing(file)) {
    printError(`❌ File not found: ${file}`);
    return 1;
  }
  const { pattern, domain, method, body } = values;
  print(`📊 Analyzing: ${file}`);
  if (pattern) print(`   Pattern: ${pattern}`);
  if (domain) print(`   Domain: ${domain}`);
  if (method) print(`   Method: ${method}`);
  print();

  let regex: RegExp | null = null;
  try {
    if (pattern) regex = new RegExp(pattern, "im");
  } catch (error) {
    printError(`❌ Invalid --pattern '${pattern}': ${errorMessage(error)}`);
    return 1;
  }

  const content = readOrReport(file);
  if (content === null) return 1;
  const texts = content.entries
    .filter(({ request }) => !domain || matchesDomain(request.url, domain))
    .filter(({ request }) => !method || request.method.toUpperCase() === method.toUpperCase())
    .map((entry) => entryText(entry, body))
    .filter((text) => regex === null || regex.test(text));

  if (texts.length === 0) {
    print("No matching requests found.");
  } else {
    print(`Found ${texts.length} matching request(s):\n`);
    process.stdout.write(texts.join(""));
  }
  return reportTruncation(file, content);
}

async function exportCapture(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o", default: "traffic.json" },
      domain: { type: "string", short: "d" },
    },
  });
  const file = requireFileArgument(positionals);
  if (isMissing(file)) {
    printError(`❌ File not found: ${file}`);
    return 1;
  }
  const { output, domain } = values;
  print(`📤 Exporting: ${file} -> ${output}`);

  const content = readOrReport(file);
  if (content === null) return 1;
  const entries = content.entries.filter(({ request }) => !domain || matchesDomain(request.url, domain));
  await replaceWithPrivateFile(output, async (out) => {
    await out.writeFile(JSON.stringify(entries, null, 2));
  });
  print(`✅ Exported ${entries.length} request(s) to: ${output}`);
  return reportTruncation(file, content);
}

function isUsageError(error: unknown): error is Error {
  if (error instanceof UsageError) return true;
  return error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_");
}

async function runCommand(args: readonly string[], dependencies: CliDependencies): Promise<number> {
  const [command, ...rest] = args;
  switch (command) {
    case "capture":
      return await capture(rest, dependencies);
    case "analyze":
      return analyze(rest);
    case "export":
      return await exportCapture(rest);
    case undefined:
      throw new UsageError("Missing command");
    default:
      throw new UsageError(`No such command '${command}'`);
  }
}

/**
 * Runs the command line of the investigator.
 *
 * @param args The arguments after the script: capture, analyze or export, and its options
 * @returns The exit code: 0, 1 for a failure, 2 for wrong arguments, and 128 plus the signal that ended a capture
 */
export async function run(
  args: readonly string[],
  dependencies: CliDependencies = { runCaptureSession },
): Promise<number> {
  if (args.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    return await runCommand(args, dependencies);
  } catch (error) {
    if (!isUsageError(error)) throw error;
    printError(`❌ ${error.message}\n\n${USAGE}`);
    return USAGE_EXIT_CODE;
  }
}
