import { Socket } from "node:net";
import { basename } from "node:path";
import { type BrowserType, chromium } from "playwright-core";

const BLOCKED_MESSAGE = "Tests outside e2e must not use the real network, keyring or browser. Patch the dependency.";
const BROWSER_PROGRAM_PATTERN = /chrom|msedge|firefox/i;
const LOOPBACK_PATTERN = /^(?:localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/;
const BROWSER_STARTS = [
  "launch",
  "launchServer",
  "launchPersistentContext",
  "connect",
  "connectOverCDP",
] as const satisfies readonly (keyof BrowserType)[];

function blocked(): never {
  throw new Error(BLOCKED_MESSAGE);
}

async function blockedAsync(): Promise<never> {
  return blocked();
}

/** Assigned instead of spied on, so that `mock.restore()` does not put the original back. */
function replace(target: object, name: string, value: unknown): void {
  if (!Reflect.set(target, name, value) || Reflect.get(target, name) !== value) throw new Error(`Cannot block ${name}`);
}

function requireLoopback(options: unknown): void {
  const target: unknown = Array.isArray(options) ? options[0] : options;
  if (typeof target !== "object" || target === null) throw new Error(BLOCKED_MESSAGE);
  const given = (...keys: readonly string[]): readonly unknown[] =>
    keys.map((key): unknown => Reflect.get(target, key)).filter((value) => value !== undefined && value !== null);
  // node:http sets the path of a local socket to null for a connection to a host
  if (given("path", "unix").length > 0) return;
  const named = given("host", "hostname");
  if (named.some((host) => typeof host !== "string" || !LOOPBACK_PATTERN.test(host))) blocked();
}

function programOf(command: unknown): string {
  const list: unknown = typeof command === "object" && command !== null && "cmd" in command ? command.cmd : command;
  return basename(String(Array.isArray(list) ? list[0] : list).replaceAll("\\", "/"));
}

function blockBrowserPrograms(name: "spawn" | "spawnSync"): void {
  const start = Bun[name];
  replace(Bun, name, (...args: Parameters<typeof start>): unknown => {
    if (BROWSER_PROGRAM_PATTERN.test(programOf(args[0]))) blocked();
    return Reflect.apply(start, Bun, args);
  });
}

/**
 * Blocks `fetch`, connections to other computers, the keyring and the start of browsers in this process.
 *
 * On 2026-11-30 a unit test that missed a patch created drafts on the production account and overwrote the stored
 * username. `fetch` is blocked for this computer as well. A child process that runs the code of src calls this itself.
 *
 * The `fetch` of the Bun object, the packages for it, UDP and workers cannot be blocked: source_structure.test.ts checks
 * that they are not used.
 */
export function blockExternalAccess(): void {
  replace(globalThis, "fetch", blockedAsync);
  replace(
    globalThis,
    "WebSocket",
    class {
      constructor() {
        blocked();
      }
    },
  );
  replace(Bun, "secrets", { get: blockedAsync, set: blockedAsync, delete: blockedAsync });

  const bunConnect = Bun.connect;
  replace(Bun, "connect", async (...args: Parameters<typeof bunConnect>): Promise<unknown> => {
    requireLoopback(args[0]);
    return await Reflect.apply(bunConnect, Bun, args);
  });
  const socketConnect = Socket.prototype.connect;
  replace(Socket.prototype, "connect", function (this: Socket, ...args: unknown[]): unknown {
    const [first, second] = args;
    if (typeof first === "number") requireLoopback({ host: typeof second === "string" ? second : undefined });
    else if (typeof first !== "string") requireLoopback(first);
    return Reflect.apply(socketConnect, this, args);
  });

  const browserType: object = Object.getPrototypeOf(chromium);
  for (const start of BROWSER_STARTS) replace(browserType, start, blockedAsync);
  blockBrowserPrograms("spawn");
  blockBrowserPrograms("spawnSync");
}
