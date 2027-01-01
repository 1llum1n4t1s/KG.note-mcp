import { run } from "./cli.ts";

const exitCode = await run(process.argv.slice(2));
await new Promise<void>((resolve) => void process.stdout.write("", () => resolve()));
process.exit(exitCode);
