import { NoteAPIError, ToolError } from "./errors.ts";
import { getLogger } from "./logger.ts";
import type { Session } from "./models.ts";

const logger = getLogger("decorators");

const LOGGED_DETAILS = ["status_code", "fields", "cause_type", "article_key"] as const;

/**
 * Returns the saved session if it can be used.
 *
 * @throws {ToolError} If there is none or it has expired
 */
export function requireUsable(session: Session | null): Session {
  if (session === null || session.isExpired()) {
    throw new ToolError("セッションが無効です。note_loginでログインしてください。");
  }
  return session;
}

/**
 * Wraps a tool that needs a login so that it gets the saved session as its first argument.
 *
 * Put it inside `handleApiError`, which then also reports a session that cannot be read.
 *
 * @param loadSession Reads the saved session, or null if there is none
 * @param tool The tool; the arguments after the session, such as the MCP arguments and `extra`, are passed on
 * @returns The tool without the session, which throws `ToolError` if there is none or it has expired
 */
export function requireSession<Args extends readonly unknown[]>(
  loadSession: () => Session | null | Promise<Session | null>,
  tool: (session: Session, ...args: Args) => Promise<string>,
): (...args: Args) => Promise<string> {
  return async (...args) => await tool(requireUsable(await loadSession()), ...args);
}

/**
 * Wraps a tool so that a `NoteAPIError` is logged and thrown as `ToolError`. Other errors are passed on.
 *
 * The user gets the error's `userMessage`; the log gets its `message`, which quotes no body of a response, and of its
 * details only those listed here: `details.response` may hold an article.
 *
 * @param name The tool's name, shown in the log
 */
export function handleApiError<Args extends readonly unknown[]>(
  name: string,
  tool: (...args: Args) => Promise<string>,
): (...args: Args) => Promise<string> {
  return async (...args) => {
    try {
      return await tool(...args);
    } catch (error) {
      if (!(error instanceof NoteAPIError)) throw error;
      const logged = LOGGED_DETAILS.filter((key) => key in error.details).map((key) => [key, error.details[key]]);
      const details = JSON.stringify(Object.fromEntries(logged));
      logger.error(`NoteAPIError in ${name}: code=${error.code}, message=${error.message}, details=${details}`, error);
      throw new ToolError(`エラー [${error.code}]: ${error.userMessage}`, { cause: error });
    }
  };
}
