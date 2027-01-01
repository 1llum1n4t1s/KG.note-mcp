import "../isolation.ts";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import { defaultDataDir, FileBasedSessionManager } from "../../src/auth/file_session.ts";
import { ErrorCode, notesOf } from "../../src/errors.ts";
import { Session } from "../../src/models.ts";
import { afterTest, setEnv } from "../helpers/after_test.ts";
import { denyFile } from "../helpers/denied_file.ts";
import { errorOf, noteApiError } from "../helpers/rejection.ts";
import { createSession, nowInSeconds } from "../helpers/session.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

let directory: string;
let file: string;
let manager: FileBasedSessionManager;

beforeEach(() => {
  directory = makeTempDir();
  file = join(directory, "session.json");
  manager = new FileBasedSessionManager(directory);
});

function sessionWith(cookie = "new-cookie"): Session {
  const cookies = { _note_session_v5: cookie };
  return new Session({ cookies, userId: "test_user", username: "test_username", createdAt: nowInSeconds() });
}

describe("the session in a file", () => {
  test("is loaded as it was saved", async () => {
    const session = sessionWith();

    await manager.save(session);

    expect(await manager.load()).toEqual(session);
  });

  test("is null if there is no file", async () => {
    expect(await manager.load()).toBeNull();
  });

  test("is there until it is cleared", async () => {
    expect(await manager.hasSession()).toBe(false);

    await manager.save(sessionWith());
    expect(await manager.hasSession()).toBe(true);

    await manager.clear();
    expect(await manager.hasSession()).toBe(false);
  });

  test("may be cleared if there is none", async () => {
    await manager.clear();

    expect(await manager.hasSession()).toBe(false);
  });

  test("creates its directory", async () => {
    const nested = new FileBasedSessionManager(join(directory, "nested", "data", "dir"));

    await nested.save(sessionWith());

    expect(await nested.hasSession()).toBe(true);
  });

  test("keeps when it expires", async () => {
    const session = createSession();

    await manager.save(session);

    const loaded = await manager.load();
    expect(loaded?.expiresAt).toBe(session.expiresAt);
    expect(loaded?.isExpired()).toBe(false);
  });
});

/** Issue #282 */
describe("a file that holds no session", () => {
  test.each([
    ["no JSON", "not valid json"],
    ["a wrong field", '{"cookies": "not a dict"}'],
    ["no object", '["a", "list"]'],
  ])("is reported with its path: %s", async (_, content) => {
    writeFileSync(file, content);

    const error = await noteApiError(() => manager.load());

    expect(error.code).toBe(ErrorCode.SESSION_CORRUPTED);
    expect(error.message).toContain(file);
    expect(error.message).toContain("note_logout");
  });

  test("is reported if it cannot be read", async () => {
    mkdirSync(file);

    expect((await noteApiError(() => manager.load())).code).toBe(ErrorCode.SESSION_CORRUPTED);
  });

  test("can be cleared", async () => {
    writeFileSync(file, "not valid json");

    await manager.clear();

    expect(await manager.hasSession()).toBe(false);
  });
});

describe("a file the OS refuses", () => {
  const denied = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });

  test("to delete is an error", async () => {
    writeFileSync(file, "{}");
    spyOn(fsPromises, "unlink").mockRejectedValue(denied);

    expect(await errorOf(Error, () => manager.clear())).toBe(denied);
  });

  test("to look at is not called absent when it is cleared", async () => {
    spyOn(fsPromises, "unlink").mockRejectedValue(denied);
    denyFile(file);

    expect(await errorOf(Error, () => manager.clear())).toBe(denied);
  });

  test("to look at is not called absent", async () => {
    denyFile(file);

    expect((await errorOf(Error, () => manager.hasSession())).message).toContain("EACCES");
  });

  test("to look at is reported when it is loaded", async () => {
    denyFile(file);

    expect((await noteApiError(() => manager.load())).code).toBe(ErrorCode.SESSION_CORRUPTED);
  });
});

/** Issue #429. Windows has no such permissions: a file there gets those of its directory. */
describe.skipIf(process.platform === "win32")("the permissions", () => {
  const modeOf = (path: string): number => statSync(path).mode & 0o777;

  function setUmask(mask: number): void {
    const previous = process.umask(mask);
    afterTest(() => void process.umask(previous));
  }

  function leaveReadableFile(): void {
    writeFileSync(file, "{}");
    chmodSync(file, 0o644);
  }

  // 0o277 also takes the right to write from the owner: the mode at the creation alone does not give 600
  test.each([0o000, 0o022, 0o277])("of a new file are 600 with the umask %o", async (umask) => {
    setUmask(umask);

    await manager.save(sessionWith());

    expect(modeOf(file)).toBe(0o600);
  });

  test.each([0o000, 0o022])("of a file that was 644 become 600 with the umask %o", async (umask) => {
    setUmask(umask);
    leaveReadableFile();
    const session = sessionWith();

    await manager.save(session);

    expect(modeOf(file)).toBe(0o600);
    expect(await manager.load()).toEqual(session);
  });

  test.each([
    ["new", false],
    ["existing", true],
  ])("of a file are 600 before the content is written: %s", async (_, exists) => {
    // With a chmod afterwards, it could be read while it is written
    setUmask(0o000);
    if (exists) leaveReadableFile();
    const modes: number[] = [];
    onWrite(async (opened) => {
      modes.push((await opened.stat()).mode & 0o777);
    });

    await manager.save(sessionWith());

    expect(modes).toEqual([0o600]);
  });

  test("do not let who has opened the old file see the new cookie", async () => {
    leaveReadableFile();
    const reader = openSync(file, "r");
    afterTest(() => closeSync(reader));

    await manager.save(sessionWith("new-cookie"));

    expect(readFileSync(reader, "utf8")).not.toContain("new-cookie");
  });

  test.each([0o000, 0o022])("of a new directory are 700 with the umask %o", async (umask) => {
    setUmask(umask);
    const path = join(directory, "parent", "data");

    await new FileBasedSessionManager(path).save(sessionWith());

    expect(modeOf(path)).toBe(0o700);
  });

  test("of an existing directory are left alone", async () => {
    const path = join(directory, "data");
    mkdirSync(path);
    chmodSync(path, 0o755);

    await new FileBasedSessionManager(path).save(sessionWith());

    expect(modeOf(path)).toBe(0o755);
  });
});

/** Calls a function with the open file instead of writing to it, before the original is called. */
function onWrite(before: (opened: FileHandle) => Promise<void>): void {
  onOpen((opened) => {
    const write = opened.writeFile.bind(opened);
    spyOn(opened, "writeFile").mockImplementation(async (...args: Parameters<FileHandle["writeFile"]>) => {
      await before(opened);
      await write(...args);
    });
  });
}

function onOpen(change: (opened: FileHandle) => void): void {
  const open = fsPromises.open;
  spyOn(fsPromises, "open").mockImplementation(async (...args: Parameters<typeof open>) => {
    const opened = await open(...args);
    change(opened);
    return opened;
  });
}

/** Issue #429: no temporary file with the cookies is left. */
describe("a save that fails", () => {
  test("to set the permissions keeps the previous file", async () => {
    writeFileSync(file, "old");
    onOpen((opened) => void spyOn(opened, "chmod").mockRejectedValue(new Error("denied")));

    expect((await errorOf(Error, () => manager.save(sessionWith()))).message).toBe("denied");

    expect(readdirSync(directory)).toEqual(["session.json"]);
    expect(readFileSync(file, "utf8")).toBe("old");
  });

  test("in the middle keeps the previous file", async () => {
    writeFileSync(file, "old");
    onWrite(async (opened) => {
      await opened.write("new-cookie");
      throw new Error("disk full");
    });

    expect((await errorOf(Error, () => manager.save(sessionWith()))).message).toBe("disk full");

    expect(readdirSync(directory)).toEqual(["session.json"]);
    expect(readFileSync(file, "utf8")).toBe("old");
  });

  test("to replace the file leaves nothing else", async () => {
    mkdirSync(file);

    await errorOf(Error, () => manager.save(sessionWith()));

    expect(readdirSync(directory)).toEqual(["session.json"]);
  });

  test("and cannot remove the temporary file notes this on its error", async () => {
    mkdirSync(file);
    spyOn(fs, "unlinkSync").mockImplementation(() => {
      throw new Error("cannot remove");
    });

    const notes = notesOf(await errorOf(Error, () => manager.save(sessionWith())));

    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(directory);
    expect(notes[0]).toContain("cannot remove");
  });
});

/** Issue #354 */
describe("the default directory", () => {
  let home: string;

  beforeEach(() => {
    home = join(directory, "home");
    spyOn(os, "homedir").mockReturnValue(home);
  });

  /** Makes /app/data look like an existing directory without touching it. */
  function addDockerDataDir(): void {
    const exists = existsSync;
    spyOn(fs, "existsSync").mockImplementation((path) => path === "/app/data" || exists(path));
  }

  test.each([
    ["without", false],
    ["with", true],
  ])("is NOTE_MCP_DATA_DIR %s /app/data", (_, hasDockerDataDir) => {
    if (hasDockerDataDir) addDockerDataDir();
    setEnv("NOTE_MCP_DATA_DIR", join(directory, "data"));

    expect(defaultDataDir()).toBe(join(directory, "data"));
  });

  test.each([
    ["without", false, undefined],
    ["with", true, undefined],
    ["and the variable is empty without", false, ""],
  ])("is in the home directory %s /app/data", (_, hasDockerDataDir, value) => {
    if (hasDockerDataDir) addDockerDataDir();
    setEnv("NOTE_MCP_DATA_DIR", value);

    expect(defaultDataDir()).toBe(join(home, ".note-mcp"));
  });

  test("is used by a manager that gets none", () => {
    addDockerDataDir();
    setEnv("NOTE_MCP_DATA_DIR", undefined);

    expect(new FileBasedSessionManager().sessionFile).toBe(join(home, ".note-mcp", "session.json"));
  });
});
