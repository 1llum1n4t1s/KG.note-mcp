import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { run } from "../../src/cli.ts";
import * as httpServer from "../../src/http_server.ts";
import type { CloseStep } from "../../src/utils/cleanup.ts";
import { setEnv } from "../helpers/after_test.ts";
import { captureOutput } from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";

beforeEach(() => setEnv("INVESTIGATOR_MODE", undefined));

const noSteps = (): CloseStep[] => [];

describe("--http", () => {
  /** Issue #309 */
  test.each([
    [[], "127.0.0.1", 9000],
    [["--host", "0.0.0.0", "--port", "80"], "0.0.0.0", 80],
  ])("listens at the given address, and on this computer only without one: %j", async (args, host, port) => {
    const start = spyOn(httpServer, "startHttpServer").mockRejectedValue(new Error("in use"));
    const logs = captureLogs();

    expect(await run(["--http", ...args], noSteps)).toBe(1);

    expect(start.mock.calls[0]?.[1]).toMatchObject({ host, port });
    expect(logs.text).toContain("Error: in use");
    expect(process.listenerCount("SIGINT")).toBe(0);
  });
});

test("--help warns of what anyone who can reach the port can do", async () => {
  const start = spyOn(httpServer, "startHttpServer");
  const written = captureOutput();

  expect(await run(["--http", "--help"], noSteps)).toBe(0);

  const help = written.stdout.replace(/\s+/g, " ");
  expect(help).toContain("no authentication");
  // Issue #476: note_insert_attachment and note_create_from_file take any path of this machine
  expect(help).toContain("read files this server's user can read");
  expect(start).not.toHaveBeenCalled();
});

test.each([
  [["--port", "x"], "Invalid value for --port: x"],
  [["--port", "65536"], "Invalid value for --port: 65536"],
  [["--nope"], "Unknown option '--nope'"],
  [["http"], "Unexpected argument 'http'"],
])("wrong arguments end with the usage and the exit code 2: %j", async (args, message) => {
  const written = captureOutput();

  expect(await run(args, noSteps)).toBe(2);
  expect(written.stdout).toBe("");
  expect(written.stderr).toContain("Usage:");
  expect(written.stderr).toContain(message);
});

// On the other systems the process ends by the signal: see tests/integration/main.test.ts
describe.skipIf(process.platform !== "win32")("a signal on Windows", () => {
  /** Runs the server until it listens, and then sends the signal, which `stop` and the steps see as they end. */
  async function interrupt(
    stop: () => void,
    steps: readonly CloseStep[],
    signal: NodeJS.Signals = "SIGINT",
  ): Promise<number> {
    const listening = Promise.withResolvers<void>();
    spyOn(httpServer, "startHttpServer").mockImplementation(async () => {
      queueMicrotask(listening.resolve);
      return { url: "http://127.0.0.1:9000/mcp", close: stop };
    });
    const written = captureOutput();
    const ended = run(["--http"], () => [...steps]);
    await listening.promise;
    while (!written.stderr.includes("listening")) await Bun.sleep(1);
    process.emit(signal, signal);
    return await ended;
  }

  test.each([
    ["Ctrl-C", "SIGINT", 130],
    ["Ctrl-Break", "SIGBREAK", 149],
    ["a closed console", "SIGHUP", 129],
  ] as const)("stops the server, closes the resources and ends with its number: %s", async (_, signal, expected) => {
    const closed: string[] = [];
    const steps: CloseStep[] = [["Closing it", () => void closed.push("step")]];

    const exitCode = await interrupt(() => closed.push("server"), steps, signal);

    expect(exitCode).toBe(expected);
    expect(closed).toEqual(["server", "step"]);
    expect(process.listenerCount(signal)).toBe(0);
  });

  test("closes the resources although stopping the server fails, which is logged", async () => {
    const closed: string[] = [];
    const logs = captureLogs();

    const exitCode = await interrupt(() => {
      throw new Error("still busy");
    }, [["Closing it", () => void closed.push("step")]]);

    expect(exitCode).toBe(130);
    expect(closed).toEqual(["step"]);
    expect(logs.text).toContain("still busy");
  });
});
