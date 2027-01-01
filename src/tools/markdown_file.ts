import { ToolError } from "../errors.ts";
import { type ParsedArticle, parseMarkdownFile } from "../utils/file_parser.ts";
import { MarkdownFileError, MarkdownFileNotFoundError } from "../utils/markdown_file_error.ts";

/**
 * Reads an article from a Markdown file given to a tool.
 *
 * @throws ToolError If there is no such file, or it cannot be made into an article
 */
export function readMarkdownFile(filePath: string): ParsedArticle {
  try {
    return parseMarkdownFile(filePath);
  } catch (error) {
    if (error instanceof MarkdownFileNotFoundError) {
      throw new ToolError(`ファイルが見つかりません: ${filePath}`, { cause: error });
    }
    if (error instanceof MarkdownFileError) {
      throw new ToolError(`ファイル解析エラー: ${error.message}`, { cause: error });
    }
    throw error;
  }
}
