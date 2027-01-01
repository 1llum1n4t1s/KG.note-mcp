import "../isolation.ts";
import { expect, test } from "bun:test";
import { urlWithoutQuery, withoutUrlQueries } from "../../src/utils/urls.ts";

test.each([
  ["https://note.com/preview/n1?prev_access_key=x#y", "https://note.com/preview/n1"],
  ["https://note.com/#x?y", "https://note.com/"],
  ["https://note.com?x", "https://note.com"],
  ["https://note.com/a", "https://note.com/a"],
  ["about:blank", "about:blank"],
  ["", ""],
  ["https://[abc?code=x", "https://[abc"],
])("urlWithoutQuery(%p)", (url, expected) => {
  expect(urlWithoutQuery(url)).toBe(expected);
});

test("a scheme in capitals", () => {
  expect(withoutUrlQueries("HTTPS://note.com/a?key=x then Http://note.com/#y")).toBe(
    "https://note.com/a then http://note.com/",
  );
});

test("every URL in a message loses its query", () => {
  const message = 'net::ERR at "https://note.com/a?key=x" and https://[abc then http://[::1]:80/?t=1';

  expect(withoutUrlQueries(message)).toBe('net::ERR at "https://note.com/a" and https://[abc then http://[::1]:80/');
});
