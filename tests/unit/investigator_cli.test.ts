import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { CaptureError } from "../../src/investigator/capture_error.ts";
import { CaptureFileWriter } from "../../src/investigator/capture_file.ts";
import { run } from "../../src/investigator/cli.ts";
import { type CaptureRunOptions, runCaptureSession } from "../../src/investigator/core.ts";
import { setEnv } from "../helpers/after_test.ts";
import {
  type CaptureEntryFields,
  captureEntry,
  captureOutput,
  fakeLaunches,
  fakeRequest,
  type WrittenOutput,
  writeCapture,
} from "../helpers/capture.ts";
import { DENIED_REASON, denyFile } from "../helpers/denied_file.ts";
import { captureLogs } from "../helpers/logs.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const LONG_URL = `https://note.com/api/v1/long?${"q=1&".repeat(100)}end=last`;

const ENTRIES: readonly CaptureEntryFields[] = [
  {
    request: {
      url: "https://note.com/api/v3/notes",
      method: "POST",
      headers: [["x-request", "qvalue"]],
      body: "request-body\nGET https://note.com/in-a-body",
    },
    response: { status_code: 201, reason: "Created", headers: [["x-response", "svalue"]], body: '{"id":1}' },
  },
  { request: { url: "https://example.com/other" }, response: { body: "あ" } },
];

let written: WrittenOutput;

beforeEach(() => {
  written = captureOutput();
});

async function analyze(entries: readonly CaptureEntryFields[], ...options: string[]): Promise<string> {
  expect(await run(["analyze", writeCapture(entries), ...options])).toBe(0);
  return written.stdout;
}

function foundCount(): number {
  return Number(/Found (\d+) matching request\(s\):/.exec(written.stdout)?.[1] ?? 0);
}

describe("the arguments", () => {
  test.each([
    [[], "Missing command"],
    [["nope"], "No such command 'nope'"],
    [["analyze"], "Missing argument 'FILE'"],
    [["export", "a", "b"], "Unexpected argument: b"],
    [["analyze", "a", "--nope"], "Unknown option '--nope'"],
    [["capture", "--port", "8080"], "Unknown option '--port'"],
    [["capture", "--output"], "--output <value>' argument missing"],
  ])("%p are wrong, which the exit code 2 tells", async (args, message) => {
    expect(await run(args)).toBe(2);
    expect(written.stderr).toContain(message);
    expect(written.stderr).toContain("Usage:");
    expect(written.stdout).toBe("");
  });

  test("--help tells them, with the host of the API as the example of a domain", async () => {
    expect(await run(["capture", "--help"])).toBe(0);
    expect(written.stdout).toContain("(e.g. note.com)");
    expect(written.stdout).not.toContain("api.note.com");
  });
});

describe("capture", () => {
  const calls: CaptureRunOptions[] = [];

  beforeEach(() => {
    calls.length = 0;
  });

  function capture(args: readonly string[], work: (options: CaptureRunOptions) => Promise<void>): Promise<number> {
    return run(["capture", ...args], {
      runCaptureSession: async (options) => {
        calls.push(options);
        await work(options);
      },
    });
  }

  test("records note.com with the saved session by default", async () => {
    expect(await capture([], async () => {})).toBe(0);
    expect(calls).toEqual([
      {
        output: "traffic.jsonl",
        initialUrl: "https://note.com",
        domain: undefined,
        restoreSession: true,
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(written.stdout).toContain("✅ Capture saved to: traffic.jsonl");
    expect(written.stdout).toContain("analyze traffic.jsonl");
  });

  test("takes its options", async () => {
    await capture(["-o", "a.jsonl", "-u", "https://note.com/login", "-d", "note.com", "--no-session"], async () => {});

    expect(calls).toMatchObject([
      { output: "a.jsonl", initialUrl: "https://note.com/login", domain: "note.com", restoreSession: false },
    ]);
  });

  test("without the location of the file session fails before it creates a file or a browser", async () => {
    setEnv("USE_FILE_SESSION", undefined);
    const launches = fakeLaunches();
    const output = join(makeTempDir(), "traffic.jsonl");

    expect(await run(["capture", "--output", output], { runCaptureSession })).toBe(1);

    expect(written.stderr).toContain("❌ Error: investigator はキーリングのセッションを読みません");
    expect(written.stdout).not.toContain("Capture saved");
    expect(launches.options).toEqual([]);
    expect(existsSync(output)).toBe(false);
  });

  test("fails if the last traffic could not be written", async () => {
    captureLogs();
    const launches = fakeLaunches();
    launches.prepare = ({ context }) => {
      context.on("page", (page) => {
        spyOn(CaptureFileWriter.prototype, "append").mockImplementation(() => {
          throw new Error("disk full");
        });
        context.emit("request", fakeRequest());
        page.close();
      });
    };
    const output = join(makeTempDir(), "traffic.jsonl");

    expect(await run(["capture", "--no-session", "-o", output], { runCaptureSession })).toBe(1);

    expect(written.stderr).toContain("❌ Error: The recording stopped during the capture: Error: disk full");
    expect(written.stdout).not.toContain("Capture saved");
  });

  test("passes on an unexpected error", async () => {
    const failure = new Error("boom");

    await expect(capture([], () => Promise.reject(failure))).rejects.toBe(failure);
  });

  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ...(process.platform === "win32" ? [["SIGBREAK", 149] as const] : []),
  ] as const)("ends with its code after the close on %s", async (name, code) => {
    let closed = false;
    const before = process.listenerCount(name);

    const exitCode = await capture([], async ({ signal }) => {
      process.emit(name, name);
      expect(process.listenerCount(name)).toBe(before);
      await Bun.sleep(1);
      closed = true;
      signal?.throwIfAborted();
    });

    expect(exitCode).toBe(code);
    expect(closed).toBe(true);
    expect(written.stdout).toContain("⚠️  Capture interrupted");
    expect(written.stdout).not.toContain("Capture saved");
  });

  test("reports an error that follows a signal", async () => {
    const exitCode = await capture([], async () => {
      process.emit("SIGINT", "SIGINT");
      throw new CaptureError("disk full");
    });

    expect(exitCode).toBe(1);
    expect(written.stderr).toBe("❌ Error: disk full\n");
  });

  test("leaves no handler of a signal behind", async () => {
    const before = process.listenerCount("SIGINT");
    await capture([], async () => {});

    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});

describe("analyze", () => {
  test("shows every request with the whole URL and its response", async () => {
    await analyze([...ENTRIES, { request: { url: LONG_URL } }]);

    expect(written.stdout).toEndWith(
      [
        "Found 3 matching request(s):\n",
        "POST https://note.com/api/v3/notes",
        " << 201 Created 8b",
        "GET https://example.com/other",
        " << 200 OK 3b",
        `GET ${LONG_URL}`,
        " << 200 OK 0b",
        "",
      ].join("\n"),
    );
  });

  test("shows the headers and bodies with --body", async () => {
    await analyze(ENTRIES.slice(0, 1), "--body");

    expect(written.stdout).toEndWith(
      [
        "Found 1 matching request(s):\n",
        "POST https://note.com/api/v3/notes",
        "    x-request: qvalue",
        "",
        "    request-body",
        "    GET https://note.com/in-a-body",
        " << 201 Created 8b",
        "    x-response: svalue",
        "",
        '    {"id":1}',
        "",
      ].join("\n"),
    );
  });

  test("shows what is special about a request", async () => {
    const shown = await analyze([
      { response: null, failure: "net::ERR_FAILED" },
      { served_from: "cache" },
      { served_from: "service_worker" },
      { finished_at: undefined, response: null },
      {
        request: { url: "wss://note.com/s" },
        kind: "websocket",
        messages: [
          { from_client: true, at: "", body: "abc", body_encoding: "text" },
          { from_client: false, at: "", body: "/w==", body_encoding: "base64" },
          { from_client: true, at: "", body: null, body_encoding: null, body_missing: "may be a Blob" },
        ],
      },
    ]);

    expect(foundCount()).toBe(5);
    for (const line of [
      " << net::ERR_FAILED\n",
      " << 200 OK 0b (from cache)\n",
      " << 200 OK 0b (from service worker)\n",
      " << not finished when the capture stopped\n",
      "GET wss://note.com/s\n << 200 OK 0b\n -> WebSocket text message 3b\n <- WebSocket binary message 1b\n -> WebSocket message body not recorded\n",
    ]) {
      expect(shown).toContain(line);
    }
  });

  test("shows what was not recorded, and bytes that are no text", async () => {
    const upload = Buffer.concat([Buffer.from('--x\r\nname="file"\r\n'), Buffer.from([0xff])]).toString("base64");

    const shown = await analyze(
      [
        {
          request: {
            headers: [["Content-Type", "multipart/form-data; boundary=x"]],
            headers_missing: "closed",
            body: upload,
            body_encoding: "base64",
          },
          response: { body: null, body_encoding: null, body_missing: "gone" },
        },
        { response: { body: "/9g=", body_encoding: "base64" } },
      ],
      "--body",
    );

    expect(shown).toContain(
      '    (some headers not recorded: closed)\n\n    (not all text)\n    --x\n    name="file"\n    \ufffd\n',
    );
    expect(shown).toContain(" << 200 OK body not recorded\n\n    (body not recorded: gone)\n");
    expect(shown).toContain(" << 200 OK 2b\n\n    (base64)\n    /9g=\n");
  });

  test("tells that a body may lack a part, and shows what there is", async () => {
    const shown = await analyze(
      [{ request: { body: "title", body_missing: "Chrome gave only 5 of 9 bytes" } }],
      "--body",
    );

    expect(shown).toContain("    (body may be incomplete: Chrome gave only 5 of 9 bytes)\n    title\n");
  });

  test("tells without --body too that a response or the messages may lack a part", async () => {
    const shown = await analyze([
      { response: { body: "half", body_missing: "broke off" } },
      { kind: "websocket", messages: [], messages_missing: "empty ones" },
    ]);

    expect(shown).toContain(" << 200 OK 4b, may be incomplete\n");
    expect(shown).toContain(" (some messages may be missing: empty ones)\n");
  });

  test("replaces the control characters of a body, which the terminal would obey", async () => {
    const shown = await analyze([{ response: { body: "a\x1b[2J\tb\r\nc\0" } }], "--body");

    expect(shown).toContain("    a\ufffd[2J\tb\n    c\ufffd\n");
  });

  test.each([
    ["the end of a long URL", ["-p", "end=last$"], 1],
    ["another case", ["--pattern", "API/V3"], 1],
    ["the response line", ["-p", "^ << 201"], 1],
    ["an alternation", ["-p", "other|notes"], 2],
    ["a header without --body", ["-p", "qvalue"], 0],
    ["a body without --body", ["-p", "request-body"], 0],
    ["a header with --body", ["-p", "qvalue", "--body"], 1],
    ["a body with -b", ["-p", "request-body", "-b"], 1],
    ["nothing", ["-p", "nothing"], 0],
    ["a method in another case", ["-m", "post"], 1],
    ["a part of a method", ["-m", "POS"], 0],
    ["a method with the characters of a regular expression", ["-m", "GET|POST"], 0],
    ["a broken regular expression as the method", ["-m", "(("], 0],
    ["a domain", ["-d", "NOTE.com"], 2],
    ["a domain where the dot is no wildcard", ["-d", "note-com"], 0],
    ["a domain and a method", ["-d", "note.com", "-m", "GET"], 1],
  ])("finds %s", async (_name, options, count) => {
    const shown = await analyze([...ENTRIES, { request: { url: LONG_URL } }], ...options);

    expect(foundCount()).toBe(count);
    expect(shown.includes("No matching requests found.")).toBe(count === 0);
  });

  test("shows the whole of a matching request and nothing of the others", async () => {
    const shown = await analyze(ENTRIES, "-b", "-p", "svalue");

    expect(shown).toContain("request-body");
    expect(shown).not.toContain("example.com");
  });

  test("fails on a pattern that is no regular expression", async () => {
    expect(await run(["analyze", writeCapture(ENTRIES), "--pattern", "(("])).toBe(1);
    expect(written.stderr).toStartWith("❌ Invalid --pattern '((': ");
    expect(written.stdout).not.toContain("Found");
  });

  test("finds nothing in a capture without traffic", async () => {
    expect(await analyze([])).toEndWith("No matching requests found.\n");
  });
});

describe("export", () => {
  test("writes the whole entries", async () => {
    const output = join(makeTempDir(), "out.json");

    expect(await run(["export", writeCapture(ENTRIES), "-o", output])).toBe(0);

    expect(written.stdout).toEndWith(`✅ Exported 2 request(s) to: ${output}\n`);
    expect(JSON.parse(readFileSync(output, "utf8"))).toEqual(JSON.parse(JSON.stringify(ENTRIES.map(captureEntry))));
  });

  test("writes a header line each for the same name, and half a surrogate pair as an escape", async () => {
    const output = join(makeTempDir(), "out.json");
    const headers: [string, string][] = [
      ["Set-Cookie", "a=1"],
      ["Set-Cookie", "b=\ud800"],
    ];

    await run(["export", writeCapture([{ response: { headers } }]), "-o", output]);

    expect(readFileSync(output, "utf8")).toContain("\\ud800");
    expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject([{ response: { headers } }]);
  });

  test.each([
    ["note.com", 1],
    ["EXAMPLE", 1],
    ["note-com", 0],
  ])("writes those of the domain %p", async (domain, count) => {
    const output = join(makeTempDir(), "out.json");

    await run(["export", writeCapture(ENTRIES), "-o", output, "--domain", domain]);

    expect(JSON.parse(readFileSync(output, "utf8"))).toHaveLength(count);
  });

  test.skipIf(process.platform === "win32").each([false, true])(
    "makes the file usable by its owner only (existing: %p)",
    async (existing) => {
      const output = join(makeTempDir(), "out.json");
      if (existing) writeFileSync(output, "old", { mode: 0o644 });

      await run(["export", writeCapture(ENTRIES), "-o", output]);

      expect(statSync(output).mode & 0o777).toBe(0o600);
    },
  );

  test("passes on a failure to write", async () => {
    const file = writeCapture(ENTRIES);
    const failure = new Error("disk full");
    spyOn(fsPromises, "rename").mockRejectedValue(failure);

    await expect(run(["export", file, "-o", join(makeTempDir(), "out.json")])).rejects.toBe(failure);
    expect(written.stdout).not.toContain("Exported");
  });
});

describe.each(["analyze", "export"])("%s of a file that cannot be read", (command) => {
  function runOn(file: string, output = join(makeTempDir(), "out.json")): Promise<number> {
    return run(command === "export" ? [command, file, "-o", output] : [command, file]);
  }

  test("tells that it is missing", async () => {
    const file = join(makeTempDir(), "missing.jsonl");

    expect(await runOn(file)).toBe(1);
    expect(written.stderr).toBe(`❌ File not found: ${file}\n`);
    expect(written.stdout).toBe("");
  });

  test("tells that it is denied", async () => {
    const file = writeCapture(ENTRIES);
    denyFile(file);

    expect(await runOn(file)).toBe(1);
    expect(written.stderr).toBe(`❌ Failed reading ${file}: ${DENIED_REASON}\n`);
  });

  test.each(["garbage", "directory", "broken entry"])("shows and writes nothing of a %s", async (kind) => {
    const file = kind === "broken entry" ? writeCapture(ENTRIES, "{}\n") : join(makeTempDir(), "file");
    if (kind === "garbage") writeFileSync(file, "garbage");
    if (kind === "directory") mkdirSync(file);
    const output = join(makeTempDir(), "out.json");
    writeFileSync(output, "old");

    expect(await runOn(file, output)).toBe(1);
    expect(written.stderr).toStartWith(`❌ Failed reading ${file}: `);
    expect(written.stdout).not.toContain("Found");
    expect(readFileSync(output, "utf8")).toBe("old");
  });

  test("uses what comes before a cut last line, and fails", async () => {
    const file = writeCapture(ENTRIES, '{"id":');

    expect(await runOn(file)).toBe(1);
    expect(written.stdout).toMatch(/(?:Found|Exported) 2 /);
    expect(written.stderr).toBe(
      `⚠️  The last line of ${file} is cut: the capture ended while it was written. 2 request(s) before it were read\n`,
    );
  });
});
