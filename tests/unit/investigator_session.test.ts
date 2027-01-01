import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errors } from "playwright-core";
import { SessionManager } from "../../src/auth/session.ts";
import { NoteAPIError, notesOf } from "../../src/errors.ts";
import { CaptureError } from "../../src/investigator/capture_error.ts";
import { CaptureFileWriter, readCaptureFile } from "../../src/investigator/capture_file.ts";
import {
  type CaptureOptions,
  CaptureSession,
  requireFileSession,
  runCaptureSession,
} from "../../src/investigator/core.ts";
import { recorderLimits } from "../../src/investigator/recorder.ts";
import { afterTest, setEnv } from "../helpers/after_test.ts";
import {
  type FakeBrowser,
  type FakeLaunches,
  type FakeRequestFields,
  fakeLaunches,
  fakeRequest,
  fakeResponse,
  useFileSession,
} from "../helpers/capture.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const NOT_GIVEN = "investigator はキーリングのセッションを読みません";

const { stopMs } = recorderLimits;

let launches: FakeLaunches;
let output: string;

beforeEach(() => {
  launches = fakeLaunches();
  output = join(makeTempDir(), "traffic.jsonl");
});

async function startSession(options: Partial<CaptureOptions> = {}): Promise<CaptureSession> {
  const session = new CaptureSession();
  afterTest(() => session.close());
  await session.start({ output, restoreSession: false, ...options });
  return session;
}

/** Starts a capture in which GETs of these URLs, or these requests, were answered. */
async function sessionWith(requests: readonly (string | FakeRequestFields)[]): Promise<CaptureSession> {
  const session = await startSession();
  for (const request of requests) {
    launches.browser.context.exchange(typeof request === "string" ? { url: request } : request, { body: "a" });
  }
  return session;
}

async function breakRecording(session: CaptureSession, browser: FakeBrowser): Promise<void> {
  spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
    throw new Error("disk full");
  });
  browser.context.exchange({}, { body: "a" });
  afterTest(() => session.close().catch(() => undefined));
  await errorOf(CaptureError, () => session.getTraffic());
}

describe("requireFileSession", () => {
  test("accepts a location, whether or not the directory exists", () => {
    setEnv("USE_FILE_SESSION", "1");
    setEnv("NOTE_MCP_DATA_DIR", join(makeTempDir(), "missing"));

    expect(requireFileSession).not.toThrow();
  });

  test.each([
    [undefined, "dir", "USE_FILE_SESSION"],
    ["0", "dir", "USE_FILE_SESSION"],
    ["", "dir", "USE_FILE_SESSION"],
    ["true", "dir", "USE_FILE_SESSION"],
    ["1", undefined, "NOTE_MCP_DATA_DIR"],
    ["1", "", "NOTE_MCP_DATA_DIR"],
    [undefined, undefined, "USE_FILE_SESSION, NOTE_MCP_DATA_DIR"],
  ])("refuses USE_FILE_SESSION=%p with NOTE_MCP_DATA_DIR=%p", async (useFile, directory, missing) => {
    setEnv("USE_FILE_SESSION", useFile);
    setEnv("NOTE_MCP_DATA_DIR", directory);

    const error = await errorOf(CaptureError, requireFileSession);

    expect(error.message).toStartWith(NOT_GIVEN);
    expect(error.message).toContain(`未設定: ${missing}。`);
  });
});

describe("start", () => {
  test("starts nothing without the location of the file session", async () => {
    setEnv("USE_FILE_SESSION", undefined);

    const error = await errorOf(CaptureError, () => startSession({ restoreSession: true }));

    expect(error.message).toStartWith(NOT_GIVEN);
    expect(launches.options).toEqual([]);
    expect(existsSync(output)).toBe(false);
  });

  test("needs no location, and reads no session, if none is to be restored", async () => {
    setEnv("USE_FILE_SESSION", undefined);
    const load = spyOn(SessionManager.prototype, "load");

    await startSession();

    expect(load).not.toHaveBeenCalled();
    expect(launches.browser.context.cookies).toEqual([]);
  });

  test("adds the cookies of the saved session", async () => {
    await useFileSession();

    await startSession({ restoreSession: true });

    expect(launches.browser.context.cookies).toEqual([
      { name: "note_gql_auth_token", value: "token123", domain: ".note.com", path: "/" },
      { name: "_note_session_v5", value: "session456", domain: ".note.com", path: "/" },
    ]);
  });

  test.each([
    ["none is saved", null],
    ["the saved one has expired", createSession({ expiresAt: 1 })],
    ["the saved one has no cookies", createSession({ cookies: {} })],
  ])("starts logged out if %s", async (_name, saved) => {
    await useFileSession({ saved: false });
    if (saved !== null) await new SessionManager().save(saved);

    await startSession({ restoreSession: true });

    expect(launches.browser.context.cookies).toEqual([]);
  });

  test("fails if the saved session is corrupted", async () => {
    await useFileSession({ saved: false });
    spyOn(SessionManager.prototype, "load").mockRejectedValue(
      new NoteAPIError({ code: "session_corrupted", message: "壊れています" }),
    );

    const error = await errorOf(NoteAPIError, () => startSession({ restoreSession: true }));

    expect(error.code).toBe("session_corrupted");
  });

  test("fails if the cookies cannot be added", async () => {
    await useFileSession();
    launches.prepare = (browser) => {
      browser.context.cookieFailure = new Error("Target closed");
    };

    await expect(startSession({ restoreSession: true })).rejects.toThrow("Target closed");
  });

  test("starts no browser if the capture file cannot be created", async () => {
    mkdirSync(output);

    const error = await errorOf(CaptureError, () => startSession());

    expect(error.message).toStartWith(`Could not create the capture file ${output}: `);
    expect(launches.options).toEqual([]);
  });

  test.each([
    [undefined, true],
    ["", true],
    ["0", true],
    ["1", false],
  ])("with NOTE_MCP_INVESTIGATOR_NO_SANDBOX=%p has the sandbox: %p", async (value, chromiumSandbox) => {
    setEnv("NOTE_MCP_INVESTIGATOR_NO_SANDBOX", value);

    await startSession();

    expect(launches.options).toEqual([
      {
        headless: false,
        chromiumSandbox,
        timeout: 30_000,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      },
    ]);
  });

  test("stops between its steps when the signal is aborted, and the browser can still be closed", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled");
    launches.prepare = () => controller.abort(reason);
    const session = new CaptureSession();

    const started = session.start({ output, restoreSession: false, signal: controller.signal });

    await expect(started).rejects.toBe(reason);
    expect(launches.browser.context.tabs).toEqual([]);
    await session.close();
    expect(launches.browser.closeCount).toBe(1);
  });
});

describe("close", () => {
  test("closes the browser and the file", async () => {
    const session = await startSession();
    const closeFile = spyOn(CaptureFileWriter.prototype, "close");

    await session.close();

    expect(launches.browser.closeCount).toBe(1);
    expect(closeFile).toHaveBeenCalledTimes(1);
  });

  test("lets the running requests end before the browser closes", async () => {
    const session = await startSession();
    const { context } = launches.browser;
    const request = fakeRequest({ url: "https://note.com/late" });
    context.emit("request", request);

    const closing = session.close();
    context.emit("response", fakeResponse(request, { body: "late" }));
    context.emit("requestfinished", request);
    await closing;

    const [entry] = readCaptureFile(output).entries;
    expect(entry?.finished_at).toBeString();
    expect(entry?.response?.body).toBe("late");
  });

  test("records what still runs while the browser is open", async () => {
    const session = await startSession();
    recorderLimits.stopMs = 20;
    afterTest(() => {
      recorderLimits.stopMs = stopMs;
    });
    const openAtEntry: boolean[] = [];
    const append = CaptureFileWriter.prototype.append;
    spyOn(CaptureFileWriter.prototype, "append").mockImplementation(function (this: CaptureFileWriter, entry) {
      openAtEntry.push(launches.browser.connected);
      append.call(this, entry);
    });
    launches.browser.context.emit("request", fakeRequest());

    await session.close();

    expect(openAtEntry).toEqual([true]);
  });

  test.each([
    ["before it", true],
    ["while it ends", false],
  ])("tells that the recording stopped %s, and notes the other failures", async (_name, before) => {
    captureLogs();
    const session = await startSession();
    const { browser } = launches;
    if (before) {
      await breakRecording(session, browser);
    } else {
      spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
        throw new Error("disk full");
      });
      browser.context.exchange({}, { body: "last" });
    }
    browser.closeFailure = new Error("still open");

    const error = await errorOf(CaptureError, () => session.close());

    expect(error.message).toStartWith("The recording stopped during the capture: Error: disk full");
    expect(notesOf(error)).toEqual(["Closing the session also failed: Error: still open"]);
    expect(browser.closeCount).toBe(1);
  });

  test("does nothing for a session that was not started", async () => {
    await new CaptureSession().close();

    expect(launches.options).toEqual([]);
  });

  test("closes the file although the browser does not close, and notes a second failure on the first", async () => {
    captureLogs();
    const session = await startSession();
    launches.browser.closeFailure = new Error("browser");
    const closeFile = spyOn(CaptureFileWriter.prototype, "close").mockImplementationOnce(() => {
      throw new Error("file");
    });

    const error = await errorOf(Error, () => session.close());

    expect(error.message).toBe("browser");
    expect(notesOf(error)).toEqual(["Closing the capture file also failed: Error: file"]);
    await session.close();
    expect(closeFile).toHaveBeenCalledTimes(1);
  });
});

describe("the page", () => {
  test.each([
    [
      "navigate",
      ["https://note.com/"],
      ["goto", "https://note.com/", { waitUntil: "domcontentloaded" }],
      "Navigated to https://note.com/, title: 題",
    ],
    ["click", ["#a"], ["click", "#a"], "Clicked #a"],
    ["typeText", ["#a", "文"], ["fill", "#a", "文"], "Typed text into #a"],
    ["pressKey", ["Shift+Enter"], ["press", "Shift+Enter"], "Pressed Shift+Enter"],
    ["typeKeys", ["あ𠮷b"], ["type", "あ𠮷b"], "Typed 3 character(s) key by key"],
    ["getPageContent", [], ["content"], "<html></html>"],
    ["screenshot", [], ["screenshot"], Buffer.from("png")],
  ] as const)("%s", async (name, args, action, result) => {
    const session = await startSession();

    expect(await Reflect.apply(session[name], session, [...args])).toEqual(result);
    expect(launches.browser.page.actions).toEqual([[...action]]);
  });

  test("passes on what Playwright fails with", async () => {
    const session = await startSession();
    const failure = new Error('Unknown key: "Nope"');
    launches.browser.page.failure = failure;

    await expect(session.pressKey("Nope")).rejects.toBe(failure);
  });

  test.each([
    "navigate",
    "click",
    "typeText",
    "pressKey",
    "typeKeys",
    "getPageContent",
    "screenshot",
    "getTraffic",
    "waitForClose",
  ] as const)("%s fails before the start", async (name) => {
    const session = new CaptureSession();

    const error = await errorOf(CaptureError, () => Reflect.apply(session[name], session, ["a", "b"]));

    expect(error.message).toBe("Session not started");
  });
});

describe("getTraffic", () => {
  test("lists every request that was sent and ended, in the order of the ends", async () => {
    const session = await sessionWith(["https://note.com/a b?q=1", { url: "https://note.com/b", method: "POST" }]);

    expect(await session.getTraffic()).toEqual([
      { method: "GET", url: "https://note.com/a b?q=1", status: 200 },
      { method: "POST", url: "https://note.com/b", status: 200 },
    ]);
  });

  test("gives one item with the status 0 without a response, and with that of the response otherwise", async () => {
    const session = await startSession();
    const { context } = launches.browser;
    context.exchange({ url: "https://note.com/a", failure: "got 502 from upstream" }, null);
    context.exchange({ url: "https://note.com/b", failure: "connection lost" }, { status: 201, body: "a" });

    expect((await session.getTraffic()).map(({ status }) => status)).toEqual([0, 201]);
  });

  test("lists only the methods of an API", async () => {
    const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
    const session = await sessionWith(methods.map((method) => ({ method })));

    expect((await session.getTraffic()).map(({ method }) => method)).toEqual(methods.slice(0, 5));
  });

  test("leaves out a WebSocket of which neither an answer nor a failure is known", async () => {
    const session = await startSession();
    const socket = Object.assign(new EventEmitter(), { url: () => "wss://note.com/socket" });
    launches.browser.page.emit("websocket", socket);
    socket.emit("close");

    expect(await session.getTraffic()).toEqual([]);
    expect(readCaptureFile(output).entries).toHaveLength(1);
  });

  test("leaves out what was answered from the cache", async () => {
    const session = await sessionWith(["https://note.com/a", { url: "https://note.com/a", headers: [] }]);

    expect(await session.getTraffic()).toHaveLength(1);
  });

  test.each([
    ["/api/v\\d", ["https://note.com/api/v1?a=B"]],
    ["B$", ["https://note.com/api/v1?a=B"]],
    ["b$", []],
    ["nothing", []],
  ])("searches %p in the whole URL", async (pattern, expected) => {
    const session = await sessionWith(["https://note.com/api/v1?a=B", "https://note.com/"]);

    expect((await session.getTraffic(pattern)).map(({ url }) => url)).toEqual(expected);
  });

  test("gives an empty list while there is no traffic", async () => {
    const session = await startSession();

    expect(await session.getTraffic()).toEqual([]);
  });

  test("fails once the recording has stopped", async () => {
    captureLogs();
    const session = await startSession();
    await breakRecording(session, launches.browser);

    const error = await errorOf(CaptureError, () => session.getTraffic());

    expect(error.message).toStartWith("The recording stopped during the capture: Error: disk full");
  });

  test("returns the traffic although the session is closed meanwhile", async () => {
    const session = await startSession();
    const body = Promise.withResolvers<Buffer>();
    launches.browser.context.exchange({}, { body: body.promise });

    const traffic = session.getTraffic();
    const closing = session.close();
    body.resolve(Buffer.from("a"));

    expect(await traffic).toEqual([{ method: "GET", url: "https://note.com/", status: 200 }]);
    await closing;
  });

  test("fails if the file is gone", async () => {
    const session = await sessionWith(["https://note.com/"]);
    await session.getTraffic();
    rmSync(output);

    const error = await errorOf(CaptureError, () => session.getTraffic());

    expect(error.message).toBe(`Capture file not found: ${output}`);
  });

  test("fails on a file that is cut, and tells how much of it was read", async () => {
    const session = await sessionWith(["https://note.com/"]);
    await session.getTraffic();
    writeFileSync(output, `${readFileSync(output, "utf8")}{"id":`);

    const error = await errorOf(CaptureError, () => session.getTraffic());

    expect(error.message).toBe(
      `The last line of ${output} is cut: the capture ended while it was written. 1 request(s) before it were read`,
    );
  });
});

describe("analyzeTraffic", () => {
  const requests = [
    "https://note.com/a",
    "https://note.com/b",
    { url: "https://note.com/b", method: "POST" },
    "https://example.com/",
  ];

  test("counts the requests to each URL, the most frequent first", async () => {
    const session = await sessionWith(requests);

    expect(await session.analyzeTraffic("note\\.com")).toBe(
      [
        "Traffic Analysis for pattern: note\\.com",
        "  Total requests: 3",
        "",
        "Requests by URL:",
        "  [2x] https://note.com/b",
        "  [1x] https://note.com/a",
      ].join("\n"),
    );
  });

  test("counts those with a method, in any case", async () => {
    const session = await sessionWith(requests);

    expect(await session.analyzeTraffic("note", "post")).toBe(
      [
        "Traffic Analysis for pattern: note",
        "  Method filter: post",
        "  Total requests: 1",
        "",
        "Requests by URL:",
        "  [1x] https://note.com/b",
      ].join("\n"),
    );
  });

  test("tells if nothing matches", async () => {
    const session = await sessionWith(requests);

    expect(await session.analyzeTraffic("nothing")).toBe("No traffic matching pattern: nothing");
  });
});

describe("exportTraffic", () => {
  test.each([false, true])("writes the list to a new folder or over a file (existing: %p)", async (existing) => {
    const session = await sessionWith(["https://note.com/"]);
    const file = join(makeTempDir(), "new", "out.json");
    if (existing) {
      mkdirSync(join(file, ".."));
      writeFileSync(file, "old", { mode: 0o644 });
    }

    expect(await session.exportTraffic(file)).toBe(`Exported 1 requests to ${file}`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([{ method: "GET", url: "https://note.com/", status: 200 }]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("the state", () => {
  test("is running after the start", async () => {
    const session = await startSession();

    expect(session.isRecording()).toBe(true);
    expect(session.stoppedReason()).toBeNull();
  });

  test("is not running with the browser closed", async () => {
    const session = await startSession();
    launches.browser.connected = false;

    expect(session.isRecording()).toBe(false);
    expect(session.stoppedReason()).toBe("The browser is closed");
  });

  test("is not running with the tab of the tools closed, although another is open", async () => {
    const session = await startSession();
    await launches.browser.context.newPage();
    launches.browser.page.close();

    expect(session.stoppedReason()).toBe("The browser tab the tools act on is closed");
  });

  test("is not running with the tab of the tools crashed, until the next start", async () => {
    const session = await startSession();
    launches.browser.page.emit("crash");

    expect(session.stoppedReason()).toBe("The browser tab the tools act on has crashed");
    expect(session.isRecording()).toBe(true);

    await session.close();
    await session.start({ output, restoreSession: false });
    expect(session.stoppedReason()).toBeNull();
  });

  test("goes on if another tab crashes", async () => {
    const session = await startSession();
    const other = await launches.browser.context.newPage();
    other.emit("crash");

    expect(session.stoppedReason()).toBeNull();
  });

  test("is not running once the recording has stopped", async () => {
    captureLogs();
    const session = await startSession();
    await breakRecording(session, launches.browser);

    expect(session.isRecording()).toBe(false);
    expect(session.stoppedReason()).toStartWith("The recording stopped during the capture");
  });
});

describe("waitForClose", () => {
  test("waits for every tab, including one opened meanwhile", async () => {
    const session = await startSession();
    const { context, page } = launches.browser;
    let ended = false;
    const waiting = session.waitForClose().then(() => {
      ended = true;
    });
    const second = await context.newPage();
    page.close();
    await Bun.sleep(0);

    expect(ended).toBe(false);
    second.close();
    await waiting;
  });

  test("ends at once if every tab is closed already", async () => {
    const session = await startSession();
    launches.browser.page.close();

    await session.waitForClose();
  });

  test("takes a failure of the wait for the end if the tab is closed", async () => {
    const session = await startSession();
    const { page } = launches.browser;
    page.waitFailure = new Error("Target closed");
    spyOn(page, "isClosed").mockReturnValueOnce(false).mockReturnValue(true);

    await session.waitForClose();
  });

  test("fails if a tab fails while it is open", async () => {
    const session = await startSession();
    const failure = new Error("Page crashed");
    launches.browser.page.waitFailure = failure;

    await expect(session.waitForClose()).rejects.toBe(failure);
  });
});

describe("runCaptureSession", () => {
  const initialUrl = "https://note.com";

  function run(options: Partial<CaptureOptions> = {}): Promise<void> {
    return runCaptureSession({ output, restoreSession: false, initialUrl, ...options });
  }

  async function opened(): Promise<FakeBrowser> {
    while (launches.browsers[0]?.context.tabs[0]?.actions.length !== 1) await Bun.sleep(1);
    return launches.browser;
  }

  test("opens the page, waits until the user closes it, and closes the browser", async () => {
    const running = run();
    const browser = await opened();
    expect(browser.page.actions).toEqual([["goto", initialUrl, { timeout: 30_000, waitUntil: "domcontentloaded" }]]);
    expect(browser.closeCount).toBe(0);

    browser.page.close();
    await running;

    expect(browser.closeCount).toBe(1);
  });

  test("lets the user go on if the page does not open", async () => {
    const logs = captureLogs();
    launches.prepare = (browser) => {
      browser.context.on("page", (page) => {
        page.failure = new errors.TimeoutError("Timeout 30000ms exceeded");
      });
    };
    const running = run();
    const browser = await opened();
    await Bun.sleep(0);
    browser.page.close();
    await running;

    expect(logs.text).toContain("Auto-navigation failed");
  });

  test("fails after the close if the recording had stopped before it", async () => {
    captureLogs();
    const running = run();
    const browser = await opened();
    spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
      throw new Error("disk full");
    });
    browser.context.exchange({}, { body: "a" });
    await Bun.sleep(10);
    browser.page.close();

    const error = await errorOf(CaptureError, () => running);

    expect(error.message).toContain("disk full");
    expect(notesOf(error)).toEqual([]);
    expect(browser.closeCount).toBe(1);
  });

  test("fails if the last traffic could not be written", async () => {
    captureLogs();
    const running = run();
    const browser = await opened();
    spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
      throw new Error("disk full");
    });
    browser.context.emit("request", fakeRequest());
    browser.page.close();

    const error = await errorOf(CaptureError, () => running);

    expect(error.message).toContain("disk full");
    expect(notesOf(error)).toEqual([]);
  });

  test("closes the browser when the signal is aborted, and keeps its reason over a failure of the close", async () => {
    captureLogs();
    const controller = new AbortController();
    const running = run({ signal: controller.signal });
    const browser = await opened();
    browser.closeFailure = new Error("close");
    const reason = new Error("SIGTERM");
    controller.abort(reason);

    await expect(running).rejects.toBe(reason);
    expect(browser.closeCount).toBe(1);
    expect(notesOf(reason)).toEqual(["Closing the capture session also failed: Error: close"]);
  });

  test("closes what was started if the start fails", async () => {
    launches.prepare = (browser) => {
      spyOn(browser.context, "newPage").mockRejectedValue(new Error("no tab"));
    };

    await expect(run()).rejects.toThrow("no tab");
    expect(launches.browser.closeCount).toBe(1);
  });
});
