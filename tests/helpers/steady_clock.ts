import { spyOn } from "bun:test";
import * as wait from "../../src/utils/wait.ts";
import { afterTest } from "./after_test.ts";

const LONGEST_TICK_MS = 5;

interface DueTimer {
  readonly dueMs: number;
  readonly run: () => void;
}

/**
 * Runs the timers and `monotonicMs` on a clock that goes on by at most a few milliseconds at a time.
 *
 * With the clock of the OS, a busy computer could skip the whole of a short limit at once, before the work it limits
 * had a turn.
 */
export function useSteadyClock(): void {
  const timers = new Map<object, DueTimer>();
  let nowMs = performance.now();
  let lastRealMs = nowMs;
  const tick = setInterval(() => {
    const realMs = performance.now();
    nowMs += Math.min(realMs - lastRealMs, LONGEST_TICK_MS);
    lastRealMs = realMs;
    const due = [...timers].filter(([, { dueMs }]) => dueMs <= nowMs).sort(([, a], [, b]) => a.dueMs - b.dueMs);
    for (const [timer, { run }] of due) {
      if (timers.delete(timer)) run();
    }
  }, 1);
  afterTest(() => clearInterval(tick));

  const setTimer = (handler: () => void, ms = 0): object => {
    const timer = {};
    timers.set(timer, { dueMs: nowMs + ms, run: handler });
    return timer;
  };
  spyOn(globalThis, "setTimeout").mockImplementation(setTimer as unknown as typeof setTimeout);
  spyOn(globalThis, "clearTimeout").mockImplementation(
    ((timer: object) => void timers.delete(timer)) as unknown as typeof clearTimeout,
  );
  spyOn(wait, "monotonicMs").mockImplementation(() => nowMs);
}
