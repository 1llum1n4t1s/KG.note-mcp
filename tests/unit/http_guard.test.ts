import "../isolation.ts";
import { expect, test } from "bun:test";
import { createRequestGuard, type RequestSource } from "../../src/http_guard.ts";
import { setEnv } from "../helpers/after_test.ts";
import { captureLogs } from "../helpers/logs.ts";

/** Returns the status a request is refused with, or null. The client connected to the address of a LAN by default. */
function refusedWith(source: Partial<RequestSource>): number | null {
  const request = { host: "localhost:9000", origin: undefined, localAddress: "192.168.1.5", ...source };
  return createRequestGuard()(request)?.status ?? null;
}

/** Issue #309 */
test.each([
  ["127.0.0.1", null],
  ["127.0.0.1:9000", null],
  ["LOCALHOST:9000", null],
  ["[::1]:9000", null],
  ["::1", null],
  // The address the client connected to, as a page of another site cannot make the browser send it
  ["192.168.1.5:9000", null],
  ["192.168.1.6:9000", 421],
  ["evil.example.com", 421],
  ["localhost.evil.example.com", 421],
  ["127.0.0.1.evil.example.com:9000", 421],
  ["", 421],
])("the Host %j gets %p", (host, status) => {
  captureLogs();

  expect(refusedWith({ host })).toBe(status);
});

test("the Host may be the IPv4 address of a client that came to an IPv6 socket", () => {
  expect(refusedWith({ host: "192.168.1.5:9000", localAddress: "::ffff:192.168.1.5" })).toBeNull();
});

test.each([
  [undefined, "localhost:9000", null],
  ["", "localhost:9000", null],
  ["http://localhost:3000", "localhost:9000", null],
  ["http://127.0.0.1:6274/", "localhost:9000", null],
  ["http://[::1]:3000", "127.0.0.1", null],
  ["http://192.168.1.5:9000", "192.168.1.5:9000", null],
  ["http://192.168.1.5", "192.168.1.5:80", null],
  // A page of this computer's loopback, used through the address of the LAN
  ["http://localhost:3000", "192.168.1.5:9000", 403],
  ["http://192.168.1.5:3000", "192.168.1.5:9000", 403],
  ["https://192.168.1.5:9000", "192.168.1.5:9000", 403],
  ["http://evil.example.com", "localhost:9000", 403],
  ["http://localhost.evil.example.com", "localhost:9000", 403],
  ["http://localhost@evil.example.com", "localhost:9000", 403],
  ["null", "localhost:9000", 403],
])("the Origin %j at the Host %s gets %p", (origin, host, status) => {
  expect(refusedWith({ host, origin })).toBe(status);
});

test.each([
  [["mymachine.local"], "MyMachine.local:9000", null],
  [["mymachine.local:9000"], "mymachine.local", null],
  [["*.example.com"], "a.example.com", null],
  [["*.example.com"], "example.com", 421],
  [["host?"], "host1", null],
  [["a.b"], "axb", 421],
  [[], "mymachine.local", 421],
])("FASTMCP_HTTP_ALLOWED_HOSTS=%j adds hosts: %s gets %p", (hosts, host, status) => {
  setEnv("FASTMCP_HTTP_ALLOWED_HOSTS", JSON.stringify(hosts));
  captureLogs();

  expect(refusedWith({ host })).toBe(status);
});

test.each([
  ["https://app.example.com", null],
  ["https://app.example.com:443", null],
  ["http://app.example.com", 403],
  ["https://x.dev.example.com:8443", null],
])("FASTMCP_HTTP_ALLOWED_ORIGINS adds origins: %s gets %p", (origin, status) => {
  const origins = ["https://APP.example.com/", "https://*.dev.example.com:8443"];
  setEnv("FASTMCP_HTTP_ALLOWED_ORIGINS", JSON.stringify(origins));

  expect(refusedWith({ origin })).toBe(status);
});

test.each(["mymachine.local", '"mymachine.local"', "[1]"])(
  "a setting that is no list of texts is an error: %s",
  (text) => {
    setEnv("FASTMCP_HTTP_ALLOWED_HOSTS", text);

    expect(createRequestGuard).toThrow("FASTMCP_HTTP_ALLOWED_HOSTS must be a JSON array of texts");
  },
);

test("only the first refused Host is logged, with how to allow it", () => {
  const logs = captureLogs();
  const refusalOf = createRequestGuard();

  for (const host of ["a.example.com", "b.example.com"]) {
    refusalOf({ host, origin: undefined, localAddress: "127.0.0.1" });
  }

  expect(logs.records).toHaveLength(1);
  expect(logs.text).toContain('"a.example.com"');
  expect(logs.text).toContain("FASTMCP_HTTP_ALLOWED_HOSTS");
});
