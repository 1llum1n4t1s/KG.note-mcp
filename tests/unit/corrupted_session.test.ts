import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { FileBasedSessionManager } from "../../src/auth/file_session.ts";
import { SessionManager } from "../../src/auth/session.ts";
import { handleApiError } from "../../src/decorators.ts";
import { ErrorCode, ToolError } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import { fakeKeyring } from "../helpers/fake_keyring.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const SECRET = "SECRETCOOKIE476";
const VALID = { cookies: { _note_session_v5: SECRET }, user_id: "1", username: "u", created_at: 1 };
const VALID_JSON = JSON.stringify(VALID);

/** Stored content and what the message must say about it. */
const CORRUPTED = [
  ["cookies as text", JSON.stringify({ ...VALID, cookies: `_note_session_v5=${SECRET}` }), "cookies"],
  ["a list as a cookie", JSON.stringify({ ...VALID, cookies: { _note_session_v5: [SECRET] } }), "cookies"],
  ["a cookie as the key", JSON.stringify({ ...VALID, cookies: { [`_note_session_v5=${SECRET}`]: 1 } }), "cookies"],
  ["text as a number", JSON.stringify({ ...VALID, created_at: SECRET }), "created_at"],
  ["missing fields", JSON.stringify({ cookies: { _note_session_v5: SECRET } }), "user_id"],
  ["a list", JSON.stringify([SECRET]), ""],
  ["text", JSON.stringify(SECRET), ""],
  ["cut JSON", VALID_JSON.slice(0, -1), "JSON"],
  ["JSON that is not quoted", SECRET, "JSON"],
  ["a number that is too large", `${VALID_JSON.slice(0, -2)}${"1".repeat(5000)}}`, "created_at"],
] as const;

type Load = () => Promise<Session | null>;

/** Stores raw content in a backend and returns its load. */
const BACKENDS: Readonly<Record<string, (content: string) => Load>> = {
  file: (content) => {
    const directory = makeTempDir();
    writeFileSync(join(directory, "session.json"), content);
    return () => new FileBasedSessionManager(directory).load();
  },
  keyring: (content) => {
    fakeKeyring().entries.set("note-mcp-bun/session", content);
    return () => new SessionManager().load();
  },
};

/** Everything an error shows, with its causes. */
function shown(error: Error): string {
  return inspect(error, { depth: 10, showHidden: true });
}

/** Issue #476: the stored content may hold login cookies. */
describe.each(Object.entries(BACKENDS))("a corrupted session in the %s", (_, store) => {
  test.each(CORRUPTED)("is reported without its content: %s", async (_case, content, named) => {
    const error = await noteApiError(store(content));

    expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
    expect(error.message).toContain(named);
    expect(error.message).toContain("note_logout");
    expect(shown(error)).not.toContain(SECRET);
  });

  test.each(CORRUPTED)("does not show in the result of a tool and the log: %s", async (_case, content) => {
    const logs = captureLogs();
    const load = store(content);
    const tool = handleApiError("tool", async () => {
      await load();
      return "loaded";
    });

    const error = await errorOf(ToolError, tool);

    expect(error.message).toStartWith("エラー [session_corrupted]: ");
    expect(logs.text).toContain("    at ");
    expect(shown(error)).not.toContain(SECRET);
    expect(logs.text).not.toContain(SECRET);
  });
});

test("a file that is not UTF-8 is reported without its content", async () => {
  const directory = makeTempDir();
  writeFileSync(join(directory, "session.json"), Buffer.concat([Buffer.from(VALID_JSON), Buffer.from([0xff])]));

  const error = await noteApiError(() => new FileBasedSessionManager(directory).load());

  expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
  expect(error.message).toContain("UTF-8");
  expect(shown(error)).not.toContain(SECRET);
});
