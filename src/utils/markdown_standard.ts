import MarkdownIt, { type MarkdownIt as MarkdownParser, type StateBlock, type StateInline } from "markdown-it";

/** The functions markdown-it shares with its rules. */
export const markdownUtils: MarkdownParser["utils"] = new MarkdownIt().utils;

type InlineRule = (state: StateInline, silent: boolean) => boolean;
type BlockRule = (state: StateBlock, startLine: number, endLine: number, silent: boolean) => boolean;

function onlyRule<Rule>(rules: readonly Rule[], name: string): Rule {
  const [rule] = rules;
  if (rule === undefined) throw new Error(`markdown-it has no rule: ${name}`);
  return rule;
}

/** Returns markdown-it's own inline rule of a name, for a rule that runs it and changes its result. */
export function standardInlineRule(name: string): InlineRule {
  const { ruler } = new MarkdownIt().inline;
  ruler.enableOnly(name);
  return onlyRule(ruler.getRules(""), name);
}

/** Returns markdown-it's own block rule of a name, for a rule that runs it and changes its result. */
export function standardBlockRule(name: string): BlockRule {
  const { ruler } = new MarkdownIt().block;
  ruler.enableOnly(name);
  return onlyRule(ruler.getRules(""), name);
}
