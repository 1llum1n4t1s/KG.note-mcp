import "../isolation.ts";
import { expect, test } from "bun:test";
import type { Session } from "../../src/models.ts";
import { CURRENT_USER, FakeLogin, HOME_URL, LoginPage, SESSION_COOKIE } from "../helpers/fake_login.ts";

/** Logs in with the cookies in the browser, and returns the session and the Cookie headers note.com got. */
async function login(cookies: LoginPage["cookies"]): Promise<{ session: Session; sent: (string | null)[] }> {
  const page = new LoginPage([{ url: HOME_URL }]);
  page.cookies = cookies;
  const fake = new FakeLogin(page, null).accept("note");
  const session = await fake.login();
  return { session, sent: fake.noteCom.requestsOf(CURRENT_USER).map(({ headers }) => headers.get("cookie")) };
}

/** Issue #476 */
test.each(["note.com", ".note.com"])("the cookies of %s are read", async (domain) => {
  const { session } = await login([{ name: SESSION_COOKIE, value: "note", domain }]);

  expect(session.cookies).toEqual({ [SESSION_COOKIE]: "note" });
});

test.each(["accounts.example.com", ".example.com", "evilnote.com", ".note.com.example.com", "x.note.com"])(
  "the cookies of %s with the same names are neither sent nor kept",
  async (domain) => {
    const { session, sent } = await login([
      { name: SESSION_COOKIE, value: "note", domain: ".note.com" },
      { name: SESSION_COOKIE, value: "other", domain },
      { name: "XSRF-TOKEN", value: "other", domain },
    ]);

    expect(session.cookies).toEqual({ [SESSION_COOKIE]: "note" });
    expect(new Set(sent)).toEqual(new Set([`${SESSION_COOKIE}=note`]));
  },
);
