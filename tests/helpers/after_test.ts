const undos: (() => void | Promise<void>)[] = [];

/** Runs a function when the current test ends. It may also be called in `beforeEach`. The preload runs them. */
export function afterTest(undo: () => void | Promise<void>): void {
  undos.push(undo);
}

/** Runs what `afterTest` was given, the last one first. */
export async function undoChangesOfTest(): Promise<void> {
  for (let undo = undos.pop(); undo !== undefined; undo = undos.pop()) await undo();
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
