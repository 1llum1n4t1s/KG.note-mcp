import "../isolation.ts";
import { expect, spyOn, test } from "bun:test";
import * as auth from "../../src/auth/browser.ts";
import { FakeLogin, HOME_URL, LoginPage, SESSION_COOKIE } from "../helpers/fake_login.ts";
import { errorOf } from "../helpers/rejection.ts";

const REASON = new Error("cancelled");

test("a waiting login that is cancelled closes the browser", async () => {
  const page = new LoginPage();
  const fake = new FakeLogin(page, null);
  const cancel = new AbortController();
  page.onWaitForUrl = async () => {
    cancel.abort(REASON);
    await new Promise(() => {});
  };

  expect(await errorOf(Error, () => fake.login({ signal: cancel.signal }))).toBe(REASON);

  expect(fake.events).toEqual(["launch", "close"]);
});

test("a login that is cancelled while the browser starts closes it", async () => {
  const fake = new FakeLogin(new LoginPage(), null);
  const cancel = new AbortController();
  fake.onLaunch = async () => {
    cancel.abort(REASON);
    await Bun.sleep(10);
  };

  expect(await errorOf(Error, () => fake.login({ signal: cancel.signal }))).toBe(REASON);

  expect(fake.events).toEqual(["launch", "close"]);
  expect(() => fake.manager.requireNoLogin()).not.toThrow();
});

test("a login that is cancelled while the browser closes returns no session", async () => {
  // Returned although cancelled, the session would be saved by note_login
  const page = new LoginPage([{ url: HOME_URL, sessionCookie: "s" }]);
  const fake = new FakeLogin(page, null);
  spyOn(auth, "getCurrentUser").mockResolvedValue({ id: 1, urlname: "u" });
  const cancel = new AbortController();
  fake.closeBrowser = () => cancel.abort(REASON);

  expect(await errorOf(Error, () => fake.login({ signal: cancel.signal }))).toBe(REASON);

  expect(page.cookies.map(({ name }) => name)).toEqual([SESSION_COOKIE]);
  expect(fake.events).toEqual(["launch", "cookies", "cookies", "close"]);
});
