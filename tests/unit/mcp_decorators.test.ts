import "../isolation.ts";
import { describe, expect, mock, test } from "bun:test";
import { handleApiError, requireSession } from "../../src/decorators.ts";
import { ErrorCode, type ErrorDetails, NoteAPIError, ToolError } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import { captureLogs } from "../helpers/logs.ts";
import { errorOf, toolError } from "../helpers/rejection.ts";
import { createSession } from "../helpers/session.ts";

const NO_SESSION = "セッションが無効です。note_loginでログインしてください。";

const failing = (code: ErrorCode, message: string, details?: ErrorDetails) => async (): Promise<string> => {
  throw new NoteAPIError({ code, message, details });
};

describe("requireSession", () => {
  test("gives the session to the tool before its arguments", async () => {
    const session = createSession();
    const extra = { signal: new AbortController().signal };
    const tool = mock(async (_session: Session, args: { key: string }, _extra: typeof extra) => `success: ${args.key}`);

    const result = await requireSession(() => session, tool)({ key: "test_value" }, extra);

    expect(result).toBe("success: test_value");
    expect(tool.mock.calls).toEqual([[session, { key: "test_value" }, extra]]);
    expect(tool.mock.calls[0]?.[0]).toBe(session);
    expect(tool.mock.calls[0]?.[2]).toBe(extra);
  });

  test.each([
    ["no session", null],
    ["an expired session", createSession({ expiresAt: 1 })],
  ])("with %s the tool does not run", async (_id, session) => {
    const tool = mock(async () => "success");

    expect(await toolError(requireSession(async () => session, tool))).toBe(NO_SESSION);
    expect(tool).not.toHaveBeenCalled();
  });

  test("the session is read at every call", async () => {
    const load = mock((): Session | null => null).mockReturnValueOnce(createSession());
    const wrapped = requireSession(load, async () => "success");

    expect(await wrapped()).toBe("success");
    expect(await toolError(wrapped)).toBe(NO_SESSION);
  });
});

describe("handleApiError", () => {
  test("returns the result of the tool", async () => {
    expect(await handleApiError("tool", async (value: string) => `success: ${value}`)("a")).toBe("success: a");
  });

  test("a NoteAPIError becomes a ToolError with its cause", async () => {
    captureLogs();

    const error = await errorOf(ToolError, handleApiError("tool", failing(ErrorCode.API_ERROR, "API failed")));

    expect(error.message).toBe("エラー [api_error]: API failed");
    expect(error.cause).toBeInstanceOf(NoteAPIError);
  });

  test.each<[ErrorDetails | undefined, string]>([
    [{ status_code: 503, response: "SECRETBODY" }, '{"status_code":503}'],
    [
      {
        article_key: "n1234567890ab",
        cause_type: "ReadTimeout",
        fields: ["data.key"],
        operation: "SECRETOPERATION",
        file_path: "SECRETPATH",
      },
      '{"fields":["data.key"],"cause_type":"ReadTimeout","article_key":"n1234567890ab"}',
    ],
    [undefined, "{}"],
  ])("only the details listed by name are logged: %j", async (details, logged) => {
    const logs = captureLogs();
    const tool = handleApiError("mock_handler", failing(ErrorCode.API_ERROR, "API failed", details));

    expect(await toolError(tool)).toBe("エラー [api_error]: API failed");

    expect(logs.records.map(({ message }) => message)).toEqual([
      `NoteAPIError in mock_handler: code=api_error, message=API failed, details=${logged}`,
    ]);
    expect(logs.text).not.toContain("SECRET");
  });

  test("another error is passed on", async () => {
    const error = new RangeError("unexpected error");
    const tool = handleApiError("tool", async () => {
      throw error;
    });

    expect(await errorOf(RangeError, tool)).toBe(error);
  });
});

describe("both, in either order", () => {
  type Tool = (session: Session, value: string) => Promise<string>;
  type Load = () => Session | null;
  const orders: readonly [string, (load: Load, tool: Tool) => (value: string) => Promise<string>][] = [
    ["session outside", (load, tool) => requireSession(load, handleApiError("tool", tool))],
    ["errors outside", (load, tool) => handleApiError("tool", requireSession(load, tool))],
  ];

  test.each(orders)("return the result of the tool: %s", async (_id, wrap) => {
    const tool: Tool = async (session, value) => `success: ${session.username}, ${value}`;

    expect(await wrap(createSession, tool)("test_value")).toBe("success: testuser, test_value");
  });

  test.each(orders)("report a NoteAPIError: %s", async (_id, wrap) => {
    captureLogs();
    const tool = wrap(createSession, failing(ErrorCode.UPLOAD_FAILED, "Upload failed"));

    expect(await toolError(() => tool("test_value"))).toBe("エラー [upload_failed]: Upload failed");
  });

  test.each(orders)("report a missing session: %s", async (_id, wrap) => {
    const tool = wrap(
      () => null,
      async () => "success",
    );

    expect(await toolError(() => tool("test_value"))).toBe(NO_SESSION);
  });
});
