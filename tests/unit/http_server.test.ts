import "../isolation.ts";
import { expect, type Mock, spyOn, test } from "bun:test";
import * as dns from "node:dns/promises";
import { request } from "node:http";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import * as articles from "../../src/api/articles.ts";
import * as previewApi from "../../src/api/preview.ts";
import * as auth from "../../src/auth/browser.ts";
import { startHttpServer } from "../../src/http_server.ts";
import { createServer } from "../../src/server.ts";
import { afterTest } from "../helpers/after_test.ts";
import { INITIALIZE, type PostOptions, postMessage } from "../helpers/post.ts";
import { errorOf } from "../helpers/rejection.ts";
import { returnedDraft, useSavedSession } from "../helpers/tool_client.ts";

/** Starts a server on this computer until the test ends, and returns its URL. */
async function startServer(host = "127.0.0.1"): Promise<string> {
  const { url, close } = await startHttpServer(createServer, { host, port: 0 });
  afterTest(close);
  return url;
}

function toolCall(name: string, args: Readonly<Record<string, unknown>>): unknown {
  return { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } };
}

test("a tool is called without a session of the transport", async () => {
  useSavedSession();
  spyOn(articles, "getArticle").mockResolvedValue(returnedDraft({ title: "題" }));

  const { status, text } = await postMessage(await startServer(), {
    message: toolCall("note_get_article", { article_id: "n1" }),
  });

  expect(status).toBe(200);
  expect(text).toContain("タイトル: 題");
});

test.each<[string, PostOptions, number]>([
  ["/mcp/", {}, 200],
  ["/mcp?a=1", {}, 200],
  ["/", {}, 404],
  ["/mcpx", {}, 404],
  ["/mcp", { method: "GET" }, 405],
  ["/mcp", { method: "DELETE" }, 405],
  ["/mcp", { headers: { "Content-Type": "text/plain" } }, 415],
  ["/", { headers: { Host: "evil.example.com" } }, 421],
  ["/mcp", { message: "x".repeat(4 * 1024 * 1024) }, 413],
])("%s with %#: the status is %d", async (path, options, status) => {
  const url = new URL(path, await startServer());

  expect((await postMessage(url.href, options)).status).toBe(status);
});

/** Listening at every address may make the firewall ask, so their name is given an address of this computer only. */
test("a host that is not loopback has the same check of Host and Origin", async () => {
  const lookup = spyOn(dns, "lookup") as unknown as Mock<() => Promise<{ address: string; family: number }[]>>;
  lookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
  const url = (await startServer("0.0.0.0")).replace("0.0.0.0", "127.0.0.1");

  expect((await postMessage(url)).status).toBe(200);
  expect((await postMessage(url, { headers: { Host: "evil.example.com" } })).status).toBe(421);
  expect((await postMessage(url, { headers: { Origin: "http://evil.example.com" } })).status).toBe(403);
});

test("localhost is served at every address it has", async () => {
  const url = await startServer("localhost");

  expect(url).toStartWith("http://localhost:");
  expect((await postMessage(url)).status).toBe(200);
  expect((await postMessage(url.replace("localhost", "127.0.0.1"))).status).toBe(200);
});

test("an address that this computer does not have is skipped, and an error if there is no other", async () => {
  const addresses = [{ address: "192.0.2.1", family: 4 }];
  const lookup = spyOn(dns, "lookup") as unknown as Mock<() => Promise<typeof addresses>>;

  lookup.mockResolvedValueOnce([...addresses, { address: "127.0.0.1", family: 4 }]);
  expect((await postMessage(await startServer())).status).toBe(200);

  lookup.mockResolvedValueOnce(addresses);
  expect((await errorOf(Error, () => startServer())).message).toContain("EADDRNOTAVAIL");
});

test("an address that the host has twice is listened on once", async () => {
  const address = { address: "127.0.0.1", family: 4 };
  const lookup = spyOn(dns, "lookup") as unknown as Mock<() => Promise<(typeof address)[]>>;
  lookup.mockResolvedValueOnce([address, address]);

  expect((await postMessage(await startServer())).status).toBe(200);
});

test("a host without an address is an error that names it", async () => {
  expect((await errorOf(Error, () => startServer(""))).message).toBe('The host "" has no address');
});

test("a port in use is an error", async () => {
  const { port } = new URL(await startServer());

  const error = await errorOf(Error, () => startHttpServer(createServer, { host: "127.0.0.1", port: Number(port) }));

  expect(error.message).toContain("EADDRINUSE");
});

test("a client that leaves cancels its running request", async () => {
  useSavedSession();
  const reading = Promise.withResolvers<AbortSignal>();
  spyOn(auth, "readUser").mockImplementation(async (_cookies, signal) => {
    if (signal === undefined) throw new Error("No signal was passed");
    reading.resolve(signal);
    return await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const leave = new AbortController();
  const call = postMessage(await startServer(), { message: toolCall("note_check_auth", {}), signal: leave.signal });
  call.catch(() => {});
  const signal = await reading.promise;
  expect(signal.aborted).toBe(false);

  leave.abort();

  while (!signal.aborted) await Bun.sleep(1);
});

interface Answered {
  readonly status: number;
  readonly sessionId: string | null;
  readonly text: Promise<string>;
}

interface SendOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** `fetch` for a server on this computer, which the tests block. */
async function localFetch(url: string | URL, { method = "GET", headers = {}, body }: SendOptions): Promise<Response> {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  const sent = request(url, { method, headers: { ...headers } }, (answer) => {
    const received = Object.entries(answer.headers).map(([name, value]): [string, string] => [name, String(value)]);
    const stream = Readable.toWeb(answer) as unknown as ReadableStream<Uint8Array>;
    resolve(new Response(stream, { status: answer.statusCode ?? 0, headers: received }));
  });
  sent.on("error", reject).end(body);
  return await promise;
}

async function send(url: string, message: unknown, sessionId?: string): Promise<Answered> {
  const response = await localFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId === undefined ? {} : { "Mcp-Session-Id": sessionId }),
    },
    body: JSON.stringify(message),
  });
  return { status: response.status, sessionId: response.headers.get("mcp-session-id"), text: response.text() };
}

function check(id: number | string): unknown {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name: "note_check_auth", arguments: {} } };
}

function cancellation(requestId: number | string): unknown {
  return { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } };
}

interface Reading {
  readonly signal: AbortSignal;
  finish(): void;
}

/** Makes `note_check_auth` run until it is cancelled or told to finish, and returns its calls. */
function holdReading(): Reading[] {
  useSavedSession();
  const readings: Reading[] = [];
  spyOn(auth, "readUser").mockImplementation(async (_cookies, signal) => {
    if (signal === undefined) throw new Error("No signal was passed");
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => reject(signal.reason));
    readings.push({ signal, finish: resolve });
    await promise;
    return { id: 1, urlname: "testuser" };
  });
  return readings;
}

async function readingsStarted(readings: readonly Reading[], count: number): Promise<void> {
  while (readings.length < count) await Bun.sleep(1);
}

test("an SDK client that aborts a call cancels the running tool and ends its response", async () => {
  const readings = holdReading();
  const url = await startServer();
  const ended = Promise.withResolvers<string>();
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (target, init) => {
        const response = await localFetch(target, {
          method: init?.method ?? "GET",
          headers: Object.fromEntries(new Headers(init?.headers)),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        if (typeof init?.body !== "string" || !init.body.includes('"tools/call"')) return response;
        const [forClient, forTest] = (response.body as ReadableStream<Uint8Array>).tee();
        ended.resolve(new Response(forTest).text());
        return new Response(forClient, { status: response.status, headers: response.headers });
      },
    }) as Transport,
  );
  afterTest(() => client.close());
  const leave = new AbortController();
  const call = client.callTool({ name: "note_check_auth", arguments: {} }, undefined, { signal: leave.signal });
  call.catch(() => {});
  await readingsStarted(readings, 1);

  leave.abort();

  expect(await ended.promise).toBe("");
  expect(readings[0]?.signal.aborted).toBe(true);
});

test("the answer to initialize gives a session ID", async () => {
  const url = await startServer();

  const first = await send(url, INITIALIZE);
  const second = await send(url, INITIALIZE);

  expect(await first.text).toContain('"serverInfo"');
  expect(await second.text).toContain('"serverInfo"');
  expect(first.sessionId).toMatch(/^[0-9a-f-]{36}$/);
  expect(second.sessionId).not.toBe(first.sessionId);
});

test("a cancellation reaches only the request of the same session with the same ID", async () => {
  const readings = holdReading();
  const url = await startServer();
  const first = await send(url, check(2), "first");
  await readingsStarted(readings, 1);
  const second = await send(url, check(2), "unknown to the server");
  await readingsStarted(readings, 2);
  expect([first.status, second.status]).toEqual([200, 200]);

  await send(url, cancellation("2"), "first");
  expect(readings.map(({ signal }) => signal.aborted)).toEqual([false, false]);
  await send(url, cancellation(2), "first");

  expect(await first.text).toBe("");
  expect(readings.map(({ signal }) => signal.aborted)).toEqual([true, false]);
  readings[1]?.finish();
  expect(await second.text).toContain("testuser");
  expect((await send(url, cancellation(2), "unknown to the server")).status).toBe(202);
});

test("a request without a session ID is answered and cannot be cancelled", async () => {
  const readings = holdReading();
  const url = await startServer();
  const answered = await send(url, check(2));
  await readingsStarted(readings, 1);

  expect((await send(url, cancellation(2))).status).toBe(202);

  expect(readings[0]?.signal.aborted).toBe(false);
  readings[0]?.finish();
  expect(await answered.text).toContain("testuser");
});

test("cancelling one request of a batch leaves the other, and then the response ends", async () => {
  const readings = holdReading();
  const url = await startServer();
  const batch = await send(url, [check(2), check(3)], "batch");
  await readingsStarted(readings, 2);

  await send(url, cancellation(2), "batch");
  expect(readings.map(({ signal }) => signal.aborted)).toEqual([true, false]);
  readings[1]?.finish();

  const text = await batch.text;
  expect(text).toContain('"id":3');
  expect(text).not.toContain('"id":2');
});

test.each([
  ["after the request", "batch", [check(2), cancellation(2)]],
  ["after the request, without a session ID", undefined, [check(2), cancellation(2)]],
  ["before the request", "batch", [cancellation(2), check(2)]],
  ["before the request, without a session ID", undefined, [cancellation(2), check(2)]],
])("a cancellation in the same batch ends the response: %s", async (_name, sessionId, messages) => {
  const readings = holdReading();
  const batch = await send(await startServer(), messages, sessionId);

  expect(await batch.text).not.toContain('"id":2');
  expect(readings.filter(({ signal }) => !signal.aborted)).toEqual([]);
});

test("a cancellation of a reused ID ends the running request and the one of its own batch", async () => {
  const readings = holdReading();
  const url = await startServer();
  const first = await send(url, check(1), "reused");
  await readingsStarted(readings, 1);

  const batch = await send(url, [cancellation(1), check(1)], "reused");

  expect(await batch.text).not.toContain('"id":1');
  expect(await first.text).not.toContain('"id":1');
  expect(readings.filter(({ signal }) => !signal.aborted)).toEqual([]);
});

test("a cancellation in a batch leaves the other request of the batch", async () => {
  const readings = holdReading();
  const batch = await send(await startServer(), [cancellation(2), check(2), check(3)]);
  await readingsStarted(readings, 1);
  for (const { signal, finish } of readings) if (!signal.aborted) finish();

  const text = await batch.text;
  expect(text).toContain('"id":3');
  expect(text).not.toContain('"id":2');
});

test("stopping ends the requests that are running", async () => {
  useSavedSession();
  const running = Promise.withResolvers<void>();
  spyOn(previewApi, "getPreviewHtml").mockImplementation(async () => {
    running.resolve();
    return await new Promise(() => {});
  });
  const { url, close } = await startHttpServer(createServer, { host: "127.0.0.1", port: 0 });
  const call = postMessage(url, { message: toolCall("note_get_preview_html", { article_key: "n1" }) });
  call.catch(() => {});
  await running.promise;

  close();

  await errorOf(Error, () => call);
});
