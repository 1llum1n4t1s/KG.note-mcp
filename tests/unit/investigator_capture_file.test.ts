import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { CaptureError } from "../../src/investigator/capture_error.ts";
import { CaptureFileWriter, readCaptureFile } from "../../src/investigator/capture_file.ts";
import { captureEntry, FORMAT_LINE, writeCapture } from "../helpers/capture.ts";
import { DENIED_REASON, denyFile } from "../helpers/denied_file.ts";
import { errorOf } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

function readFailure(file: string): Promise<CaptureError> {
  return errorOf(CaptureError, () => readCaptureFile(file));
}

function fileWith(content: string | Uint8Array): string {
  const file = join(makeTempDir(), "traffic.jsonl");
  writeFileSync(file, content);
  return file;
}

describe("CaptureFileWriter", () => {
  test("writes the format and every entry, which reading returns in order", async () => {
    const file = join(makeTempDir(), "new", "traffic.jsonl");
    const entries = [
      captureEntry({ id: 2, request: { body: "改行\n\ud800", body_encoding: "text" } }),
      captureEntry({ id: 1, response: null, failure: "net::ERR_FAILED" }),
    ];

    const writer = await CaptureFileWriter.create(file);
    for (const entry of entries) writer.append(entry);

    expect(readCaptureFile(file)).toEqual({ entries, truncated: false });
    writer.close();
    expect(readFileSync(file, "utf8").split("\n")).toHaveLength(4);
    expect(readFileSync(file, "utf8").startsWith(FORMAT_LINE)).toBe(true);
  });

  test("replaces an existing file", async () => {
    const file = writeCapture([{}]);

    (await CaptureFileWriter.create(file)).close();

    expect(readCaptureFile(file)).toEqual({ entries: [], truncated: false });
  });

  test.skipIf(process.platform === "win32").each([false, true])(
    "makes the file usable by its owner only (existing: %p)",
    async (existing) => {
      const file = join(makeTempDir(), "traffic.jsonl");
      if (existing) writeFileSync(file, "old", { mode: 0o644 });

      (await CaptureFileWriter.create(file)).close();

      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  test("leaves an existing file as it was if it cannot be replaced", async () => {
    const file = fileWith("old");
    const failure = Object.assign(new Error("EACCES: permission denied, rename"), {
      code: "EACCES",
      syscall: "rename",
    });
    spyOn(fsPromises, "rename").mockRejectedValue(failure);

    const error = await errorOf(CaptureError, () => CaptureFileWriter.create(file));

    expect(error.message).toBe(`Could not create the capture file ${file}: Permission denied`);
    expect(error.cause).toBe(failure);
    expect(readFileSync(file, "utf8")).toBe("old");
  });

  test("writes the rest of an entry the OS took only a part of", async () => {
    const file = join(makeTempDir(), "traffic.jsonl");
    const writer = await CaptureFileWriter.create(file);
    const write = fs.writeSync;
    spyOn(fs, "writeSync").mockImplementationOnce(((descriptor: number, line: Uint8Array) =>
      write(descriptor, line, 0, 5)) as typeof fs.writeSync);

    writer.append(captureEntry());
    writer.close();

    expect(readCaptureFile(file).entries).toEqual([captureEntry()]);
  });

  test("does not write after it is closed, which may be done twice", async () => {
    const writer = await CaptureFileWriter.create(join(makeTempDir(), "traffic.jsonl"));
    writer.close();
    writer.close();

    expect(() => writer.append(captureEntry())).toThrow("The capture file is closed");
  });
});

describe("readCaptureFile", () => {
  test.each([
    ["in the middle of its JSON", '{"id":2,"kind":"ht'],
    ["in the middle of a character", Buffer.from('{"id":2,"x":"あ').subarray(0, -1)],
  ])("returns what comes before a last line that is cut %s", async (_name, rest) => {
    const file = writeCapture([{ id: 1 }]);
    fs.appendFileSync(file, rest);

    expect(readCaptureFile(file)).toEqual({ entries: [captureEntry({ id: 1 })], truncated: true });
  });

  test("returns a last line that lacks only its line break", () => {
    const file = writeCapture([{ id: 1 }], JSON.stringify(captureEntry({ id: 2 })));

    expect(readCaptureFile(file)).toEqual({
      entries: [captureEntry({ id: 1 }), captureEntry({ id: 2 })],
      truncated: false,
    });
  });

  test.each([
    ["a file of mitmproxy", "1234:4:type;4:http;"],
    ["an empty file", ""],
    ["bytes that are not text", new Uint8Array([0xff, 0xfe, 0x0a])],
    ["a cut first line", '{"format":"note-mcp-cap'],
    ["another JSON", '{"log":{}}\n'],
  ])("does not read %s", async (_name, content) => {
    const file = fileWith(content);

    expect((await readFailure(file)).message).toBe(
      `Failed reading ${file}: CaptureFormatError: ` +
        "It is not a capture of this version (.flow files of mitmproxy cannot be read)",
    );
  });

  test("does not read another version of the format", async () => {
    const file = fileWith('{"format":"note-mcp-capture","version":2}\n');

    expect((await readFailure(file)).message).toEndWith("Version 2 of the format is not supported");
  });

  test.each([
    ["that is not JSON", "{", "Line 3 is not JSON"],
    [
      "without a request",
      '{"id":2,"kind":"http","started_at":"x"}',
      "Line 3 is not an entry: request (invalid_type), request (invalid_union)",
    ],
    [
      "with a body that is missing without a reason",
      '{"id":2,"kind":"http","started_at":"x","request":{"method":"GET","url":"a","headers":[],"body":null,"body_encoding":null}}',
      "Line 3 is not an entry: request (invalid_union)",
    ],
  ])("fails on a line %s before the last one, without quoting it", async (_name, line, reason) => {
    const file = writeCapture([{}], `${line}\n${JSON.stringify(captureEntry())}\n`);

    expect((await readFailure(file)).message).toBe(`Failed reading ${file}: CaptureFormatError: ${reason}`);
  });

  test("tells why a file cannot be opened", async () => {
    const file = writeCapture([{}]);
    denyFile(file);

    expect((await readFailure(file)).message).toBe(`Failed reading ${file}: ${DENIED_REASON}`);
  });

  test("fails on a directory", async () => {
    const directory = join(makeTempDir(), "traffic.jsonl");
    mkdirSync(directory);

    expect((await readFailure(directory)).message).toStartWith(`Failed reading ${directory}: `);
  });
});
