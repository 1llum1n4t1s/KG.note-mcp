import "../isolation.ts";
import { expect, type Mock, spyOn, test } from "bun:test";
import * as dns from "node:dns/promises";
import * as articles from "../../src/api/articles.ts";
import * as previewApi from "../../src/api/preview.ts";
import * as auth from "../../src/auth/browser.ts";
import { startHttpServer } from "../../src/http_server.ts";
import { createServer } from "../../src/server.ts";
import { afterTest } from "../helpers/after_test.ts";
import { type PostOptions, postMessage } from "../helpers/post.ts";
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
  // There is no session to listen to or to end
  ["/mcp", { method: "GET" }, 405],
  ["/mcp", { method: "DELETE" }, 405],
  ["/mcp", { headers: { "Content-Type": "text/plain" } }, 415],
  ["/", { headers: { Host: "evil.example.com" } }, 421],
  // 4 MiB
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
