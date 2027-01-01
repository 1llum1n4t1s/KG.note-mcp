import type { z } from "zod";

const WRONG_TYPES: Readonly<Record<string, string>> = {
  string: "Input should be a valid string",
  array: "Input should be a valid list",
};

/** Returns the reason of a wrong argument in the words that are also used for integers and booleans. */
function reasonOf(issue: z.core.$ZodIssue, given: Readonly<Record<string, unknown>>): string {
  if (issue.path.length === 1 && !(String(issue.path[0]) in given)) return "Missing required argument";
  return issue.code === "invalid_type" ? (WRONG_TYPES[issue.expected] ?? issue.message) : issue.message;
}

/** Describes every argument of a call that its tool does not accept. */
export function describeWrongArguments(
  tool: string,
  given: Readonly<Record<string, unknown>>,
  { issues }: z.core.$ZodError,
): string {
  const problems = issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => [key, "Unexpected keyword argument"])
      : [[issue.path.join("."), reasonOf(issue, given)]],
  );
  const title = `${problems.length} validation ${problems.length === 1 ? "error" : "errors"} for call[${tool}]`;
  return [title, ...problems.map(([argument, reason]) => `${argument}\n  ${reason}`)].join("\n");
}
