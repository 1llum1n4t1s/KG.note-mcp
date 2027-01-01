import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterTest, setEnv } from "../helpers/after_test.ts";
import { useFileSession } from "../helpers/capture.ts";
import { itemOf } from "../helpers/fixtures.ts";
import { ARTICLE_ID } from "../helpers/note_article.ts";
import { INITIALIZE, postMessage } from "../helpers/post.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const MAIN_CHILD = join(import.meta.dir, "main_child.ts");
const SERVER_CHILD = join(import.meta.dir, "server_child.ts");
const HTTP_ARGS = ["--http", "--port", "0"];
const LISTENING_PATTERN = /note-mcp is listening on (\S+)\n/;

beforeEach(() => setEnv("INVESTIGATOR_MODE", undefined));

/** Collects what a process writes, for a test to wait for a part of it. */
class Output {
  text = "";
  readonly #reader: ReadableStreamDefaultReader<string>;

  constructor(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
    this.#reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  }

  async match(pattern: RegExp): Promise<RegExpExecArray> {
    for (;;) {
      const match = pattern.exec(this.text);
      if (match !== null) return match;
      const { done, value } = await this.#reader.read();
      if (done) throw new Error(`The server ended before ${pattern}: ${this.text}`);
      this.text += value;
    }
  }
}

/** Starts the server in a process of its own, whose closing only writes to a file. */
function startServer(mode: "close" | "slow" | "hang", args: readonly string[] = [], starter: readonly string[] = []) {
  const marker = join(makeTempDir(), "marker");
  const child = Bun.spawn([...starter, process.execPath, "--no-env-file", MAIN_CHILD, marker, mode, ...args], {
    env: { ...process.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  afterTest(async () => {
    child.kill("SIGKILL");
    await child.exited;
  });
  const stdout = new Output(child.stdout);
  const stderr = new Output(child.stderr);
  return {
    child,
    /** Waits until the server answers over stdio. */
    answerOverStdio: async (): Promise<void> => {
      child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
      await child.stdin.flush();
      await stdout.match(/"serverInfo"/);
    },
    /** Waits until the server listens, and returns its URL. */
    listeningUrl: async (): Promise<string> => String((await stderr.match(LISTENING_PATTERN))[1]),
    closingLines: (): string[] => (existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n") : []),
  };
}

// Windows sends no signals to a process; the handlers are covered there by tests/unit/main.test.ts
describe.skipIf(process.platform === "win32")("a signal", () => {
  const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const CASES = SIGNALS.flatMap((signal) =>
    (["close", "slow"] as const).flatMap((mode) => [
      { signal, mode, transport: "stdio" },
      { signal, mode, transport: "http" },
    ]),
  );

  /** Issue #363, #369 */
  test.each(CASES)("closes the resources and ends the process by itself: $signal $mode $transport", async (given) => {
    const { signal, mode, transport } = given;
    const server = startServer(mode, transport === "http" ? HTTP_ARGS : []);
    // stdin stays open: a client or process manager may send the signal without closing it
    await (transport === "http" ? server.listeningUrl() : server.answerOverStdio());

    server.child.kill(signal);

    await server.child.exited;
    expect(server.child.signalCode).toBe(signal);
    expect(server.closingLines()).toEqual(["closing", "closed"]);
  });

  test.each(SIGNALS)("sent again ends the process while closing hangs: %s", async (signal) => {
    const server = startServer("hang");
    await server.answerOverStdio();
    server.child.kill(signal);
    while (server.closingLines().length === 0) await Bun.sleep(20);
    // The first signal does not cut the closing short
    await Bun.sleep(500);
    expect(server.child.exitCode).toBeNull();

    server.child.kill(signal);

    await server.child.exited;
    expect(server.child.signalCode).toBe(signal);
    expect(server.closingLines()).toEqual(["closing"]);
  });
});

/** As with nohup. Only Linux tells that it is so. */
test.skipIf(process.platform !== "linux")("a SIGHUP that is ignored stays so", async () => {
  const server = startServer("close", [], ["sh", "-c", 'trap "" HUP; exec "$@"', "sh"]);
  await server.answerOverStdio();

  server.child.kill("SIGHUP");
  await Bun.sleep(500);

  expect(server.child.exitCode).toBeNull();
  expect(server.child.signalCode).toBeNull();
  expect(server.closingLines()).toEqual([]);
});

test("closing stdin closes the resources once and ends the process normally", async () => {
  const server = startServer("close");
  await server.answerOverStdio();

  await server.child.stdin.end();

  expect(await server.child.exited).toBe(0);
  expect(server.closingLines()).toEqual(["closing", "closed"]);
});

/** Issue #309 */
describe("the HTTP server", () => {
  test("answers its own names only", async () => {
    const url = await startServer("close", HTTP_ARGS).listeningUrl();
    const { port, host } = new URL(url);

    expect(url).toBe(`http://127.0.0.1:${port}/mcp`);
    expect(await postMessage(url)).toMatchObject({ status: 200, text: expect.stringContaining('"serverInfo"') });
    expect(await postMessage(url, { headers: { Host: `localhost:${port}` } })).toMatchObject({ status: 200 });
    expect(await postMessage(url, { headers: { Host: "evil.example.com" } })).toMatchObject({ status: 421 });
    expect(await postMessage(url, { headers: { Host: host, Origin: "http://evil.example.com" } })).toMatchObject({
      status: 403,
    });
  });

  test("answers the names of the setting too", async () => {
    setEnv("FASTMCP_HTTP_ALLOWED_HOSTS", '["mymachine.local"]');
    const url = await startServer("close", HTTP_ARGS).listeningUrl();

    const own = await postMessage(url, { headers: { Host: `mymachine.local:${new URL(url).port}` } });
    const other = await postMessage(url, { headers: { Host: "evil.example.com" } });

    expect([own.status, other.status]).toEqual([200, 421]);
  });
});

/** Runs src/main.ts itself in a process of its own, and connects a client to it over stdio. */
async function connectToMain(
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {},
): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined);
  afterTest(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--no-env-file", SERVER_CHILD, ...args],
      env: { ...Object.fromEntries(inherited), ...env },
      stderr: "pipe",
    }),
  );
  return client;
}

/** Issue #416 */
describe("--investigator", () => {
  const hasTool = async (client: Client, prefix: string): Promise<boolean> =>
    (await client.listTools()).tools.some(({ name }) => name.startsWith(prefix));

  test.each([
    [["--investigator"], true],
    [[], false],
  ])("adds the tools of the investigator: %j", async (args, expected) => {
    await useFileSession({ saved: false });

    const client = await connectToMain(args);

    expect(await hasTool(client, "investigator_")).toBe(expected);
    expect(await hasTool(client, "note_")).toBe(true);
  });

  test("stops before serving without a file session", async () => {
    setEnv("USE_FILE_SESSION", undefined);
    const child = Bun.spawn([process.execPath, "--no-env-file", SERVER_CHILD, "--investigator", ...HTTP_ARGS], {
      env: { ...process.env },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderr = await new Response(child.stderr).text();

    expect(await child.exited).toBe(1);
    expect(stderr).toContain("USE_FILE_SESSION");
    expect(stderr).not.toMatch(LISTENING_PATTERN);
  });
});

/** Issue #451 */
test.each([
  ["note_create_draft", {}],
  ["note_update_article", { article_id: ARTICLE_ID }],
])("%s converts in a process of its own", async (name, args) => {
  await useFileSession();
  const sentFile = join(makeTempDir(), "sent");
  const client = await connectToMain([], { NOTE_MCP_TEST_SENT_FILE: sentFile });

  const result = await client.callTool({ name, arguments: { title: "T", body: "**bold**", ...args } });

  expect(result).not.toHaveProperty("isError");
  const [sent = "", ...others] = readFileSync(sentFile, "utf8").trim().split("\n");
  expect(others).toEqual([]);
  expect(itemOf(JSON.parse(sent), "body")).toContain("<strong>bold</strong>");
});

test("a draft that is being saved when the client leaves is saved to its end, and named on stderr", async () => {
  await useFileSession();
  const directory = makeTempDir();
  const [sentFile, creatingFile] = [join(directory, "sent"), join(directory, "creating")];
  const client = await connectToMain([], {
    NOTE_MCP_TEST_SENT_FILE: sentFile,
    NOTE_MCP_TEST_CREATING_FILE: creatingFile,
  });
  const call = client.callTool({ name: "note_create_draft", arguments: { title: "T", body: "本文" } });
  call.catch(() => {});
  while (!existsSync(creatingFile)) await Bun.sleep(10);
  expect(existsSync(sentFile)).toBe(false);
  let stderr = "";
  const { transport } = client;
  if (!(transport instanceof StdioClientTransport)) throw new Error("The client is not connected over stdio");
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  await client.close();

  expect(stderr).toContain("The server stops while note_create_draft is running");

  expect(readFileSync(sentFile, "utf8")).toContain("本文");
});

/** Issue #464 */
test("initialize answers the version of package.json", async () => {
  const { version } = await Bun.file(join(import.meta.dir, "../../package.json")).json();

  const client = await connectToMain();

  expect(client.getServerVersion()).toEqual({ name: "note-mcp", version });
});
