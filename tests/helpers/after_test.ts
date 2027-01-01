const undos: (() => void | Promise<void>)[] = [];

/** Runs a function when the current test ends. It may also be called in `beforeEach`. The preload runs them. */
export function afterTest(undo: () => void | Promise<void>): void {
  undos.push(undo);
}

/**
 * Runs what `afterTest` was given, the last one first, all of them even when one fails.
 *
 * @throws The failure, or an `AggregateError` of the failures if there are several, after all of them ran
 */
export async function undoChangesOfTest(): Promise<void> {
  const failures: unknown[] = [];
  for (let undo = undos.pop(); undo !== undefined; undo = undos.pop()) {
    try {
      await undo();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 1) throw new AggregateError(failures, "Several functions of afterTest failed");
  if (failures.length === 1) throw failures[0];
}

/** Sets an environment variable, or removes it with undefined, until the test ends. */
export function setEnv(name: string, value: string | undefined): void {
  const previous = process.env[name];
  const assign = (next: string | undefined): void => {
    if (next === undefined) delete process.env[name];
    else process.env[name] = next;
  };
  afterTest(() => assign(previous));
  assign(value);
}
