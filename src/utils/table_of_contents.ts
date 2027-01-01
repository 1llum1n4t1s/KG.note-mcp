/**
 * Tells whether an article body has a `<table-of-contents>` element.
 *
 * note.com shows the table of contents only when `index` is true in the request that saves or publishes the body
 * (Issue #486). The same text in code, in a comment or in an attribute value is not an element.
 */
export function hasTableOfContents(htmlBody: string): boolean {
  let found = false;
  new HTMLRewriter()
    .on("table-of-contents", {
      element(): void {
        found = true;
      },
    })
    .transform(htmlBody);
  return found;
}
