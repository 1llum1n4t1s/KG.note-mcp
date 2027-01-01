import type { BrowserContext } from "playwright-core";

const NOTE_COOKIE_DOMAIN = ".note.com";

export type BrowserCookies = Parameters<BrowserContext["addCookies"]>[0];

/** Returns the cookies of a session as `BrowserContext.addCookies` takes them, each sent to every page of note.com. */
export function sessionBrowserCookies(cookies: Readonly<Record<string, string>>): BrowserCookies {
  return Object.entries(cookies).map(([name, value]) => ({ name, value, domain: NOTE_COOKIE_DOMAIN, path: "/" }));
}
