import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { type CaptureEntry, readCaptureFile } from "../../src/investigator/capture_file.ts";
import { run } from "../../src/investigator/cli.ts";
import { CaptureSession } from "../../src/investigator/core.ts";
import { closeLimits } from "../../src/utils/cleanup.ts";
import { afterTest } from "../helpers/after_test.ts";
import { captureOutput } from "../helpers/capture.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const UPLOADED = Buffer.from([0xff, 0xd8, 0x00, 0x80]);

/** An image that Chrome gives up before all of it has come. */
const BROKEN_IMAGE = Buffer.alloc(200_000, "x");
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/MediaBox[0 0 9 9]/Parent 2 0 R>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

/** How often the server of a test was asked for each path. */
const asked = new Map<string, number>();

const PAGE = `<!doctype html><title>調査</title><button id="go">go</button><script>
const read = async (...args) => (await fetch(...args)).text();
const other = location.origin.replace("127.0.0.1", "localhost");
document.querySelector("#go").onclick = async () => {
  await read("/json?a=1");
  await read("/echo", { method: "POST", body: "本文" });
  const form = new FormData();
  form.append("file", new File([new Uint8Array([255, 216, 0, 128])], "a.jpg", { type: "image/jpeg" }));
  await read("/upload", { method: "POST", body: form });
  await read("/moved");
  await read("/cached");
  await read("/cached");
  await read("/png");
  await read("/broken").catch(() => {});
  await read("/empty");
  await read("/invalid");
  await read(other + "/cors", { method: "PUT", headers: { "x-test": "1" }, body: "{}" });
  await new Promise((resolve) => {
    const socket = new WebSocket(location.origin.replace("http", "ws") + "/socket");
    socket.onopen = () => socket.send("やあ");
    socket.onmessage = () => socket.close();
    socket.onclose = resolve;
  });
  fetch("/stream");
  document.title = "done";
};
</script>`;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "PUT",
  "access-control-allow-headers": "x-test",
};

function startServer(): string {
  const second = Promise.withResolvers<void>();
  let sockets = 0;
  asked.clear();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(request, self) {
      const { pathname } = new URL(request.url);
      asked.set(pathname, (asked.get(pathname) ?? 0) + 1);
      switch (pathname) {
        case "/":
          return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
        case "/json":
          return Response.json({ 名前: "値" }, { headers: { "set-cookie": "a=1" } });
        case "/echo":
        case "/upload":
          return new Response(String((await request.arrayBuffer()).byteLength));
        case "/reversed": {
          const body = await request.text();
          if (body.includes("first")) await second.promise;
          else if (body.includes("second")) setTimeout(() => second.resolve(), 100);
          return new Response(body);
        }
        case "/never":
          await request.arrayBuffer();
          return await new Promise<Response>(() => {});
        case "/form":
          return new Response('<input type="file">', { headers: { "content-type": "text/html" } });
        case "/moved":
          return new Response("moved", { status: 302, headers: { location: "/json?moved" } });
        case "/cached":
          return new Response("cached", { headers: { "cache-control": "max-age=600" } });
        case "/png":
          return new Response(PNG, { headers: { "content-type": "image/png" } });
        case "/broken":
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("half"));
                setTimeout(() => controller.error(new Error("broken")), 50);
              },
            }),
          );
        case "/broken.png":
          return new Response(BROKEN_IMAGE, { headers: { "content-type": "image/png" } });
        case "/counted.js":
          return new Response(`var count = ${asked.get(pathname)};`, {
            headers: { "content-type": "text/javascript", "cache-control": "max-age=600" },
          });
        case "/ahead.js":
          return new Response(`var ahead = ${asked.get(pathname)};`, {
            headers: { "content-type": "text/javascript", "cache-control": "no-store" },
          });
        case "/pdf":
          return new Response(PDF, { headers: { "content-type": "application/pdf" } });
        case "/pdf-without-type":
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(PDF));
                controller.close();
              },
            }),
          );
        case "/file":
          return new Response("a", { headers: { "content-disposition": "attachment" } });
        case "/error":
          return new Response(
            new ReadableStream({ start: (controller) => void setTimeout(() => controller.close(), 20) }),
            {
              status: 500,
              headers: { "content-type": "text/html" },
            },
          );
        case "/empty":
          return new Response(null, { status: 204 });
        case "/confirmed":
          return new Response(request.headers.has("if-none-match") ? null : "confirmed", {
            status: request.headers.has("if-none-match") ? 304 : 200,
            headers: { etag: '"1"', "cache-control": "no-cache" },
          });
        case "/worker.js":
          return new Response(
            `onfetch = (event) => {
              if (event.request.url.includes("made")) event.respondWith(new Response("made"));
              if (event.request.url.includes("passed")) event.respondWith(fetch(event.request));
            };
            onactivate = (event) => event.waitUntil(clients.claim());`,
            { headers: { "content-type": "text/javascript" } },
          );
        case "/preflight":
          return new Response(request.method === "OPTIONS" ? "why" : "ok", { headers: CORS });
        case "/refused":
          return new Response("no", { status: 403 });
        case "/invalid":
          return new Response(new Uint8Array([0x82, 0xa0, 0xff]), { headers: { "content-type": "application/json" } });
        case "/cors":
          return new Response(request.method === "OPTIONS" ? null : "ok", { headers: CORS });
        case "/socket":
          return self.upgrade(request, { headers: { "x-socket": String(++sockets) } })
            ? undefined
            : new Response("no", { status: 400 });
        case "/stream":
          return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array([65])) }));
        default:
          return new Response("not found", { status: 404 });
      }
    },
    websocket: { message: (socket, message) => void socket.send(`echo ${message}`) },
    error: () => new Response("error", { status: 500 }),
  });
  afterTest(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

/** Answers over HTTP/1.1 as a path tells: in chunks or not, and with the end or cut off. */
async function startRawServer(): Promise<string> {
  const answers: Record<string, readonly [headers: string, body: string]> = {
    "/short": ["Content-Length: 500000\r\n", `var a = 1;//${"x".repeat(200_000)}`],
    "/half-chunks": ["Transfer-Encoding: chunked\r\n", "5\r\nvar a\r\n"],
    "/no-end": ["", "var a = 1;"],
    "/denied": ["Content-Length: 50\r\n", "short"],
  };
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (data) => {
      const [headers, body] = answers[String(data).split(" ")[1] ?? ""] ?? ["Content-Length: 0\r\n", ""];
      socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/javascript\r\n${headers}\r\n${body}`);
      setTimeout(() => socket.end(), 50);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  afterTest(() => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Opens the installed Chrome without a window and without a way to other computers. */
function useHeadlessChrome(): void {
  const launch = chromium.launch.bind(chromium);
  spyOn(chromium, "launch").mockImplementation((options) =>
    launch({
      ...options,
      channel: "chrome",
      headless: true,
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"],
    }),
  );
}

/** On a busy computer, Windows lets go of the profile of a closed Chrome only after several seconds. */
function giveTimeToClose(): void {
  const { stepTimeoutMs } = closeLimits;
  afterTest(() => {
    closeLimits.stepTimeoutMs = stepTimeoutMs;
  });
  closeLimits.stepTimeoutMs = 60_000;
}

const PAGE_TOOLS = `
  const read = (...args) => fetch(...args).then((response) => response.text()).catch(() => {});
  const load = (src) => new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = script.onerror = resolve;
    document.head.append(script);
  });
  const connect = (path) => new Promise((resolve) => {
    const socket = new WebSocket(location.origin.replace("http", "ws") + path);
    socket.onopen = socket.onerror = () => resolve(socket);
  });
  const close = (socket) => new Promise((resolve) => {
    socket.onclose = resolve;
    socket.close();
  });
  const inWorker = (code) => new Promise((resolve) => {
    const worker = new Worker(URL.createObjectURL(new Blob(["(async () => {" + code + "})().then(() => postMessage(1))"])));
    worker.onmessage = resolve;
  });`;

/** Returns the path and the query of an entry with its method. */
function callOf({ request }: CaptureEntry): string {
  const { pathname, search } = new URL(request.url);
  return `${request.method} ${pathname}${search}`;
}

/** Records what a script does in a page with a file input that holds a file of 50 bytes. */
async function captureOf(script: string): Promise<readonly CaptureEntry[]> {
  useHeadlessChrome();
  giveTimeToClose();
  const origin = startServer();
  const directory = makeTempDir();
  const file = join(directory, "traffic.jsonl");
  const chosen = join(directory, "chosen");
  writeFileSync(chosen, new Uint8Array(50).fill(0x41));
  const session = new CaptureSession();
  afterTest(() => session.close());
  const page = await session.start({ output: file, restoreSession: false });
  await session.navigate(`${origin}/form`);
  await page.setInputFiles("input", chosen);
  await page.evaluate(`(async () => {${PAGE_TOOLS}${script}})()`);
  await session.close();
  return readCaptureFile(file).entries;
}

interface Exported {
  readonly kind: string;
  readonly request: { readonly method: string; readonly url: string; readonly body: string | null };
  readonly response?: { readonly status_code: number; readonly body: string | null; readonly body_missing?: string };
  readonly failure?: string;
  readonly served_from?: string;
}

describe("a capture with a real Chrome", () => {
  test("is recorded, analyzed and exported", async () => {
    useHeadlessChrome();
    giveTimeToClose();
    const origin = startServer();
    const other = origin.replace("127.0.0.1", "localhost");
    const directory = makeTempDir();
    const file = join(directory, "traffic.jsonl");
    const session = new CaptureSession();
    afterTest(() => session.close());
    await session.start({ output: file, restoreSession: false });
    expect(await session.navigate(`${origin}/`)).toBe(`Navigated to ${origin}/, title: 調査`);
    await session.click("#go");
    while (!(await session.getPageContent()).includes("<title>done</title>")) await Bun.sleep(50);
    const traffic = (await session.getTraffic()).map(({ method, url, status }) => `${method} ${url} ${status}`);
    await session.close();

    expect(traffic.toSorted()).toEqual(
      [
        `GET ${origin}/ 200`,
        `GET ${origin}/json?a=1 200`,
        `POST ${origin}/echo 200`,
        `POST ${origin}/upload 200`,
        `GET ${origin}/moved 302`,
        `GET ${origin}/json?moved 200`,
        `GET ${origin}/cached 200`,
        `GET ${origin}/png 200`,
        `GET ${origin}/broken 200`,
        `GET ${origin}/empty 204`,
        `GET ${origin}/invalid 200`,
        `PUT ${other}/cors 200`,
        `GET ${origin.replace("http", "ws")}/socket 101`,
      ].toSorted(),
    );

    const written = captureOutput();
    const json = join(directory, "traffic.json");
    expect(await run(["export", file, "-o", json])).toBe(0);
    expect(await run(["analyze", file, "--pattern", "^POST .*/upload", "--body"])).toBe(0);
    expect(written.stderr).toBe("");
    expect(written.stdout).toContain("Found 1 matching request(s):");
    expect(written.stdout).toContain('name="file"; filename="a.jpg"');

    const exported: readonly Exported[] = JSON.parse(readFileSync(json, "utf8"));
    const find = (call: string): Exported[] =>
      exported.filter(({ request }) => `${request.method} ${new URL(request.url).pathname}` === call);
    expect(find("GET /json")[0]?.response?.body).toBe('{"名前":"値"}');
    expect(find("POST /echo")[0]?.request.body).toBe("本文");
    expect(Buffer.from(find("POST /upload")[0]?.request.body ?? "", "base64").includes(UPLOADED)).toBe(true);
    expect(find("GET /png")[0]?.response?.body).toBe(PNG.toString("base64"));
    expect(
      find("GET /cached")
        .map(({ served_from }) => served_from)
        .toSorted(),
    ).toEqual(["cache", "network"]);
    expect(find("GET /moved")[0]?.response?.body_missing).toContain("redirect");
    expect(find("GET /broken")[0]).toMatchObject({ failure: expect.any(String), response: { body: null } });
    expect(find("OPTIONS /cors")[0]?.response?.status_code).toBe(200);
    expect(find("GET /stream")[0]?.response?.body_missing).toBe("The capture stopped before the response ended");
    expect(find("GET /socket")[0]).toMatchObject({
      kind: "websocket",
      messages: [
        { from_client: true, body: "やあ" },
        { from_client: false, body: "echo やあ" },
      ],
    });
  }, 120_000);

  test("keeps the fields of a form with a file of the disk, and tells that the file is missing", async () => {
    useHeadlessChrome();
    giveTimeToClose();
    const origin = startServer();
    const directory = makeTempDir();
    const file = join(directory, "traffic.jsonl");
    writeFileSync(join(directory, "a.jpg"), new Uint8Array(50).fill(0xff));
    const session = new CaptureSession();
    afterTest(() => session.close());
    const page = await session.start({ output: file, restoreSession: false });
    await session.navigate(`${origin}/form`);
    await page.setInputFiles("input", join(directory, "a.jpg"));
    await page.evaluate(`(async () => {
      const send = (path, title, options) => {
        const form = new FormData();
        form.append("title", title);
        form.append("file", document.querySelector("input").files[0]);
        return fetch(path, { method: "POST", body: form, ...options }).then((response) => response.text());
      };
      await Promise.all([send("/upload", "first"), send("/upload", "second")]);
      const body = document.querySelector("input").files[0];
      await fetch("/upload", { method: "PUT", body }).then((response) => response.text());
      await send("/never", "aborted", { signal: AbortSignal.timeout(300) }).catch(() => {});
    })()`);
    await session.close();

    const { entries } = readCaptureFile(file);
    const sent = entries.filter(({ request }) => request.method === "POST");
    expect(sent).toHaveLength(3);
    const findByTitle = (title: string): (typeof sent)[number] | undefined =>
      sent.find(({ request }) => request.body?.includes(`\r\n\r\n${title}\r\n`));
    for (const title of ["first", "second"]) {
      const entry = findByTitle(title);
      const length = Buffer.byteLength(entry?.request.body ?? "");
      expect(entry?.request.body).toContain('filename="a.jpg"');
      expect(entry?.request.body_missing).toBe(`Chrome gave only ${length} of ${length + 50} bytes`);
      expect(entry?.response?.body).toBe(String(length + 50));
    }
    expect(entries.find(({ request }) => request.method === "PUT")).toMatchObject({
      request: { body: null, body_missing: "Chrome did not give the body that was sent" },
      response: { status_code: 200, body: null, body_missing: expect.any(String) },
    });
    const aborted = findByTitle("aborted");
    expect(aborted?.failure).toBe("net::ERR_ABORTED");
    expect(aborted?.request.body_missing).toMatch(/^Chrome gave \d+ bytes, and does not tell whether that is all$/);
  }, 120_000);

  test.each([
    ["forms", "POST", "new FormData()", ""],
    ["Blobs", "PUT", "null", ""],
    ["forms with one boundary", "POST", "null", "multipart/form-data; boundary=same"],
  ])(
    "does not mix up %s that are sent at the same time and answered in reverse",
    async (_name, method, form, type) => {
      const entries = await captureOf(`
      const send = (text) => {
        const form = ${form};
        form?.append("file", new Blob([text]), "a");
        const body = form ?? new Blob(["--same\\r\\n\\r\\n" + text + "\\r\\n--same--"], { type: "${type}" });
        return fetch("/reversed", { method: "${method}", body }).then((response) => response.text());
      };
      await Promise.all([send("first "), send("second")]);`);

      const sent = entries.filter(({ request }) => request.method === method);
      expect(sent.map(({ request }) => /first|second/.exec(request.body ?? "")?.[0])).toEqual(["second", "first"]);
      for (const { request, response } of sent) {
        expect(request.body_missing).toBeUndefined();
        expect(response?.body).toBe(request.body ?? "");
      }
    },
    120_000,
  );

  test("tells a whole body from a part, and an empty one from an unknown one", async () => {
    const raw = await startRawServer();
    const entries = await captureOf(`
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) await read("/echo", { method });
      await read("/echo?json", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      await read("/echo?blob", { method: "DELETE", body: new Blob(["xyz"]) });
      await read("/echo?head", { method: "HEAD" });
      for (const path of ["/json", "/empty", "/confirmed", "/confirmed", "/cached", "/cached"]) await read(path);
      for (const path of ["/short", "/half-chunks", "/no-end"]) await load("${raw}" + path);
      await read(location.origin.replace("127.0.0.1", "localhost") + "/preflight", { method: "PUT", body: "a" });
      await inWorker(\`
        const send = (signal) => fetch("\${location.origin}/never", { method: "POST", body: new Blob(["a"]), signal });
        await send(AbortSignal.timeout(300)).catch(() => {});\`);
      await navigator.serviceWorker.register("/worker.js");
      await navigator.serviceWorker.ready;
      while (!navigator.serviceWorker.controller) await new Promise((resolve) => setTimeout(resolve, 20));
      await read("/made");
      await read("/json?passed");
      const started = new Promise((resolve) => {
        fetch("/stream?json", { headers: { a: "1" } }).then(resolve);
      });
      await started;`);

    const shown = entries.map((entry) => {
      const { request, response, failure } = entry;
      const sent = [request.body, request.body_missing, request.headers_missing];
      const received = [response?.body?.slice(0, 9), response?.body_missing, response?.headers_missing];
      return [callOf(entry), sent, received, failure] as const;
    });
    const of = (call: string): unknown[] => shown.filter(([name]) => name === call).map(([, ...fields]) => fields);
    const notSent = "Chrome gave only the headers known before the request was sent";
    const notReceived = "Chrome did not give the headers as a server sent them, such as Set-Cookie";
    const given = (body: string): unknown[] => [body, undefined, undefined];
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(of(`${method} /echo`)).toEqual([[given(""), given("0"), undefined]]);
    }
    expect(of("POST /echo?json")).toEqual([[given("{}"), given("2"), undefined]]);
    expect(of("DELETE /echo?blob")).toEqual([[given("xyz"), given("3"), undefined]]);
    expect(of("HEAD /echo?head")).toEqual([[given(""), given(""), undefined]]);
    expect(of("GET /json")).toEqual([[given(""), given('{"名前":"値"'), undefined]]);
    expect(of("GET /empty")).toEqual([[given(""), given(""), undefined]]);
    expect(of("GET /confirmed")).toEqual([
      [given(""), given("confirmed"), undefined],
      [
        given(""),
        [
          "confirmed",
          undefined,
          "The server only confirmed what the cache held: these are the headers of both answers",
        ],
        undefined,
      ],
    ]);
    expect(of("GET /cached")).toEqual([
      [given(""), given("cached"), undefined],
      [["", undefined, notSent], ["cached", undefined, notReceived], undefined],
    ]);
    const mismatch = "net::ERR_CONTENT_LENGTH_MISMATCH";
    expect(of("GET /short")).toEqual([
      [given(""), ["var a = 1", `The response broke off: ${mismatch}`, undefined], mismatch],
    ]);
    expect(of("GET /half-chunks")).toEqual([
      [given(""), [undefined, expect.any(String), undefined], "net::ERR_INCOMPLETE_CHUNKED_ENCODING"],
    ]);
    expect(of("GET /no-end")).toEqual([
      [given(""), ["var a = 1", expect.stringContaining("The end of the connection"), undefined], undefined],
    ]);
    expect(of("OPTIONS /preflight")).toEqual([
      [given(""), [undefined, "Chrome does not give the body of a preflight", undefined], undefined],
    ]);
    expect(of("POST /never")).toEqual([
      [
        [null, "Chrome does not tell whether a body was sent", notSent],
        [undefined, undefined, undefined],
        "net::ERR_ABORTED",
      ],
    ]);
    const made = "A service worker gave the body, and does not tell whether it is whole";
    expect(of("GET /made")).toEqual([[["", undefined, notSent], ["made", made, notReceived], undefined]]);
    expect(of("GET /json?passed")).toContainEqual([
      ["", undefined, notSent],
      ['{"名前":"値"', undefined, notReceived],
      undefined,
    ]);
  }, 120_000);

  test("gives a WebSocket only its own handshake, and its empty messages", async () => {
    const entries = await captureOf(`
      const only = await connect("/socket?only");
      let answers = 0;
      const answered = new Promise((resolve) => { only.onmessage = () => { if (++answers === 4) resolve(); }; });
      only.send("");
      only.send("a");
      only.send(new Uint8Array());
      only.send(new Blob(["blob"]));
      await answered;
      await close(only);
      const empty = await connect("/socket?empty");
      empty.send("");
      await new Promise((resolve) => { empty.onmessage = resolve; });
      await close(empty);
      const first = await connect("/socket?two");
      const second = await connect("/socket?two");
      await close(second);
      await close(first);
      await connect("/refused");
      const inBoth = await connect("/socket?worker");
      await inWorker(\`await new Promise((resolve) => {
        const socket = new WebSocket("\${location.origin.replace("http", "ws")}/socket?worker");
        socket.onopen = () => socket.close();
        socket.onclose = resolve;
      });\`);
      await close(inBoth);
      const frame = document.createElement("iframe");
      frame.src = location.origin.replace("127.0.0.1", "localhost") + "/frame";
      await new Promise((resolve) => { frame.onload = resolve; document.body.append(frame); });`);

    const sockets = entries.filter(({ kind }) => kind === "websocket");
    const of = (call: string): CaptureEntry[] => sockets.filter((entry) => callOf(entry) === call);
    const [only, ...others] = of("GET /socket?only");
    expect(others).toEqual([]);
    expect(only?.request.headers_missing).toBeUndefined();
    expect(only?.response?.headers).toContainEqual(["x-socket", "1"]);
    const maybeBlob = expect.stringContaining("Blob");
    expect(only?.messages_missing).toEqual(maybeBlob);
    const sent = only?.messages?.filter(({ from_client }) => from_client);
    expect(sent?.map(({ body, body_missing }) => [body, body_missing])).toEqual([
      ["", undefined],
      ["a", undefined],
      [null, maybeBlob],
      [null, maybeBlob],
    ]);
    const received = only?.messages?.filter(({ from_client }) => !from_client).map(({ body }) => body);
    expect(received).toEqual(["echo ", "echo a", "echo ", "echo blob"]);
    expect(of("GET /socket?empty")).toMatchObject([{ messages: [{ from_client: true, body: "" }, { body: "echo " }] }]);
    expect(of("GET /socket?empty")[0]?.messages_missing).toBeUndefined();
    for (const call of ["GET /socket?two", "GET /socket?worker"]) {
      expect(of(call)).toHaveLength(2);
      for (const { request, response } of of(call)) {
        expect(request).toMatchObject({ headers: [], headers_missing: expect.stringContaining("told apart") });
        expect(response).toBeUndefined();
      }
    }
    expect(of("GET /refused")).toMatchObject([{ failure: expect.stringContaining("403") }]);
    expect(of("GET /refused")[0]?.request.headers_missing).toBeUndefined();
  }, 120_000);

  test("asks the server for nothing again, and gives no body that Chrome loaded another time", async () => {
    const entries = await captureOf(`
      const show = (src) => new Promise((resolve) => {
        const image = new Image();
        image.onload = image.onerror = resolve;
        image.src = src;
        document.body.append(image);
      });
      await show("/broken.png");
      await show("/png");
      await load("/counted.js");
      const frame = document.createElement("iframe");
      frame.src = "/form?frame";
      await new Promise((resolve) => { frame.onload = resolve; document.body.append(frame); });
      await new Promise((resolve) => {
        const script = frame.contentDocument.createElement("script");
        script.src = "/counted.js";
        script.onload = resolve;
        frame.contentDocument.body.append(script);
      });
      const link = document.createElement("link");
      link.rel = "prefetch";
      link.href = "/ahead.js";
      await new Promise((resolve) => { link.onload = link.onerror = resolve; document.head.append(link); });`);

    expect(Object.fromEntries(asked)).toMatchObject({ "/broken.png": 1, "/png": 1, "/counted.js": 1, "/ahead.js": 1 });
    const of = (call: string): unknown[][] =>
      entries.filter((entry) => callOf(entry) === call).map(({ response }) => [response?.body, response?.body_missing]);
    expect(of("GET /png")).toEqual([[PNG.toString("base64"), undefined]]);
    expect(of("GET /broken.png")).toEqual([
      [null, `Chrome gave no body, but the response declared ${BROKEN_IMAGE.length} bytes`],
    ]);
    expect(of("GET /ahead.js")).toEqual([[null, "Chrome gave no body, but the response declared 14 bytes"]]);
    expect(of("GET /counted.js")).toEqual([
      ["var count = 1;", undefined],
      [null, expect.stringContaining("from the cache")],
    ]);
  }, 120_000);

  test("does not take a page that Chrome shows by itself for the body of a response", async () => {
    useHeadlessChrome();
    giveTimeToClose();
    const origin = startServer();
    const file = join(makeTempDir(), "traffic.jsonl");
    const session = new CaptureSession();
    afterTest(() => session.close());
    const page = await session.start({ output: file, restoreSession: false });
    for (const path of ["/pdf", "/pdf-without-type", "/file", "/error", "/json"]) {
      await page.goto(origin + path).catch(() => {});
      await Bun.sleep(500);
    }
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.createElement("iframe");
      frame.src = "/pdf?frame";
      document.body.append(frame);
      setTimeout(resolve, 500);
    })`);
    await page.evaluate('fetch("/pdf?read").then((response) => response.text())');
    await session.close();

    const { entries } = readCaptureFile(file);
    const of = (call: string): CaptureEntry[] => entries.filter((entry) => callOf(entry) === call);
    for (const path of ["/pdf", "/pdf-without-type", "/file", "/error", "/pdf?frame"]) {
      expect(of(`GET ${path}`).length).toBeGreaterThan(0);
      for (const { response } of of(`GET ${path}`)) {
        expect(response).toMatchObject({ body: null, body_missing: expect.any(String) });
      }
    }
    expect(of("GET /pdf").filter(({ served_from }) => served_from === "network")).toHaveLength(1);
    expect(of("GET /pdf?read")).toMatchObject([{ response: { body: PDF } }]);
    expect(of("GET /json")[0]?.response?.body).toBe('{"名前":"値"}');
  }, 120_000);

  test("tells that the body of an aborted request is missing, whose it was not told", async () => {
    const entries = await captureOf(`
      const body = document.querySelector("input").files[0];
      await fetch("/upload", { method: "PUT", body }).then((response) => response.text());
      const signal = () => AbortSignal.timeout(300);
      await fetch("/never", { method: "PUT", body, signal: signal() }).catch(() => {});
      await fetch("/never", { method: "PUT", body, signal: signal() }).catch(() => {});
      const running = new AbortController();
      const form = new FormData();
      form.append("file", new Blob(["page"]), "a");
      const page = fetch("/never", { method: "POST", body: form, signal: running.signal }).catch(() => {});
      const code = \`
        const form = new FormData();
        form.append("file", new Blob(["worker"]), "a");
        fetch("\${location.origin}/never", { method: "POST", body: form, signal: AbortSignal.timeout(300) })
          .catch(() => postMessage("aborted"));\`;
      const worker = new Worker(URL.createObjectURL(new Blob([code])));
      await new Promise((resolve) => { worker.onmessage = resolve; });
      await new Promise((resolve) => setTimeout(resolve, 300));
      running.abort();
      await page;`);

    const puts = entries.filter(({ request }) => request.method === "PUT").map(({ request }) => request);
    const notTold = "Chrome does not tell whether a body was sent";
    expect(puts.map(({ body, body_missing }) => [body, body_missing])).toEqual([
      [null, "Chrome did not give the body that was sent"],
      [null, notTold],
      [null, notTold],
    ]);
    const [worker, page, ...others] = entries.filter(({ request }) => request.method === "POST");
    expect(others).toEqual([]);
    expect(worker?.request).toMatchObject({ body: null, body_missing: "Chrome did not give the body that was sent" });
    expect(page?.request.body).toContain("page");
  }, 120_000);
});
