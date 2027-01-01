import { type Mock, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { resolve } from "node:path";

/** How a message reports the refusal of a denied file. */
export const DENIED_REASON = "PermissionError: Permission denied";

/** Returns what a function does now: a spy that is spied on again is the same one, and would call itself. */
function currentImplementation<T extends (...args: never[]) => unknown>(target: T): T {
  const previous = (target as T & Partial<Mock<T>>).getMockImplementation?.();
  return (previous as T | undefined) ?? target;
}

function denial(operation: string, path: string): Error {
  const message = `EACCES: permission denied, ${operation} '${path}'`;
  return Object.assign(new Error(message), { code: "EACCES", syscall: operation, path });
}

/**
 * Makes the OS refuse to let a file be looked at and read with `node:fs` or `node:fs/promises`, until the test ends.
 *
 * `Bun.file` is not covered.
 *
 * @param onlyReading Whether the file can be looked at, and only its content is denied
 */
export function denyFile(denied: string, { onlyReading = false }: { onlyReading?: boolean } = {}): void {
  const isDenied = (path: unknown): boolean => typeof path === "string" && resolve(path) === resolve(denied);

  function deny<T extends object, K extends keyof T & string>(target: T, name: K, operation: string): void {
    const current = target[name];
    if (typeof current !== "function") throw new Error(`${name} is not a function`);
    const original = currentImplementation(current as (...args: never[]) => unknown);
    const refuse = (...args: unknown[]): unknown => {
      if (!isDenied(args[0])) return Reflect.apply(original, target, args);
      if (target === fsPromises) return Promise.reject(denial(operation, denied));
      throw denial(operation, denied);
    };
    Reflect.apply(Reflect.get(spyOn(target, name), "mockImplementation"), target[name], [refuse]);
  }

  for (const name of ["readFileSync", "openSync"] as const) deny(fs, name, "open");
  for (const name of ["readFile", "open"] as const) deny(fsPromises, name, "open");
  if (onlyReading) return;
  for (const name of ["statSync", "lstatSync"] as const) deny(fs, name, "stat");
  for (const name of ["stat", "lstat", "access"] as const) deny(fsPromises, name, "stat");
  const exists = currentImplementation(fs.existsSync);
  spyOn(fs, "existsSync").mockImplementation((path) => !isDenied(path) && exists(path));
}
