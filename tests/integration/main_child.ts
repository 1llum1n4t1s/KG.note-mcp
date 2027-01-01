import { appendFileSync } from "node:fs";
import { run } from "../../src/cli.ts";
import { blockExternalAccess } from "../helpers/external_access.ts";

blockExternalAccess();

const [marker = "", mode = "", ...args] = process.argv.slice(2);

/** Stands for the closing of what the tools opened, which no tool does here. */
async function close(): Promise<void> {
  appendFileSync(marker, "closing\n");
  if (mode === "slow") await Bun.sleep(1_000);
  if (mode === "hang") await new Promise(() => {});
  appendFileSync(marker, "closed\n");
}

process.exit(await run(args, () => [["Closing the marker", close]]));
