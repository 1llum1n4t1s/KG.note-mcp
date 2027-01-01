/**
 * Records the output of the golden cases that have none yet. Read it before committing.
 *
 *     bun tests/golden/record.ts markdown_to_html
 */
import { writeFileSync } from "node:fs";
import { CONVERSION_NAMES, goldenCases } from "./golden.ts";

const [conversion = ""] = process.argv.slice(2);
if (!CONVERSION_NAMES.includes(conversion)) {
  process.stderr.write(`usage: bun tests/golden/record.ts {${CONVERSION_NAMES.join(",")}}\n`);
  process.exit(1);
}
for (const { input, expected, expectedPath, convert } of goldenCases(conversion)) {
  if (expected !== null) continue;
  writeFileSync(expectedPath, convert(input));
  process.stdout.write(`${expectedPath}\n`);
}
