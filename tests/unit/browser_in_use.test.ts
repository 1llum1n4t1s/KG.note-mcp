import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Response } from "playwright-core";
import * as previewApi from "../../src/api/preview.ts";
import * as auth from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import * as chrome from "../../src/browser/chrome.ts";
import { showPreview } from "../../src/browser/preview.ts";
import { ErrorCode } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import * as wait from "../../src/utils/wait.ts";
import { BROWSER_CLOSED, FakeChromium, type FakePage, pageResponse } from "../helpers/fake_chromium.ts";
import { savedSession } from "../helpers/fake_login.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";

const LOGIN_IN_PROGRESS = "ログイン中のため、実行できません。ログインが終わってから、もう一度実行してください。";
const LOGGED_OUT =
  "プレビューを開いている途中でログアウトしたため、表示しませんでした。" +
  "note_login でログインしてから、もう一度実行してください。";

const SESSION = savedSession("s");

let fake: FakeChromium;

beforeEach(() => {
  fake = new FakeChromium();
  spyOn(previewApi, "getPreviewAccessToken").mockResolvedValue("t");
  spyOn(auth, "getCurrentUser").mockResolvedValue({ id: 1, urlname: "u" });
  spyOn(SessionManager.prototype, "load").mockResolvedValue(null);
  spyOn(chrome, "findChrome").mockReturnValue(null);
  spyOn(wait, "sleep").mockResolvedValue();
});

/** Shows a preview as the tool does, which notes the logouts before it reads the session. */
async function show(articleKey: string, signal?: AbortSignal): Promise<void> {
  await showPreview(SESSION, articleKey, { logoutCount: fake.manager.logoutCount, signal });
}

/** The articles a page has shown, such as `n1`. */
function shownIn(page: FakePage): (string | undefined)[] {
  return page.visited.map((url) => new URL(url).pathname.split("/").at(-1));
}

describe("the preview after a crash", () => {
  test("of the browser opens a new one", async () => {
    await show("n1");
    fake.browser(0).crash();

    await show("n2");

    expect(fake.browsers).toHaveLength(2);
    expect(shownIn(fake.page(1))).toEqual(["n2"]);
  });

  test("of the browser opens a new one before the page is known to be closed", async () => {
    await show("n1");
    fake.browser(0).crash();
    fake.page(0).isClosed = false;

    await show("n2");

    expect(fake.browsers).toHaveLength(2);
  });

  test("of only the page opens a new browser", async () => {
    // A crashed page is neither closed nor disconnected, but every navigation on it fails
    await show("n1");
    fake.page(0).crash();

    await show("n2");

    expect(shownIn(fake.page(1))).toEqual(["n2"]);
    expect(fake.browser(0).closed).toBe(1);

    // The notice was for the first page only
    await show("n3");
    expect(fake.browsers).toHaveLength(2);
  });

  test("of a page replaced meanwhile opens none", async () => {
    await show("n1");
    await fake.manager.close();
    await show("n2");
    fake.page(0).crash();

    await show("n3");

    expect(fake.browsers).toHaveLength(2);
  });

  test("opens none if there was none", async () => {
    await show("n1");
    await show("n2");

    expect(fake.browsers).toHaveLength(1);
  });
});

/** A page on which a navigation interrupts an earlier one that has not finished, as in Chromium. */
class SlowNavigation {
  readonly running = Promise.withResolvers<void>();
  readonly shown: string[] = [];
  readonly #end = Promise.withResolvers<void>();
  #current = "";

  constructor(page: FakePage) {
    page.onGoto = (url) => this.#goto(url);
  }

  finish(): void {
    this.#end.resolve();
  }

  /** Ends the navigation as Playwright does when the browser has been closed. */
  fail(): void {
    this.#end.reject(new Error(`page.goto: ${BROWSER_CLOSED}`));
  }

  async #goto(url: string): Promise<Response> {
    this.#current = url;
    this.running.resolve();
    await this.#end.promise;
    if (this.#current !== url) throw new Error("page.goto: Navigation is interrupted by another navigation");
    this.shown.push(new URL(url).pathname);
    return pageResponse(200);
  }
}

interface TwoPreviews {
  readonly navigation: SlowNavigation;
  readonly first: Promise<void>;
  readonly second: Promise<void>;
}

/** Starts a preview that stays in its navigation, and another one. The signal is the one of the first. */
async function startTwo(signal?: AbortSignal): Promise<TwoPreviews> {
  await show("n0");
  const navigation = new SlowNavigation(fake.page(0));
  const first = show("n1", signal);
  await navigation.running.promise;
  const second = show("n2");
  for (const preview of [first, second]) preview.catch(() => {});
  await Bun.sleep(5);
  return { navigation, first, second };
}

interface StartedLogin {
  readonly login: Promise<Session>;
  readonly cancel: AbortController;
  done(): void;
}

/** Starts a login that waits for the user until it is done. */
async function startLogin(): Promise<StartedLogin> {
  const waiting = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  fake.onPage = (page) => {
    page.onWaitForUrl = () => {
      waiting.resolve();
      return done.promise;
    };
  };
  const cancel = new AbortController();
  const login = auth.loginWithBrowser({ timeout: 300, signal: cancel.signal });
  login.catch(() => {});
  await waiting.promise;
  return { login, cancel, done: done.resolve };
}

/** The previews share one page, so each waits for the one before it. */
describe("two previews at the same time", () => {
  test("are both shown", async () => {
    const { navigation, first, second } = await startTwo();

    navigation.finish();
    await Promise.all([first, second]);

    expect(navigation.shown).toEqual(["/preview/n1", "/preview/n2"]);
  });

  test("leave the page to the second if the first is cancelled", async () => {
    const cancel = new AbortController();
    const { navigation, first, second } = await startTwo(cancel.signal);

    cancel.abort(new Error("cancelled"));
    expect((await errorOf(Error, () => first)).message).toBe("cancelled");
    await Bun.sleep(5);
    navigation.finish();
    await second;

    expect(navigation.shown).toEqual(["/preview/n2"]);
  });

  test("do not keep a login waiting, which refuses the others at once", async () => {
    const cancel = new AbortController();
    const { second } = await startTwo(cancel.signal);

    const { login, done } = await startLogin();
    expect((await noteApiError(() => show("n3"))).code).toBe(ErrorCode.LOGIN_IN_PROGRESS);
    cancel.abort(new Error("cancelled"));
    expect((await noteApiError(() => second)).code).toBe(ErrorCode.LOGIN_IN_PROGRESS);

    done();
    expect((await login).username).toBe("u");
  });
});

test("a preview cancelled while the cookies are set opens nothing", async () => {
  await show("n0");
  const cancel = new AbortController();
  fake.page(0).onAddCookies = () => cancel.abort(new Error("cancelled"));

  await errorOf(Error, () => show("n1", cancel.signal));
  await Bun.sleep(5);

  expect(shownIn(fake.page(0))).toEqual(["n0"]);
});

describe("during a login", () => {
  test("a preview is refused, and the login goes on", async () => {
    const { login, done } = await startLogin();

    const error = await noteApiError(() => show("n1"));

    expect(error.code).toBe(ErrorCode.LOGIN_IN_PROGRESS);
    expect(error.message).toBe(LOGIN_IN_PROGRESS);
    expect(fake.page(0).cookies).toEqual([]);
    done();
    expect((await login).username).toBe("u");
  });

  test("a second login is refused, and the first goes on", async () => {
    const { login, done } = await startLogin();

    const error = await noteApiError(() => auth.loginWithBrowser({ timeout: 300 }));

    expect(error.code).toBe(ErrorCode.LOGIN_IN_PROGRESS);
    expect(error.message).toBe(LOGIN_IN_PROGRESS);
    expect(fake.browser(0).closed).toBe(0);
    done();
    expect((await login).username).toBe("u");
  });

  test("a logout is refused, and may follow", async () => {
    // Logged out meanwhile, the login would save a session right after
    const { login, done } = await startLogin();

    expect(() => fake.manager.requireNoLogin()).toThrow(LOGIN_IN_PROGRESS);

    done();
    await login;
    fake.manager.requireNoLogin();
  });

  test("the end of a logout that began before it does not close its browser", async () => {
    const { login, done } = await startLogin();

    await fake.manager.closeForLogout();

    expect(fake.browser(0).closed).toBe(0);
    done();
    expect((await login).username).toBe("u");
  });

  test("the browser is closed when the server stops", async () => {
    const { login, done } = await startLogin();

    await fake.manager.close();

    expect(fake.browser(0).closed).toBe(1);
    done();
    await login;
  });

  test("a preview works after it has failed", async () => {
    const { login, cancel } = await startLogin();
    cancel.abort(new Error("cancelled"));
    await errorOf(Error, () => login);

    await show("n1");

    expect(shownIn(fake.page(1))).toEqual(["n1"]);
  });
});

/** A preview started before a logout leaves no browser with the cookies of the account logged out. */
describe("a logout", () => {
  async function expectRefused(preview: Promise<void>): Promise<void> {
    const error = await noteApiError(() => preview);
    expect(error.code).toBe(ErrorCode.NOT_AUTHENTICATED);
    expect(error.message).toBe(LOGGED_OUT);
  }

  test("while the session is read stops the preview", async () => {
    const logoutCount = fake.manager.logoutCount;
    await fake.manager.closeForLogout();

    await expectRefused(showPreview(SESSION, "n1", { logoutCount }));

    expect(fake.browsers).toEqual([]);
  });

  test("while the token is read stops the preview", async () => {
    const reading = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<string>();
    spyOn(previewApi, "getPreviewAccessToken").mockImplementation(async () => {
      reading.resolve();
      return await answered.promise;
    });
    const preview = show("n1");
    await reading.promise;

    await fake.manager.closeForLogout();
    answered.resolve("t");

    await expectRefused(preview);
    expect(fake.browsers).toEqual([]);
  });

  test("while another preview is shown stops both", async () => {
    const { navigation, first, second } = await startTwo();

    await fake.manager.closeForLogout();
    navigation.fail();

    for (const preview of [first, second]) await expectRefused(preview);
    expect(fake.browsers).toHaveLength(1);
    expect(fake.browser(0).closed).toBe(1);
  });

  test("while the browser starts closes it", async () => {
    const launching = Promise.withResolvers<void>();
    const launched = Promise.withResolvers<void>();
    fake.onLaunch = () => {
      launching.resolve();
      return launched.promise;
    };
    const preview = show("n1");
    preview.catch(() => {});
    await launching.promise;

    const logout = fake.manager.closeForLogout();
    await Bun.sleep(5);
    launched.resolve();
    await logout;

    expect(fake.page(0).cookies).toEqual([]);
    await expectRefused(preview);
    expect(fake.browser(0).closed).toBe(1);
  });

  test("while the cookies are set stops the preview", async () => {
    await show("n0");
    const setting = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    fake.page(0).onAddCookies = () => {
      setting.resolve();
      return closed.promise;
    };
    const preview = show("n1");
    preview.catch(() => {});
    await setting.promise;

    await fake.manager.closeForLogout();
    closed.reject(new Error(`browserContext.addCookies: ${BROWSER_CLOSED}`));

    await expectRefused(preview);
    expect(fake.browser(0).closed).toBe(1);
  });

  test("that cannot close the browser throws this, and the previews still open nothing", async () => {
    const { navigation, first, second } = await startTwo();
    fake.browser(0).onClose = () => {
      throw new Error("driver gone");
    };

    expect((await errorOf(Error, () => fake.manager.closeForLogout())).message).toBe("driver gone");
    navigation.fail();

    for (const preview of [first, second]) await expectRefused(preview);
    expect(fake.browsers).toHaveLength(1);
  });

  test("does not stop a preview started after it", async () => {
    await show("n1");
    await fake.manager.closeForLogout();

    await show("n2");

    expect(shownIn(fake.page(1))).toEqual(["n2"]);
  });
});

test("the browser closed without a logout lets a waiting preview go on", async () => {
  const { navigation, first, second } = await startTwo();

  await fake.manager.close();
  navigation.fail();

  expect((await errorOf(Error, () => first)).message).toContain("has been closed");
  await second;
  expect(shownIn(fake.page(1))).toEqual(["n2"]);
});
