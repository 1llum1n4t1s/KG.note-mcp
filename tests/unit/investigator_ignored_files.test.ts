import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPOSITORY = join(import.meta.dir, "../..");
const DOCUMENTS = [".claude/skills/api-investigator/SKILL.md", "docs/api/investigator.md", "src/investigator/cli.ts"];

/** Returns the JSON and capture files that the examples of the documentation write into the current directory. */
function documentedOutputs(): string[] {
  return DOCUMENTS.flatMap((document) =>
    [
      ...readFileSync(join(REPOSITORY, document), "utf8").matchAll(
        /(?:-o |output_path="|トラフィックを )(?:\.\/)?([\w.-]+\.(?:jsonl|json))/g,
      ),
    ].flatMap(([, name]) => name ?? []),
  );
}

describe("git ignores", () => {
  test("the files that the examples write", () => {
    expect(documentedOutputs()).toContain("citation.traffic.json");
    expect(documentedOutputs()).toContain("citation.jsonl");
  });

  // What the Python version wrote may still lie in a working copy
  test.each([
    ...new Set([
      "traffic.json",
      "traffic.jsonl",
      "traffic.flow",
      ...documentedOutputs(),
      "api_calls.json",
      "citation_api.json",
      "api_investigation.json",
      "traffic.json.ab12cd34",
      "traffic.jsonl.ab12cd34",
    ]),
  ])("%s", (name) => {
    const { exitCode } = Bun.spawnSync(["git", "check-ignore", "--no-index", name], { cwd: REPOSITORY });

    expect(exitCode).toBe(0);
  });
});
