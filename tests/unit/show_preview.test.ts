import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { errors } from "playwright-core";
import { showPreview } from "../../src/browser/preview.ts";
import { ErrorCode } from "../../src/errors.ts";
import { FakeChromium, type FakePage, pageResponse } from "../helpers/fake_chromium.ts";
import { fakeNoteCom, type NoteCom } from "../helpers/note_com.ts";
import { ARTICLE_KEY, answerPreviewToken, PREVIEW_TOKEN, PREVIEW_URL, TOKEN_CALL } from "../helpers/preview_page.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const FULL_URL = `${PREVIEW_URL}?prev_access_key=${PREVIEW_TOKEN}`;

let noteCom: NoteCom;
let fake: FakeChromium;

beforeEach(() => {
  noteCom = fakeNoteCom();
  answerPreviewToken(noteCom);
  fake = new FakeChromium();
});

async function show(): Promise<void> {
  await showPreview(createSession(), ARTICLE_KEY, { logoutCount: 0 });
}

/** Changes the page before the preview opens it. */
function onPage(change: (page: FakePage) => void): void {
  fake.onPage = change;
}

function expectTokenHidden(error: Error): void {
  expect(inspect(error, { depth: 10, showHidden: true })).not.toContain(PREVIEW_TOKEN);
}

describe("a preview", () => {
  test("is opened with the token and the cookies of the session", async () => {
    await show();

    expect(fake.page(0).visited).toEqual([FULL_URL]);
    expect(fake.page(0).cookies).toEqual([
      { name: "note_gql_auth_token", value: "token123", domain: ".note.com", path: "/" },
      { name: "_note_session_v5", value: "session456", domain: ".note.com", path: "/" },
    ]);
  });

  test("whose token cannot be got is not opened", async () => {
    noteCom.answer(TOKEN_CALL, { error: {} }, 404);

    expect((await noteApiError(show)).code).toBe(ErrorCode.ARTICLE_NOT_FOUND);

    expect(fake.browsers).toEqual([]);
  });
});

/** Issue #476 */
describe("the token is not shown", () => {
  test("by a navigation that fails", async () => {
    onPage((page) => {
      page.onGoto = () => {
        throw new Error(
          `page.goto: net::ERR_FAILED at ${FULL_URL}#top\nCall log:\n  - navigating to "${FULL_URL}", waiting until`,
        );
      };
    });

    const error = await errorOf(Error, show);

    expect(error.message).toBe(
      `Browser navigation failed: page.goto: net::ERR_FAILED at ${PREVIEW_URL}\n` +
        `Call log:\n  - navigating to "${PREVIEW_URL}", waiting until`,
    );
    expectTokenHidden(error);
  });

  test.each(["onGoto", "onLoadState"] as const)("by a page that takes too long: %s", async (step) => {
    onPage((page) => {
      page[step] = () => {
        throw new errors.TimeoutError(
          `page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "${FULL_URL}", waiting until`,
        );
      };
    });

    const error = await errorOf(Error, show);

    expect(error.message).toBe(`Preview page load timed out: ${PREVIEW_URL}`);
    expectTokenHidden(error);
  });
});

/** Issue #476 */
describe("not shown is a preview", () => {
  test.each([
    [401, ErrorCode.NOT_AUTHENTICATED],
    [404, ErrorCode.API_ERROR],
    [500, ErrorCode.API_ERROR],
  ])("that answers with HTTP %d", async (status, code) => {
    onPage((page) => {
      page.onGoto = () => pageResponse(status);
    });

    const error = await noteApiError(show);

    expect(error.code).toBe(code);
    expect(error.message).toBe(`プレビューのページを表示できませんでした（HTTP ${status}）。記事キー: ${ARTICLE_KEY}`);
    expectTokenHidden(error);
  });

  test("without a response", async () => {
    onPage((page) => {
      page.onGoto = () => null;
    });

    expect((await errorOf(Error, show)).message).toContain("no response");
  });
});
