function extract(result: string, pattern: RegExp, name: string): string {
  const value = pattern.exec(result)?.[1];
  if (value === undefined) throw new Error(`Could not extract ${name} from result: ${result}`);
  return value;
}

/** Returns the article key in the text a tool returned, after "キー:" or "記事キー:". */
export function extractArticleKey(result: string): string {
  return extract(result, /キー:\s*(\S+)/, "article key");
}

/** Returns the numeric article ID in the text a tool returned, after "ID:" or "記事ID:". */
export function extractArticleId(result: string): string {
  return extract(result, /ID:\s*(\d+)/, "article ID");
}
