import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type } from "node:os";
import { join } from "node:path";
import { secretLimits, secretLock } from "../../src/auth/secret_store.ts";
import { KeyringError, keyringInfo, SessionManager } from "../../src/auth/session.ts";
import { ErrorCode, ToolError } from "../../src/errors.ts";
import type { Session } from "../../src/models.ts";
import { ProcessLock } from "../../src/utils/process_lock.ts";
import { afterTest } from "../helpers/after_test.ts";
import { useFileSession } from "../helpers/capture.ts";
import { type FakeKeyring, fakeKeyring, type KeyringCall } from "../helpers/fake_keyring.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession, nowInSeconds } from "../helpers/session.ts";

const ENTRY = "note-mcp-bun/session";

let keyring: FakeKeyring;
let manager: SessionManager;

beforeEach(() => {
  keyring = fakeKeyring();
  manager = new SessionManager();
});

function failOn(operation: KeyringCall["operation"], message: string): void {
  keyring.before = (call) => {
    if (call.operation === operation) throw new Error(message);
  };
}

describe("the service in the keyring", () => {
  test("is not the one of the Python version", () => {
    expect(manager.serviceName).toBe("note-mcp-bun");
  });

  test("can be chosen", async () => {
    const custom = new SessionManager("custom-service");

    await custom.save(createSession());

    expect(custom.serviceName).toBe("custom-service");
    expect([...keyring.entries.keys()]).toEqual(["custom-service/session"]);
  });
});

describe("the session in the keyring", () => {
  test("is saved as JSON", async () => {
    await manager.save(createSession());

    expect([...keyring.entries.keys()]).toEqual([ENTRY]);
    const saved: unknown = JSON.parse(keyring.entries.get(ENTRY) ?? "");
    expect(saved).toMatchObject({
      user_id: "user123",
      username: "testuser",
      cookies: { note_gql_auth_token: "token123" },
    });
  });

  test("is loaded", async () => {
    const session = createSession();
    await manager.save(session);

    expect(await manager.load()).toEqual(session);
  });

  test("is loaded with characters that are not ASCII", async () => {
    const session = createSession({ username: "テスト😀" });
    await manager.save(session);

    expect(keyring.entries.get(ENTRY)).toMatch(/^[\x20-\x7e]+$/);
    expect(await manager.load()).toEqual(session);
  });

  test("is null if there is none", async () => {
    expect(await manager.load()).toBeNull();
    expect(keyring.calls).toEqual([{ operation: "get", service: "note-mcp-bun", name: "session" }]);
  });

  test("is loaded although it has expired", async () => {
    await manager.save(createSession({ expiresAt: nowInSeconds() - 3600, createdAt: nowInSeconds() - 7200 }));

    expect((await manager.load())?.isExpired()).toBe(true);
  });

  /** Issue #282: it is not called "not logged in", and the message tells where it is and what to do. */
  test.each([
    ["is no JSON", "not valid json"],
    ["has a wrong field", '{"cookies": "not a dict"}'],
    ["is no object", '["a"]'],
  ])("is reported as corrupted if it %s", async (_, stored) => {
    keyring.entries.set(ENTRY, stored);

    const error = await noteApiError(() => manager.load());

    expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
    expect(error.message).toContain("note-mcp-bun");
    expect(error.message).toContain("note_logout");
  });

  test("is there or not", async () => {
    expect(await manager.hasSession()).toBe(false);

    await manager.save(createSession());

    expect(await manager.hasSession()).toBe(true);
  });
});

describe("clearing", () => {
  test("deletes the session", async () => {
    await manager.save(createSession());

    await manager.clear();

    expect(keyring.entries.size).toBe(0);
  });

  test("does nothing if there is none", async () => {
    await manager.clear();
  });

  test("deletes a corrupted session", async () => {
    keyring.entries.set(ENTRY, "not valid json");

    await manager.clear();

    expect(keyring.entries.size).toBe(0);
  });

  test("fails if the session is still stored", async () => {
    // Issue #476: the keyring reports for a refused deletion only that it deleted nothing
    keyring.entries.set(ENTRY, "SECRETCOOKIE476");
    spyOn(Bun.secrets, "delete").mockResolvedValue(false);

    const error = await errorOf(KeyringError, () => manager.clear());

    expect(error.message).toContain("still stored");
    expect(error.message).not.toContain("SECRETCOOKIE476");
  });

  test("fails if it cannot be confirmed", async () => {
    failOn("get", "backend locked");

    expect((await errorOf(KeyringError, () => manager.clear())).message).toContain("backend locked");
  });

  test("fails if the keyring does", async () => {
    // Issue #282
    failOn("delete", "backend locked");

    expect((await errorOf(KeyringError, () => manager.clear())).message).toContain("backend locked");
  });
});

test("whether there is a session is an error if the keyring cannot be read", async () => {
  // Issue #282
  failOn("get", "backend locked");

  await errorOf(KeyringError, () => manager.hasSession());
});

test("a session loaded during a logout is the one after it", async () => {
  await manager.save(createSession());
  keyring.before = () => Bun.sleep(1);

  const clearing = manager.clear();
  const loading = new SessionManager().load();

  expect(await loading).toBeNull();
  await clearing;
});

describe.each(["keyring", "file"])("an update in the %s", (place) => {
  const rename = (session: Session | null): Session => createSession({ username: `${session?.username} renamed` });

  beforeEach(async () => {
    if (place === "file") await useFileSession({ saved: false });
    manager = new SessionManager();
    await manager.save(createSession({ username: "before" }));
  });

  test("saves what it makes of the saved session", async () => {
    await manager.update(rename);

    expect((await manager.load())?.username).toBe("before renamed");
  });

  test("does not bring back a session that is deleted at the same time", async () => {
    keyring.before = () => Bun.sleep(1);

    await Promise.all([manager.update(rename), new SessionManager().clear()]);

    expect(await manager.load()).toBeNull();
  });

  test("does not replace a session that is saved at the same time", async () => {
    keyring.before = () => Bun.sleep(1);
    const login = createSession({ username: "login" });

    await Promise.all([manager.update(rename), new SessionManager().save(login)]);

    expect(await manager.load()).toEqual(login);
  });

  test("gets null if there is none", async () => {
    await manager.clear();

    await manager.update(rename);

    expect((await manager.load())?.username).toBe("undefined renamed");
  });

  test("that is refused saves nothing, and passes the refusal on", async () => {
    const refusal = new ToolError("not this one");

    const error = await errorOf(ToolError, () =>
      manager.update(() => {
        throw refusal;
      }),
    );

    expect(error).toBe(refusal);
    expect((await manager.load())?.username).toBe("before");
  });
});

describe("an update in a keyring whose values are split", () => {
  beforeEach(async () => {
    const previous = secretLimits.maxBytes;
    afterTest(() => void Object.assign(secretLimits, { maxBytes: previous }));
    secretLimits.maxBytes = 100;
    await manager.save(createSession());
  });

  test("keeps the other servers from writing between its reading and its writing", async () => {
    let lock: ProcessLock | null | undefined;

    await manager.update((session) => {
      lock = ProcessLock.take(join(secretLock.directory, "keyring.lock"));
      return session ?? createSession();
    });

    expect(lock).toBeNull();
  });

  test("reports a session with a part missing as corrupted", async () => {
    keyring.entries.delete(`${ENTRY}.a.0`);

    const error = await noteApiError(() => manager.update((session) => session ?? createSession()));

    expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
  });
});

test("an update that the keyring refuses tells about the keyring", async () => {
  await manager.save(createSession());
  failOn("set", "Backend not available");

  const error = await errorOf(KeyringError, () => manager.update(() => createSession({ username: "other" })));

  expect(error.message).toContain("Failed to save session to keyring: Backend not available");
});

test("a session that cannot be saved because of another server is an error, and the one before is kept", async () => {
  const previous = secretLimits.maxBytes;
  afterTest(() => void Object.assign(secretLimits, { maxBytes: previous }));
  secretLimits.maxBytes = 2500;
  const session = createSession();
  await manager.save(session);
  const lock = ProcessLock.take(join(secretLock.directory, "keyring.lock"));
  secretLock.limitMs = 5;

  const error = await errorOf(KeyringError, () => manager.save(createSession({ username: "other" })));

  expect(error.message).toContain("Failed to save session to keyring: Another process");
  expect(await manager.load()).toEqual(session);
  lock?.release();
});

describe("a failure of the keyring", () => {
  test("to save tells about the keyring", async () => {
    failOn("set", "Backend not available");

    const error = await errorOf(KeyringError, () => manager.save(createSession()));

    expect(error.message).toContain("Failed to save session to keyring: Backend not available");
    expect(error.osInfo).not.toBe("");
    expect(error.backendInfo).not.toBe("");
  });

  test("to load tells about the OS and how to set the keyring up", async () => {
    failOn("get", "Backend not available");

    const error = await errorOf(KeyringError, () => manager.load());

    expect(error.message).toContain("Failed to load session from keyring: Backend not available");
    expect(error.osInfo).toContain(type().startsWith("Windows") ? "Windows" : type());
    expect(error.setupInstructions.length).toBeGreaterThan(0);
  });

  test("is written with all that helps", () => {
    const error = new KeyringError({
      message: "Test error",
      osInfo: "Linux",
      backendInfo: "libsecret",
      setupInstructions: ["Step 1", "Step 2"],
    });

    expect(error.message).toBe(
      "Test error\n\nOS: Linux\nBackend: libsecret\n\nSetup instructions:\n  - Step 1\n  - Step 2",
    );
    expect(error.osInfo).toBe("Linux");
    expect(error.backendInfo).toBe("libsecret");
    expect(error.setupInstructions).toEqual(["Step 1", "Step 2"]);
  });
});

describe("the instructions for Linux", () => {
  const instructions = keyringInfo("linux").setupInstructions.join("\n");

  test("do not suggest a plaintext keyring", () => {
    // Issue #476
    expect(instructions).not.toContain("keyrings.alt");
    expect(instructions).toContain("USE_FILE_SESSION=1");
  });

  test("name the library of Bun.secrets and a keyring for it", () => {
    expect(instructions).toContain("sudo apt install libsecret-1-0 gnome-keyring");
  });
});
