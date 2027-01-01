import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { encodeBody } from "../../src/investigator/capture_body.ts";

describe("encodeBody", () => {
  test.each([
    ["without a content type", Buffer.from("あ"), null],
    ["in UTF-8", Buffer.from("あ"), "text/plain; charset=utf-8"],
    ["in the charset of the content type", Buffer.from([0x82, 0xa0]), "text/plain; charset=Shift_JIS"],
    ["in a quoted charset", Buffer.from([0x82, 0xa0]), 'text/plain; Charset="shift_jis"'],
    [
      "in UTF-8 although the charset is another one, as Chrome gives it",
      Buffer.from("あ"),
      "text/plain; charset=Shift_JIS",
    ],
  ])("returns text %s", (_name, bytes, contentType) => {
    expect(encodeBody(bytes, contentType)).toEqual({ body: "あ", body_encoding: "text" });
  });

  test("keeps a byte order mark", () => {
    expect(encodeBody(Buffer.from("\ufeffa"), null).body).toBe("\ufeffa");
  });

  test.each([
    ["without a charset", "image/png"],
    ["with a wrong charset", "text/plain; charset=utf-8"],
    ["with an unknown charset", "text/plain; charset=nope"],
  ])("returns bytes that are no text in base64 (%s)", (_name, contentType) => {
    const bytes = Buffer.from([0xff, 0xd8, 0x00]);

    expect(encodeBody(bytes, contentType)).toEqual({ body: bytes.toString("base64"), body_encoding: "base64" });
  });
});
