import { Session, type SessionFields } from "../../src/models.ts";

/** Returns the current time as a Unix timestamp in seconds. */
export function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Creates a session that is valid for an hour. */
export function createSession(fields: Partial<SessionFields> = {}): Session {
  return new Session({
    cookies: { note_gql_auth_token: "token123", _note_session_v5: "session456" },
    userId: "user123",
    username: "testuser",
    expiresAt: nowInSeconds() + 3600,
    createdAt: nowInSeconds(),
    ...fields,
  });
}
