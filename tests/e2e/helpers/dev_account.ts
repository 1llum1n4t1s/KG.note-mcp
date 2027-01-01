import { type Credentials, loginWithBrowser } from "../../../src/auth/browser.ts";
import type { SessionManager } from "../../../src/auth/session.ts";
import { LoginError } from "../../../src/errors.ts";
import type { Session } from "../../../src/models.ts";
import { isPlaywrightError } from "./playwright_error.ts";

/** The exit code when e2e refuses to run, as the one of scripts/run_e2e_dev.sh. */
export const E2E_REFUSED_EXIT_CODE = 2;

/** The value of `USE_FILE_SESSION` that selects the file session. */
export const FILE_SESSION_ENABLED = "1";

/** The variable that names the development account. */
export const DEV_USER_ENV = "NOTE_MCP_E2E_DEV_USER";

const LOGIN_TIMEOUT_SECONDS = 300;

/** e2e is about to run outside the file session of the development account (Issue #304). */
export class DevAccountError extends Error {
  override readonly name = "DevAccountError";
}

/** The session of the development account could not be obtained, so e2e cannot run. */
export class DevSessionError extends Error {
  override readonly name = "DevSessionError";
}

/** Where the session is loaded from and saved to. */
export type SessionStore = Pick<SessionManager, "load" | "save">;

/**
 * Returns the user name of the development account after checking that the file session is used.
 *
 * @throws {DevAccountError} If it is not, or the account is not named
 */
export function requireDevEnvironment(environment: Readonly<Record<string, string | undefined>>): string {
  if (environment.USE_FILE_SESSION !== FILE_SESSION_ENABLED) {
    throw new DevAccountError(
      "開発用アカウントのファイルのセッションでだけ走らせます。" +
        `USE_FILE_SESSION=${FILE_SESSION_ENABLED} がありません。e2e は scripts/run_e2e_dev.sh から走らせてください`,
    );
  }
  const devUser = environment[DEV_USER_ENV];
  if (!devUser) {
    throw new DevAccountError(
      `開発用アカウントのユーザー名を ${DEV_USER_ENV} で指定してください。` +
        "e2e は scripts/run_e2e_dev.sh から走らせてください",
    );
  }
  return devUser;
}

/** Throws a `DevAccountError` if the session belongs to another account. */
export function requireDevSession(session: Session, devUser: string): void {
  if (session.username === devUser) return;
  throw new DevAccountError(
    `セッションのユーザー（${session.username}）が ${DEV_USER_ENV}（${devUser}）と違うため、走らせません`,
  );
}

/**
 * Logs in with the browser, and saves the session only if it is the one of the development account (Issue #311).
 *
 * @param credentials Logs in with them instead of waiting for the user
 * @throws {DevAccountError} If it belongs to another account
 */
export async function loginDevSession(
  devUser: string,
  credentials: Credentials | undefined,
  store: SessionStore,
): Promise<Session> {
  const session = await loginWithBrowser({ timeout: LOGIN_TIMEOUT_SECONDS, ...(credentials && { credentials }) });
  requireDevSession(session, devUser);
  await store.save(session);
  return session;
}

/**
 * Returns the saved session of the development account, or logs in if there is none or it has expired.
 *
 * @throws {DevAccountError} If the new session belongs to another account
 * @throws {DevSessionError} If the login fails, so that the run does not end with exit code 0 (Issue #306)
 */
export async function acquireDevSession(
  devUser: string,
  credentials: Credentials | undefined,
  store: SessionStore,
): Promise<Session> {
  const saved = await store.load();
  if (saved !== null && !saved.isExpired()) return saved;

  try {
    return await loginDevSession(devUser, credentials, store);
  } catch (error) {
    const isLoginError = error instanceof LoginError;
    if (!isLoginError && !isPlaywrightError(error)) throw error;
    throw new DevSessionError(
      `開発用アカウント（${devUser}）のセッションを取れませんでした: ` +
        `${isLoginError ? error.code : error.name}: ${error.message}。` +
        "docs/development/testing.md の「開発用アカウントのセッションの作成」の手順で、" +
        `開発用の MCP サーバーの note_login から ${devUser} にログインし、セッションを作り直してください` +
        "（保存済みのセッションがあれば、先に note_logout で削除します）",
      { cause: error },
    );
  }
}
