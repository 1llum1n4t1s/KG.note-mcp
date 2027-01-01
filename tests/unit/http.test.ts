import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { TransportError, type TransportFailure } from "../../src/errors.ts";
import { sendRequest } from "../../src/http.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { errorOf } from "../helpers/rejection.ts";

const URL_WITH_TOKEN = "https://note.com/preview/n65f7c5929080?prev_access_key=TOKENSECRET";
const CALL = "GET /preview/n65f7c5929080";

describe("a request without a response", () => {
  const codes = (names: string, failure: TransportFailure, notSent: boolean): [string, TransportFailure, boolean][] =>
    names.split(" ").map((name) => [name, failure, notSent]);

  test.each([
    ...codes("ECONNREFUSED ENOTFOUND EAI_AGAIN ConnectionRefused FailedToOpenSocket", "ConnectError", true),
    ...codes("DEPTH_ZERO_SELF_SIGNED_CERT SELF_SIGNED_CERT_IN_CHAIN CERT_HAS_EXPIRED", "ConnectError", true),
    ...codes("UNABLE_TO_VERIFY_LEAF_SIGNATURE ERR_TLS_CERT_ALTNAME_INVALID", "ConnectError", true),
    ...codes("ERR_PROXY_TUNNEL UnsupportedProxyProtocol", "ProxyError", true),
    ...codes("ERR_INVALID_URL ERR_INVALID_ARG_VALUE", "UnsupportedProtocol", true),
    ...codes("ECONNRESET EPIPE ETIMEDOUT", "ReadError", false),
    // Bun's code for a broken TLS record or an alert, also after the whole request was sent
    ...codes("EPROTO", "ReadError", false),
    // The OS may report these on an open connection whose route or address went away
    ...codes("ENETUNREACH EHOSTUNREACH EADDRNOTAVAIL", "ReadError", false),
    ...codes("ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR ERR_TLS_HANDSHAKE_TIMEOUT", "RemoteProtocolError", false),
    ...codes("Malformed_HTTP_Response", "RemoteProtocolError", false),
  ])("%s is %s", async (code, name, notSent) => {
    fakeNoteCom().answerWith(CALL, () => {
      throw Object.assign(new TypeError("failed"), { code });
    });

    const error = await errorOf(TransportError, () => sendRequest(URL_WITH_TOKEN));

    expect(error.name).toBe(name);
    expect(error.notSent).toBe(notSent);
  });

  test("TimeoutError is ReadTimeout", async () => {
    fakeNoteCom().fail(CALL, "TimeoutError");

    const error = await errorOf(TransportError, () => sendRequest(URL_WITH_TOKEN));

    expect([error.name, error.notSent]).toEqual(["ReadTimeout", false]);
  });

  test("the message has no query of the URL and no hint about Bun's options", async () => {
    const message = `Malformed_HTTP_Response fetching "${URL_WITH_TOKEN}". For more information, pass \`verbose: true\` x`;
    fakeNoteCom().answerWith(CALL, () => {
      throw Object.assign(new TypeError(message), { code: "Malformed_HTTP_Response" });
    });

    const error = await errorOf(TransportError, () => sendRequest(URL_WITH_TOKEN));

    expect(error.message).toBe('Malformed_HTTP_Response fetching "https://note.com/preview/n65f7c5929080".');
    expect(error.cause).toBeUndefined();
  });

  test.each(["a\nb", "a\x7f", "é", "あ"])("the header value %p is refused without being quoted", async (value) => {
    const noteCom = fakeNoteCom();

    const error = await errorOf(TransportError, () =>
      sendRequest(URL_WITH_TOKEN, { headers: { Cookie: `SECRET${value}` } }),
    );

    expect(error.name).toBe("LocalProtocolError");
    expect(error.notSent).toBe(true);
    expect(error.message).toBe("The value of the header Cookie has a character it cannot carry");
    expect(noteCom.calls).toEqual([]);
  });

  test("another error, such as a mistake in a test, is passed on", async () => {
    fakeNoteCom();

    await expect(sendRequest(URL_WITH_TOKEN)).rejects.toThrow(`unexpected request: ${CALL}`);
  });

  test("the reason of the signal is thrown", async () => {
    const controller = new AbortController();
    const reason = new DOMException("cancelled", "AbortError");
    fakeNoteCom().answerWith(CALL, () => {
      controller.abort(reason);
      throw reason;
    });

    const sending = (): Promise<unknown> => sendRequest(URL_WITH_TOKEN, { signal: controller.signal });

    expect(await errorOf(DOMException, sending)).toBe(reason);
  });
});

describe("the options of fetch", () => {
  const optionsOf = async (request?: Parameters<typeof sendRequest>[1]): Promise<unknown> => {
    const send = spyOn(globalThis, "fetch").mockResolvedValue(new Response(""));
    await sendRequest("https://note.com/", request);
    return send.mock.calls[0]?.[1];
  };

  test("no connection is kept, no redirect is followed, and it may be idle for 30 seconds", async () => {
    const options = await optionsOf();

    expect(options).toMatchObject({ method: "GET", keepalive: false, redirect: "manual", timeout: 30_000 });
    expect(options).not.toHaveProperty("proxy");
  });

  // At 1 Mbit/s: Bun does not count what is sent as activity, so a file would end at the limit of a small request
  test.each([
    ["nothing", undefined, 30_000],
    ["a small text", "あ".repeat(41_666), 30_000],
    ["a large text", "あ".repeat(41_667), 31_000],
    ["an attachment of the largest size", new Uint8Array(50 * 1024 * 1024), 449_000],
  ])("the limit grows with the time the body takes: %s", async (_name, body, timeout) => {
    expect(await optionsOf({ method: "POST", body })).toMatchObject({ timeout });
  });

  test("the limit of the caller grows as well", async () => {
    const body = new Uint8Array(250_000);

    expect(await optionsOf({ method: "POST", body, idleTimeoutMs: 1000 })).toMatchObject({ timeout: 3000 });
  });

  test("the proxy of the environment is left out on request", async () => {
    expect(await optionsOf({ viaProxy: false })).toMatchObject({ proxy: false });
  });
});

describe("redirects", () => {
  const redirect = (noteCom: NoteCom, call: string, location: string, status = 302): NoteCom =>
    noteCom.answerWith(call, () => new Response(null, { status, headers: { Location: location } }));

  test("are returned as they are", async () => {
    redirect(fakeNoteCom(), CALL, "/login");

    const response = await sendRequest(URL_WITH_TOKEN);

    expect(response.status).toBe(302);
    expect(response.ok).toBe(false);
  });

  test("are followed on request without the Cookie header", async () => {
    const noteCom = redirect(fakeNoteCom(), CALL, "/login").answerText("GET /login", "page");

    const response = await sendRequest(URL_WITH_TOKEN, {
      headers: { Cookie: "a=b", "User-Agent": "x" },
      followRedirects: true,
    });

    expect(response.text).toBe("page");
    const sent = noteCom.requests.map(({ headers }) => [headers.get("Cookie"), headers.get("User-Agent")]);
    expect(sent).toEqual([
      ["a=b", "x"],
      [null, "x"],
    ]);
  });

  test("without an end are an error", async () => {
    const noteCom = redirect(fakeNoteCom(), "GET /login", "/login");

    const error = await errorOf(TransportError, () => sendRequest("https://note.com/login", { followRedirects: true }));

    expect(error.name).toBe("TooManyRedirects");
    expect(noteCom.calls).toHaveLength(21);
  });
});

test("a slow upload is not cut off while it goes on", async () => {
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", join(import.meta.dir, "../helpers/slow_upload_child.ts")],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);

  expect({ stdout, stderr }).toEqual({ stdout: "received at least 625000 bytes: true, HTTP 200\n", stderr: "" });
}, 20_000);

test.each([
  ["not UTF-8", [0x22, 0xff, 0x22]],
  ["cut in a character", [0x22, 0xe3, 0x81, 0x22]],
])("a body that is %s is not JSON", async (_name, bytes) => {
  fakeNoteCom().answerWith(CALL, () => new Response(new Uint8Array(bytes)));
  const response = await sendRequest(URL_WITH_TOKEN);

  expect(() => response.json()).toThrow(new SyntaxError("The body of the response is not JSON"));
  expect(response.text).toContain("\ufffd");
});

test("a body with a byte order mark is JSON", async () => {
  fakeNoteCom().answerText(CALL, '\ufeff{"a":"あ"}');

  expect((await sendRequest(URL_WITH_TOKEN)).json()).toEqual({ a: "あ" });
});

test("a body that is not JSON is not quoted", async () => {
  fakeNoteCom().answerText(CALL, "BODYSECRET");
  const response = await sendRequest(URL_WITH_TOKEN);

  expect(() => response.json()).toThrow(new SyntaxError("The body of the response is not JSON"));
});
