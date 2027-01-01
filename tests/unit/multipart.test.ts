import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { multipartBody, type UploadFile } from "../../src/api/multipart.ts";

function sent(data: Record<string, string>, files: Record<string, UploadFile>): string {
  const { contentType, content } = multipartBody(data, files);
  const boundary = contentType.replace("multipart/form-data; boundary=", "");
  return Buffer.from(content).toString("latin1").replaceAll(boundary, "BOUNDARY");
}

const utf8 = (text: string): string => Buffer.from(text).toString("latin1");

describe("multipartBody", () => {
  // What httpx2 sent for the same fields and files
  test("writes the fields and then the files, byte for byte as note.com got them before", () => {
    const binary = { name: "写真.png", content: new Uint8Array([0, 13, 10, 255]), contentType: "image/png" };
    const script = { name: "a.js", content: new Uint8Array([49]), contentType: "text/javascript" };

    expect(sent({ note_id: "1", file_name: "改行\n\r あり" }, { file: binary, second: script })).toBe(
      [
        '--BOUNDARY\r\nContent-Disposition: form-data; name="note_id"\r\n\r\n1',
        `--BOUNDARY\r\nContent-Disposition: form-data; name="file_name"\r\n\r\n${utf8("改行\n\r あり")}`,
        `--BOUNDARY\r\nContent-Disposition: form-data; name="file"; filename="${utf8("写真.png")}"`,
        "Content-Type: image/png\r\n\r\n\u0000\r\n\u00ff",
        '--BOUNDARY\r\nContent-Disposition: form-data; name="second"; filename="a.js"',
        "Content-Type: text/javascript\r\n\r\n1",
        "--BOUNDARY--\r\n",
      ].join("\r\n"),
    );
  });

  test.each([
    ['a"b\\c.txt', "a%22b\\\\c.txt"],
    ["a\nb\r\u0001.txt", "a%0Ab%0D%01.txt"],
    ["a\u001b\u007f.txt", "a\u001b\u007f.txt"],
    ["資料😀 (1)'&.txt", "資料😀 (1)'&.txt"],
  ])("escapes the name %j", (name, escaped) => {
    const body = sent({ [name]: "" }, { file: { name, content: new Uint8Array(), contentType: "text/plain" } });

    expect(body).toContain(`form-data; name="${utf8(escaped)}"\r\n`);
    expect(body).toContain(`filename="${utf8(escaped)}"\r\n`);
  });

  test.each(["text/plain", "text/html", "application/json", "application/javascript", "image/JXL"])(
    "sends the type %s as it is given",
    (contentType) => {
      expect(sent({}, { file: { name: "a", content: new Uint8Array(), contentType } })).toContain(
        `\r\nContent-Type: ${contentType}\r\n\r\n`,
      );
    },
  );

  test("the boundary is random", () => {
    const boundaries = Array.from({ length: 2 }, () => multipartBody({}, {}).contentType);

    expect(boundaries[0]).toMatch(/^multipart\/form-data; boundary=[0-9a-f]{32}$/);
    expect(boundaries[0]).not.toBe(boundaries[1]);
  });

  test("sends only the given part of a buffer", () => {
    const content = new Uint8Array([1, 65, 66, 2]).subarray(1, 3);

    expect(sent({}, { f: { name: "a", content, contentType: "b/c" } })).toContain("\r\n\r\nAB\r\n");
  });
});
