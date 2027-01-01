import "../isolation.ts";
import { expect, test } from "bun:test";
import { endingSignals } from "../../src/ending_signals.ts";

const statusWith = (ignored: string) => (): string => `Name:\tbun\nSigBlk:\t0000000000000001\nSigIgn:\t${ignored}\n`;

const unreadable = (): string => {
  throw new Error("There is no /proc");
};

test("Windows also tells of Ctrl-Break and of a closed console", () => {
  expect(endingSignals("win32", unreadable)).toEqual(["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]);
});

test.each([
  ["linux", statusWith("0000000000001000"), true],
  // nohup
  ["linux", statusWith("0000000000001001"), false],
  ["linux", unreadable, true],
  ["darwin", unreadable, true],
] as const)("a closed terminal ends the server unless that is ignored: %s %#", (platform, readStatus, expected) => {
  const signals = endingSignals(platform, readStatus);

  expect(signals.includes("SIGHUP")).toBe(expected);
  expect(signals).toEqual(expect.arrayContaining(["SIGINT", "SIGTERM"]));
});
