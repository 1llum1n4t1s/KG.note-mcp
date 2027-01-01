import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { mayHaveTakenEffect, NoteAPIClient } from "../../src/api/client.ts";
import { ErrorCode, RefusedError } from "../../src/errors.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const PATH = "/test-endpoint";
const GET = `GET /api${PATH}`;
const POST = `POST /api${PATH}`;

const client = new NoteAPIClient(createSession());

function withCookies(cookies: Record<string, string>): NoteAPIClient {
  return new NoteAPIClient(createSession({ cookies: { ...createSession().cookies, ...cookies } }));
}

describe("NoteAPIClient", () => {
  test("keeps its session", () => {
    const session = createSession();

    expect(new NoteAPIClient(session).session).toBe(session);
    expect(new NoteAPIClient().session).toBeNull();
  });

  test("sends the cookies of the session", async () => {
    const noteCom = fakeNoteCom().answer(GET, {});

    await client.get(PATH);

    const { headers } = noteCom.requestOf(GET);
    expect(headers.get("Cookie")).toBe("note_gql_auth_token=token123; _note_session_v5=session456");
    expect(headers.get("Accept")).toBe("*/*");
    expect(headers.get("User-Agent")).toStartWith("Mozilla/5.0 (X11; Linux x86_64)");
  });

  test("sends no cookie and no editor header without a session", async () => {
    const noteCom = fakeNoteCom()
      .answer(GET, { data: { public: true } })
      .answer(POST, {});
    const publicClient = new NoteAPIClient(null);

    expect(await publicClient.get(PATH)).toEqual({ data: { public: true } });
    await publicClient.post(PATH);

    for (const { headers } of noteCom.requests) {
      expect(headers.has("Cookie")).toBe(false);
      expect(headers.has("Origin")).toBe(false);
      expect(headers.get("Accept")).toBe("*/*");
    }
  });

  test.each([
    ["missing", {}],
    ["empty", { "XSRF-TOKEN": "" }],
  ])("without an XSRF token only its header is left out (Issue #402): %s", async (_id, cookies) => {
    const noteCom = fakeNoteCom().answer(POST, {});

    await withCookies(cookies).post(PATH);

    const { headers } = noteCom.requestOf(POST);
    expect(headers.has("X-XSRF-TOKEN")).toBe(false);
    expect(headers.get("Origin")).toBe("https://editor.note.com");
  });

  test("returns the JSON of a GET, with the query sent", async () => {
    const noteCom = fakeNoteCom().answer(GET, { data: { key: "value" } });

    expect(await client.get(PATH, { draft: "true", q: "あ&b" })).toEqual({ data: { key: "value" } });
    expect(Object.fromEntries(noteCom.requestOf(GET).url.searchParams)).toEqual({ draft: "true", q: "あ&b" });
  });

  test("returns the JSON of a POST, with the body sent as JSON", async () => {
    const noteCom = fakeNoteCom().answer(POST, { data: { id: "123" } });

    expect(await client.post(PATH, { json: { name: "題" } })).toEqual({ data: { id: "123" } });
    const request = noteCom.requestOf(POST);
    expect(request.headers.get("Content-Type")).toBe("application/json");
    expect(request.json()).toEqual({ name: "題" });
  });

  test("sends a form without files as urlencoded", async () => {
    const noteCom = fakeNoteCom().answer(POST, {});

    await client.post(PATH, { data: { filename: "a b.png" } });

    const request = noteCom.requestOf(POST);
    expect(request.headers.get("Content-Type")).toStartWith("application/x-www-form-urlencoded");
    expect(request.text).toBe("filename=a+b.png");
  });

  test("sends files as multipart after the fields, with the type of the boundary used", async () => {
    const noteCom = fakeNoteCom().answer(POST, {});
    const file = { name: "資料.txt", content: new Uint8Array([1, 2]), contentType: "text/plain" };

    await client.post(PATH, { data: { note_id: "1" }, files: { file } });

    const request = noteCom.requestOf(POST);
    const form = await request.formData();
    expect([...form.keys()]).toEqual(["note_id", "file"]);
    expect(form.get("note_id")).toBe("1");
    const sent = form.get("file");
    if (!(sent instanceof File)) throw new Error("the file was not sent as a file");
    expect([sent.name, await sent.bytes()]).toEqual(["資料.txt", file.content]);
    expect(request.headers.get("Content-Type")).toBe(`multipart/form-data; boundary=${request.text.slice(2, 34)}`);
  });

  test("every request that changes something carries the token and the editor headers; a GET does not", async () => {
    const noteCom = fakeNoteCom()
      .answer("GET /api/v3/notes/n1234567890ab", {})
      .answer("POST /api/v1/embed", {})
      .answer("PUT /api/v1/text_notes/1", {})
      .answer("DELETE /api/v1/notes/n/n1234567890ab", {});
    const withToken = withCookies({ "XSRF-TOKEN": "xsrf402" });

    await withToken.get("/v3/notes/n1234567890ab");
    await withToken.post("/v1/embed", { json: { url: "https://www.python.org/" } });
    await withToken.put("/v1/text_notes/1", {});
    await withToken.delete("/v1/notes/n/n1234567890ab");

    const names = ["X-XSRF-TOKEN", "X-Requested-With", "Origin", "Referer", "Sec-Fetch-Site"];
    const changing = ["xsrf402", "XMLHttpRequest", "https://editor.note.com", "https://editor.note.com/", "same-site"];
    expect(noteCom.requests.map(({ method, headers }) => [method, names.map((name) => headers.get(name))])).toEqual([
      ["GET", [null, null, null, null, null]],
      ["POST", changing],
      ["PUT", changing],
      ["DELETE", changing],
    ]);
    expect(new Set(noteCom.requests.map(({ headers }) => headers.get("Cookie")))).toEqual(
      new Set(["note_gql_auth_token=token123; _note_session_v5=session456; XSRF-TOKEN=xsrf402"]),
    );
  });
});

describe("an HTTP error", () => {
  test.each([
    [401, "not_authenticated", "Authentication required. Please log in first."],
    [403, "api_error", "Access denied."],
    [404, "article_not_found", "Resource not found."],
    [429, "rate_limited", "Rate limit exceeded. Please wait before making more requests."],
    [500, "api_error", "Server error. Please try again later."],
    [302, "api_error", "API request failed with status 302."],
  ] as const)("%d has the code %s", async (status, code, message) => {
    fakeNoteCom().answerText(GET, "<title>not JSON</title>", status);

    const error = await noteApiError(() => client.get(PATH));

    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
    expect(error.details.status_code).toBe(status);
    expect(error instanceof RefusedError).toBe(status >= 400 && status < 500);
  });

  test.each([400, 403, 404, 422, 500])("%d passes on the message of an error object", async (status) => {
    const message = "画像の縦横比が正しくありません";
    fakeNoteCom().answer(GET, { error: { code: "invalid", message } }, status);

    const error = await noteApiError(() => client.get(PATH));

    expect(error.message).toEndWith(`(note.com: ${message})`);
    expect(error.details).toMatchObject({ status_code: status, note_error: message });
    expect(error).toBeInstanceOf(RefusedError);
  });

  test("an error string is passed on", async () => {
    fakeNoteCom().answer(GET, { error: "filter is missing" }, 400);

    expect((await noteApiError(() => client.get(PATH))).message).toContain("filter is missing");
  });

  test("an error string in data is passed on (Issue #500)", async () => {
    fakeNoteCom().answer(POST, { data: { error: "1日にアップロードできるのは10回までです" } }, 500);

    const error = await noteApiError(() => client.post(PATH));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(
      "Server error. Please try again later. (note.com: 1日にアップロードできるのは10回までです)",
    );
  });

  test.each([
    { data: "text" },
    { data: null },
    { data: [{ error: "in a list" }] },
    { data: {} },
    { data: { error: "" } },
    { data: { error: null } },
    { data: { error: 1 } },
    { data: { error: { message: "not recorded" } } },
    ["data"],
  ])("%j has no message to pass on", async (body) => {
    fakeNoteCom().answer(GET, body, 500);

    expect((await noteApiError(() => client.get(PATH))).message).toBe("Server error. Please try again later.");
  });

  test("the first 500 characters of another 4xx are for the user only", async () => {
    fakeNoteCom().answerText(GET, "𠮷".repeat(501), 422);

    const error = await noteApiError(() => client.get(PATH));

    expect(error.message).toBe("API request failed with status 422.");
    expect(error.userMessage).toBe(`API request failed with status 422. Response: ${"𠮷".repeat(500)}`);
    expect(error.details.response).toBe("𠮷".repeat(501));
  });

  test.each([
    [399, "{}", true, true],
    [400, "{}", false, false],
    [499, "{}", false, false],
    [500, "{}", true, true],
    [500, '{"error":"理由"}', false, true],
    [599, '{"error":"理由"}', false, true],
  ])(
    "HTTP %d with %s may have taken effect: %p, and %p if every 5xx is doubted",
    async (status, body, usual, doubting) => {
      fakeNoteCom().answerText(POST, body, status);

      const error = await noteApiError(() => client.post(PATH));

      expect(mayHaveTakenEffect(error)).toBe(usual);
      expect(mayHaveTakenEffect(error, { doubtsEvery5xx: true })).toBe(doubting);
    },
  );
});

describe("a successful response", () => {
  test("with an error string in data is no error", async () => {
    fakeNoteCom().answer(GET, { data: { error: "a" } });

    expect(await client.get(PATH)).toEqual({ data: { error: "a" } });
  });

  test("that is not JSON is an error that names the request", async () => {
    fakeNoteCom().answerText(GET, "<!DOCTYPE html><title>note</title>");

    const error = await noteApiError(() => client.get(PATH));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.message).toBe(`note.com の応答が JSON ではありません（GET ${PATH}、HTTP 200）`);
    expect(error.details.response).toBe("<!DOCTYPE html><title>note</title>");
  });
});
