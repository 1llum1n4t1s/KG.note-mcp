import { readFileSync } from "node:fs";

/** SIGHUP is number 1, the lowest bit. */
const HANGUP_BIT = 1n;

/** Tells whether this process was started with SIGHUP ignored, which only Linux shows. */
function isHangupIgnored(platform: NodeJS.Platform, readStatus: () => string): boolean {
  if (platform !== "linux") return false;
  let status: string;
  try {
    status = readStatus();
  } catch {
    return false;
  }
  const ignored = /^SigIgn:\s*([0-9a-f]+)$/m.exec(status)?.[1];
  return ignored !== undefined && (BigInt(`0x${ignored}`) & HANGUP_BIT) !== 0n;
}

/**
 * Returns the signals that end the server.
 *
 * SIGHUP comes when the terminal is closed. It is left out if it is ignored: who started the server with `nohup` wants
 * it to go on then, which a handler would undo. Windows turns a closed console into SIGHUP, and Ctrl-Break into SIGBREAK.
 *
 * @param readStatus Reads `/proc/self/status`
 */
export function endingSignals(
  platform: NodeJS.Platform = process.platform,
  readStatus: () => string = () => readFileSync("/proc/self/status", "utf8"),
): NodeJS.Signals[] {
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
  if (!isHangupIgnored(platform, readStatus)) signals.push("SIGHUP");
  if (platform === "win32") signals.push("SIGBREAK");
  return signals;
}
