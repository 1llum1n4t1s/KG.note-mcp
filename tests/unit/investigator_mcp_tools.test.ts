import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errors } from "playwright-core";
import { CaptureFileWriter } from "../../src/investigator/capture_file.ts";
import { CaptureSessionManager } from "../../src/investigator/core.ts";
import { registerInvestigatorTools } from "../../src/investigator/mcp_tools.ts";
import * as annotations from "../../src/tool_annotations.ts";
import { ToolServer } from "../../src/tools/tool_server.ts";
import { afterTest, setEnv } from "../helpers/after_test.ts";
import { type FakeLaunches, fakeLaunches, useFileSession } from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const { READS, READS_LOCALLY, REPLACES, SETS_LOCALLY, SHOWS } = annotations;

const SESSION_TOOLS: readonly (readonly [string, Record<string, unknown>])[] = [
  ["investigator_navigate", { url: "https://note.com/" }],
  ["investigator_click", { selector: "#a" }],
  ["investigator_type", { selector: "#a", text: "b" }],
  ["investigator_press_key", { key: "Enter" }],
  ["investigator_type_keys", { text: "b" }],
  ["investigator_screenshot", {}],
  ["investigator_get_page_content", {}],
  ["investigator_get_traffic", {}],
  ["investigator_analyze", { pattern: "a" }],
  ["investigator_export", { output_path: "out.json" }],
];

let launches: FakeLaunches;
let client: Client;

beforeEach(async () => {
  launches = fakeLaunches();
  await useFileSession();
  setEnv("APP_DATA_DIR", makeTempDir());
  const sessions = new CaptureSessionManager();
  afterTest(() => sessions.close());
  const server = new McpServer({ name: "test", version: "0" });
  registerInvestigatorTools(server, sessions);
  client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  afterTest(() => client.close());
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content: unknown = result.content;
  const [item]: unknown[] = Array.isArray(content) ? content : [];
  const text = typeof item === "object" && item !== null && "text" in item ? String(item.text) : "";
  return { text, isError: result.isError === true };
}

async function start(): Promise<void> {
  expect(await call("investigator_start_capture", { domain: "note.com" })).toEqual({
    text: "Capture session started for domain: note.com",
    isError: false,
  });
}

describe("the registered tools", () => {
  test("have their names, arguments and annotations", async () => {
    const { tools } = await client.listTools();

    const registered = tools.map((tool) => [
      tool.name,
      Object.keys(tool.inputSchema.properties ?? {}),
      tool.annotations,
    ]);
    expect(registered).toEqual([
      ["investigator_start_capture", ["domain"], SHOWS],
      ["investigator_stop_capture", [], SETS_LOCALLY],
      ["investigator_get_status", [], READS_LOCALLY],
      ["investigator_navigate", ["url"], REPLACES],
      ["investigator_click", ["selector"], REPLACES],
      ["investigator_type", ["selector", "text"], REPLACES],
      ["investigator_press_key", ["key"], REPLACES],
      ["investigator_type_keys", ["text"], REPLACES],
      ["investigator_screenshot", [], READS],
      ["investigator_get_page_content", [], READS],
      ["investigator_get_traffic", ["pattern"], READS_LOCALLY],
      ["investigator_analyze", ["pattern", "method"], READS_LOCALLY],
      ["investigator_export", ["output_path"], SETS_LOCALLY],
    ]);
  });

  test("tell the host of the API as the example of a domain, and what a screenshot shows", async () => {
    const { tools } = await client.listTools();
    const describedAs = (name: string): string => JSON.stringify(tools.find((tool) => tool.name === name));

    expect(describedAs("investigator_start_capture")).toContain("（例: note.com）");
    expect(describedAs("investigator_screenshot")).toContain("表示中の範囲だけ");
  });
});

describe("investigator_start_capture", () => {
  test("fails without APP_DATA_DIR", async () => {
    setEnv("APP_DATA_DIR", undefined);

    expect(await call("investigator_start_capture", { domain: "note.com" })).toEqual({
      text:
        "Error: Failed to start capture session: APP_DATA_DIR が設定されていません。" +
        "キャプチャの保存先のディレクトリを APP_DATA_DIR で指定してください",
      isError: true,
    });
  });

  test("passes on an unexpected error", async () => {
    launches.failure = new Error("boom");

    const { text, isError } = await call("investigator_start_capture", { domain: "note.com" });

    expect(isError).toBe(true);
    expect(text).toContain("boom");
    expect(text).not.toContain("Failed to start capture session");
  });
});

test.each(SESSION_TOOLS)("%s fails without a session", async (name, args) => {
  expect(await call(name, args)).toEqual({
    text: "Error: No active capture session. Start one first.",
    isError: true,
  });
});

test("the status and the stop tell of the session", async () => {
  await start();
  expect(JSON.parse((await call("investigator_get_status")).text)).toMatchObject({ active: true, domain: "note.com" });
  expect(await call("investigator_stop_capture")).toEqual({ text: "Capture session stopped", isError: false });
  expect((await call("investigator_get_status")).text).toBe('{\n  "active": false\n}');
});

test("a failure of the stop is passed on", async () => {
  await start();
  launches.browser.closeFailure = new Error("still open");

  const { text, isError } = await call("investigator_stop_capture");

  expect(isError).toBe(true);
  expect(text).toContain("still open");
});

test("the stop tells that the recording is not complete, and the next capture can start", async () => {
  captureLogs();
  await start();
  const append = spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
    throw new Error("disk full");
  });
  launches.browser.context.exchange({}, { body: "last" });

  const { text, isError } = await call("investigator_stop_capture");

  expect(isError).toBe(true);
  expect(text).toStartWith(
    "Error: Capture session stopped. The recording stopped during the capture: Error: disk full",
  );
  append.mockRestore();
  await start();
});

describe("the tools of the page", () => {
  test.each([
    ["investigator_navigate", { url: "https://note.com/" }, "Navigated to https://note.com/, title: 題"],
    ["investigator_click", { selector: "#a" }, "Clicked #a"],
    ["investigator_type", { selector: "#a", text: "b" }, "Typed text into #a"],
    ["investigator_press_key", { key: "Shift+Enter" }, "Pressed Shift+Enter"],
    ["investigator_type_keys", { text: "ab" }, "Typed 2 character(s) key by key"],
    ["investigator_get_page_content", {}, "<html></html>"],
  ])("%s returns what was done", async (name, args, text) => {
    await start();

    expect(await call(name, args)).toEqual({ text, isError: false });
  });

  test("investigator_screenshot returns one PNG", async () => {
    await start();

    const { content } = await client.callTool({ name: "investigator_screenshot" });

    expect(content).toEqual([{ type: "image", data: Buffer.from("png").toString("base64"), mimeType: "image/png" }]);
  });

  test.each([
    ["investigator_navigate", { url: "https://note.com/" }, "Error: Navigation to https://note.com/ timed out."],
    ["investigator_click", { selector: "#a" }, "Error: Click on '#a' timed out."],
    ["investigator_type", { selector: "#a", text: "b" }, "Error: Typing into '#a' timed out."],
  ])("%s tells of a timeout", async (name, args, text) => {
    await start();
    launches.browser.page.failure = new errors.TimeoutError("Timeout 30000ms exceeded.");

    expect(await call(name, args)).toEqual({ text, isError: true });
  });

  test.each(SESSION_TOOLS.slice(0, 7))("%s passes on an unexpected error", async (name, args) => {
    await start();
    launches.browser.page.failure = new Error('Unknown key: "Nope"');

    const { text, isError } = await call(name, args);

    expect(isError).toBe(true);
    expect(text).toContain('Unknown key: "Nope"');
  });
});

describe("a failure to type or click", () => {
  const secret = "not-a-real-password";
  const callLog = `\nCall log:\n  fill("${secret}")\n    - locator resolved to <input value="${secret}"/>`;

  test.each([
    [
      "another failure",
      "investigator_type",
      new Error(`page.fill: Error: Element is not an <input>${callLog}`),
      "Element is not an <input>",
    ],
    [
      "a timeout",
      "investigator_type",
      new errors.TimeoutError(`page.fill: Timeout 30000ms exceeded.${callLog}`),
      "Typing into '#a' timed",
    ],
    [
      "a click in a closed tab",
      "investigator_click",
      new Error(`page.click: Target page has been closed${callLog}`),
      "Target page has been closed",
    ],
  ])("keeps the text out of the result and the log: %s", async (_name, tool, failure, told) => {
    const logs = captureLogs();
    const sessions = new CaptureSessionManager();
    afterTest(() => sessions.close());
    const server = new ToolServer();
    registerInvestigatorTools(server, sessions);
    const other = new Client({ name: "test", version: "0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), other.connect(clientSide)]);
    afterTest(() => other.close());
    await other.callTool({ name: "investigator_start_capture", arguments: { domain: "note.com" } });
    launches.browser.page.failure = failure;

    const result = await other.callTool({
      name: tool,
      arguments: { selector: "#a", ...(tool === "investigator_type" ? { text: secret } : {}) },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain(told);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(logs.text).not.toContain(secret);
  });
});

describe("the tools of the traffic", () => {
  const SENT = [{ method: "GET", url: "https://note.com/a", status: 200 }];

  beforeEach(async () => {
    await start();
    launches.browser.context.exchange({ url: "https://note.com/a" }, { body: "a" });
  });

  test.each([
    [{}, SENT],
    [{ pattern: null }, SENT],
    [{ pattern: "/a$" }, SENT],
    [{ pattern: "/b$" }, []],
  ])("investigator_get_traffic with %p", async (args, expected) => {
    expect(JSON.parse((await call("investigator_get_traffic", args)).text)).toEqual(expected);
  });

  test("investigator_analyze", async () => {
    expect((await call("investigator_analyze", { pattern: "note", method: "get" })).text).toEndWith(
      "  [1x] https://note.com/a",
    );
  });

  test("investigator_export", async () => {
    const file = join(makeTempDir(), "out.json");

    expect(await call("investigator_export", { output_path: file })).toEqual({
      text: `Exported 1 requests to ${file}`,
      isError: false,
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(SENT);
  });

  test("investigator_export tells why the file cannot be written", async () => {
    const failure = Object.assign(new Error("EACCES: permission denied, mkdir '/x'"), {
      code: "EACCES",
      syscall: "mkdir",
    });
    spyOn(fsPromises, "mkdir").mockRejectedValue(failure);

    expect(await call("investigator_export", { output_path: "out/out.json" })).toEqual({
      text: "Error: Failed to write file: Permission denied",
      isError: true,
    });
  });

  test.each(SESSION_TOOLS.slice(7))("%s tells that the capture file cannot be read", async (name, args) => {
    const status: unknown = JSON.parse((await call("investigator_get_status")).text);
    if (typeof status !== "object" || status === null || !("output_file" in status)) throw new Error("No file");
    await call("investigator_get_traffic");
    await Bun.write(String(status.output_file), "garbage");

    const { text, isError } = await call(name, args);

    expect(isError).toBe(true);
    expect(text).toStartWith(`Error: Failed reading ${status.output_file}: `);
  });
});
