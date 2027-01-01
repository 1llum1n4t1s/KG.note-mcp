import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { loginWaits } from "../../src/auth/browser.ts";
import * as chrome from "../../src/browser/chrome.ts";
import { LoginChrome } from "../../src/browser/chrome.ts";
import { LoginError, TimeoutError } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import * as wait from "../../src/utils/wait.ts";
import { ACTIVE_PORT_FILE, setChromeLimits } from "../helpers/fake_chrome.ts";
import {
  CURRENT_USER,
  FakeLogin,
  HOME_URL,
  LOGIN_URL,
  LoginPage,
  SESSION_COOKIE,
  savedSession,
} from "../helpers/fake_login.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const ARTICLE = "https://note.com/drillan/n/n7379c02632c9";
const GOOGLE = "https://accounts.google.com/signin?continue=https://note.com/";
const CHROME = "chrome-for-test";
const ACCEPTED = "accepted";
const RENEWED = "renewed";
const REJECTED = "rejected";
const TIMEOUT_SECONDS = 300;

/** The user's steps in Chrome, one for each look at the open pages: a URL and the session cookie then set. */
type Step = readonly [url: string, sessionCookie: string | null];

const closed = (): LoginError => new LoginError("BROWSER_CLOSED", "closed");

class LoginInChrome {
  readonly fake: FakeLogin;
  readonly opened: [executable: string, url: string][] = [];
  readonly urlsWhenCookiesWereRead: string[] = [];
  closed = 0;
  closedByUser = false;
  afterFirstRead: () => void = () => {};
  sessionCookie: string | null = null;
  nowMs = 1_000_000;
  #url = LOGIN_URL;
  readonly #steps: Step[];

  constructor(steps: Step[], saved: string | null = null) {
    this.#steps = steps;
    this.fake = new FakeLogin(new LoginPage(), saved === null ? null : savedSession(saved)).accept(ACCEPTED, RENEWED);
    this.fake.onLaunch = () => {
      throw new Error("Playwright");
    };
    spyOn(wait, "monotonicMs").mockImplementation(() => this.nowMs);
    spyOn(wait, "sleep").mockImplementation(async (ms) => {
      this.nowMs += ms;
    });
    spyOn(chrome, "findChrome").mockReturnValue(CHROME);
    const open = async (executable: string, url: string, use: (opened: LoginChrome) => unknown): Promise<unknown> => {
      this.opened.push([executable, url]);
      try {
        const opened = { pageUrls: () => this.#pageUrls(), readCookies: () => this.#readCookies() };
        return await use(opened as unknown as LoginChrome);
      } finally {
        this.closed++;
      }
    };
    spyOn(chrome, "withLoginChrome").mockImplementation(open as typeof chrome.withLoginChrome);
  }

  async #pageUrls(): Promise<string[]> {
    const step = this.#steps.shift();
    if (step !== undefined) [this.#url, this.sessionCookie] = step;
    else if (this.closedByUser) throw closed();
    return [this.#url];
  }

  async #readCookies(): Promise<chrome.ChromeCookie[]> {
    this.urlsWhenCookiesWereRead.push(this.#url);
    if (this.urlsWhenCookiesWereRead.length === 2) this.afterFirstRead();
    // Another site's cookie of the same name must be neither saved nor sent
    const other = { name: SESSION_COOKIE, value: "other-site", domain: "example.com" };
    if (this.sessionCookie === null) return [other];
    return [other, { name: SESSION_COOKIE, value: this.sessionCookie, domain: ".note.com" }];
  }

  async login(): Promise<Session> {
    return await this.fake.login({ timeout: TIMEOUT_SECONDS });
  }
}

const cookiesWith = (value: string): Record<string, string> => ({ [SESSION_COOKIE]: value });

/** Reading the cookies connects to Chrome; done during the login, it could disturb reCAPTCHA. */
describe("a manual login in Chrome", () => {
  test("opens Chrome and returns the session", async () => {
    const run = new LoginInChrome([
      [LOGIN_URL, null],
      [HOME_URL, ACCEPTED],
    ]);

    const session = await run.login();

    expect(session.cookies).toEqual(cookiesWith(ACCEPTED));
    expect<unknown>(session.username).toBe(loadNoteResponse("current_user.json").data.urlname);
    expect(run.opened).toEqual([[CHROME, LOGIN_URL]]);
    expect(run.closed).toBe(1);
    expect(chromium.launch).not.toHaveBeenCalled();
  });

  test("does not control Chrome before the login pages are left", async () => {
    const run = new LoginInChrome([
      [LOGIN_URL, "anonymous"],
      [GOOGLE, "anonymous"],
      [LOGIN_URL, null],
      [HOME_URL, ACCEPTED],
    ]);

    await run.login();

    expect(new Set(run.urlsWhenCookiesWereRead)).toEqual(new Set([HOME_URL]));
  });

  test("keeps waiting at the home page without a login", async () => {
    const run = new LoginInChrome([
      [HOME_URL, REJECTED],
      [LOGIN_URL, REJECTED],
      [HOME_URL, ACCEPTED],
    ]);

    expect((await run.login()).cookies).toEqual(cookiesWith(ACCEPTED));
  });

  test("times out with few requests and closes Chrome when the user stays logged out", async () => {
    const run = new LoginInChrome([[HOME_URL, REJECTED]]);

    const error = await errorOf(TimeoutError, () => run.login());

    expect(error.message).toContain(`Login not completed within ${TIMEOUT_SECONDS} seconds`);
    expect(run.closed).toBe(1);
    expect(run.fake.asked).toBeGreaterThan(1);
    expect(run.fake.asked).toBeLessThanOrEqual((TIMEOUT_SECONDS * 1000) / loginWaits.samePageRecheckMs);
  });

  test("ends at once when the user closes the window", async () => {
    const run = new LoginInChrome([[LOGIN_URL, null]]);
    run.closedByUser = true;
    const started = run.nowMs;

    expect((await errorOf(LoginError, () => run.login())).code).toBe("BROWSER_CLOSED");

    expect(run.nowMs - started).toBeLessThan(loginWaits.samePageRecheckMs);
  });

  test("is kept when the window is closed after note.com accepted it", async () => {
    const run = new LoginInChrome([[HOME_URL, ACCEPTED]]);
    run.afterFirstRead = () => {
      throw closed();
    };

    expect((await run.login()).cookies).toEqual(cookiesWith(ACCEPTED));
    expect(run.closed).toBe(1);
  });

  test("keeps the cookies set after note.com accepted it", async () => {
    const run = new LoginInChrome([[HOME_URL, ACCEPTED]]);
    run.afterFirstRead = () => {
      run.sessionCookie = RENEWED;
    };

    expect((await run.login()).cookies).toEqual(cookiesWith(RENEWED));
  });

  test("ends and closes Chrome when note.com fails otherwise", async () => {
    const run = new LoginInChrome([[HOME_URL, ACCEPTED]]);
    run.fake.noteCom.answer(CURRENT_USER, { error: "down" }, 500);

    await noteApiError(() => run.login());

    expect(run.closed).toBe(1);
  });
});

/** Which pages are the login's is told by the first part of the path only. */
describe("the page that is open", () => {
  test("ends the login although its query names a login page", async () => {
    const run = new LoginInChrome([[`${ARTICLE}?from=${LOGIN_URL}`, ACCEPTED]]);

    expect((await run.login()).cookies).toEqual(cookiesWith(ACCEPTED));
  });

  test.each([LOGIN_URL, `${LOGIN_URL}?redirectPath=%2F`, `${HOME_URL}signup/form`])(
    "is waited on if it is of the login: %s",
    async (url) => {
      const run = new LoginInChrome([
        [url, ACCEPTED],
        [HOME_URL, ACCEPTED],
      ]);

      await run.login();

      expect(new Set(run.urlsWhenCookiesWereRead)).toEqual(new Set([HOME_URL]));
    },
  );
});

describe("the browser that is used", () => {
  test("is none when the saved session is accepted", async () => {
    const run = new LoginInChrome([], ACCEPTED);

    expect((await run.login()).cookies).toEqual(cookiesWith(ACCEPTED));
    expect(run.opened).toEqual([]);
    expect(chromium.launch).not.toHaveBeenCalled();
  });

  test("is Chrome when the saved session is rejected", async () => {
    const run = new LoginInChrome([[HOME_URL, ACCEPTED]], REJECTED);

    expect((await run.login()).cookies).toEqual(cookiesWith(ACCEPTED));
    expect(run.opened).toHaveLength(1);
  });

  test("is Chromium without Chrome", async () => {
    const run = new LoginInChrome([]);
    spyOn(chrome, "findChrome").mockReturnValue(null);

    expect((await errorOf(Error, () => run.login())).message).toBe("Playwright");

    expect(run.opened).toEqual([]);
  });

  test("is Chromium for an automatic login", async () => {
    const run = new LoginInChrome([]);
    const credentials = { username: "dev@example.com", password: "pw" };

    expect((await errorOf(Error, () => run.fake.login({ credentials }))).message).toBe("Playwright");

    expect(run.opened).toEqual([]);
  });
});

describe("the start of Chrome", () => {
  test("uses a profile of its own and a port that Chrome chooses", () => {
    const profile = makeTempDir();
    const command = chrome.chromeCommand(CHROME, profile, LOGIN_URL);

    expect(command[0]).toBe(CHROME);
    expect(command.at(-1)).toBe(LOGIN_URL);
    // The user's everyday profile is never opened, and its cookies never read
    expect(command).toContain(`--user-data-dir=${profile}`);
    expect(command).toContain("--remote-debugging-port=0");
    // Reachable from this machine only
    expect(command).toContain("--remote-debugging-address=127.0.0.1");
  });

  test("finds the first that is installed", () => {
    const directory = makeTempDir();
    const [missing, folder, installed, later] = ["none", "folder", "chrome.exe", "later.exe"].map((name) =>
      join(directory, name),
    ) as [string, string, string, string];
    mkdirSync(folder);
    for (const path of [installed, later]) writeFileSync(path, "");
    spyOn(chrome, "chromeCandidates").mockReturnValue([missing, folder, installed, later]);

    expect(chrome.findChrome()).toBe(installed);
  });

  test("finds none when it is not installed", () => {
    spyOn(chrome, "chromeCandidates").mockReturnValue([join(makeTempDir(), "none")]);

    expect(chrome.findChrome()).toBeNull();
  });
});

describe("the pages of Chrome", () => {
  const PAGES = "GET http://127.0.0.1:50123/json/list";
  let profile: string;

  beforeEach(() => {
    profile = makeTempDir();
    writeFileSync(join(profile, ACTIVE_PORT_FILE), "50123\n/devtools/browser/1");
    setChromeLimits({ exitMs: 10, retryMs: 1 });
  });

  function openChrome(exitCode: number | null = null): LoginChrome {
    const exited = exitCode === null ? new Promise<number>(() => {}) : Promise.resolve(exitCode);
    return new LoginChrome({ exitCode, signalCode: null, exited, kill: () => {} }, profile);
  }

  test("are returned without the other targets", async () => {
    fakeNoteCom().answer(PAGES, [
      { type: "iframe", url: HOME_URL },
      { type: "page", url: LOGIN_URL, id: "1" },
    ]);

    expect(await openChrome().pageUrls()).toEqual([LOGIN_URL]);
  });

  test.each([
    ["the last window is closed", null, false],
    ["it is ending", null, true],
    ["it has ended", 0, false],
  ])("are not returned when %s", async (_, exitCode, isRefused) => {
    const noteCom = fakeNoteCom().answer(PAGES, []);
    if (isRefused) noteCom.fail(PAGES, "ECONNREFUSED");

    expect((await errorOf(LoginError, () => openChrome(exitCode).pageUrls())).code).toBe("BROWSER_CLOSED");
  });

  test("do not count as closed when Chrome runs but does not answer", async () => {
    fakeNoteCom().fail(PAGES, "TimeoutError");

    expect((await errorOf(TimeoutError, () => openChrome().pageUrls())).message).toContain("Chrome");
  });
});
