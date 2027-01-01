import { constants } from "node:os";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { endingSignals } from "./ending_signals.ts";
import { errorMessage } from "./errors.ts";
import { startHttpServer } from "./http_server.ts";
import { getLogger } from "./logger.ts";
import { createServer, exitCloseSteps } from "./server.ts";
import { finishWrites, warnOfRunningWrites } from "./tools/running_writes.ts";
import { type CloseStep, closeAll } from "./utils/cleanup.ts";

const logger = getLogger("cli");

const USAGE_EXIT_CODE = 2;
const SIGNAL_EXIT_CODE_BASE = 128;
const MAX_PORT = 65_535;

const DEFAULT_HTTP_HOST = "127.0.0.1";
const DEFAULT_HTTP_PORT = 9000;

const USAGE = `Usage: bun --no-env-file src/main.ts [options]

note-mcp MCP server

Options:
  -h, --help      Show this help message and exit
  --investigator  Enable investigator mode for API investigation
  --http          Use HTTP transport instead of stdio
  --host HOST     Host to bind HTTP server (default: ${DEFAULT_HTTP_HOST}). There is no authentication:
                  with a non-loopback address, any machine that can reach the port can create, edit
                  and publish articles and delete drafts with the saved session, and read files this
                  server's user can read (note_insert_attachment and note_create_from_file take paths
                  on this machine; investigator mode adds tools that open pages and write files), and
                  the Host check does not prevent it
  --port PORT     Port for HTTP transport (default: ${DEFAULT_HTTP_PORT})
`;

interface Options {
  readonly help: boolean;
  readonly investigator: boolean;
  readonly http: boolean;
  readonly host: string;
  readonly port: number;
}

/** @throws If an argument is unknown or the port is none */
function readOptions(args: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...args],
    options: {
      help: { type: "boolean", short: "h", default: false },
      investigator: { type: "boolean", default: false },
      http: { type: "boolean", default: false },
      host: { type: "string", default: DEFAULT_HTTP_HOST },
      port: { type: "string", default: String(DEFAULT_HTTP_PORT) },
    },
  });
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port > MAX_PORT) throw new Error(`Invalid value for --port: ${values.port}`);
  return { ...values, port };
}

/** Starts serving over stdin and stdout and returns the function that stops it. */
async function serveStdio(onEnd: () => void): Promise<() => Promise<void>> {
  const server = createServer();
  // The SDK does not notice that the client closed stdin
  process.stdin.once("end", onEnd).once("close", onEnd);
  // Without a listener, a client that left would end the process before it has closed what it opened
  process.stdout.on("error", onEnd);
  server.server.onclose = onEnd;
  server.server.onerror = (error) => logger.warning("Reading a message failed", error);
  // No limit, as the client is the one that started this process
  await server.connect(
    new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: Number.POSITIVE_INFINITY }),
  );
  return () => server.close();
}

async function serveHttp(options: Options): Promise<() => void> {
  // A missing setting is reported now instead of at the first request
  await createServer().close();
  const { url, close } = await startHttpServer(createServer, options);
  process.stderr.write(`note-mcp is listening on ${url}\n`);
  return close;
}

/** Ends this process as the signal does without a handler, so that its parent sees why it ended. */
async function endBySignal(signal: NodeJS.Signals): Promise<number> {
  if (process.platform !== "win32") {
    process.kill(process.pid, signal);
    await Bun.sleep(1_000);
  }
  return SIGNAL_EXIT_CODE_BASE + constants.signals[signal];
}

/**
 * Serves until the client closes stdin or a signal comes, then closes what the tools opened and waits for the saves that
 * are running. Stopping the server cancels the tools that only wait, such as for a login.
 *
 * A second signal ends the process at once, even if the closing hangs.
 *
 * @param closeSteps Returns the steps to run at the end
 * @throws If the server cannot start, or the closing fails without a signal
 */
async function serve(options: Options, closeSteps: () => CloseStep[]): Promise<number> {
  const ended = Promise.withResolvers<void>();
  const signals = endingSignals();
  let received: NodeJS.Signals | null = null;
  const removeHandlers = (): void => {
    for (const name of signals) process.off(name, interrupt);
  };
  const interrupt = (signal: NodeJS.Signals): void => {
    received = signal;
    removeHandlers();
    ended.resolve();
  };
  for (const name of signals) process.on(name, interrupt);

  let stop: () => void;
  try {
    stop = options.http ? await serveHttp(options) : await serveStdio(ended.resolve);
  } catch (error) {
    removeHandlers();
    throw error;
  }
  await ended.promise;
  warnOfRunningWrites();
  let failure: unknown;
  try {
    // The saves come last: they need nothing that is closed, and go on while it is
    await closeAll([["Stopping the server", stop], ...closeSteps(), ["Finishing the running tools", finishWrites]]);
  } catch (error) {
    failure = error;
  }
  if (received !== null) {
    if (failure !== undefined) logger.error(`Closing the resources on ${received} failed`, failure);
    return await endBySignal(received);
  }
  if (failure !== undefined) throw failure;
  return 0;
}

/**
 * Runs the MCP server with the arguments of the command line.
 *
 * @param closeSteps Returns the steps to run when the server stops
 * @returns The exit code
 */
export async function run(args: readonly string[], closeSteps: () => CloseStep[] = exitCloseSteps): Promise<number> {
  let options: Options;
  try {
    options = readOptions(args);
  } catch (error) {
    process.stderr.write(`${USAGE}\nError: ${errorMessage(error)}\n`);
    return USAGE_EXIT_CODE;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (options.investigator) process.env.INVESTIGATOR_MODE = "1";
  try {
    return await serve(options, closeSteps);
  } catch (error) {
    logger.error("The server failed", error);
    return 1;
  }
}
