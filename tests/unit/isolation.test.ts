import "../isolation.ts";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import { get as httpsGet } from "node:https";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { chromium, firefox, request as playwrightRequest } from "playwright-core";
import { afterTest, undoChangesOfTest } from "../helpers/after_test.ts";
import { filesIn, temporaryFolderName } from "../helpers/test_tree.ts";

const BLOCKED = "must not use the real network, keyring or browser";
const UNREACHABLE = "http://127.0.0.1:9/";
const NO_SUCH_CHROME = join(import.meta.dir, "no-such-chrome.exe");
const TESTS = join(import.meta.dir, "..");

describe("what is blocked", () => {
  test("fetch, for this computer too", async () => {
    await expect(fetch(UNREACHABLE)).rejects.toThrow(BLOCKED);
  });

  test("fetch stays blocked after a spy on it is restored", async () => {
    spyOn(globalThis, "fetch").mockRestore();

    await expect(fetch(UNREACHABLE)).rejects.toThrow(BLOCKED);
  });

  test("the keyring", async () => {
    const entry = { service: "note-mcp-test", name: "none" };

    await expect(Bun.secrets.get(entry)).rejects.toThrow(BLOCKED);
    await expect(Bun.secrets.set({ ...entry, value: "x" })).rejects.toThrow(BLOCKED);
    await expect(Bun.secrets.delete(entry)).rejects.toThrow(BLOCKED);
  });

  test("connections to other computers", async () => {
    const socket = { data(): void {} };

    await expect(Bun.connect({ hostname: "192.0.2.1", port: 9, socket })).rejects.toThrow(BLOCKED);
    expect(() => connect({ host: "192.0.2.1", port: 9 })).toThrow(BLOCKED);
    expect(() => connect(9, "192.0.2.1")).toThrow(BLOCKED);
    // @ts-expect-error node:http passes a null path
    expect(() => connect({ host: "192.0.2.1", port: 9, path: null })).toThrow(BLOCKED);
    expect(() => new WebSocket("ws://192.0.2.1:9/")).toThrow(BLOCKED);
  });

  test.each([
    ["http.get", () => httpGet("http://192.0.2.1:9/")],
    ["http.request", () => httpRequest({ host: "192.0.2.1", port: 9 }).end()],
    ["https.get", () => httpsGet("https://192.0.2.1:9/")],
  ])("requests to other computers with %s", async (_name, send) => {
    const failure = Promise.withResolvers<unknown>();
    try {
      send().on("error", failure.resolve).on("response", failure.reject);
    } catch (error) {
      failure.resolve(error);
    }

    expect(String(await failure.promise)).toContain(BLOCKED);
  });

  test("requests to other computers with Playwright", async () => {
    const context = await playwrightRequest.newContext();
    try {
      await expect(context.get("http://192.0.2.1:9/")).rejects.toThrow(BLOCKED);
    } finally {
      await context.dispose();
    }
  });

  test.each([chromium, firefox])("the start of a browser with Playwright", async (browser) => {
    const options = { executablePath: NO_SUCH_CHROME };

    await expect(browser.launch(options)).rejects.toThrow(BLOCKED);
    await expect(browser.launchServer(options)).rejects.toThrow(BLOCKED);
    await expect(browser.launchPersistentContext("", options)).rejects.toThrow(BLOCKED);
    await expect(browser.connect("ws://127.0.0.1:9/")).rejects.toThrow(BLOCKED);
    await expect(browser.connectOverCDP(UNREACHABLE)).rejects.toThrow(BLOCKED);
  });

  test("the start of an installed browser", () => {
    expect(() => Bun.spawn([NO_SUCH_CHROME])).toThrow(BLOCKED);
    expect(() => Bun.spawn({ cmd: [NO_SUCH_CHROME] })).toThrow(BLOCKED);
    expect(() => Bun.spawnSync([NO_SUCH_CHROME])).toThrow(BLOCKED);
    expect(() => spawn(NO_SUCH_CHROME)).toThrow(BLOCKED);
    expect(() => execFileSync(NO_SUCH_CHROME)).toThrow(BLOCKED);
  });
});

test("connections to this computer are left alone", async () => {
  const server = createServer((socket) => socket.end("hello"));
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No port");

  const received = Promise.withResolvers<string>();
  connect(address.port, "127.0.0.1").on("data", (data) => received.resolve(data.toString()));

  expect(await received.promise).toBe("hello");
  server.close();
});

test("other programs can be started", () => {
  expect(Bun.spawnSync([process.execPath, "--version"]).exitCode).toBe(0);
});

test("every test file outside tests/e2e imports the isolation", () => {
  const without = filesIn(TESTS, ["e2e"])
    .filter((path) => path.endsWith(".test.ts"))
    .filter((path) => {
      const isolation = `${"../".repeat(path.split("/").length - 1) || "./"}isolation.ts`;
      return !readFileSync(join(TESTS, path), "utf8").split("\n").includes(`import "${isolation}";`);
    });

  expect(without).toEqual([]);
});

test("the session file is one of this run", () => {
  expect(process.env.USE_FILE_SESSION).toBeUndefined();
  expect(process.env.NOTE_MCP_DATA_DIR).toContain("note-mcp-test-");
});

describe("a test file that imports the isolation", () => {
  const folder = join(TESTS, temporaryFolderName("isolation-import-check"));
  const files = ["first", "second"].map((name) => join(folder, `${name}.test.ts`));
  const content = `import "../isolation.ts";
import { expect, test } from "bun:test";
import { setEnv } from "../helpers/after_test.ts";

console.error("loaded");
test.each([1, 2])("%d", async () => {
  expect(process.env.NOTE_MCP_CHECK).toBeUndefined();
  setEnv("NOTE_MCP_CHECK", "left by a test");
  await expect(fetch("${UNREACHABLE}")).rejects.toThrow("${BLOCKED}");
});
`;

  beforeAll(() => {
    mkdirSync(folder, { recursive: true });
    for (const file of files) writeFileSync(file, content);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  function runIn(cwd: string): { exitCode: number | null; output: string } {
    const result = Bun.spawnSync([process.execPath, "--no-env-file", "test", ...files], { cwd });
    return { exitCode: result.exitCode, output: result.stderr.toString() };
  }

  test("is isolated like the others in the folder of the repository, where Bun reads the preload too", () => {
    const { exitCode, output } = runIn(join(TESTS, ".."));

    expect(output).toContain("4 pass");
    expect(exitCode).toBe(0);
  });

  test("runs nothing in another folder, where Bun does not read the preload", () => {
    const { exitCode, output } = runIn(TESTS);

    expect(exitCode).not.toBe(0);
    expect(output).toContain("で bun test を走らせてください");
    expect(output).toContain("0 pass");
    expect(output).not.toContain("loaded");
  });

  test("leaves no temporary folder behind in another folder", () => {
    const { NOTE_MCP_DATA_DIR: _, ...env } = process.env;
    const script = `try { await import(${JSON.stringify(join(TESTS, "isolation.ts"))}); } catch {}
process.stdout.write(process.env.NOTE_MCP_DATA_DIR ?? "none");`;

    const result = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], { cwd: TESTS, env });

    expect(result.stdout.toString()).toBe("none");
  });
});

test("every function of afterTest runs although others throw", async () => {
  const ran: string[] = [];
  const fail = (message: string) => (): never => {
    throw new Error(message);
  };
  afterTest(() => void ran.push("first"));
  afterTest(fail("one"));
  afterTest(fail("two"));

  await expect(undoChangesOfTest()).rejects.toMatchObject({ errors: [{ message: "two" }, { message: "one" }] });
  expect(ran).toEqual(["first"]);

  afterTest(fail("alone"));
  await expect(undoChangesOfTest()).rejects.toThrow("alone");
});

describe("which tests run", () => {
  const folder = join(TESTS, temporaryFolderName("isolation-check"));
  const e2eFolder = join(TESTS, "e2e", temporaryFolderName("isolation-check"));
  const marker = (name: string): string => `import { test } from "bun:test";\ntest("${name}", () => {});\n`;

  beforeAll(() => {
    for (const [path, name] of [
      [folder, "outside"],
      [e2eFolder, "inside"],
    ] as const) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "check.test.ts"), marker(name));
    }
  });
  afterAll(() => {
    for (const path of [folder, e2eFolder]) rmSync(path, { recursive: true, force: true });
  });

  function run(path: string, runE2e: string | undefined): { exitCode: number | null; output: string } {
    const { NOTE_MCP_RUN_E2E: _, ...env } = process.env;
    const result = Bun.spawnSync([process.execPath, "--no-env-file", "test", join(path, "check.test.ts")], {
      cwd: join(TESTS, ".."),
      env: runE2e === undefined ? env : { ...env, NOTE_MCP_RUN_E2E: runE2e },
    });
    return { exitCode: result.exitCode, output: result.stderr.toString() };
  }

  test("without the e2e option only the tests outside tests/e2e", () => {
    expect(existsSync(folder)).toBe(true);
    expect(run(folder, undefined).exitCode).toBe(0);
    const inside = run(e2eFolder, undefined);
    expect(inside.exitCode).toBe(1);
    expect(inside.output).toContain("scripts/run_e2e_dev.sh");
  });

  test("with the e2e option only the tests in tests/e2e", () => {
    expect(run(e2eFolder, "1").exitCode).toBe(0);
    const outside = run(folder, "1");
    expect(outside.exitCode).toBe(1);
    expect(outside.output).toContain("tests/e2e だけを走らせてください");
  });
});
