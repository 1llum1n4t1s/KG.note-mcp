import "../isolation.ts";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { type CaptureEntry, CaptureFileWriter, readCaptureFile } from "../../src/investigator/capture_file.ts";
import { recorderLimits, TrafficRecorder } from "../../src/investigator/recorder.ts";
import { tappedBodyLimits } from "../../src/investigator/tapped_bodies.ts";
import {
  FakeContext,
  type FakePage,
  type FakeRequestFields,
  fakeRequest,
  fakeResponse,
  type LoadedOverDevTools,
} from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const HOST: readonly [string, string] = ["Host", "note.com"];
const limits = { ...recorderLimits };
const { keepMs } = tappedBodyLimits;
let writer: CaptureFileWriter;
let context: FakeContext;
let page: FakePage;

async function record(domain: string | null = null): Promise<TrafficRecorder> {
  const recorder = new TrafficRecorder(writer, domain);
  recorder.attach(context as unknown as BrowserContext);
  page = await context.newPage();
  await recorder.flush();
  return recorder;
}

function entries(): readonly CaptureEntry[] {
  return readCaptureFile(writer.path).entries;
}

async function entryOf(exchange: () => void): Promise<CaptureEntry> {
  const recorder = await record();
  exchange();
  await recorder.flush();
  const [entry, ...others] = entries();
  if (entry === undefined || others.length > 0) throw new Error(`${others.length + 1} entries`);
  return entry;
}

beforeEach(async () => {
  Object.assign(recorderLimits, { readMs: 200, stopMs: 50 });
  writer = await CaptureFileWriter.create(join(makeTempDir(), "traffic.jsonl"));
  context = new FakeContext();
});

afterEach(() => {
  writer.close();
  Object.assign(recorderLimits, limits);
  tappedBodyLimits.keepMs = keepMs;
});

describe("a request that has ended", () => {
  test("is written with its response, and the headers as they were sent", async () => {
    const entry = await entryOf(() =>
      context.exchange(
        {
          url: "https://note.com/api/v1/a?b=1",
          method: "POST",
          headers: [HOST, ["Content-Type", "application/json"], ["Content-Length", "5"]],
          postData: Buffer.from('"あ"'),
        },
        {
          status: 201,
          headers: [
            ["Content-Length", "6"],
            ["Set-Cookie", "a=1"],
            ["Set-Cookie", "b=2"],
          ],
          body: "作成",
        },
      ),
    );

    expect(entry).toEqual({
      id: 1,
      kind: "http",
      started_at: expect.stringMatching(/^\d{4}-.*Z$/),
      finished_at: expect.stringMatching(/^\d{4}-.*Z$/),
      served_from: "network",
      request: {
        method: "POST",
        url: "https://note.com/api/v1/a?b=1",
        headers: [
          ["Host", "note.com"],
          ["Content-Type", "application/json"],
          ["Content-Length", "5"],
        ],
        body: '"あ"',
        body_encoding: "text",
      },
      response: {
        status_code: 201,
        reason: "",
        headers: [
          ["Content-Length", "6"],
          ["Set-Cookie", "a=1"],
          ["Set-Cookie", "b=2"],
        ],
        body: "作成",
        body_encoding: "text",
      },
    });
  });

  test("is written with why it failed, and no response if none came", async () => {
    const entry = await entryOf(() => context.exchange({ failure: "net::ERR_CONNECTION_REFUSED" }, null));

    expect(entry.failure).toBe("net::ERR_CONNECTION_REFUSED");
    expect(entry.response).toBeUndefined();
  });

  test("is written with the response and the failure if it broke off", async () => {
    const entry = await entryOf(() =>
      context.exchange(
        { failure: "net::ERR_CONNECTION_RESET" },
        { body: Promise.reject(new Error("response.body: No data found\nCall log:")) },
      ),
    );

    expect(entry).toMatchObject({
      failure: "net::ERR_CONNECTION_RESET",
      response: { status_code: 200, body: null, body_encoding: null, body_missing: "No data found" },
    });
  });

  test("names the request that was redirected to it", async () => {
    const recorder = await record();
    const first = fakeRequest({ url: "https://note.com/old" });
    context.emit("request", first);
    context.emit("response", fakeResponse(first, { status: 302 }));
    context.emit("requestfinished", first);
    context.exchange({ url: "https://note.com/new", redirectedFrom: first });
    await recorder.flush();

    expect(entries().map(({ redirected_from }) => redirected_from)).toEqual([
      undefined,
      { id: 1, url: "https://note.com/old" },
    ]);
  });

  test.each([
    ["without the name of a host and a transfer", { headers: [], transferred: 0 }, false, "cache"],
    ["with the name of a host in HTTP/2", { headers: [[":authority", "note.com"]] }, false, "network"],
    ["by a service worker", {}, true, "service_worker"],
  ] as const)("tells where the response came from: %s", async (_name, request, fromServiceWorker, expected) => {
    const entry = await entryOf(() => context.exchange(request, { body: "a", fromServiceWorker }));

    expect(entry.served_from).toBe(expected);
  });

  test.each([
    ["Chrome transferred something but tells no headers that were sent", { headers: [], transferred: 120 }, {}],
    [
      "a redirect came from the cache, whose size Chrome does not tell",
      { headers: [], transferred: 40 },
      { status: 301 },
    ],
  ] as const)("does not tell where the response came from if %s", async (_name, request, response) => {
    const entry = await entryOf(() => context.exchange(request, response));

    expect(entry).not.toHaveProperty("served_from");
  });

  test("is written with the headers known before it was sent if the others are missing", async () => {
    const entry = await entryOf(() => context.exchange({ headers: new Error("Target closed") }, {}));

    expect(entry.request.headers).toEqual([["user-agent", "known before sending"]]);
    expect(entry.request.headers_missing).toBe("Target closed");
  });
});

describe("the headers", () => {
  test("of a request are told to be those known before it was sent if they have no host", async () => {
    const entry = await entryOf(() => context.exchange({ headers: [["Accept", "*/*"]] }, { headers: [["A", "1"]] }));

    expect(entry.request).toMatchObject({
      headers: [["Accept", "*/*"]],
      headers_missing: "Chrome gave only the headers known before the request was sent",
    });
    expect(entry.response).toMatchObject({
      headers: [["A", "1"]],
      headers_missing: "Chrome did not give the headers as a server sent them, such as Set-Cookie",
    });
  });

  test("of a response that the server only confirmed are those of both", async () => {
    const entry = await entryOf(() =>
      context.exchange(
        {},
        {
          headers: [
            ["ETag", '"1"'],
            ["Set-Cookie", "a=1"],
          ],
          known: { etag: '"1"', "content-length": "6" },
          body: "cached",
        },
      ),
    );

    expect(entry.response).toMatchObject({
      headers: [
        ["etag", '"1"'],
        ["content-length", "6"],
        ["Set-Cookie", "a=1"],
      ],
      headers_missing: "The server only confirmed what the cache held: these are the headers of both answers",
      body: "cached",
    });
    expect(entry.response?.body_missing).toBeUndefined();
  });

  test("of a response that is not finished are told to be incomplete if they do not come", async () => {
    const recorder = await record();
    const request = fakeRequest();
    context.emit("request", request);
    const never = { known: { a: "1" }, body: new Promise<Buffer>(() => {}) };
    const response = Object.assign(fakeResponse(request, never), { headersArray: () => new Promise(() => {}) });
    context.emit("response", response);
    await recorder.stop();

    expect(entries()[0]?.response).toMatchObject({
      headers: [["a", "1"]],
      headers_missing: "Chrome did not give it within 0.2 seconds",
    });
  });
});

describe("the body of a response", () => {
  test.each([
    ["with a length of 0", { headers: [["Content-Length", "0"]] as const }, "GET"],
    ["with a status that has none", { status: 204 }, "GET"],
    ["to a HEAD", { headers: [["Content-Length", "9"]] as const }, "HEAD"],
  ])("is empty %s", async (_name, response, method) => {
    const entry = await entryOf(() => context.exchange({ method }, response));

    expect(entry.response).toMatchObject({ body: "", body_encoding: "text" });
    expect(entry.response?.body_missing).toBeUndefined();
  });

  test.each([
    ["declares a length", [["Content-Length", "16"]], "Chrome gave no body, but the response declared 16 bytes"],
    ["declares none", [], "Chrome gave no body, and the response does not tell whether it had one"],
  ] as const)("is not taken for empty if Chrome gives none and the response %s", async (_name, headers, reason) => {
    const entry = await entryOf(() => context.exchange({}, { headers }));

    expect(entry.response).toMatchObject({ body: null, body_encoding: null, body_missing: reason });
  });

  test("is not taken for empty by the length of an answer that only confirmed it", async () => {
    const response = { headers: [["Content-Length", "0"]] as const, known: { "content-length": "9" } };
    const entry = await entryOf(() => context.exchange({}, response));

    expect(entry.response).toMatchObject({
      body: null,
      body_missing: expect.stringContaining("declared 9 bytes"),
      headers: [["content-length", "9"]],
      headers_missing: expect.any(String),
    });
  });

  test.each([
    ["has the status 205, which does not keep a server from sending one", { status: 205 }],
    [
      "came in chunks with a length of 0",
      {
        headers: [
          ["Content-Length", "0"],
          ["Transfer-Encoding", "chunked"],
        ],
      },
    ],
    ["is of a service worker, which sets any length", { headers: [["Content-Length", "0"]], fromServiceWorker: true }],
  ] as const)("is not taken for empty if Chrome gives none and the response %s", async (_name, response) => {
    const entry = await entryOf(() => context.exchange({}, response));

    expect(entry.response).toMatchObject({ body: null, body_missing: expect.any(String) });
  });

  const gzip: readonly [string, string] = ["Content-Encoding", "gzip"];

  test.each([
    ["it is as long as declared", {}, { headers: [["Content-Length", "3"]] }],
    ["it came in chunks", {}, { headers: [["Transfer-Encoding", "chunked"]] }],
    ["it is a page", { resourceType: "document" }, { headers: [["Transfer-Encoding", "chunked"]] }],
    ["it is compressed and declares a length, which Chrome checks", {}, { headers: [gzip, ["Content-Length", "2"]] }],
    ["it came over HTTP/2", { headers: [[":authority", "note.com"]] }, { headers: [gzip], httpVersion: "HTTP/2.0" }],
    ["it came over HTTP/2 and is from the cache", { headers: [] }, { headers: [], httpVersion: "HTTP/2.0" }],
  ] as const)("is whole if %s", async (_name, request, response) => {
    const entry = await entryOf(() => context.exchange(request, { ...response, body: "abc" }));

    expect(entry.response).toMatchObject({ body: "abc", body_encoding: "text" });
    expect(entry.response?.body_missing).toBeUndefined();
  });

  const chunked = { headers: [["Transfer-Encoding", "chunked"]] } as const;

  test.each([
    [
      "the response broke off",
      { failure: "net::ERR_CONTENT_LENGTH_MISMATCH" },
      { headers: [["Content-Length", "50"]] },
      "The response broke off: net::ERR_CONTENT_LENGTH_MISMATCH",
    ],
    [
      "it is not as long as declared",
      { headers: [[":authority", "note.com"]] },
      { headers: [["Content-Length", "50"]], httpVersion: "HTTP/2.0" },
      "Chrome gave 3 bytes, but the response declared 50 (text that Chrome converts to UTF-8 differs in length too)",
    ],
    [
      "only the end of the connection ended it",
      {},
      { headers: [] },
      "The end of the connection ended the response, which does not tell whether it is whole",
    ],
    [
      "it is an image without a length",
      { resourceType: "image" },
      chunked,
      "Chrome may stop reading an image or a video before its end, and does not tell",
    ],
    [
      "it is an image that is opened as a page",
      { resourceType: "document" },
      {
        headers: [
          ["Transfer-Encoding", "chunked"],
          ["Content-Type", "image/png"],
        ],
      },
      "Chrome may stop reading an image or a video before its end, and does not tell",
    ],
    [
      "a service worker made it",
      { headers: [] },
      { ...chunked, fromServiceWorker: true },
      "A service worker gave the body, and does not tell whether it is whole",
    ],
  ] as const)("is kept with a reason if %s", async (_name, request, response, reason) => {
    const entry = await entryOf(() => context.exchange(request, { ...response, body: "abc" }));

    expect(entry.response).toMatchObject({ body: "abc", body_encoding: "text", body_missing: reason });
  });

  test("is kept with a reason if bytes of it may have been replaced", async () => {
    const entry = await entryOf(() => context.exchange({}, { ...chunked, body: "a\ufffd" }));

    expect(entry.response).toMatchObject({ body: "a\ufffd", body_missing: expect.stringContaining("U+FFFD") });
  });

  const OWN_PAGE = "Chrome may have given a page of its own instead, such as its PDF viewer or an error page";
  const pdf = {
    headers: [
      ["Transfer-Encoding", "chunked"],
      ["Content-Type", "application/pdf"],
    ],
  } as const;
  const html = {
    headers: [
      ["Transfer-Encoding", "chunked"],
      ["Content-Type", "text/html"],
    ],
  } as const;

  test.each([
    ["of a PDF that was sent, for which Chrome transfers no page", { transferred: 0 }, pdf],
    ["of a PDF that only its bytes show", { transferred: 0 }, chunked],
    ["of a PDF from the cache", { headers: [] }, pdf],
    ["from the cache whose type is not told", { headers: [] }, chunked],
    ["from the cache whose type Chrome finds out", { headers: [] }, { headers: [["Content-Type", "unknown/unknown"]] }],
    ["of a service worker that gives a PDF", { headers: [] }, { ...pdf, fromServiceWorker: true }],
    ["that no server sent", { headers: [], transferred: 120 }, html],
    ["that failed", { failure: "net::ERR_HTTP_RESPONSE_CODE_FAILURE" }, { ...html, status: 500 }],
  ] as const)("is not taken from the page that Chrome shows for one %s", async (_name, request, response) => {
    const own = { ...response, body: "<!doctype html><p>viewer" };
    const entry = await entryOf(() => context.exchange({ resourceType: "document", ...request }, own));

    expect(entry.response).toMatchObject({ body: null, body_encoding: null, body_missing: OWN_PAGE });
  });

  test.each([
    ["of a page from the cache", { resourceType: "document", headers: [] }, html],
    ["of a PDF that a script reads", { resourceType: "fetch" }, pdf],
  ] as const)("is kept %s", async (_name, request, response) => {
    const entry = await entryOf(() => context.exchange(request, { ...response, body: "abc" }));

    expect(entry.response?.body).toBe("abc");
  });

  test("is empty if an error page is shown for a response with a length of 0", async () => {
    const request = { resourceType: "document", failure: "net::ERR_HTTP_RESPONSE_CODE_FAILURE" };
    const response = { status: 404, headers: [["Content-Length", "0"]] as const, body: "<!doctype html>" };
    const entry = await entryOf(() => context.exchange(request, response));

    expect(entry.response).toMatchObject({ body: "", body_encoding: "text" });
  });

  test("that does not come is missing after a limit", async () => {
    const entry = await entryOf(() => context.exchange({}, { body: new Promise(() => {}) }));

    expect(entry.response?.body_missing).toBe("Chrome did not give it within 0.2 seconds");
  });
});

describe("the body of a response that Playwright may ask the server for again", () => {
  const NOT_TOLD = {
    body: null,
    body_encoding: null,
    body_missing:
      "Chrome gave the body to no request that is told to be this one, as from the cache, in a worker or in a tab just opened",
  };
  const AGAIN = { headers: [["Content-Length", "3"]], body: "new" } as const;

  const load = (fields: FakeRequestFields = {}): FakeRequestFields => ({
    url: "https://note.com/a",
    resourceType: "image",
    answeredAfter: 5,
    ...fields,
  });

  async function end(
    recorder: TrafficRecorder,
    ...requests: readonly FakeRequestFields[]
  ): Promise<CaptureEntry["response"][]> {
    for (const request of requests) {
      context.exchange(request, AGAIN);
      await recorder.flush();
    }
    return entries().map(({ response }) => response);
  }

  function loads(requestId: string, fields: LoadedOverDevTools): void {
    context.devTools.loads(requestId, fields);
    context.devTools.finished(requestId);
  }

  test.each(["Font", "Image", "Manifest", "Media", "Script", "Stylesheet", "TextTrack", "Other", "Prefetch"])(
    "is what Chrome got the first time: %s",
    async (type) => {
      const recorder = await record();
      loads("1", { type, body: "old", answeredAfter: 5 });
      const [response] = await end(recorder, load({ resourceType: type.toLowerCase() }));

      expect(response).toMatchObject({ body: "old", body_encoding: "text" });
      expect(response?.body_missing).toBeUndefined();
    },
  );

  test("is missing if Chrome got none, which Playwright would ask for again", async () => {
    const recorder = await record();
    loads("1", { body: "", length: 3, answeredAfter: 5 });

    expect(await end(recorder, load())).toMatchObject([
      { body: null, body_missing: "Chrome gave no body, but the response declared 3 bytes" },
    ]);
  });

  test("is that of a page that was fetched ahead only if Chrome gives it", async () => {
    const recorder = await record();
    const headers = { "Sec-Purpose": "prefetch" };
    context.devTools.loads("1", { type: "Document", body: null, length: 3, headers, answeredAfter: 5 });
    context.devTools.finished("1");
    const request = fakeRequest(load({ resourceType: "document" }));
    Object.assign(request, { headers: () => ({ "sec-purpose": "prefetch" }) });
    context.emit("request", request);
    context.emit("response", fakeResponse(request, AGAIN));
    context.emit("requestfinished", request);
    await recorder.flush();

    expect(entries()).toMatchObject([{ response: NOT_TOLD }]);
  });

  test("is missing if the response declares a length that only Playwright reads as a number", async () => {
    const recorder = await record();
    context.exchange(load(), { headers: [["Content-Length", "3e0"]], body: "new" });
    await recorder.flush();

    expect(entries()).toMatchObject([{ response: NOT_TOLD }]);
  });

  test("is told by the times of its answer, also if the responses end in another order", async () => {
    const recorder = await record();
    loads("1", { body: "one", answeredAfter: 7 });
    loads("2", { body: "two", answeredAfter: 5 });

    expect(await end(recorder, load(), load({ answeredAfter: 7 }))).toMatchObject([{ body: "two" }, { body: "one" }]);
  });

  test("is waited for if Chrome reports the end to Playwright first", async () => {
    const recorder = await record();
    context.devTools.loads("1", { body: "old", answeredAfter: 5 });
    context.exchange(load(), AGAIN);
    await Bun.sleep(20);
    context.devTools.finished("1");
    await recorder.flush();

    expect(entries()).toMatchObject([{ response: { body: "old" } }]);
  });

  test("is that of the last step of a redirect, which all have one ID", async () => {
    const recorder = await record();
    context.devTools.loads("1", { body: "old", answeredAfter: 3 });
    context.devTools.emit("Network.requestWillBeSent", {
      requestId: "1",
      type: "Image",
      initiator: { type: "parser" },
      request: { url: "https://note.com/a", method: "GET", headers: {} },
      redirectResponse: {
        status: 302,
        headers: { "Content-Length": "3" },
        timing: { sendStart: 0, receiveHeadersEnd: 3 },
      },
    });
    context.devTools.answered("1", 5, { "Content-Length": "3" });
    context.devTools.finished("1");

    expect(await end(recorder, load({ answeredAfter: 3 }), load())).toMatchObject([NOT_TOLD, { body: "old" }]);
  });

  test.each(["memory", "disk"] as const)("is not mixed up with one of the same times from the %s", async (from) => {
    const recorder = await record();
    loads("1", { body: "old", answeredAfter: 5 });
    loads("2", { body: "old", answeredAfter: 5, from });

    expect(await end(recorder, load(), load({ headers: [] }))).toMatchObject([{ body: "old" }, NOT_TOLD]);
  });

  test.each([
    ["Chrome reported none to the page", () => {}, {}],
    ["Chrome reported one with other times", () => loads("1", { body: "old", answeredAfter: 6 }), {}],
    [
      "Chrome reported one of another URL",
      () => loads("1", { url: "https://note.com/b", body: "old", answeredAfter: 5 }),
      {},
    ],
    ["it was not sent", () => loads("1", { body: "old", answeredAfter: 5 }), { headers: [] }],
    [
      "two were answered at the same times",
      () => {
        loads("1", { body: "one", answeredAfter: 5 });
        loads("2", { body: "two", answeredAfter: 5 });
      },
      {},
    ],
    ["Chrome does not give it", () => loads("1", { body: null, length: 3, answeredAfter: 5 }), {}],
  ] as const)("is missing if %s", async (_name, report, request) => {
    const recorder = await record();
    report();

    expect(await end(recorder, load(request))).toMatchObject([NOT_TOLD]);
  });

  test("is missing if its tab was closed while it came", async () => {
    const recorder = await record();
    context.devTools.loads("1", { body: null, length: 3, answeredAfter: 5 });
    context.devTools.emit("close");

    expect(await end(recorder, load())).toMatchObject([NOT_TOLD]);
  });

  test("is no longer kept some time after its end", async () => {
    tappedBodyLimits.keepMs = 20;
    const recorder = await record();
    loads("1", { body: "old", answeredAfter: 5 });
    await Bun.sleep(60);

    expect(await end(recorder, load())).toMatchObject([NOT_TOLD]);
  });

  test.each([
    ["declares no length", load(), { headers: [["Transfer-Encoding", "chunked"]], body: "new" }],
    ["declares a length of 0", load({ resourceType: "script" }), { headers: [["Content-Length", "0"]] }],
    ["was asked for by a script", load({ resourceType: "xhr" }), AGAIN],
    ["is a page", load({ resourceType: "document" }), AGAIN],
    ["answers a POST", load({ method: "POST", headers: [HOST, ["Content-Length", "0"]] }), AGAIN],
  ] as const)(
    "is what Playwright gives if the response %s, as it does not ask again",
    async (_name, request, response) => {
      const entry = await entryOf(() => context.exchange(request, response));

      expect(entry.response?.body).toBe("body" in response ? response.body : "");
    },
  );
});

describe("the body of a request that Playwright does not give", () => {
  const ABORTED = "net::ERR_ABORTED";
  const NOT_GIVEN = { body: null, body_encoding: null, body_missing: "Chrome did not give the body that was sent" };
  const NOT_TOLD = { body: null, body_encoding: null, body_missing: "Chrome does not tell whether a body was sent" };
  const AUTHORITY: readonly [string, string] = [":authority", "note.com"];

  const typeOf = (boundary: string): string => `multipart/form-data; boundary=${boundary}`;

  const upload = (fields: FakeRequestFields = {}): FakeRequestFields => ({
    url: "https://note.com/upload",
    method: "POST",
    headers: [HOST, ["Content-Type", "image/jpeg"], ["Content-Length", "3"]],
    ...fields,
  });

  const form = (boundary: string, length: number, fields: FakeRequestFields = {}): FakeRequestFields =>
    upload({ headers: [HOST, ["Content-Type", typeOf(boundary)], ["Content-Length", String(length)]], ...fields });

  /** A request without an answer, of which only what was known before it was sent is given. */
  const aborted = (fields: FakeRequestFields = {}): FakeRequestFields =>
    upload({ headers: [], failure: ABORTED, ...fields });

  const abortedForm = (boundary: string): FakeRequestFields =>
    aborted({ headers: [["Content-Type", typeOf(boundary)]] });

  let recorder: TrafficRecorder;

  /** Ends the requests one after the other, and returns what is recorded of them. */
  async function end(...requests: readonly FakeRequestFields[]): Promise<CaptureEntry["request"][]> {
    for (const request of requests) {
      context.exchange(request, request.failure === undefined ? { body: "ok" } : null);
      await recorder.flush();
    }
    return entries().map(({ request }) => request);
  }

  beforeEach(async () => {
    recorder = await record();
  });

  test("is read over the DevTools protocol", async () => {
    context.devTools.sent("1", { body: Buffer.from([0xff, 0xd8, 0x00]) });
    context.devTools.answered("1", 5);
    context.exchange(upload({ answeredAfter: 5 }), { body: "ok" });
    await recorder.flush();

    expect(entries()[0]?.request).toMatchObject({ body: "/9gA", body_encoding: "base64" });
    expect(entries()[0]?.request.body_missing).toBeUndefined();
  });

  describe("among others to the same URL", () => {
    test("is told by the times of its answer, also if they are as long and end in another order", async () => {
      context.devTools.sent("1", { body: "aaa" });
      context.devTools.sent("2", { body: "bbb" });
      context.devTools.answered("2", 5);
      context.devTools.answered("1", 7);

      expect(await end(upload({ answeredAfter: 5 }), upload({ answeredAfter: 7 }))).toMatchObject([
        { body: "bbb" },
        { body: "aaa" },
      ]);
    });

    test("is told by the times of its answer among forms that are as long", async () => {
      context.devTools.sent("1", { body: "--one\r\na", contentType: typeOf("one") });
      context.devTools.sent("2", { body: "--two\r\nb", contentType: typeOf("two") });
      context.devTools.answered("2", 5);
      context.devTools.answered("1", 7);

      const sent = await end(form("two", 8, { answeredAfter: 5 }), form("one", 8, { answeredAfter: 7 }));
      expect(sent).toMatchObject([{ body: "--two\r\nb" }, { body: "--one\r\na" }]);
      expect(sent.map(({ body_missing }) => body_missing)).toEqual([undefined, undefined]);
    });

    test("is told by its boundary if its answer has no times", async () => {
      context.devTools.sent("1", { body: "--one\r\na", contentType: typeOf("one") });
      context.devTools.sent("2", { body: "--two\r\nb", contentType: typeOf("two") });

      expect(await end(form("two", 8), abortedForm("one"))).toMatchObject([
        { body: "--two\r\nb" },
        { body: "--one\r\na", body_missing: "Chrome gave 8 bytes, and does not tell whether that is all" },
      ]);
    });

    test("is missing if the only one that is known has another boundary", async () => {
      context.devTools.sent("1", { body: "--page\r\na", contentType: typeOf("page") });

      expect(await end(abortedForm("worker"))).toMatchObject([NOT_GIVEN]);
    });

    test("is missing if the only one that is known has no answer, or another one", async () => {
      context.devTools.sent("1", { body: "aaa" });
      expect(await end(upload({ answeredAfter: 5 }))).toMatchObject([NOT_GIVEN]);

      context.devTools.answered("1", 7);
      expect(await end(upload({ answeredAfter: 6 }), aborted())).toMatchObject([NOT_GIVEN, NOT_GIVEN, NOT_TOLD]);
    });

    test("is missing if two were answered at the same times", async () => {
      context.devTools.sent("1", { body: "aaa" });
      context.devTools.sent("2", { body: "bbb" });
      context.devTools.answered("1", 5);
      context.devTools.answered("2", 5);

      expect(await end(upload({ answeredAfter: 5 }), upload({ answeredAfter: 5 }))).toMatchObject([
        NOT_GIVEN,
        NOT_GIVEN,
      ]);
    });

    test("is missing in an aborted form if another request had the same boundary", async () => {
      context.devTools.sent("1", { body: "--same\r\na", contentType: typeOf("same") });
      context.devTools.answered("1", 5);

      expect(await end(form("same", 9, { answeredAfter: 5 }), abortedForm("same"))).toMatchObject([
        { body: "--same\r\na" },
        NOT_GIVEN,
      ]);
    });

    test("is missing in an aborted form if a running request of the page has the same boundary", async () => {
      context.emit("request", fakeRequest(form("same", 9)));
      context.devTools.sent("1", { body: "--same\r\na", contentType: typeOf("same") });

      expect(await end(abortedForm("same"))).toMatchObject([NOT_GIVEN]);
    });

    test("is missing if no server answered, so that the times are those of no step", async () => {
      context.devTools.sent("1", { body: "aaa" });
      context.devTools.answered("1", -1);

      expect(await end(upload({ answeredAfter: -1 }))).toMatchObject([NOT_GIVEN]);
    });

    test("is not taken for empty if the page sent another one without a body", async () => {
      context.devTools.sent("1", {});

      expect(await end(aborted())).toMatchObject([NOT_TOLD]);
    });

    test("is missing if it does not begin with the boundary the request tells", async () => {
      context.devTools.sent("1", { body: "other", contentType: typeOf("one") });
      context.devTools.answered("1", 5);

      expect(await end(form("one", 5, { answeredAfter: 5 }))).toMatchObject([NOT_GIVEN]);
    });

    test("is not taken for empty after an earlier one that Chrome did not give", async () => {
      context.devTools.sent("1", { body: null });
      context.devTools.answered("1", 5);
      context.devTools.sent("2", { body: null });

      expect(await end(upload({ answeredAfter: 5 }), aborted(), aborted())).toMatchObject([
        NOT_GIVEN,
        NOT_TOLD,
        NOT_TOLD,
      ]);
    });

    test("is that of each step of a redirect, which all have one ID", async () => {
      context.devTools.sent("1", { body: "aaa" });
      context.devTools.sent("1", { body: "aaa", redirectedAfter: 5 });
      context.devTools.sent("1", { body: "bbb", redirectedAfter: 6 });
      context.devTools.answered("1", 7);

      const steps = [5, 6, 7].map((answeredAfter) => upload({ answeredAfter }));
      expect(await end(...steps)).toMatchObject([{ body: "aaa" }, { body: "aaa" }, { body: "bbb" }]);
    });
  });

  test("is written without the files that Chrome leaves out of a form", async () => {
    context.devTools.sent("1", { body: "--one\r\ntitle", contentType: typeOf("one") });
    context.devTools.answered("1", 5);
    context.exchange(form("one", 98, { answeredAfter: 5 }), { body: "ok" });
    await recorder.flush();

    expect(entries()[0]?.request).toMatchObject({
      body: "--one\r\ntitle",
      body_encoding: "text",
      body_missing: "Chrome gave only 12 of 98 bytes",
    });
  });

  test("is missing if the request was sent before the tab was watched", async () => {
    expect(await end(upload({ answeredAfter: 5 }))).toMatchObject([NOT_GIVEN]);
  });

  test("is missing after a limit if the page does not answer, and the limit is one for the whole entry", async () => {
    recorderLimits.readMs = 1_000;
    spyOn(context.devTools, "send").mockReturnValue(new Promise(() => {}));
    context.devTools.sent("1", { body: null });
    context.devTools.answered("1", 5);
    const start = performance.now();
    context.exchange(upload({ answeredAfter: 5 }), { body: new Promise(() => {}) });
    await recorder.flush();

    expect(performance.now() - start).toBeLessThan(1.8 * recorderLimits.readMs);
    expect(entries()).toMatchObject([
      {
        request: { body: null, body_missing: "Chrome did not give it within 1 seconds" },
        response: { body: null, body_missing: "Chrome did not give it within 1 seconds" },
      },
    ]);
  });

  test("is no longer kept once it is written", async () => {
    context.devTools.sent("1", { body: "aaa" });
    context.devTools.answered("1", 5);

    expect(await end(upload({ answeredAfter: 5 }), upload({ answeredAfter: 5 }))).toMatchObject([
      { body: "aaa" },
      NOT_GIVEN,
    ]);
  });

  test("is given up some time after the request ended, so that the bodies do not pile up", async () => {
    tappedBodyLimits.keepMs = 20;
    for (const id of ["1", "2", "3"]) {
      context.devTools.sent(id, { body: `--${id}\r\na`, contentType: typeOf(id) });
    }
    context.devTools.emit("Network.loadingFailed", { requestId: "1", errorText: ABORTED });
    context.devTools.emit("Network.loadingFinished", { requestId: "2" });
    await Bun.sleep(60);
    for (const id of ["1", "2", "3"]) context.exchange(abortedForm(id), null);
    await recorder.flush();

    expect(entries().map(({ request }) => request.body)).toEqual([null, null, "--3\r\na"]);
  });

  test("is whole in a failed request if Playwright gives it, which it does only for a body without files", async () => {
    const [sent] = await end(aborted({ postData: Buffer.from('{"a":1}') }));

    expect(sent).toMatchObject({ body: '{"a":1}', body_encoding: "text" });
    expect(sent?.body_missing).toBeUndefined();
  });

  test("is written as far as it is known, with what is missing", async () => {
    const [sent] = await end(upload({ postData: Buffer.from("a") }));

    expect(sent).toMatchObject({ body: "a", body_missing: "Chrome gave only 1 of 3 bytes" });
  });

  test.each([
    ["a failed request", aborted()],
    ["a stream over HTTP/2", { method: "POST", headers: [AUTHORITY] }],
    ["a DELETE over HTTP/2, which does not tell a stream from nothing", { method: "DELETE", headers: [AUTHORITY] }],
    ["a request that came in chunks", { method: "POST", headers: [HOST, ["Transfer-Encoding", "chunked"]] }],
    ["an empty part that stands for a file", { method: "POST", headers: [AUTHORITY], postData: Buffer.alloc(0) }],
  ] as const)("is not taken for empty for %s", async (_name, request) => {
    expect(await end(request)).toMatchObject([NOT_TOLD]);
  });

  test("is given up once its tab is closed, which reports no end", async () => {
    tappedBodyLimits.keepMs = 20;
    context.devTools.sent("1", { body: "--1\r\na", contentType: typeOf("1") });
    context.devTools.emit("close");
    await Bun.sleep(60);

    expect(await end(abortedForm("1"))).toMatchObject([NOT_GIVEN]);
  });

  test.each([
    ["a DELETE over HTTP/1.1 without a length", { method: "DELETE", headers: [HOST] }],
    ["a POST with a length of 0", { method: "POST", headers: [HOST, ["Content-Length", "0"]] }],
    ["a POST over HTTP/2 with a length of 0", { method: "POST", headers: [AUTHORITY, ["content-length", "0"]] }],
    ["a GET that failed", { method: "GET", headers: [], failure: ABORTED }],
  ] as const)("is empty for %s", async (_name, request) => {
    const [sent] = await end(request);

    expect(sent).toMatchObject({ body: "", body_encoding: "text" });
    expect(sent?.body_missing).toBeUndefined();
  });
});

describe("a CORS preflight", () => {
  function preflight(url = "https://note.com/api"): void {
    context.devTools.emit("Network.requestWillBeSent", {
      requestId: "1",
      initiator: { type: "preflight" },
      request: { url, method: "OPTIONS", headers: { Origin: "https://editor.note.com" } },
    });
  }

  const emit = (event: string, fields: object): void => {
    context.devTools.emit(`Network.${event}`, { requestId: "1", ...fields });
  };

  test("is written with its response and the headers as they were sent", async () => {
    const entry = await entryOf(() => {
      preflight();
      emit("requestWillBeSentExtraInfo", { headers: { Host: "note.com" } });
      emit("responseReceivedExtraInfo", { headers: { Vary: "a\nb", "Set-Cookie": "a=1" } });
      emit("responseReceived", { response: { status: 204, statusText: "No Content", headers: { Vary: "a\nb" } } });
      emit("loadingFinished", {});
    });

    expect(entry).toMatchObject({
      kind: "http",
      finished_at: expect.any(String),
      request: { method: "OPTIONS", url: "https://note.com/api", headers: [["Host", "note.com"]], body: "" },
      response: {
        status_code: 204,
        headers: [
          ["Vary", "a"],
          ["Vary", "b"],
          ["Set-Cookie", "a=1"],
        ],
        body: "",
      },
    });
    expect(entry.request.headers_missing).toBeUndefined();
    expect(entry.response?.headers_missing).toBeUndefined();
  });

  test("has the headers as they were sent also if Chrome reports them before the request", async () => {
    const entry = await entryOf(() => {
      emit("requestWillBeSentExtraInfo", { headers: { Host: "note.com" } });
      emit("responseReceivedExtraInfo", { headers: { "Set-Cookie": "a=1" } });
      preflight();
      emit("responseReceived", { response: { status: 204, statusText: "No Content", headers: {} } });
      emit("loadingFinished", {});
    });

    expect(entry.request.headers).toEqual([["Host", "note.com"]]);
    expect(entry.response?.headers).toEqual([["Set-Cookie", "a=1"]]);
    expect(entry.request.headers_missing).toBeUndefined();
    expect(entry.response?.headers_missing).toBeUndefined();
  });

  test.each([
    ["has a length of 0", { "Content-Length": "0" }, { body: "", body_encoding: "text" }],
    [
      "may have a body",
      { "Content-Length": "5" },
      { body: null, body_encoding: null, body_missing: "Chrome does not give the body of a preflight" },
    ],
  ])("tells what is known of a response that %s", async (_name, headers, body) => {
    const entry = await entryOf(() => {
      preflight();
      emit("responseReceived", { response: { status: 200, statusText: "OK", headers } });
      emit("loadingFinished", {});
    });

    expect(entry.request).toMatchObject({
      headers: [["Origin", "https://editor.note.com"]],
      headers_missing: "Chrome gave only the headers known before the request was sent",
    });
    expect(entry.response).toMatchObject({ ...body, headers_missing: expect.any(String) });
  });

  test("tells that headers of the response may be missing if Chrome tells only those that the page may see", async () => {
    const entry = await entryOf(() => {
      preflight();
      emit("requestWillBeSentExtraInfo", { headers: { Host: "note.com" } });
      emit("responseReceived", { response: { status: 204, statusText: "No Content", headers: { Vary: "a" } } });
      emit("loadingFinished", {});
    });

    expect(entry.request.headers_missing).toBeUndefined();
    expect(entry.response).toMatchObject({
      headers: [["Vary", "a"]],
      headers_missing: "Chrome did not give the headers as a server sent them, such as Set-Cookie",
    });
  });

  test("that is running when the capture stops is written", async () => {
    const recorder = await record();
    preflight();
    await recorder.stop();

    expect(entries()).toMatchObject([{ request: { method: "OPTIONS" } }]);
    expect(entries()[0]?.finished_at).toBeUndefined();
  });

  test("of a request the capture waits for is written", async () => {
    const recorder = await record();
    recorderLimits.stopMs = 5_000;
    const request = fakeRequest();
    context.emit("request", request);
    const stopped = recorder.stop();
    preflight();
    emit("loadingFailed", { errorText: "net::ERR_FAILED" });
    context.emit("requestfinished", request);
    await stopped;

    expect(entries().map(({ request: { method } }) => method)).toEqual(["OPTIONS", "GET"]);
  });

  test("is written with why it failed", async () => {
    const entry = await entryOf(() => {
      preflight();
      context.devTools.emit("Network.loadingFailed", { requestId: "1", errorText: "net::ERR_FAILED" });
    });

    expect(entry).toMatchObject({ request: { method: "OPTIONS" }, failure: "net::ERR_FAILED" });
  });

  test("to another domain is not written", async () => {
    const recorder = await record("note.com");
    preflight("https://example.com/");
    context.devTools.emit("Network.loadingFailed", { requestId: "1", errorText: "net::ERR_FAILED" });
    await recorder.flush();

    expect(entries()).toEqual([]);
  });
});

describe("a WebSocket", () => {
  const URL_OF_SOCKET = "wss://note.com/socket";
  const NOT_TOLD_APART = "The handshake could not be told apart from that of another WebSocket with this URL";
  const NOT_SEEN = "Chrome did not report the handshake, as in a worker or a frame of another site";

  class FakeSocket extends EventEmitter {
    url = (): string => URL_OF_SOCKET;
  }

  const emit = (event: string, requestId: string, fields: object = {}): void => {
    context.devTools.emit(`Network.webSocket${event}`, { requestId, ...fields });
  };

  /** Reports the handshake of a WebSocket of the page over the DevTools protocol. */
  function shakeHands(requestId: string): void {
    emit("Created", requestId, { url: URL_OF_SOCKET });
    emit("WillSendHandshakeRequest", requestId, { request: { headers: { Host: "note.com", Cookie: requestId } } });
    const response = { status: 101, statusText: "Switching Protocols", headers: { B: requestId } };
    emit("HandshakeResponseReceived", requestId, { response });
  }

  function open(): FakeSocket {
    const socket = new FakeSocket();
    page.emit("websocket", socket);
    return socket;
  }

  test("is written with its handshake and messages when it closes", async () => {
    const entry = await entryOf(() => {
      shakeHands("1");
      const socket = open();
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "やあ" } });
      emit("FrameReceived", "1", { response: { opcode: 2, payloadData: "/w==" } });
      socket.emit("framesent", { payload: "やあ" });
      socket.emit("framereceived", { payload: Buffer.from([0xff]) });
      socket.emit("close");
    });

    expect(entry).toMatchObject({
      kind: "websocket",
      finished_at: expect.any(String),
      request: {
        method: "GET",
        url: URL_OF_SOCKET,
        headers: [
          ["Host", "note.com"],
          ["Cookie", "1"],
        ],
      },
      response: { status_code: 101, headers: [["B", "1"]], body: "" },
      messages: [
        { from_client: true, body: "やあ", body_encoding: "text" },
        { from_client: false, body: "/w==", body_encoding: "base64" },
      ],
    });
    expect(entry.request.headers_missing).toBeUndefined();
    expect(entry.messages_missing).toBeUndefined();
  });

  test("tells that an empty message that the page sent as bytes may be a Blob", async () => {
    const entry = await entryOf(() => {
      shakeHands("1");
      const socket = open();
      emit("FrameSent", "1", { response: { opcode: 2, payloadData: "" } });
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "a" } });
      socket.emit("framesent", { payload: "a" });
      socket.emit("close");
    });

    const reason = "Chrome tells a Blob that the page sends like an empty message, without what is in it";
    expect(entry.messages).toMatchObject([
      { from_client: true, body: null, body_encoding: null, body_missing: reason },
      { from_client: true, body: "a" },
    ]);
    expect(entry.messages_missing).toBe(reason);
  });

  test("has its empty messages too, which Playwright does not report", async () => {
    const entry = await entryOf(() => {
      shakeHands("1");
      const socket = open();
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "" } });
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "a" } });
      socket.emit("framesent", { payload: "a" });
      emit("FrameReceived", "1", { response: { opcode: 2, payloadData: "" } });
      socket.emit("close");
    });

    expect(entry.messages).toMatchObject([
      { from_client: true, body: "", body_encoding: "text" },
      { from_client: true, body: "a" },
      { from_client: false, body: "", body_encoding: "base64" },
    ]);
  });

  test("tells that messages may be missing if the two reports differ", async () => {
    const entry = await entryOf(() => {
      shakeHands("1");
      const socket = open();
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "a" } });
      emit("FrameSent", "1", { response: { opcode: 1, payloadData: "" } });
      socket.emit("close");
    });

    expect(entry).toMatchObject({ messages: [], messages_missing: expect.stringContaining("empty messages") });
  });

  test.each([
    ["the page opened two", ["1", "2"], 2, NOT_TOLD_APART],
    ["a worker opened the other", ["1"], 2, NOT_TOLD_APART],
    ["a worker opened it, and the page one that Playwright did not report", ["1", "2"], 1, NOT_TOLD_APART],
    ["a worker opened it", [], 1, NOT_SEEN],
  ])("has no handshake if %s", async (_name, shaken, opened, reason) => {
    const recorder = await record();
    for (const id of shaken) shakeHands(id);
    const sockets = Array.from({ length: opened }, open);
    for (const socket of sockets.reverse()) socket.emit("close");
    await recorder.flush();

    expect(entries()).toHaveLength(opened);
    for (const entry of entries()) {
      expect(entry.request).toMatchObject({ headers: [], headers_missing: reason, body: "" });
      expect(entry.response).toBeUndefined();
      expect(entry.messages_missing).toContain("empty messages");
    }
  });

  test("has no handshake if the other one is reported while it is written", async () => {
    const recorder = await record();
    shakeHands("1");
    const worker = open();
    const { promise, resolve } = Promise.withResolvers<object>();
    spyOn(context.devTools, "send").mockReturnValue(promise);
    worker.emit("close");
    open();
    resolve({});
    await recorder.flush();

    expect(entries()).toMatchObject([{ request: { headers: [], headers_missing: NOT_TOLD_APART } }]);
  });

  test("has no handshake that began before the tab went to another page, which Playwright does not report", async () => {
    const entry = await entryOf(() => {
      emit("Created", "1", { url: URL_OF_SOCKET });
      page.emit("framenavigated", { parentFrame: () => null });
      emit("WillSendHandshakeRequest", "1", { request: { headers: { Host: "note.com" } } });
      open().emit("close");
    });

    expect(entry.request).toMatchObject({ headers: [], headers_missing: NOT_TOLD_APART });
  });

  test.each([
    ["not sent", () => {}],
    [
      "sent while it is written",
      () => emit("WillSendHandshakeRequest", "1", { request: { headers: { Host: "note.com" } } }),
    ],
  ])(
    "has no handshake of one that the page opened and that was %s, as Playwright did not report it",
    async (_name, go) => {
      const recorder = await record();
      emit("Created", "1", { url: URL_OF_SOCKET });
      spyOn(context.devTools, "send").mockImplementation(async () => go());
      open().emit("close");
      await recorder.flush();

      expect(entries()).toMatchObject([{ request: { headers: [], headers_missing: NOT_TOLD_APART } }]);
      expect(entries()[0]?.messages_missing).toBeDefined();
    },
  );

  test("keeps the handshake it was written with when another one opens later", async () => {
    const recorder = await record();
    shakeHands("1");
    open().emit("close");
    await recorder.flush();
    shakeHands("2");
    open().emit("close");
    await recorder.flush();

    expect(entries().map(({ response }) => response?.status_code)).toEqual([101, undefined]);
    expect(entries()[1]?.request.headers_missing).toBe(NOT_TOLD_APART);
  });

  test("is written with why it failed", async () => {
    const entry = await entryOf(() => {
      emit("Created", "1", { url: URL_OF_SOCKET });
      emit("WillSendHandshakeRequest", "1", { request: { headers: { Host: "note.com" } } });
      const socket = open();
      socket.emit("socketerror", "Unexpected response code: 200");
      socket.emit("close");
    });

    expect(entry).toMatchObject({
      request: { headers: [["Host", "note.com"]] },
      failure: "Unexpected response code: 200",
      messages: [],
    });
    expect(entry.response).toBeUndefined();
  });

  test("that is open when the capture stops is written without an end", async () => {
    const recorder = await record();
    const socket = open();
    socket.emit("framesent", { payload: "a" });
    await recorder.stop();
    socket.emit("close");
    await recorder.flush();

    expect(entries()).toMatchObject([{ kind: "websocket", messages: [{ body: "a" }] }]);
    expect(entries()[0]?.finished_at).toBeUndefined();
  });
});

describe("what is recorded", () => {
  test("is limited to the domain", async () => {
    const recorder = await record("note.com");
    context.exchange({ url: "https://example.com/note.com" }, { body: "a" });
    context.exchange({ url: "https://api.NOTE.com/" }, { body: "a" });
    await recorder.flush();

    expect(entries().map(({ request }) => request.url)).toEqual(["https://api.NOTE.com/"]);
  });

  test.each(["data:text/plain,a", "blob:https://note.com/1", "chrome-extension://a/b.js"])(
    "leaves out %s, which is not sent",
    async (url) => {
      const recorder = await record();
      context.exchange({ url }, { body: "a" });
      await recorder.flush();

      expect(entries()).toEqual([]);
    },
  );

  test("goes on without the DevTools protocol, with a warning", async () => {
    const logs = captureLogs();
    context.devToolsFailure = new Error("No session");

    const entry = await entryOf(() => context.exchange({}, { body: "a" }));

    expect(entry.response?.body).toBe("a");
    expect(logs.records.map(({ level }) => level)).toEqual(["warning"]);
    expect(logs.text).toContain("No session");
  });
});

describe("stop", () => {
  test("waits for a request that is running", async () => {
    const recorder = await record();
    recorderLimits.stopMs = 5_000;
    const request = fakeRequest();
    context.emit("request", request);
    const stopped = recorder.stop();
    context.emit("response", fakeResponse(request, { body: "late" }));
    context.emit("requestfinished", request);
    await stopped;

    expect(entries()).toMatchObject([{ response: { body: "late" } }]);
  });

  test("writes a request that does not end with what is known of it", async () => {
    const recorder = await record();
    const answered = fakeRequest({ url: "https://note.com/stream" });
    context.emit("request", answered);
    context.emit("response", fakeResponse(answered, { headers: [["A", "1"]], body: new Promise(() => {}) }));
    context.emit("request", fakeRequest({ url: "https://note.com/silent" }));
    await recorder.stop();

    const written = entries().toSorted((one, other) => one.id - other.id);
    expect(written.map(({ finished_at }) => finished_at)).toEqual([undefined, undefined]);
    expect(written[0]?.response).toEqual({
      status_code: 200,
      reason: "OK",
      headers: [["A", "1"]],
      body: null,
      body_encoding: null,
      body_missing: "The capture stopped before the response ended",
    });
    expect(written[1]?.response).toBeUndefined();
  });

  const redirect = { status: 302, headers: [["Location", "/new"]] } as const;

  test.each([true, false])("waits for where a request is redirected to (ended after the stop: %p)", async (late) => {
    const recorder = await record();
    recorderLimits.stopMs = 5_000;
    const first = fakeRequest({ url: "https://note.com/old" });
    context.emit("request", first);
    const end = (): void => {
      context.emit("response", fakeResponse(first, redirect));
      context.emit("requestfinished", first);
    };
    if (!late) end();
    const stopped = recorder.stop();
    if (late) end();
    await Bun.sleep(20);
    context.exchange({ url: "https://note.com/new", redirectedFrom: first }, { body: "a" });
    await stopped;

    expect(entries().map(({ request }) => request.url)).toEqual(["https://note.com/old", "https://note.com/new"]);
    expect(entries()[1]?.redirected_from).toEqual({ id: 1, url: "https://note.com/old" });
  });

  test("does not wait long for a redirect that the page does not follow", async () => {
    const recorder = await record();
    Object.assign(recorderLimits, { stopMs: 60_000, redirectMs: 20 });
    context.exchange({}, redirect);
    await recorder.stop();

    expect(entries()).toHaveLength(1);
  });

  test("records no redirect of a request that was sent after it", async () => {
    const recorder = await record();
    recorderLimits.stopMs = 5_000;
    const running = fakeRequest({ url: "https://note.com/running" });
    context.emit("request", running);
    const stopped = recorder.stop();
    const later = fakeRequest({ url: "https://note.com/later" });
    context.emit("request", later);
    context.exchange({ url: "https://note.com/new", redirectedFrom: later });
    context.emit("requestfinished", running);
    await stopped;

    expect(entries().map(({ request }) => request.url)).toEqual(["https://note.com/running"]);
  });

  test("does not wait for a request once every tab is closed", async () => {
    const recorder = await record();
    recorderLimits.stopMs = 60_000;
    context.emit("request", fakeRequest());
    page.close();
    await recorder.stop();

    expect(entries()).toHaveLength(1);
  });

  test("records nothing that is sent after it", async () => {
    const recorder = await record();
    await recorder.stop();
    context.exchange({}, { body: "a" });
    await recorder.flush();

    expect(entries()).toEqual([]);
  });
});

test("flush does not wait for a request that ended after it was called", async () => {
  recorderLimits.readMs = 5_000;
  const recorder = await record();
  const first = Promise.withResolvers<Buffer>();
  const second = Promise.withResolvers<Buffer>();
  context.exchange({ url: "https://note.com/1" }, { body: first.promise });
  const flushed = recorder.flush().then(() => "flushed");
  context.exchange({ url: "https://note.com/2" }, { body: second.promise });
  first.resolve(Buffer.from("a"));

  const result = await Promise.race([flushed, Bun.sleep(1_000).then(() => "still waiting")]);
  second.resolve(Buffer.from("b"));
  await recorder.flush();

  expect(result).toBe("flushed");
  expect(entries()).toHaveLength(2);
});

test("a file that cannot be written ends the recording with a reason, and nothing is written after the gap", async () => {
  const logs = captureLogs();
  const recorder = await record();
  context.exchange({ url: "https://note.com/1" }, { body: "a" });
  await recorder.flush();
  const failure = Object.assign(new Error("ENOSPC: no space left on device, write"), {
    code: "ENOSPC",
    syscall: "write",
  });
  const append = spyOn(writer, "append").mockImplementationOnce(() => {
    throw failure;
  });
  context.exchange({ url: "https://note.com/2" }, { body: "a" });
  context.exchange({ url: "https://note.com/3" }, { body: "a" });
  await recorder.flush();

  expect(append).toHaveBeenCalledTimes(1);
  expect(entries().map(({ request }) => request.url)).toEqual(["https://note.com/1"]);
  expect(recorder.failure).toBe(
    "The recording stopped during the capture: OSError: No space left on device " +
      `(traffic after that is not recorded; ${writer.path} holds the traffic before it)`,
  );
  expect(logs.records.map(({ level }) => level)).toEqual(["error"]);
});
