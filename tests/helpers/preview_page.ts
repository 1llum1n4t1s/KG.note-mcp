import type { NoteCom } from "./note_com.ts";

/** A real article, as `.claude/rules/test-urls.md` asks for. */
export const ARTICLE_KEY = "n7379c02632c9";
export const PREVIEW_TOKEN = "a1b2c3d4e5f607081920304050600a0b";
export const TOKEN_CALL = `POST /api/v2/notes/${ARTICLE_KEY}/access_tokens`;
export const PREVIEW_CALL = `GET /preview/${ARTICLE_KEY}`;
export const PREVIEW_URL = `https://note.com/preview/${ARTICLE_KEY}`;

/** Makes note.com answer with a token for the preview of the article. */
export function answerPreviewToken(noteCom: NoteCom, token: string = PREVIEW_TOKEN): void {
  noteCom.answer(TOKEN_CALL, { data: { preview_access_token: token } });
}
