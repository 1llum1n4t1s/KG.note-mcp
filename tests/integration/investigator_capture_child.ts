import { run } from "../../src/investigator/cli.ts";
import { untilAborted } from "../../src/utils/wait.ts";
import { blockExternalAccess } from "../helpers/external_access.ts";

blockExternalAccess();

const hangs = process.argv[2] === "hangs";

const exitCode = await run(["capture"], {
  runCaptureSession: async ({ signal }) => {
    const alive = setInterval(() => {}, 1_000);
    process.stdout.write("ready\n");
    try {
      await untilAborted(new Promise<void>(() => {}), signal);
    } finally {
      process.stdout.write("closing\n");
      await (hangs ? new Promise(() => {}) : Bun.sleep(100));
      process.stdout.write("closed\n");
      clearInterval(alive);
    }
  },
});
process.exit(exitCode);
