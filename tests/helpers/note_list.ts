import type { NoteCom } from "./note_com.ts";

export const LIST_CALL = "GET /api/v2/note_list/contents";

export type ListedNote = Readonly<Record<string, unknown>>;

/** Creates an element of note.com's list. */
export function listedNote(number: number, fields: ListedNote = {}): ListedNote {
  return { id: number, key: noteKey(number), name: `記事${number}`, status: "draft", ...fields };
}

/** Returns the call that reads an article. */
export function readOf(key: string): string {
  return `GET /api/v3/notes/${key}`;
}

/** Returns the key of the article that `listedNote` creates. */
export function noteKey(number: number): string {
  return `n${String(number).padStart(12, "0")}`;
}

/**
 * Answers each page number with its articles, and the reading of each article.
 *
 * The last page is marked as such unless `marksLast` is false.
 */
export function answerPages(noteCom: NoteCom, pages: readonly (readonly ListedNote[])[], marksLast = true): NoteCom {
  for (const note of pages.flat()) {
    if (note.key) noteCom.answer(readOf(String(note.key)), { data: { body: "", hashtag_notes: [], ...note } });
  }
  return noteCom.answerWith(LIST_CALL, ({ url }) => {
    const page = Number(url.searchParams.get("page"));
    return Response.json({
      data: {
        notes: pages[page - 1] ?? [],
        totalCount: pages.flat().length,
        isLastPage: marksLast && page >= pages.length,
      },
    });
  });
}
