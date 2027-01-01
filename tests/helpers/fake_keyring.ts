import { spyOn } from "bun:test";
import { secretLock } from "../../src/auth/secret_store.ts";
import { afterTest } from "./after_test.ts";
import { makeTempDir } from "./temp_dir.ts";

/** What the keyring is asked for. */
export interface KeyringCall {
  readonly operation: "get" | "set" | "delete";
  readonly service: string;
  readonly name: string;
}

/** The keyring of the OS in memory. */
export class FakeKeyring {
  /** The values by service and name, as `note-mcp-bun/session`. */
  readonly entries = new Map<string, string>();
  readonly calls: KeyringCall[] = [];
  /** Called before each operation; it may throw as the keyring does. */
  before: (call: KeyringCall) => void | Promise<void> = () => {};

  async #enter(call: KeyringCall): Promise<string> {
    this.calls.push(call);
    await this.before(call);
    return `${call.service}/${call.name}`;
  }

  async get(service: string, name: string): Promise<string | null> {
    return this.entries.get(await this.#enter({ operation: "get", service, name })) ?? null;
  }

  async set(service: string, name: string, value: string): Promise<void> {
    this.entries.set(await this.#enter({ operation: "set", service, name }), value);
  }

  async delete(service: string, name: string): Promise<boolean> {
    return this.entries.delete(await this.#enter({ operation: "delete", service, name }));
  }
}

/** Puts an empty keyring, with a lock of its own, in place of the one of the OS until the test ends. */
export function fakeKeyring(): FakeKeyring {
  const keyring = new FakeKeyring();
  const previous = { ...secretLock };
  afterTest(() => void Object.assign(secretLock, previous));
  Object.assign(secretLock, { directory: makeTempDir(), retryMs: 20 });
  spyOn(Bun.secrets, "get").mockImplementation((...args: unknown[]) => keyring.get(...entryOf(args)));
  spyOn(Bun.secrets, "set").mockImplementation((...args: unknown[]) =>
    keyring.set(...entryOf(args), storedValueOf(args)),
  );
  spyOn(Bun.secrets, "delete").mockImplementation((...args: unknown[]) => keyring.delete(...entryOf(args)));
  return keyring;
}

interface SecretOptions {
  readonly service: string;
  readonly name: string;
  readonly value?: string;
}

function optionsOf([options]: unknown[]): SecretOptions {
  return options as SecretOptions;
}

function entryOf(args: unknown[]): [service: string, name: string] {
  const { service, name } = optionsOf(args);
  return [service, name];
}

function storedValueOf(args: unknown[]): string {
  return optionsOf(args).value ?? "";
}
