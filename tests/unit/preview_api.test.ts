import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { buildPreviewUrl, getPreviewAccessToken, getPreviewHtml } from "../../src/api/preview.ts";
import { ErrorCode } from "../../src/errors.ts";
import { DEFAULT_TIMEOUT_MS } from "../../src/http.ts";
import { captureLogs } from "../helpers/logs.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { ARTICLE_KEY, answerPreviewToken, PREVIEW_CALL, PREVIEW_TOKEN, TOKEN_CALL } from "../helpers/preview_page.ts";
import { noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const SESSION = createSession();
const HTML = "<html><body><h1>Test Article</h1></body></html>";

let noteCom: NoteCom;
let sleeps: unknown[];

beforeEach(() => {
  noteCom = fakeNoteCom();
  answerPreviewToken(noteCom);
  sleeps = [];
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void sleeps.push(ms));
});

describe("the token of a preview", () => {
  test("is asked for with the key of the article", async () => {
    expect(await getPreviewAccessToken(SESSION, ARTICLE_KEY)).toBe(PREVIEW_TOKEN);

    expect(noteCom.requestOf(TOKEN_CALL).json()).toEqual({ key: ARTICLE_KEY });
  });

  test.each(["12345678", "", "n123/../../x", "n123?a=1"])(
    "is not asked for with a wrong key, which would go into the URL: %p",
    async (key) => {
      // Issue #474
      expect((await noteApiError(() => getPreviewAccessToken(SESSION, key))).code).toBe(ErrorCode.INVALID_INPUT);

      expect(noteCom.requests).toEqual([]);
    },
  );

  test("that is missing from the response is an error", async () => {
    noteCom.answer(TOKEN_CALL, { data: {} });

    expect((await noteApiError(() => getPreviewAccessToken(SESSION, ARTICLE_KEY))).code).toBe(ErrorCode.API_ERROR);
  });

  test("that note.com refuses is the error of the client", async () => {
    noteCom.answer(TOKEN_CALL, { error: {} }, 401);

    const error = await noteApiError(() => getPreviewAccessToken(SESSION, ARTICLE_KEY));

    expect(error.code).toBe(ErrorCode.NOT_AUTHENTICATED);
  });
});

test.each([ARTICLE_KEY, "n65f7c5929080"])("the URL of a preview has the key and the token: %s", (key) => {
  expect(buildPreviewUrl(key, PREVIEW_TOKEN)).toBe(`https://note.com/preview/${key}?prev_access_key=${PREVIEW_TOKEN}`);
});

/** Answers the page with each status in turn, and with the last one from then on. */
function answerPage(...statuses: number[]): void {
  let asked = 0;
  noteCom.answerWith(PREVIEW_CALL, () => {
    const status = statuses[Math.min(asked++, statuses.length - 1)] ?? 200;
    return new Response(status === 200 ? HTML : `error ${status}`, { status });
  });
}

/** Answers with another token each time, and returns the tokens the page was then asked for with. */
function countTokens(): () => (string | null)[] {
  let count = 0;
  noteCom.answerWith(TOKEN_CALL, () => Response.json({ data: { preview_access_token: `token_${++count}` } }));
  return () => noteCom.requestsOf(PREVIEW_CALL).map(({ url }) => url.searchParams.get("prev_access_key"));
}

describe("the HTML of a preview", () => {
  test("is read with the token and the cookies of the session", async () => {
    answerPage(200);

    expect(await getPreviewHtml(SESSION, ARTICLE_KEY)).toBe(HTML);

    const { url, headers } = noteCom.requestOf(PREVIEW_CALL);
    expect(url.searchParams.get("prev_access_key")).toBe(PREVIEW_TOKEN);
    expect(headers.get("cookie")).toBe("note_gql_auth_token=token123; _note_session_v5=session456");
  });

  test("is asked for with the time limit and the user agent of the API", async () => {
    // Issue #474
    answerPage(200);
    const fetched = spyOn(globalThis, "fetch");

    await getPreviewHtml(SESSION, ARTICLE_KEY);

    const limited = expect.objectContaining({ timeout: DEFAULT_TIMEOUT_MS });
    expect(fetched.mock.calls.map(([, init]) => init)).toEqual([limited, limited]);
    const [token, page] = [noteCom.requestOf(TOKEN_CALL), noteCom.requestOf(PREVIEW_CALL)];
    expect(page.headers.get("user-agent")).toBe(token.headers.get("user-agent"));
  });

  test("is not asked for without a token", async () => {
    noteCom.answer(TOKEN_CALL, { error: {} }, 401);

    const error = await noteApiError(() => getPreviewHtml(SESSION, ARTICLE_KEY));

    expect(error.code).toBe(ErrorCode.NOT_AUTHENTICATED);
    expect(noteCom.requestsOf(PREVIEW_CALL)).toEqual([]);
  });

  test.each([401, 403])("is asked for again with a new token after HTTP %d", async (status) => {
    captureLogs();
    answerPage(status, 200);
    const tokens = countTokens();

    expect(await getPreviewHtml(SESSION, ARTICLE_KEY)).toBe(HTML);

    expect(tokens()).toEqual(["token_1", "token_2"]);
    expect(sleeps).toEqual([]);
  });

  test.each([
    [401, ErrorCode.NOT_AUTHENTICATED],
    [403, ErrorCode.API_ERROR],
  ])("is asked for only once again after HTTP %d", async (status, code) => {
    captureLogs();
    answerPage(status);
    const tokens = countTokens();

    const error = await noteApiError(() => getPreviewHtml(SESSION, ARTICLE_KEY));

    expect(error.code).toBe(code);
    expect(tokens()).toEqual(["token_1", "token_2"]);
  });

  test.each([502, 503, 504])("is asked for again after a while after HTTP %d", async (status) => {
    captureLogs();
    answerPage(status, 200);

    expect(await getPreviewHtml(SESSION, ARTICLE_KEY)).toBe(HTML);

    expect(noteCom.requestsOf(PREVIEW_CALL)).toHaveLength(2);
    expect(sleeps).toEqual([500]);
  });

  test("is given up after waiting longer each time", async () => {
    const logs = captureLogs();
    answerPage(503);

    const error = await noteApiError(() => getPreviewHtml(SESSION, ARTICLE_KEY));

    expect(error.code).toBe(ErrorCode.API_ERROR);
    expect(error.details).toEqual({
      article_key: ARTICLE_KEY,
      status_code: 503,
      response_text: "error 503",
      auth_retry_used: false,
      transient_retry_count: 3,
    });
    expect(noteCom.requestsOf(PREVIEW_CALL)).toHaveLength(4);
    expect(sleeps).toEqual([500, 1000, 2000]);
    expect(logs.text).toContain("retrying in 0.5s (1/3)");
    expect(logs.text).not.toContain(PREVIEW_TOKEN);
  });

  test("is not asked for again after another error", async () => {
    answerPage(500);

    expect((await noteApiError(() => getPreviewHtml(SESSION, ARTICLE_KEY))).code).toBe(ErrorCode.API_ERROR);

    expect(noteCom.requestsOf(TOKEN_CALL)).toHaveLength(1);
    expect(noteCom.requestsOf(PREVIEW_CALL)).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});
