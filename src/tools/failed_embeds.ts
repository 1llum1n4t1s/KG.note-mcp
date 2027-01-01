import { FAILED_EMBED_ADVICE } from "../api/embeds.ts";

/** Returns the lines that tell which embeds got no key from note.com, none if every embed got one. */
export function failedEmbedLines(failedUrls: readonly string[], indent = ""): string[] {
  if (failedUrls.length === 0) return [];
  return [
    "⚠️ 埋め込みのキー取得に失敗しました（埋め込みが表示されない可能性があります）:",
    ...failedUrls.map((url) => `  - ${url}`),
    FAILED_EMBED_ADVICE,
  ].map((line) => indent + line);
}
