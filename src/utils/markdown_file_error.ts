/** A Markdown file that cannot be made into an article, because of what is written in it. */
export class MarkdownFileError extends Error {
  override readonly name = "MarkdownFileError";
}

/** The Markdown file does not exist. */
export class MarkdownFileNotFoundError extends Error {
  override readonly name = "MarkdownFileNotFoundError";
}
