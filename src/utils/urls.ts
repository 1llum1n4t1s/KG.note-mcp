const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const QUERY_PATTERN = /[?#].*/s;
const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s"'<>]+/gi;

/** Drops the query and fragment of a URL, which may carry a secret (an OAuth code, a preview token). */
export function urlWithoutQuery(url: string): string {
  return url.replace(QUERY_PATTERN, "").replace(SCHEME_PATTERN, (scheme) => scheme.toLowerCase());
}

/** Drops the query and fragment of every http(s) URL in a message, such as a Playwright error. */
export function withoutUrlQueries(text: string): string {
  return text.replace(URL_IN_TEXT_PATTERN, urlWithoutQuery);
}
