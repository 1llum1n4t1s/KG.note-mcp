import "../isolation.ts";
import { describe, expect, spyOn, test } from "bun:test";
import * as auth from "../../src/auth/browser.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { FakeLogin, HOME_URL, LoginPage } from "../helpers/fake_login.ts";

const USER = { id: 123456, urlname: "testuser" };

function fakeLogin(): FakeLogin {
  const page = new LoginPage([{ url: HOME_URL }]);
  page.setCookie("note_gql_auth_token", "token123");
  page.setCookie("_note_session_v5", "session456");
  spyOn(auth, "getCurrentUser").mockResolvedValue(USER);
  return new FakeLogin(page, null);
}

describe("the login", () => {
  test("opens a window", async () => {
    // Without one, it would wait for what the user cannot do
    const fake = fakeLogin();

    await fake.login({ timeout: 60 });

    expect(fake.headless).toEqual([false]);
  });

  test("closes the browser of the previews first, and its own at the end", async () => {
    // A browser that is already open would be used whether it has a window or not
    const fake = fakeLogin();
    await fake.manager.getPage({ headless: true });

    await fake.login({ timeout: 60 });

    expect(fake.events.filter((event) => event !== "cookies")).toEqual(["launch", "close", "launch", "close"]);
    expect(fake.headless).toEqual([true, false]);
  });

  test("returns the cookies of the browser and the user", async () => {
    const session = await fakeLogin().login({ timeout: 60 });

    expect(session.cookies).toEqual({ note_gql_auth_token: "token123", _note_session_v5: "session456" });
    expect(session.userId).toBe(String(USER.id));
    expect(session.username).toBe(USER.urlname);
  });

  test("does not save the session", async () => {
    // The caller saves it after checking it (Issue #311)
    const save = spyOn(SessionManager.prototype, "save").mockResolvedValue();

    await fakeLogin().login({ timeout: 60 });

    expect(save).not.toHaveBeenCalled();
  });
});

describe("the cookies of a session", () => {
  test("are picked from those of the browser", () => {
    const cookies = auth.extractSessionCookies([
      { name: "note_gql_auth_token", value: "token123" },
      { name: "_note_session_v5", value: "session456" },
      { name: "other_cookie", value: "ignored" },
    ]);

    expect(cookies).toEqual({ note_gql_auth_token: "token123", _note_session_v5: "session456" });
  });

  test("may be without the auth token", () => {
    const cookies = auth.extractSessionCookies([{ name: "_note_session_v5", value: "session456" }]);

    expect(cookies).toEqual({ _note_session_v5: "session456" });
  });

  test("are not without the session cookie", () => {
    const cookies = [{ name: "note_gql_auth_token", value: "token123" }];

    expect(() => auth.extractSessionCookies(cookies)).toThrow("session");
  });
});
