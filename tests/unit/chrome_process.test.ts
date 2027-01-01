import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { closeLoginChrome, type LoginChrome, removeStaleLogins, withLoginChrome } from "../../src/browser/chrome.ts";
import { chromeLimits } from "../../src/browser/chrome_limits.ts";
import * as loginDirectory from "../../src/browser/login_directory.ts";
import { OWNER_FILE } from "../../src/browser/login_directory.ts";
import { LoginError, TimeoutError } from "../../src/errors.ts";
import { closeLimits } from "../../src/utils/cleanup.ts";
import { monotonicMs, untilAborted } from "../../src/utils/wait.ts";
import { type FakeChrome, fakeChrome, LOGIN_URL, setChromeLimits } from "../helpers/fake_chrome.ts";
import { errorOf } from "../helpers/rejection.ts";

const CHROME = "chrome-for-test";

const limitsInUse = { ...chromeLimits };
let fake: FakeChrome;

beforeEach(() => {
  fake = fakeChrome();
});

async function withChrome(use: (chrome: LoginChrome) => unknown = () => {}, signal?: AbortSignal): Promise<void> {
  await withLoginChrome(CHROME, LOGIN_URL, async (chrome) => void (await use(chrome)), signal);
}

function inUse(): Error {
  return Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
}

/** Makes the deletion of a directory fail as long as it is in use. */
function failRemoving(isInUse: (directory: string) => boolean): void {
  const remove = loginDirectory.removeTree;
  spyOn(loginDirectory, "removeTree").mockImplementation(async (directory) => {
    if (isInUse(directory)) throw inUse();
    await remove(directory);
  });
}

async function elapsedMs(work: () => Promise<unknown>): Promise<number> {
  const started = monotonicMs();
  await work();
  return monotonicMs() - started;
}

/** Creates the directory a killed server has left, with the address of its Chrome unless told otherwise. */
function leaveDirectory({ withProfile = true }: { withProfile?: boolean } = {}): string {
  const directory = join(fake.temp, "note-mcp-bun-login-stale");
  mkdirSync(directory);
  writeFileSync(join(directory, OWNER_FILE), "");
  if (withProfile) {
    fake.profile = join(directory, "profile");
    fake.writeAddress();
  }
  return directory;
}

describe("nothing is left", () => {
  test("after the login", async () => {
    await withChrome(() => expect(fake.directories()).toHaveLength(1));

    expect(fake.kills).toHaveLength(1);
    expect(fake.directories()).toEqual([]);
  });

  test("after the call is cancelled", async () => {
    const opened = Promise.withResolvers<void>();
    const cancel = new AbortController();
    const reason = new Error("cancelled");
    const login = errorOf(Error, () =>
      withChrome(async () => {
        opened.resolve();
        await untilAborted(new Promise(() => {}), cancel.signal);
      }, cancel.signal),
    );
    await opened.promise;

    cancel.abort(reason);

    expect(await login).toBe(reason);
    expect(fake.kills).toHaveLength(1);
    expect(fake.directories()).toEqual([]);
  });

  test("after the call is cancelled while Chrome starts", async () => {
    fake.answers = false;
    setChromeLimits({ startMs: 60_000 });
    const cancel = new AbortController();
    const reason = new Error("cancelled");
    const login = errorOf(Error, () => withChrome(undefined, cancel.signal));
    while (fake.profile === "") await Bun.sleep(1);

    cancel.abort(reason);

    expect(await login).toBe(reason);
    expect(fake.kills).toHaveLength(1);
    expect(fake.directories()).toEqual([]);
  });

  test("after the server is stopped during the login", async () => {
    await withChrome(async () => {
      await closeLoginChrome();

      expect(fake.kills).toHaveLength(1);
      expect(fake.directories()).toEqual([]);
    });
    expect(fake.kills).toHaveLength(1);
  });

  test("when a file of the profile is in use for a moment", async () => {
    let failures = 2;
    failRemoving(() => failures-- > 0);

    await withChrome();

    expect(fake.directories()).toEqual([]);
    expect(failures).toBeLessThan(0);
  });

  test("of a login whose server was killed", async () => {
    const stale = leaveDirectory({ withProfile: false });
    await withChrome(async () => {
      expect(existsSync(stale)).toBe(false);
      // The profile of a login in progress is kept, also when another server looks for stale ones
      await removeStaleLogins();
      expect(fake.directories()).toHaveLength(1);
    });
  });

  test("when the directory may not be looked at for a moment", async () => {
    // Windows refuses it while it deletes the directory; this does not mean that the directory is gone
    let failures = 1;
    let denied = false;
    failRemoving(() => {
      denied = failures-- > 0;
      return denied;
    });
    const lstat = fs.lstatSync;
    const refuseOnce = (path: fs.PathLike, options?: fs.StatSyncOptions): unknown => {
      if (denied && dirname(String(path)) === fake.temp) {
        denied = false;
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      }
      return lstat(path, options);
    };
    spyOn(fs, "lstatSync").mockImplementation(refuseOnce as typeof fs.lstatSync);

    await withChrome();

    expect(denied).toBe(false);
    expect(failures).toBeLessThan(0);
    expect(fake.directories()).toEqual([]);
  });
});

describe("the Chrome of a killed server", () => {
  test("is closed and its profile deleted", async () => {
    const directory = leaveDirectory();

    await removeStaleLogins();

    expect(fake.closedOverCdp).toBe(1);
    expect(existsSync(directory)).toBe(false);
  });

  test("is left open if it is another browser on its port", async () => {
    const directory = leaveDirectory();
    fake.browserPath = "/devtools/browser/another";

    await removeStaleLogins();

    expect(fake.closedOverCdp).toBe(0);
    expect(existsSync(directory)).toBe(false);
  });

  test("is closed by the next login when it could not be closed before", async () => {
    const directory = leaveDirectory();
    mkdirSync(join(fake.profile, "Default"));
    failRemoving((path) => fake.answers && basename(path) === "Default");
    setChromeLimits({ removeMs: 10 });
    fake.onClose = () => {};

    await removeStaleLogins();
    expect(existsSync(directory)).toBe(true);
    fake.onClose = null;
    await removeStaleLogins();

    expect(fake.answers).toBe(false);
    expect(existsSync(directory)).toBe(false);
  });

  test("can still be found when its profile could not be deleted", async () => {
    const directory = leaveDirectory();
    // Listed after the file with the address
    mkdirSync(join(fake.profile, "Safe Browsing"));
    fake.answers = false;
    failRemoving((path) => basename(path) === "Safe Browsing");
    setChromeLimits({ removeMs: 10 });

    await removeStaleLogins();

    expect(readdirSync(directory).sort()).toEqual([OWNER_FILE, "profile"]);
    expect(readdirSync(fake.profile)).toContain("DevToolsActivePort");
  });

  test("can still be found when the file with its address could not be deleted", async () => {
    const directory = leaveDirectory();
    fake.answers = false;
    failRemoving((path) => path === fake.profile || path === directory);
    setChromeLimits({ removeMs: 10 });

    await removeStaleLogins();

    expect(readdirSync(directory).sort()).toEqual([OWNER_FILE, "profile"]);
  });
});

/** Anyone who can write to the temporary directory can leave there a link to other files. */
describe("links are not followed", () => {
  let target: string;

  /** Makes a link that needs no special right: a junction on Windows. */
  function link(path: string): void {
    symlinkSync(target, path, "junction");
  }

  function filesOf(directory: string): string[] {
    return readdirSync(directory, { recursive: true, encoding: "utf8" }).sort();
  }

  beforeEach(() => {
    // It looks like the profile of a running Chrome
    target = join(fake.temp, "elsewhere");
    fake.profile = target;
    fake.writeAddress();
    mkdirSync(join(target, "Default"));
    writeFileSync(join(target, "Default", "Cookies"), "");
    writeFileSync(join(target, OWNER_FILE), "");
  });

  test.each(["profile", "profile/Default", "profile/Default/Cache"])("inside the directory: %s", async (place) => {
    const directory = leaveDirectory({ withProfile: false });
    mkdirSync(dirname(join(directory, place)), { recursive: true });
    link(join(directory, place));
    const files = filesOf(target);

    await removeStaleLogins();

    expect(filesOf(target)).toEqual(files);
    expect(fake.closedOverCdp).toBe(0);
    expect(fake.directories()).toEqual([]);
  });

  test("in place of the directory", async () => {
    mkdirSync(join(target, "profile"));
    const path = join(fake.temp, "note-mcp-bun-login-stale");
    link(path);
    const files = filesOf(target);

    await removeStaleLogins();

    expect(filesOf(target)).toEqual(files);
    expect(fake.closedOverCdp).toBe(0);
    expect(fake.directories()).toEqual([path]);
  });
});

/** On Windows, Chrome replaces its process to apply an update or to drop administrator rights. */
describe("Chrome that starts itself again", () => {
  function expectClosed(times = 1): void {
    expect(fake.closedOverCdp).toBe(times);
    expect(fake.answers).toBe(false);
    expect(fake.directories()).toEqual([]);
  }

  /** Starts Chrome again when Playwright connects to the first one, which cuts the connection. */
  function startAgainOnConnect(): void {
    fake.onConnect = () => {
      if (!fake.isFirst) return;
      fake.startAgainSoon();
      throw new Error("socket hang up");
    };
  }

  test("is not taken for closed and is closed at the end", async () => {
    fake.exitCode = 0;
    await withChrome(async (chrome) => expect(await chrome.pageUrls()).toEqual([LOGIN_URL]));

    expectClosed();
  });

  test("is followed to its new port", async () => {
    await withChrome(async (chrome) => {
      fake.startAgain(50999);
      expect(await chrome.pageUrls()).toEqual([LOGIN_URL]);
      await chrome.readCookies();
    });

    expect(new Set(fake.connectedTo)).toEqual(new Set([fake.browserUrl]));
    expectClosed();
  });

  test("is waited for when its pages are looked at", async () => {
    await withChrome(async (chrome) => {
      fake.startAgainSoon();
      expect(await chrome.pageUrls()).toEqual([LOGIN_URL]);
    });

    expectClosed();
  });

  test("is waited for until it has a page", async () => {
    await withChrome(async (chrome) => {
      fake.pages = [];
      setTimeout(() => fake.pages.push(LOGIN_URL), 30);
      expect(await chrome.pageUrls()).toEqual([LOGIN_URL]);
    });
  });

  test("is waited for when its cookies are read", async () => {
    const cookies = [{ name: "a", value: "b", domain: ".note.com" }];
    fake.readCookies = async () => cookies;
    startAgainOnConnect();

    await withChrome(async (chrome) => expect(await chrome.readCookies()).toEqual(cookies));

    expectClosed();
  });

  test.each([
    ["ended", 0],
    ["ending", null],
  ])("is waited for at the end: %s", async (_, exitCode) => {
    await withChrome(() => {
      fake.startAgainSoon();
      fake.exitCode = exitCode;
    });

    expectClosed();
  });

  test("is closed when it has started before the old process ends", async () => {
    await withChrome(async () => {
      fake.startAgain(50999);
      fake.exitCode = null;
      fake.onKill = () => {
        fake.signalCode = "SIGTERM";
      };
      await closeLoginChrome();

      expectClosed();
    });
  });

  test("is closed although closing lets it start once more", async () => {
    // Chrome 159 did so on Windows 11 (2027-01-01) when it was about to, and had closed its pages
    fake.exitCode = 0;
    fake.onClose = () => {
      fake.onClose = null;
      fake.startAgainSoon(51000);
    };
    await withChrome(() => {
      fake.pages = [];
    });

    expectClosed(2);
  });

  test("is waited for when it starts again just before it is closed", async () => {
    fake.exitCode = 0;
    startAgainOnConnect();

    await withChrome();

    expectClosed();
  });

  test.each([
    ["restarted", 0],
    ["not restarted", null],
  ])("is not waited for when a page was open until it was closed: %s", async (_, exitCode) => {
    fake.exitCode = exitCode;
    await withChrome(async () => {
      setChromeLimits({ exitMs: 3000, closeMs: 5000 });
      expect(await elapsedMs(closeLoginChrome)).toBeLessThan(1000);
    });

    expect(fake.answers).toBe(false);
    expect(fake.directories()).toEqual([]);
  });

  test("again and again is reported in time and left to the next login", async () => {
    // Its profile holds the only way to find it, so it is kept as long as Chrome runs
    fake.exitCode = 0;
    fake.onClose = () => fake.startAgainSoon(fake.port + 1);
    await withChrome(async () => {
      fake.pages = [];
      const closing = elapsedMs(async () => {
        expect((await errorOf(TimeoutError, closeLoginChrome)).message).toContain("Chrome did not end");
      });
      expect(await closing).toBeLessThan((300 * closeLimits.stepTimeoutMs) / limitsInUse.closeMs + 100);
      expect(fake.directories()).toHaveLength(1);

      fake.onClose = null;
      await removeStaleLogins();
      expect(fake.answers).toBe(false);
      expect(fake.directories()).toEqual([]);
    });
  });

  test("is killed in time when its process hangs", async () => {
    // Looking at it, ending it and waiting for another one share the limit of one close step
    await withChrome(async () => {
      setChromeLimits({ probeMs: 60 });
      fake.hangs = true;
      fake.onKill = (signal) => {
        if (signal !== "SIGKILL") return;
        fake.signalCode = signal;
        fake.hangs = false;
        fake.answers = false;
      };
      expect(await elapsedMs(closeLoginChrome)).toBeLessThan(300 + 100);
    });

    expect(fake.kills).toEqual([undefined, "SIGKILL"]);
    expect(fake.directories()).toEqual([]);
  });

  test("is waited for within a close step", () => {
    expect(limitsInUse.exitMs).toBeLessThan(limitsInUse.closeMs);
    expect(limitsInUse.closeMs).toBeLessThan(closeLimits.stepTimeoutMs);
  });

  test("keeps the login when the user closes it at the last moment", async () => {
    fake.exitCode = 0;
    fake.onConnect = () => {
      fake.answers = false;
      throw new Error("connect ECONNREFUSED");
    };

    await withChrome();

    expect(fake.directories()).toEqual([]);
  });

  test("is closed although the first connection fails", async () => {
    let failures = 1;
    fake.exitCode = 0;
    fake.onConnect = () => {
      if (failures-- > 0) throw new Error("socket hang up");
    };

    await withChrome();

    expectClosed();
  });

  test("is reported when it cannot be connected to", async () => {
    fake.exitCode = 0;
    fake.onConnect = () => {
      throw new Error("socket hang up");
    };

    expect((await errorOf(TimeoutError, withChrome)).message).toContain("Chrome did not end");
  });

  test("is closed although it answers late", async () => {
    fake.exitCode = 0;
    await withChrome(() => {
      fake.timeouts = 2;
    });

    expectClosed();
  });

  test("is reported when it hangs while closing", async () => {
    fake.exitCode = 0;
    fake.onClose = () => {
      fake.answers = false;
      fake.failure = "TimeoutError";
    };

    expect((await errorOf(TimeoutError, withChrome)).message).toContain("Chrome did not end");
  });
});

test("closing twice does not take the killed process for a Chrome that has ended", async () => {
  fake.onClose = () => {};
  await withChrome(async () => {
    fake.startAgain(50999);
    fake.exitCode = null;
    fake.onKill = () => {
      fake.signalCode = "SIGTERM";
    };
    await errorOf(TimeoutError, closeLoginChrome);
    fake.onClose = null;
  });

  expect(fake.answers).toBe(false);
  expect(fake.directories()).toEqual([]);
});

describe("failures are explained", () => {
  test("Chrome that cannot start", async () => {
    fake.exitCode = 21;
    fake.answers = false;

    const error = await errorOf(LoginError, withChrome);

    expect(error.code).toBe("BROWSER_START_FAILED");
    expect(error.message).toContain("21");
    expect(fake.directories()).toEqual([]);
  });

  test("Chrome that opens no page in time", async () => {
    fake.answers = false;

    expect((await errorOf(TimeoutError, withChrome)).message).toContain("Chrome");

    expect(fake.kills).toHaveLength(1);
    expect(fake.directories()).toEqual([]);
  });

  test("Chrome that has not written its address yet", async () => {
    let opened = false;
    spyOn(fake, "addressText").mockReturnValueOnce(`${fake.port}\n`);
    const login = withChrome(async (chrome) => {
      opened = true;
      expect(await chrome.pageUrls()).toEqual([LOGIN_URL]);
    });
    await Bun.sleep(20);
    expect(opened).toBe(false);

    fake.writeAddress();

    await login;
    expect(opened).toBe(true);
  });

  test("Chrome that stops answering", async () => {
    await withChrome(async (chrome) => {
      fake.answers = false;
      fake.failure = "TimeoutError";

      expect((await errorOf(TimeoutError, () => chrome.pageUrls())).message).toContain("Chrome");
    });
  });

  test("the window closed while the cookies are read", async () => {
    fake.readCookies = async () => {
      fake.answers = false;
      throw new Error("Target closed");
    };
    await withChrome(async (chrome) => {
      expect((await errorOf(LoginError, () => chrome.readCookies())).code).toBe("BROWSER_CLOSED");
    });
  });
});

test("Chrome is asked without the proxy of the environment", async () => {
  const fetched = spyOn(globalThis, "fetch");

  await withChrome((chrome) => chrome.readCookies());

  expect(fetched).toHaveBeenCalled();
  for (const [, init] of fetched.mock.calls) expect(init).toMatchObject({ proxy: false });

  // Given an http URL, Playwright asks for this one through HTTP_PROXY, which cannot reach Chrome
  expect(fake.connectedTo).toEqual([fake.browserUrl]);
});
